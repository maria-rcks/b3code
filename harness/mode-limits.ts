// `server.getProviderRuntimeModeLimits` over real Claude settings trees, the same answers from both servers.
//   harness/run.sh <vm> 'T3_BLOOD=<binary> node mode-limits.ts'
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { session } from "./lib/client.ts";
import { start, target } from "./lib/server.ts";

const off = JSON.stringify({ permissions: { disableAutoMode: "disable" } });
type Case = { name: string; files?: Record<string, string>; launchArgs?: string; missing?: boolean };
const cases: Case[] = [
  { name: "none" },
  { name: "user", files: { "home/settings.json": off } },
  { name: "user-top-level", files: { "home/settings.json": '{"disableAutoMode":"disable"}' } },
  { name: "project", files: { "project/.claude/settings.json": off } },
  { name: "local", files: { "project/.claude/settings.local.json": off } },
  { name: "user-and-project", files: { "home/settings.json": off, "project/.claude/settings.json": off } },
  { name: "remote", files: { "home/remote-settings.json": off, "project/.claude/settings.json": off } },
  { name: "bypass-only", files: { "home/settings.json": '{"permissions":{"disableBypassPermissionsMode":"disable"}}' } },
  { name: "comments", files: { "home/settings.json": `// c\n{"permissions":{"disableAutoMode":"disable",},}` } },
  { name: "unreadable-user", files: { "home/settings.json": "{", "project/.claude/settings.json": off } },
  { name: "unreadable-project", files: { "project/.claude/settings.json": "{" } },
  { name: "unknown-value", files: { "home/settings.json": '{"disableAutoMode":true}' } },
  { name: "launch-args", launchArgs: `--settings '${off}'` },
  { name: "missing-folder", files: { "home/settings.json": off }, missing: true },
];

const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-limits-"));
const instances: Record<string, unknown> = {};
for (const c of cases) {
  const dir = path.join(root, c.name);
  for (const sub of ["home", "project"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const [file, text] of Object.entries(c.files ?? {})) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  instances[`claude-${c.name}`] = {
    driver: "claudeAgent",
    config: { homePath: path.join(dir, "home"), launchArgs: c.launchArgs ?? "", binaryPath: "/nonexistent" },
  };
}

const answers: Record<string, string[]> = {};
for (const name of ["ts-src", "blood"]) {
  const server = await start(target(name), 9, { settings: { providerInstances: instances } });
  const { rpc } = await session(server);
  answers[name] = [];
  for (const c of cases) {
    const cwd = path.join(root, c.name, c.missing ? "gone" : "project");
    const out = await rpc.call("server.getProviderRuntimeModeLimits", { instanceId: `claude-${c.name}`, cwd });
    answers[name].push(JSON.stringify(out.limits ?? out));
  }
  await server.stop();
}
let different = 0;
cases.forEach((c, i) => {
  const same = answers["ts-src"]![i] === answers.blood![i];
  if (!same) different++;
  console.log(c.name.padEnd(20), same ? "same" : "DIFF", answers["ts-src"]![i], same ? "" : answers.blood![i]);
});
console.log(different === 0 ? "all the same" : `${different} differ`);
fs.rmSync(root, { recursive: true, force: true });
process.exit(different === 0 ? 0 : 1);
