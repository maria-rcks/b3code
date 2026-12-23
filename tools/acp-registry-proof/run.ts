// Runs the same ACP registry calls through the TypeScript server and the Blood one, against one fake
// registry behind an HTTPS proxy, and compares the answers, the downloads and the files.
//   T3_BLOOD=/path/t3-blood node tools/acp-registry-proof/run.ts [group ...]
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { session } from "../../harness/lib/client.ts";
import { RpcError, type Rpc } from "../../harness/lib/rpc.ts";
import { CHECKOUT, removeRoot, start, target, type Server } from "../../harness/lib/server.ts";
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

/** The typed errors, without what each server says caused them. */
const failed = (error: RpcError) => ({ failed: (error.exit as any).cause.map((c: any) => (c.error ? { ...c.error, cause: undefined } : c._tag)) });

interface Step { name: string; run: (rpc: Rpc, server: Server) => Promise<unknown> }
const call = (method: string, payload: unknown): Step => ({
  name: `${method} ${JSON.stringify(payload)}`,
  run: async (rpc) => {
    try {
      return { ok: await rpc.call(method, payload) };
    } catch (error) {
      if (error instanceof RpcError) return failed(error);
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

/** The status of an instance once its check is over. */
const status = (instanceId: string, refresh = false): Step => ({
  name: `status of ${instanceId}${refresh ? " after a refresh" : ""}`,
  run: async (rpc) => {
    if (refresh) await rpc.call("server.refreshProviders", { instanceId });
    for (let i = 0; i < 400; i++) {
      const config = await rpc.call("server.getConfig", {});
      const found = config.providers.find((p: any) => p.instanceId === instanceId);
      if (found && !/^(Checking|.*has not been checked)/.test(found.message ?? "") && !(i < 8)) return sorted(found);
      await new Promise((r) => setTimeout(r, 100));
    }
    return "never settled";
  },
});
const sorted = (v: any): any =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;

const mock = path.join(CHECKOUT, "apps/server/scripts/acp-mock-agent.ts");
const effort = path.join(import.meta.dirname, "effort-agent.mjs");
const local = (args: string[], env: Record<string, string> = {}, config = {}) => ({
  driver: "acpRegistry",
  enabled: true,
  environment: Object.entries(env).map(([name, value]) => ({ name, value, sensitive: false })),
  config: { source: "local", commandPath: process.execPath, commandArgs: args, ...config },
});
const instances = (all: Record<string, unknown>, more = {}) => ({ ...more, providerInstances: all });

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
  status: {
    settings: instances(
      {
        v1: local([mock], { T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_AVAILABLE_COMMANDS: "review,$skill", T3_ACP_AGENT_VERSION: "3.2.1" }, { customModels: ["mine"] }),
        v2: local([mock], { T3_ACP_V2_MANAGEMENT: "1", T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_EMIT_EMPTY_DEFAULT_AGENT_OPTION: "1" }),
        signedout: local([mock], { T3_ACP_REQUIRE_AUTH: "1", T3_ACP_AUTH_METHOD_ID: "mock-login" }),
        effort: local([effort, JSON.stringify({ default: ["medium", "high"], plain: null, other: ["low", "high"], hidden: ["low"], fav: ["none", "max"] })]),
        crash: local(["-e", "process.exit(3)"]),
        missing: local([], {}, { commandPath: "/nope/agent" }),
        listed: { driver: "acpRegistry", enabled: true, config: { agentId: "tgz" } },
        unknown: { driver: "acpRegistry", enabled: true, displayName: "Mine", accentColor: "#ff0000", config: { agentId: "nobody" } },
        off: { driver: "acpRegistry", enabled: false, config: { agentId: "tgz" } },
        empty: { driver: "acpRegistry", enabled: true, config: {} },
      },
      { favorites: [{ provider: "effort", model: "fav" }], providerModelPreferences: { effort: { hiddenModels: ["hidden"], modelOrder: [] } } },
    ),
    steps: [
      ...["v1", "v2", "signedout", "effort", "crash", "missing", "listed", "unknown", "off", "empty"].map((id) => status(id)),
      status("v1", true),
      call("server.prepareAcpRegistryAgent", { agentId: "tgz" }),
      status("listed", true),
    ],
  },
};

const account = path.join(import.meta.dirname, "account-agent.mjs");
const makeProject: Step = {
  name: "a project",
  run: async (rpc, server) => {
    await rpc.call("projects.mutate", { type: "project.create", commandId: "make-project", projectId: "proj", title: "proj", workspaceRoot: server.project });
    return "made";
  },
};
const at = (instanceId: string, more = {}) => ({ instanceId, projectId: "proj", ...more });

/** What an import leaves behind. Ids are random, so each gets a number in order of appearance. */
const imported: Step = {
  name: "imported threads",
  run: async (_rpc, server) => {
    const file = fs.readdirSync(server.baseDir, { recursive: true, encoding: "utf8" }).find((name) => name.endsWith("statev2.sqlite"))!;
    const db = new DatabaseSync(path.join(server.baseDir, file), { readOnly: true });
    const rows = ["threads", "provider_threads", "messages", "turn_items"].map((table) =>
      db.prepare(`SELECT payload_json FROM orchestration_v2_projection_${table} ORDER BY rowid`).all().map((row: any) => sorted(JSON.parse(row.payload_json))),
    );
    db.close();
    const seen: string[] = [];
    return JSON.parse(
      JSON.stringify(rows).replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
        if (!seen.includes(id)) seen.push(id);
        return `id${seen.indexOf(id)}`;
      }),
    );
  },
};
/** The same listing, with each session's own fields only for the first few. */
const pages = (instanceId: string): Step => ({
  name: `every page of ${instanceId}`,
  run: async (rpc) => {
    const out: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await rpc.call("server.listAcpRegistrySessions", at(instanceId, cursor === undefined ? {} : { cursor }));
      cursor = page.nextCursor ?? undefined;
      out.push({ ...page, nextCursor: cursor?.replace(/^t3-sessions-.*/, "<ours>"), sessions: [page.sessions.length, page.sessions[0], page.sessions.at(-1)] });
    } while (cursor !== undefined);
    return out;
  },
});

