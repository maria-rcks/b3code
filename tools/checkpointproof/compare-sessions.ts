// Runs the TypeScript session scanner and `checkpointproof sessions` over the same made-up provider
// homes and compares what each finds and would import.
// In the VM: cp compare-sessions.ts ~/t3code/apps/server/src/zz_sessions.ts
//            cd ~/t3code/apps/server && node src/zz_sessions.ts <checkpointproof binary>
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { execFileSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import * as ServerConfig from "./config.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProviderSessionRuntime from "./persistence/ProviderSessionRuntime.ts";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import * as ServerSettings from "./serverSettings.ts";

const bin = process.argv[2]!;
const home = NodeFs.realpathSync(NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "sessions-")));
process.env.HOME = home;
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR"]) delete process.env[name];
const baseDir = NodePath.join(home, ".t3");
const now = Date.now();
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=f", "-c", "user.email=f@example.invalid", ...args], { cwd, stdio: "pipe" });
const write = (file: string, data: string | Buffer, minutesAgo = 0) => {
  NodeFs.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFs.writeFileSync(file, data);
  const seconds = Math.floor((now - minutesAgo * 60_000) / 1000);
  NodeFs.utimesSync(file, seconds, seconds);
};
const jsonl = (...records: unknown[]) => records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n";

const app = NodePath.join(home, "work/app");
const other = NodePath.join(home, "work/other");
const linked = NodePath.join(home, "work/app-feature");
for (const dir of [app, other]) {
  NodeFs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
}
git(app, "remote", "add", "origin", "git@github.com:Acme/App.git");
git(app, "worktree", "add", "-q", "-b", "feature/x", linked);

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const claude = NodePath.join(home, ".claude/projects");
const user = (cwd: string, content: unknown, minutes: number, extra: object = {}) => ({
  type: "user", cwd, timestamp: at(minutes), message: { role: "user", content }, ...extra,
});
const reply = (text: string, minutes: number, model = "claude-opus-5-5") => ({
  type: "assistant", timestamp: at(minutes), message: { role: "assistant", model, content: [{ type: "text", text }, { type: "tool_use", id: "t" }] },
});

write(NodePath.join(claude, "a", `${uuid(1)}.jsonl`), jsonl(
  { type: "queue-operation", sessionId: uuid(1) },
  user(app, "\n\n  Fix the login page\nand the footer  \n", 50),
  "{ not json",
  reply("Done.", 49),
  user(app, "<local-command-stdout>noise</local-command-stdout>", 48),
  user(app, "side note", 47, { isSidechain: true }),
  { type: "ai-title", aiTitle: "Login and footer", sessionId: uuid(1) },
), 49);
write(NodePath.join(claude, "a", `${uuid(2)}.jsonl`), jsonl(
  user(app, "<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>the diff</command-args>", 40),
  reply("Reviewed.", 39, "<synthetic>"),
  reply("Really reviewed.", 38),
  { type: "custom-title", customTitle: "  My title  " },
), 38);
write(NodePath.join(claude, "b", `${uuid(3)}.jsonl`), jsonl(
  user(linked, "<wake reason=\"x\">Continue the feature</wake>", 30),
  reply("ok", 29),
), 29);
write(NodePath.join(claude, "b", `${uuid(4)}.jsonl`), jsonl(user(app, "<command-name>/clear</command-name>", 28)), 28);
write(NodePath.join(claude, "b", `${uuid(5)}.jsonl`), jsonl(user(app, "hi", 27), reply("Invalid API key", 26, "<synthetic>")), 26);
write(NodePath.join(claude, "c", `${uuid(6)}.jsonl`), jsonl(
  user(app, "long session start", 25),
  ...Array.from({ length: 260 }, (_, i) => (i % 2 ? user(app, `q${i}`, 24) : reply(`a${i}`, 24))),
), 24);
write(NodePath.join(claude, "d", `${uuid(7)}.jsonl`), jsonl(
  user(app, "🇺🇸👨‍👩‍👧 " + "é".repeat(120), 23), reply("ok", 23),
), 23);
write(NodePath.join(claude, "d", `${uuid(8)}.jsonl`), jsonl(user(other, "other project", 22), reply("ok", 22)), 22);
write(NodePath.join(claude, "d", `${uuid(9)}.jsonl`), jsonl(user(app, "too old", 60 * 24 * 40), reply("ok", 60 * 24 * 40)), 60 * 24 * 40);
write(NodePath.join(claude, "d", "not-a-uuid.jsonl"), jsonl(user(app, "resume by session id", 21, { sessionId: uuid(10) }), reply("ok", 21)), 21);

