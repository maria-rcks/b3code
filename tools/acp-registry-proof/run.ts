// Runs the same ACP registry calls through the TypeScript server and the Blood one, against one fake
// registry behind an HTTPS proxy, and compares the answers, the downloads and the files.
//   T3_BLOOD=/path/t3-blood node tools/acp-registry-proof/run.ts [group ...]
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { session } from "../../harness/lib/client.ts";
import { RpcError, type Rpc } from "../../harness/lib/rpc.ts";
import { removeRoot, start, target, type Server } from "../../harness/lib/server.ts";
// @ts-expect-error plain JavaScript
import { startFake } from "../forge-proof/fake.mjs";

const REGISTRY = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-proof-"));
const fake = await startFake(dir);
const proxy = `http://127.0.0.1:${fake.port}`;

const archive = (name: string, flags: string) => {
  const from = path.join(dir, `src-${name}`);
  fs.mkdirSync(path.join(from, "bin"), { recursive: true });
  fs.writeFileSync(path.join(from, "bin/agent"), "#!/bin/sh\necho agent\n", { mode: 0o755 });
  fs.writeFileSync(path.join(from, "note.txt"), "x".repeat(300_000));
  fs.symlinkSync("bin/agent", path.join(from, "agent"));
  const out = path.join(dir, name);
  if (flags === "zip") cp.execFileSync("zip", ["-qry", out, "."], { cwd: from });
  else cp.execFileSync("tar", [flags, out, "-C", from, "."]);
  return fs.readFileSync(out);
};
const tgz = archive("a.tar.gz", "-czf");
const bz2 = archive("a.tar.bz2", "-cjf");
const zip = archive("a.zip", "zip");
const sha = (b: Buffer) => cp.execFileSync("sha256sum", { input: b }).toString().slice(0, 64);

const binary = (file: string, cmd: string, extra = {}) => ({ binary: { "linux-x86_64": { archive: `https://dl.test/${file}`, cmd, ...extra } } });
const agent = (id: string, distribution: unknown, extra = {}) => ({ id, name: `Agent ${id}`, version: "1.0.0+b1", description: "An agent", distribution, ...extra });
const registry = {
  version: "1.0.0",
  agents: [
    agent("tgz", binary("a.tar.gz", "./agent", { sha256: sha(tgz) }), { authors: ["Ann"], website: "https://ann.test/" }),
    agent("bz2", binary("a.tar.bz2", "bin/agent")),
    agent("zipped", binary("a.zip", "./bin/agent")),
    agent("raw", binary("raw", "agent"), { icon: "https://ann.test/i.svg", license: "MIT" }),
    agent("wrong-sum", binary("raw", "agent", { sha256: "0".repeat(64) })),
    agent("gone", binary("gone", "agent")),
    agent("unsafe", binary("raw", "../agent")),
    agent("no-command", binary("a.tar.gz", "missing")),
    agent("mac", { binary: { "darwin-aarch64": { archive: "https://dl.test/x", cmd: "x" } } }),
    agent("unpinned", { npx: { package: "x@latest" } }),
    { id: "broken" },
  ],
};
const replies = () => [
  { repeat: true, when: { match: REGISTRY }, body: registry },
  { repeat: true, when: { match: "dl.test/a.tar.gz" }, body: tgz },
  { repeat: true, when: { match: "dl.test/a.tar.bz2" }, body: bz2 },
  { repeat: true, when: { match: "dl.test/a.zip" }, body: zip },
  { repeat: true, when: { match: "dl.test/raw" }, body: "#!/bin/sh\necho raw\n" },
  { repeat: true, when: { match: "dl.test/gone" }, status: 404, body: "no" },
];

interface Step { name: string; run: (rpc: Rpc, server: Server) => Promise<unknown> }
const call = (method: string, payload: unknown): Step => ({
  name: `${method} ${JSON.stringify(payload)}`,
  run: async (rpc) => {
    try {
      return { ok: await rpc.call(method, payload) };
    } catch (error) {
      if (error instanceof RpcError) return { failed: error.exit };
      throw error;
    }
  },
});

/** Every file below the managed tools folder, with modes and link targets. */
const tools: Step = {
  name: "files in tools/",
  run: async (_rpc, server) => {
    const root = path.join(server.baseDir, "tools");
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, encoding: "utf8" }).sort().map((name) => {
      const at = path.join(root, name);
      const st = fs.lstatSync(at);
      return [name, st.isSymbolicLink() ? `-> ${fs.readlinkSync(at)}` : st.isDirectory() ? "dir" : `${(st.mode & 0o777).toString(8)} ${st.size}`];
    });
  },
};
const downloads: Step = { name: "requests that reached the network", run: async () => fake.log().filter((r: any) => /dl\.test|agentclientprotocol/.test(r.url)).map((r: any) => `${r.method} ${r.url}`) };

const groups: Record<string, { settings?: unknown; steps: Step[] }> = {
  catalog: {
    steps: [
      call("server.searchAcpRegistry", { query: "" }),
      call("server.searchAcpRegistry", { query: "ann", limit: 1 }),
      ...["tgz", "bz2", "zipped", "raw", "wrong-sum", "gone", "unsafe", "no-command", "mac", "unpinned", "absent"].map((agentId) => call("server.prepareAcpRegistryAgent", { agentId })),
      tools,
      call("server.uninstallAcpRegistryManagedBinary", { agentId: "raw" }),
      call("server.uninstallAcpRegistryManagedBinary", { agentId: "absent" }),
      call("server.acceptAcpRegistryUrlAuth", { instanceId: "x", elicitationId: "y" }),
      downloads,
    ],
  },
};

const scrub = (value: unknown, server: Server) =>
  JSON.stringify(value, (key, v) => (key === "cause" ? undefined : v))
    .replaceAll(server.root, "<root>")
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");

const wanted = process.argv.slice(2);
let different = 0;
for (const [name, group] of Object.entries(groups)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  const answers: string[][] = [];
  for (const kind of ["ts-src", "blood"]) {
    fake.load(replies());
    const server = await start(target(kind), 9, {
      settings: group.settings,
      env: { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: "127.0.0.1,localhost", NODE_EXTRA_CA_CERTS: fake.ca, NODE_USE_ENV_PROXY: "1" },
    });
    const { rpc } = await session(server);
    const out: string[] = [];
    for (const step of group.steps) out.push(scrub(await step.run(rpc, server), server));
    answers.push(out);
    await server.stop();
    removeRoot(server);
  }
  group.steps.forEach((step, i) => {
    const same = answers[0]![i] === answers[1]![i];
    if (!same) different += 1;
    console.log(`${same ? "same  " : "DIFFER"} ${name}: ${step.name}`);
    if (!same || process.env.VERBOSE) console.log(`    ts    ${answers[0]![i]!.slice(0, 1500)}\n    blood ${answers[1]![i]!.slice(0, 1500)}`);
  });
}
fake.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(different === 0 ? "PASS" : `${different} steps differ`);
process.exit(different === 0 ? 0 : 1);