/** One sign-in as the page sees it: each step once, the terminal's text when it stops. */
const signIn = (instanceId: string, methodId: string | undefined, answer: (state: any) => unknown): Step => ({
  name: `sign in to ${instanceId} with ${methodId ?? "its own method"}`,
  run: async (rpc) => {
    const seen: any[] = [];
    let answered = false;
    let flow = "";
    const over = (s: any) => s.flowId !== null && s.flowId === flow && ["succeeded", "failed", "cancelled"].includes(s.phase);
    const states: any[] = [];
    const watching = rpc.subscribe("provider.auth.subscribe", { instanceId }, over, (s) => {
      states.push(s);
      const i = s.interaction;
      const shown = { ...s, flowId: s.flowId && "<flow>", interaction: i && { ...i, ...(i.type === "terminal" ? { output: "<text>", outputOffset: 0 } : {}) } };
      if (JSON.stringify(shown) !== JSON.stringify(seen.at(-1))) seen.push(shown);
    }, 30_000);
    while (!states.some((s) => s.methods !== undefined)) await new Promise((r) => setTimeout(r, 50));
    seen.length = 0;
    const first = await rpc.call("provider.auth.start", { instanceId, ...(methodId === undefined ? {} : { methodId }) });
    flow = first.flowId;
    const until = Date.now() + 20_000;
    while (!answered && Date.now() < until && !states.some(over)) {
      const now = states.at(-1);
      if (now?.phase === "waiting" && now.interaction && (now.interaction.type !== "terminal" || now.interaction.output.includes("code"))) {
        answered = true;
        await rpc.call("provider.auth.respond", { instanceId, flowId: flow, interactionId: now.interaction.id, response: answer(now) });
      } else await new Promise((r) => setTimeout(r, 20));
    }
    await watching;
    const last = [...states].reverse().find((s) => s.interaction?.type === "terminal")?.interaction.output;
    return [seen.map(sorted), last ?? null];
  },
});

const signedIn: Step = { name: "is the account's file there", run: async (_rpc, server) => fs.existsSync(path.join(server.home, ".proof-account")) };