const codex = NodePath.join(home, ".codex");
const day = NodePath.join(codex, "sessions/2026/01/02");
const meta = (id: string, cwd: string, extra: object = {}) => ({ timestamp: at(20), type: "session_meta", payload: { id, cwd, ...extra } });
const item = (role: string, text: string, turn?: string) => ({
  timestamp: at(19), type: "response_item",
  payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }], ...(turn ? { internal_chat_message_metadata_passthrough: { turn_id: turn } } : {}) },
});
const event = (text: string) => ({ timestamp: at(19), type: "event_msg", payload: { type: "user_message", message: text } });
write(NodePath.join(day, `rollout-2026-01-02T00-00-00-${uuid(20)}.jsonl`), jsonl(
  meta(uuid(20), app),
  { type: "turn_context", payload: { model: "gpt-6-astra" } },
  item("user", "<environment_context>\n  <cwd>x</cwd>\n</environment_context>", "t1"),
  item("user", "# AGENTS.md instructions for /x", "t1"),
  item("user", "Add a test", "t1"),
  event("Add a test"),
  item("assistant", "Added."),
  event("Now run it"),
  item("user", "Now run it"),
  item("assistant", "It passes."),
), 19);
write(NodePath.join(day, `rollout-2026-01-02T00-00-01-${uuid(21)}.jsonl`), jsonl(
  meta(uuid(21), app, { source: { subagent: { x: 1 } } }), item("user", "from a subagent"),
), 18);
write(NodePath.join(day, `rollout-2026-01-02T00-00-02-${uuid(22)}.jsonl.zst`), NodeZlib.zstdCompressSync(jsonl(
  meta(uuid(22), app), event("compressed rollout"), item("assistant", "yes"),
)), 17);
write(NodePath.join(codex, "session_index.jsonl"), jsonl({ id: uuid(20), thread_name: "old" }, { id: uuid(20), thread_name: " Tests " }));
write(NodePath.join(day, `rollout-2026-01-02T00-00-03-${uuid(23)}.jsonl`), jsonl(
  meta(uuid(23), NodePath.join(home, "Documents/Codex/chat")), event("moved chat"), item("assistant", "ok"),
), 16);
{
  const db = new NodeSqlite.DatabaseSync(NodePath.join(codex, "state_5.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT, project_id TEXT); CREATE TABLE project_roots (project_id TEXT, path TEXT, position INTEGER)");
  db.prepare("INSERT INTO threads VALUES (?, 'p')").run(uuid(23));
  db.prepare("INSERT INTO project_roots VALUES ('p', ?, 0)").run(app);
  db.close();
}

const pi = NodePath.join(home, ".pi/agent/sessions/x");
const piMessage = (id: string, parentId: string | null, role: string, content: unknown) => ({ type: "message", id, parentId, timestamp: at(10), message: { role, content } });
write(NodePath.join(pi, "s.jsonl"), jsonl(
  { type: "session", id: "pi-session", cwd: app, timestamp: at(12) },
  piMessage("1", null, "user", [{ type: "text", text: "pi question" }]),
  piMessage("2", "1", "assistant", "abandoned"),
  piMessage("3", "1", "assistant", "kept"),
  piMessage("4", "3", "toolResult", null),
  piMessage("5", "4", "user", "follow up"),
  { type: "session_info", id: "6", parentId: "5", name: "Pi name" },
), 10);

const instances = {
  claudeAgent: { driver: "claudeAgent", config: {} },
  codex: { driver: "codex", config: {} },
  pi: { driver: "pi", enabled: true, config: {} },
};
const settingsFile = NodePath.join(home, "settings.json");
NodeFs.writeFileSync(settingsFile, JSON.stringify({ providerInstances: instances }));

const layer = AgentSessionScanner.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ServerSettings.layerTest({
        providerInstances: Object.fromEntries(
          Object.entries(instances).map(([id, i]) => [ProviderInstanceId.make(id), { ...i, driver: ProviderDriverKind.make(i.driver) }]),
        ),
      }),
      ServerConfig.layerTest(home, baseDir),
      Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
      Layer.mock(ProviderSessionRuntime.ProviderSessionRuntimeRepository)({ list: () => Effect.succeed([]) }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

/** Birth times are not readable here, and key order and the scan's own clock do not matter. */
const normal = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(normal)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key, v]) => key !== "birthtimeMs" && key !== "scannedAt" && v !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, v]) => [key, normal(v)]),
        )
      : value;

const program = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  let differences = 0;
  for (const root of [app, other]) {
    const scan = yield* scanner.scan;
    const recent = Array.from(yield* Stream.runCollect(scanner.recentThreads(root)));
    const ours = JSON.parse(execFileSync("sh", ["-c", `"$0" "$@" 2>&1`, bin, "sessions", settingsFile, baseDir, root], { encoding: "utf8" }));
    const compare = (what: string, a: unknown, b: unknown) => {
      const left = JSON.stringify(normal(a));
      const right = JSON.stringify(normal(b));
      if (left === right) return;
      differences++;
      let i = 0;
      while (left[i] === right[i]) i++;
      console.log(`DIFFER ${what} at ${i}\n  ts:    ${left.slice(Math.max(0, i - 200), i + 300)}\n  blood: ${right.slice(Math.max(0, i - 200), i + 300)}`);
    };
    compare("scan", scan, ours.scan);
    compare("recent count", recent.length, ours.recent.length);
    for (let i = 0; i < Math.max(recent.length, ours.recent.length); i++) compare(`recent[${i}]`, recent[i], ours.recent[i]);
    console.log(
      `${NodePath.basename(root)}: ${scan.candidates.length} projects, ${scan.candidates.reduce((n, c) => n + c.threadCount, 0)} sessions; recent ${recent.map((r) => r._tag).join(" ")}`,
    );
  }
  console.log(`${differences} differences`);
  if (differences > 0) process.exitCode = 1;
});

await Effect.runPromise(program.pipe(Effect.provide(layer)));
NodeFs.rmSync(home, { recursive: true, force: true });
