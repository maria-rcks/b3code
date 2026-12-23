// Settings, keybindings and secret files written by either server, read by the other.
//   harness/run.sh <vm> 'T3_BLOOD=/path/t3-blood node settings-files.ts'
import * as fs from "node:fs";
import * as path from "node:path";

import { sleep } from "./lib/clock.ts";
import { session } from "./lib/client.ts";
import type { Rpc } from "./lib/rpc.ts";
import { start, target, type Server } from "./lib/server.ts";

const updates: unknown[] = [
  {
    patch: {
      defaultAutoPull: true,
      branchNamePrefix: "me/",
      sidebarAutoSettleAfterDays: null,
      backgroundActivityProfile: "battery-saver",
      observability: { otlpTracesUrl: "https://user:pw@collector.test/v1?k=1" },
      favorites: [{ provider: "codex", model: "gpt-6-luna" }],
      usageModelAliases: { a: "b" },
      cloudSpeechCredentials: { openai: "sk-voice" },
      sourceControlHosts: { github: { tokens: { "GitHub.test ": "ghp_x" } } },
      usageLimitSources: { hub: { kind: "cliproxy", url: "http://hub.test", managementKey: "mk" } },
      mcpServers: {
        docs: { transport: { type: "stdio", command: "docs-mcp", args: ["-v"], env: [{ name: "TOKEN", value: "t0", sensitive: true }] } },
      },
    },
  },
  {
    patch: {},
    providerInstanceMutation: {
      operation: "create",
      instanceId: "work",
      instance: {
        driver: "opencode",
        displayName: "Work",
        environment: [
          { name: "KEY", value: "v1", sensitive: true },
          { name: "PLAIN", value: "p", sensitive: false },
        ],
        config: { serverUrl: "http://oc.test", serverPassword: "hunter2" },
      },
    },
  },
  { patch: { textGenerationModelSelection: { instanceId: "codex", model: "gpt-6-luna" } } },
];
const bindings: Array<[string, unknown]> = [
  ["server.upsertKeybinding", { key: "mod+shift+9", command: "terminal.toggle" }],
  ["server.upsertKeybinding", { key: "cmd+k", command: "script.build.run", when: "a&&!(b||c)" }],
  ["server.removeKeybinding", { key: "mod+b", command: "sidebar.toggle" }],
];

const state = (server: Server) => path.join(server.baseDir, "userdata");
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const files = (server: Server) => {
  const dir = path.join(state(server), "secrets");
  const secrets = fs
    .readdirSync(dir)
    // Server identity secrets differ per install; settings secrets carry these prefixes.
    .filter((name) => /^(provider-|source-control-|usage-|voice-|mcp-|text-generator-)/.test(name))
    .filter((name) => name !== "mcp-oauth-signing-key.bin")
    .sort()
    .map((name) => `${name}=${read(path.join(dir, name))}`);
  return {
    "settings.json": read(path.join(state(server), "settings.json")),
    "keybindings.json": read(path.join(state(server), "keybindings.json")),
    secrets: secrets.join("\n"),
  };
};

// The pairing credential works once: one client per server start.
const view = async (rpc: Rpc) => {
  await sleep(1500);
  const settings = await rpc.call("server.getSettings", {});
  const config = await rpc.call("server.getConfig", {});
  return { settings, keybindings: config.keybindings, issues: config.issues };
};

const write = async (rpc: Rpc) => {
  for (const update of updates) await rpc.call("server.updateSettings", update);
  for (const [method, payload] of bindings) await rpc.call(method, payload);
  await sleep(500);
};

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

let failures = 0;
const same = (label: string, expected: unknown, got: unknown) => {
  const ok = canonical(expected) === canonical(got);
  console.log(`${ok ? "same" : "DIFFER"}  ${label}`);
  if (!ok) {
    failures++;
    const a = canonical(expected);
    const b = canonical(got);
    let i = 0;
    while (a[i] === b[i]) i++;
    console.log(`  ts:    ${a.slice(Math.max(0, i - 80), i + 160)}\n  blood: ${b.slice(Math.max(0, i - 80), i + 160)}`);
  }
};

const written: Record<string, ReturnType<typeof files>> = {};
const reread: Record<string, ReturnType<typeof files>> = {};
for (const [writer, reader] of [
  ["ts-src", "blood"],
  ["blood", "ts-src"],
] as const) {
  const first = await start(target(writer), 9);
  const writing = (await session(first)).rpc;
  await sleep(1500);
  await write(writing);
  const mine = await view(writing);
  const before = files(first);
  written[writer] = before;
  await first.stop();
  const second = await start(target(reader), 9, { root: first.root });
  const reading = (await session(second)).rpc;
  await sleep(1500);
  const theirs = await view(reading);
  const after = files(second);
  await second.stop();
  const [ts, blood] = writer === "ts-src" ? [mine, theirs] : [theirs, mine];
  same(`${writer} wrote, ${reader} read: getSettings`, ts.settings, blood.settings);
  same(`${writer} wrote, ${reader} read: keybindings`, ts.keybindings, blood.keybindings);
  same(`${writer} wrote, ${reader} read: issues`, ts.issues, blood.issues);
  reread[reader] = after;
  for (const name of ["settings.json", "secrets"] as const) {
    same(`${writer} wrote, ${reader} left ${name} alone`, before[name], after[name]);
  }
}
for (const name of ["settings.json", "keybindings.json", "secrets"] as const) {
  same(`same edits, same ${name}`, written["ts-src"]![name], written.blood![name]);
  // A restart backfills removed defaults, so compare what each server leaves after one.
  same(`after a restart on the other's files, same ${name}`, reread["ts-src"]![name], reread.blood![name]);
}
console.log(failures === 0 ? "all the same" : `${failures} differences`);
process.exit(failures === 0 ? 0 : 1);