groups.sessions = {
  settings: instances({
    v1: local([mock], { T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_LIST_ADDITIONAL_DIRECTORY: "/other" }),
    v2: local([mock], { T3_ACP_V2_MANAGEMENT: "1", T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_EMIT_LOAD_REPLAY: "1" }),
    many: local([account]),
    off: { ...local([mock], { T3_ACP_SESSION_LIFECYCLE: "1" }), enabled: false },
  }),
  steps: [
    call("server.listAcpRegistrySessions", { instanceId: "v1", projectId: "absent" }),
    makeProject,
    { name: "an account", run: async (_rpc, server) => fs.writeFileSync(path.join(server.home, ".proof-account"), "file") },
    status("v1"), status("v2"), status("many", true),
    ...["listAcpRegistrySessions", "listAcpRegistryProviders"].flatMap((m) => ["v1", "v2", "off", "absent", "codex"].map((id) => call(`server.${m}`, at(id)))),
    call("server.setAcpRegistryProvider", at("v2", { providerId: "mock-provider", apiType: "openai", baseUrl: "https://p.test/v1", headers: { "x-a": "b" } })),
    call("server.setAcpRegistryProvider", at("v2", { providerId: "mock-provider", apiType: "nope", baseUrl: "https://p.test/v1" })),
    call("server.setAcpRegistryProvider", at("v2", { providerId: "mock-provider", apiType: "openai", baseUrl: "https://p.test/v1", headers: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`h${i}`, "x"])) })),
    call("server.setAcpRegistryProvider", at("v1", { providerId: "mock-provider", apiType: "openai", baseUrl: "https://p.test/v1" })),
    call("server.disableAcpRegistryProvider", at("v2", { providerId: "mock-provider" })),
    call("server.disableAcpRegistryProvider", at("v2", { providerId: "other" })),
    status("v2"),
    pages("many"),
    call("server.listAcpRegistrySessions", at("many", { cursor: "t3-sessions-mine" })),
    call("server.importAcpRegistrySession", at("off", { sessionId: "mock-session-1" })),
    { name: "import", run: async (rpc) => ({ ...(await rpc.call("server.importAcpRegistrySession", at("many", { sessionId: "s7", title: "Seven", updatedAt: "2026-01-01T00:00:00.000Z" }))), threadId: "<id>" }) },
    { name: "import again", run: async (rpc) => ({ ...(await rpc.call("server.importAcpRegistrySession", at("many", { sessionId: "s7" }))), threadId: "<id>" }) },
    { name: "import from version 2", run: async (rpc) => ({ ...(await rpc.call("server.importAcpRegistrySession", at("v2", { sessionId: "mock-session-1" }))), threadId: "<id>" }) },
    imported,
    { name: "which are imported", run: async (rpc) => (await rpc.call("server.listAcpRegistrySessions", at("many"))).sessions.filter((s: any) => s.importedThreadId !== null).map((s: any) => ({ ...s, importedThreadId: "<id>" })) },
    call("server.deleteAcpRegistrySession", at("many", { sessionId: "s7" })),
    call("server.deleteAcpRegistrySession", at("many", { sessionId: "s8" })),
    call("server.deleteAcpRegistrySession", at("v1", { sessionId: "s8" })),
    call("server.logoutAcpRegistry", { instanceId: "v1" }),
    call("server.logoutAcpRegistry", { instanceId: "absent" }),
    call("server.logoutAcpRegistry", { instanceId: "many" }),
    signedIn,
    status("many"),
  ],
};
const accept = () => ({ type: "browser", action: "accept" });
const type = (data: string) => () => ({ type: "terminal", data, size: { cols: 100, rows: 30 } });
groups.account = {
  settings: instances({ one: local([account]), other: local([account], {}, { authMethodId: "terminal" }) }),
  steps: [
    status("one"),
    signIn("one", "absent", accept),
    signIn("one", "link", () => ({ type: "browser", action: "decline" })),
    signIn("one", undefined, accept),
    status("one"),
    call("provider.auth.logout", { instanceId: "one" }),
    signedIn,
    status("one", true),
    signIn("other", undefined, type("wrong\r")),
    signIn("other", "terminal", type("right\r")),
    status("other", true),
    call("provider.auth.logout", { instanceId: "other" }),
    signIn("other", "key", accept),
    call("provider.auth.cancel", { instanceId: "one", flowId: "nope" }),
    call("provider.auth.complete", { instanceId: "one", flowId: "nope", callbackUrl: "https://x.test/" }),
    {
      name: "cancel a sign-in",
      run: async (rpc) => {
        const { flowId } = await rpc.call("provider.auth.start", { instanceId: "one", methodId: "link" });
        await new Promise((r) => setTimeout(r, 1500));
        return sorted({ ...(await rpc.call("provider.auth.cancel", { instanceId: "one", flowId })), flowId: "<flow>" });
      },
    },
  ],
};

const scrub = (value: unknown, server: Server) =>
  JSON.stringify(value ?? null, (key, v) => (key === "cause" ? undefined : v))
    .replaceAll(server.root, "<root>")
    .replaceAll(/"t3-sessions-[0-9a-f-]{36}"/g, '"<ours>"')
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
    for (const step of group.steps) out.push(scrub(await step.run(rpc, server).catch((e) => (e instanceof RpcError ? failed(e) : { threw: String(e) })), server));
    answers.push(out);
    await server.stop();
    removeRoot(server);
  }
  group.steps.forEach((step, i) => {
    const same = answers[0]![i] === answers[1]![i];
    if (!same) different += 1;
    console.log(`${same ? "same  " : "DIFFER"} ${name}: ${step.name}`);
    if (!same || process.env.VERBOSE) console.log(`    ts    ${answers[0]![i]!.slice(0, Number(process.env.WIDTH ?? 1500))}\n    blood ${answers[1]![i]!.slice(0, Number(process.env.WIDTH ?? 1500))}`);
  });
}
fake.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(different === 0 ? "PASS" : `${different} steps differ`);
process.exit(different === 0 ? 0 : 1);
