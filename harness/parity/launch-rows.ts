// The same launches on two servers, compared by what each writes to statev2.sqlite and answers.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node parity/launch-rows.ts [--verbose] [--only root,origin]'
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { sleep } from "../lib/clock.ts";
import { git, target } from "../lib/server.ts";
import { Side } from "./core.ts";

const { values: args } = parseArgs({
  options: { only: { type: "string" }, verbose: { type: "boolean", default: false }, reference: { type: "string", default: "ts-src" }, candidate: { type: "string", default: "blood" } },
});

const model = { instanceId: "devReplay", model: "todo-list" };

interface Scenario {
  name: string;
  scripts?: object[];
  strategy: (side: Side) => object;
  setup?: (side: Side) => unknown;
  /** After the launch answered. */
  then?: (side: Side, id: string) => Promise<unknown>;
}

const script = (command: string) => ({ id: "setup", name: "Setup", command, icon: "configure", runOnWorktreeCreate: true, async: false });

const db = (side: Side) => new DatabaseSync(path.join(side.server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
const all = (side: Side, sql: string, ...params: string[]): any[] => {
  for (let attempt = 0; ; attempt++) {
    let handle: DatabaseSync | undefined;
    try {
      handle = db(side);
      return handle.prepare(sql).all(...params) as any[];
    } catch (error) {
      if (attempt > 50) throw error;
    } finally {
      handle?.close();
    }
  }
};

const until = async (what: string, check: () => boolean, ms = 40_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
};
const runStatus = (side: Side, id: string): string | undefined =>
  all(side, "SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1", id)[0]?.status;
const settled = async (side: Side, id: string, statuses = ["completed", "failed", "interrupted", "cancelled"]) => {
  await until(`${id} to settle (now ${runStatus(side, id)})`, () => statuses.includes(runStatus(side, id) ?? ""));
  await until(`${id}'s effects`, () => all(side, "SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND status IN ('pending', 'running')", id).length === 0);
  await sleep(400);
};

const worktree = (extra: object = {}) => () => ({ type: "worktree", baseRef: "main", ...extra });

const scenarios: Scenario[] = [
  { name: "root", strategy: () => ({ type: "root" }) },
  { name: "branch", strategy: worktree({ branch: "feature/from-branch" }) },
  { name: "temporary", strategy: worktree() },
  {
    // A stand-in claude that names the branch, so the rename itself runs.
    name: "named",
    setup: async (side) => {
      const claude = side.path("claude");
      const reply = JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { branch: "add todo list" } });
      fs.writeFileSync(claude, `#!/bin/sh\n[ "$1" = --version ] && { echo "2.1.0 (Claude Code)"; exit 0; }\ntimeout 2 cat >/dev/null\necho '${reply}'\n`, { mode: 0o755 });
      const rpc = await side.rpc();
      const settings: any = await rpc.call("server.getSettings", {});
      const providerInstances = { ...settings.providerInstances, claudeAgent: { driver: "claudeAgent", config: { binaryPath: claude } } };
      await rpc.call("server.updateSettings", { patch: { providerInstances } });
    },
    strategy: worktree(),
  },
  {
    name: "origin",
    setup: (side) => {
      const origin = side.path("origin.git");
      if (fs.existsSync(origin)) return;
      git(side.root, "clone", "-q", "--bare", side.project, origin);
      git(side.project, "remote", "add", "origin", origin);
      // Only the remote has the newer commit, so a worktree from origin starts at it.
      const other = side.path("other");
      git(side.root, "clone", "-q", origin, other);
      fs.writeFileSync(path.join(other, "newer.txt"), "newer\n");
      git(other, "add", ".");
      git(other, "commit", "-qm", "newer");
      git(other, "push", "-q", "origin", "main");
    },
    strategy: worktree({ branch: "from-origin", startFromOrigin: true }),
  },
  {
    name: "setup-ok",
    scripts: [script("echo ready > setup.txt")],
    strategy: worktree({ branch: "with-setup" }),
  },
  {
    name: "setup-retry",
    // Fails the first time only.
    scripts: [script('test -f "$T3CODE_PROJECT_ROOT/.seen" || { touch "$T3CODE_PROJECT_ROOT/.seen"; exit 3; }')],
    strategy: worktree({ branch: "retried" }),
    then: async (side, id) => {
      await settled(side, id, ["failed"]);
      const run = all(side, "SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ?", id)[0].run_id;
      await side.call("orchestration.dispatchCommand", { type: "prepared-run.retry", commandId: "retry-1", threadId: id, runId: run }, { label: "retry", ignore: ["sequence"] });
    },
  },
  {
    name: "cancelled",
    scripts: [script("sleep 30")],
    strategy: worktree({ branch: "cancelled" }),
    then: async (side, id) => {
      await until("the setup script", () => all(side, "SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND payload_json LIKE '%Starting setup script%'", id).length > 0);
      await sleep(1500);
      await side.call("worktreeSetup.cancel", { threadId: id }, { label: "cancel" });
    },
  },
  {
    name: "stopped",
    scripts: [script("sleep 30")],
    strategy: worktree({ branch: "stopped" }),
    then: async (side, id) => {
      await until("the setup script", () => all(side, "SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND payload_json LIKE '%Starting setup script%'", id).length > 0);
      await sleep(1500);
      const run = all(side, "SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ?", id)[0].run_id;
      await side.call("orchestration.dispatchCommand", { type: "run.interrupt", commandId: "stop-1", threadId: id, runId: run }, { label: "stop", ignore: ["sequence"] });
    },
  },
  { name: "bad-base", strategy: () => ({ type: "worktree", baseRef: "no-such-ref", branch: "never" }) },
  { name: "branch-exists", strategy: worktree({ branch: "main" }) },
];

const volatile = new Set(["rowid", "sequence", "stream_version", "id_seq", "available_at", "lease_expires_at", "lease_owner", "claimed_by", "duration_ms", "elapsedMs", "durationMs", "usage", "nativeId", "native_id"]);

const normalize = (side: Side, value: unknown, key = ""): unknown => {
  if (volatile.has(key)) return value === null ? null : "<v>";
  if (typeof value === "string") {
    if ((value.startsWith("{") || value.startsWith("[")) && key.endsWith("json")) return normalize(side, JSON.parse(value), "");
    return value
      .replaceAll(side.root, "<root>")
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
      .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
      .replace(/\bt3([/-])[0-9a-f]{8}\b/g, "t3$1<hex>")
      .replace(/(__T3_SETUP_DONE___)[0-9a-f]+/g, "$1<marker>")
      .replace(/-[0-9a-f]{16}\b/g, "-<hash>");
  }
  if (Array.isArray(value)) return value.map((item) => normalize(side, item));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, normalize(side, v, k)]),
    );
  return value;
};

/**
 * What the launch itself writes: its commands' events and receipts, and the rows of the thread that
 * preparing a workspace decides. What the provider's turn writes afterwards is orch_run's to compare.
 */
const LAUNCH = "command_id LIKE 'launch-%' OR command_id LIKE 'retry-%' OR command_id LIKE 'stop-%'";
const queries: Record<string, string> = {
  events: `SELECT event_type, command_id, payload_json FROM orchestration_events WHERE stream_id = ? AND (${LAUNCH}) ORDER BY sequence`,
  receipts: `SELECT command_id, command_type, aggregate_kind, status, error FROM orchestration_command_receipts WHERE aggregate_id = ? AND (${LAUNCH}) ORDER BY command_id`,
  thread: "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?",
  runs: "SELECT ordinal, status, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal",
  preparation: "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND json_extract(payload_json, '$.type') IN ('command_execution', 'error', 'system_notice', 'run_interrupt_request', 'run_interrupt_result') ORDER BY ordinal",
  effects: "SELECT effect_type, status, command_id FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND effect_type = 'provider-turn.start'",
};
const rows = (side: Side, id: string) =>
  Object.fromEntries(Object.entries(queries).map(([name, sql]) => [name, all(side, sql, id).map((row) => normalize(side, row))]));

const run = async (name: string) => {
  const result: Record<string, any> = {};
  const wanted = args.only?.split(",");
  for (const scenario of scenarios.filter((s) => !wanted || wanted.includes(s.name))) {
    // A server each, so one scenario's leftovers cannot change the next.
    const side = new Side(target(name));
    await side.boot();
    const id = `thread-${scenario.name}`;
    try {
      const rpc = await side.rpc();
      await scenario.setup?.(side);
      await rpc.call("projects.mutate", { type: "project.create", commandId: `create-${scenario.name}`, projectId: "launch-project", title: "launch", workspaceRoot: side.project, scripts: scenario.scripts ?? [] });
      const answer = await side.call(
        "orchestration.launchThread",
        {
          commandId: `launch-${scenario.name}`,
          creationSource: "web",
          threadId: id,
          projectId: "launch-project",
          title: scenario.name,
          modelSelection: model,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: scenario.strategy(side),
          initialMessage: { messageId: `message-${scenario.name}`, text: "Make a todo list", attachments: [] },
        },
        { label: scenario.name },
      );
      if (answer) {
        await scenario.then?.(side, id);
        await settled(side, id, scenario.name === "setup-retry" ? ["completed"] : undefined);
      }
    } catch (error) {
      console.error(`${name} ${scenario.name}: ${(error as Error).message.slice(0, 300)}`);
      if (args.verbose) {
        const rpc = await side.rpc();
        await rpc.subscribe("subscribeWorktreeSetup", { threadId: id }, () => true, (item: any) => console.error("setup", JSON.stringify(item).slice(0, 900))).catch((e) => console.error(e.message));
        await sleep(500);
        console.error((await import("node:child_process")).execSync(`find ${side.server.baseDir} -path '*terminal*' -type f | head; cat $(find ${side.server.baseDir} -path '*terminal*' -type f | head -1) | head -c 1500; ps -ef | grep -v grep | grep -E 'bash|setup' | tail -5`).toString());
      }
    }
    const trees = fs.existsSync(path.join(side.project, ".git")) ? git(side.project, "worktree", "list", "--porcelain") + git(side.project, "branch", "--format=%(refname:short) %(upstream:short) %(subject)") : "";
    result[scenario.name] = {
      answer: normalize(side, side.steps.map((s) => ({ outcome: s.outcome, label: s.label, result: s.label === scenario.name && s.outcome === "success" ? { resumed: (s.result as any)?.resumed } : s.result }))),
      git: normalize(side, trees),
      rows: rows(side, id),
    };
    if (args.verbose && name === args.candidate) fs.writeFileSync(`/tmp/launch-${scenario.name}.log`, side.server.output());
    await side.close();
  }
  return result;
};

const [a, b] = await Promise.all([run(args.reference), run(args.candidate)]);
fs.writeFileSync("/tmp/launch-rows.json", JSON.stringify({ reference: a, candidate: b }, null, 1));

const differences = (x: any, y: any, at: string, out: string[]) => {
  if (JSON.stringify(x) === JSON.stringify(y)) return;
  if (x && y && typeof x === "object" && typeof y === "object") {
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) differences(x[key], y[key], `${at}.${key}`, out);
  } else out.push(`${at}: ${JSON.stringify(x)?.slice(0, 160)} != ${JSON.stringify(y)?.slice(0, 160)}`);
};
let total = 0;
for (const name of Object.keys(a)) {
  const out: string[] = [];
  differences(a[name], b[name], name, out);
  total += out.length;
  const counts = Object.values(a[name].rows as Record<string, unknown[]>).reduce((n, r) => n + r.length, 0);
  console.log(`${name}: ${out.length === 0 ? "same" : `${out.length} differences`} (${counts} rows)`);
  for (const line of out.slice(0, args.verbose ? 40 : 12)) console.log(`   ${line}`);
}
process.exit(total ? 1 : 0);
