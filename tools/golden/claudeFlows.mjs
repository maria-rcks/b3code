// The workflow, forked-skill, recovery and process-end scenarios of pkg/provider_claude, played to the
// TypeScript adapter. Writes pkg/provider_claude/testdata/flow_<name>.golden.ndjson.
//
//   node tools/golden/claudeFlows.mjs <t3code checkout with deps> <output folder>
//
// It adds one test file to the checkout, built from ClaudeAdapterV2.test.ts, and removes it again.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const [checkout, target] = process.argv.slice(2);
const adapters = path.join(checkout, "apps/server/src/orchestration-v2/Adapters");
const SESSION = "native-thread-claude-wake";
const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
let n = 0;
const frame = (f) => ({ frame: { uuid: `frame-${++n}`, session_id: SESSION, ...f } });
const system = (subtype, f) => frame({ type: "system", subtype, ...f });
const assistant = (content, f = {}) => frame({ type: "assistant", message: { model: "claude-sonnet-4-6", id: `msg-${n + 1}`, content, usage }, parent_tool_use_id: null, ...f });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const say = (text) => ({ type: "text", text });
const returned = (id, content, f = {}) => frame({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, parent_tool_use_id: null, ...f });
const result = (text, f = {}) => frame({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: text, usage, modelUsage: {}, terminal_reason: "completed", ...f });
const start = (attempt, text, ordinal = 1) => ({ start: { attempt, text, ordinal } });
const wake = (attempt, ordinal) => ({ start: { attempt, text: "Background task completed.", ordinal, wake: true } });
// Files live under the Claude home; `run/` is the workflow's folder and `agents/` the session's.
const write = (file, text) => ({ write: file, text });
const append = (file, text) => ({ append: file, text });
const poll = { poll: true };

const TASK = "task-workflow-run";
const TOOL = "toolu-workflow-run";
const launch = () => [
  assistant([use(TOOL, "Workflow", { script: "alpha.js" })]),
  system("task_started", { task_id: TASK, tool_use_id: TOOL, description: "Run the alpha workflow", task_type: "local_workflow", workflow_name: "probe-wf", prompt: "export const meta = {}" }),
  returned(TOOL, [say("Workflow launched.")], { tool_use_result: { taskType: "local_workflow", runId: "wf_probe", transcriptDir: "$RUN" } }),
];
const member = (index, f) => ({ type: "workflow_agent", index, label: `alpha:${index}`, agentId: `a${index}`, phaseIndex: 1, phaseTitle: "Alpha", promptPreview: `Reply with exactly: A${index}`, ...(index === 1 ? { model: "claude-opus-5[1m]" } : {}), ...f });
const roster = (one, two, f = {}) =>
  system("task_progress", { task_id: TASK, tool_use_id: TOOL, description: "Alpha: alpha:one", usage: { total_tokens: 10 * n, tool_uses: 1, duration_ms: 5 }, workflow_progress: [{ type: "workflow_phase", index: 1, title: "Alpha" }, member(1, one), member(2, two)], ...f });
const ended = (status) => system("task_notification", { task_id: TASK, tool_use_id: TOOL, status, summary: "Workflow finished.", output_file: "/tmp/o" });
const QUEUED = { state: "queued" };
const RUNNING = { state: "start", startedAt: 1790208000000 };
const done = (f = {}) => ({ state: "done", startedAt: 1790208000000, lastProgressAt: 1790208009000, resultPreview: "The excerpt", ...f });

const line = (uuid, f) => `${JSON.stringify({ isSidechain: true, timestamp: "2026-10-17T05:08:07.524Z", uuid, ...f })}\n`;
const wrote = (uuid, content, stop_reason, f = {}) => line(uuid, { type: "assistant", message: { role: "assistant", id: `msg-${uuid}`, model: "claude-opus-5-5", content, usage: { speed: "standard" }, ...(stop_reason ? { stop_reason } : {}) }, ...f });
const got = (uuid, id, content, f = {}, block = {}) => line(uuid, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...block }] }, ...f });
const work = (id = "toolu_a1_ls") =>
  line("prompt", { type: "user", message: { role: "user", content: "Reply with exactly: A1" } }) +
  line("listing", { type: "attachment", attachment: { type: "skill_listing" } }) +
  line("meta", { type: "user", isMeta: true, message: { role: "user", content: "context" } }) +
  wrote("thinks", [{ type: "thinking", thinking: "List the files first." }]) +
  wrote("calls", [say("Let me look."), use(id, "Bash", { command: "ls" })], "tool_use", { effort: "high" }) +
  got("lists", id, "README.md");

const agentStarted = (task, tool, f = {}) => system("task_started", { task_id: task, tool_use_id: tool, description: "Audit recent commits", subagent_type: "general-purpose", is_backgrounded: true, task_type: "local_agent", prompt: "Audit the last five commits.", ...f });
const agentEnded = (task, tool, summary, f = {}) => system("task_notification", { task_id: task, tool_use_id: tool, status: "completed", summary, output_file: "/tmp/o", ...f });
const FORK = "forked-command-fork-probe";

const scenarios = {
  members: { steps: [
    start("members", "Run it."), ...launch(), roster(QUEUED, QUEUED), roster(RUNNING, QUEUED), roster(RUNNING, QUEUED),
    roster({ ...RUNNING, label: "alpha:review", promptPreview: "Review the change", model: "claude-sonnet-4-6" }, RUNNING),
    system("task_progress", { task_id: TASK, tool_use_id: TOOL, description: "Alpha: alpha:one", workflow_agent_tool_calls: [{ index: 1, toolCalls: 1 }] }),
    roster({ state: "error", lastProgressAt: 1790208004000 }, done()), ended("completed"), result("Launched."),
  ] },
  transcripts: { steps: [
    write("run/agent-a1.jsonl", work()), start("transcripts", "Run it."), ...launch(), roster(RUNNING, RUNNING),
    append("run/agent-a1.jsonl", wrote("more", [use("toolu_a1_cat", "Bash", { command: "cat README.md" })], "tool_use")), roster(RUNNING, RUNNING),
    append("run/agent-a1.jsonl", got("cat", "toolu_a1_cat", "hello") + wrote("open", [use("toolu_a1_open", "Read", { file_path: "/x" })], "tool_use")),
    result("Launched."),
    roster(done(), done()),
    append("run/agent-a1.jsonl", wrote("reply", [say("A1 found README.md")], "end_turn")), roster(done(), done()),
    write("run/agent-a2.jsonl", wrote("late", [say("A2 from the transcript")], "end_turn", { effort: "xhigh" })), roster(done(), done()),
    write("run/agent-a1.jsonl", wrote("again", [say("Second attempt")], "end_turn")), roster(done({ attempt: 2 }), done()),
    roster({ ...RUNNING, attempt: 3 }, done()),
    ended("completed"), wake("transcripts-wake", 2), result("Finished."),
  ] },
  failed_turn: { steps: [
    start("failed", "Run it."), ...launch(), roster(RUNNING, done()), agentStarted("plain", "toolu_plain"),
    result("Root turn ended.", { terminal_reason: "api_error", is_error: true }),
  ] },
  stopped: { steps: [
    write("run/agent-a1.jsonl", wrote("w", [use("t-early", "Bash", { command: "a" }), use("t-late", "Bash", { command: "b" }), use("t-open", "Bash", { command: "c" })], "tool_use")),
    start("stopped", "Run it."), ...launch(), roster(RUNNING, { state: "error", lastProgressAt: 1790208004000 }), { stop: TASK },
    append("run/agent-a1.jsonl", got("d1", "t-early", "no", { toolDenialKind: "user" }, { is_error: true }) + got("d2", "t-late", "no", { toolDenialKind: "user", timestamp: "2099-01-01T00:00:00.000Z" }, { is_error: true })),
    roster({ state: "error", lastProgressAt: 1790208004000 }, { state: "error", lastProgressAt: 1790208004000 }),
    ended("stopped"), result("Stopped."),
  ] },
  fork: { steps: [
    start("fork", "/fork-probe go"),
    system("task_started", { task_id: "fork-task", description: "/fork-probe", prompt: "go", subagent_type: "general-purpose", task_type: "local_agent", skip_transcript: true }),
    write("agents/agent-fork-task.jsonl", wrote("fork-calls", [use("toolu-fork", "Bash", { command: "cat hello.txt" })], "tool_use", { effort: "high" })), poll,
    append("agents/agent-fork-task.jsonl", got("fork-result", "toolu-fork", "greetings")),
    system("task_notification", { task_id: "fork-task", status: "completed", summary: "/fork-probe", output_file: "" }),
    { frame: { type: "assistant", uuid: "fork-calls", session_id: SESSION, parent_tool_use_id: FORK, message: { model: "claude-haiku-4-5-20251001", id: "msg-fork-calls", content: [use("toolu-fork", "Bash", { command: "cat hello.txt" })], usage } } },
    { frame: { type: "user", uuid: "fork-result", session_id: SESSION, parent_tool_use_id: FORK, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu-fork", content: "greetings" }] } } },
    { frame: { type: "assistant", uuid: "fork-reply", session_id: SESSION, parent_tool_use_id: FORK, message: { model: "claude-opus-5-5", id: "msg-fork-reply", content: [say("FORK-REPORT greetings")], usage } } },
    result("FORK-REPORT greetings"),
  ] },
  resumed: { launch: "toolu-launch", steps: [
    write("agents/agent-worker.jsonl", wrote("old", [say("Earlier.")], "end_turn", { effort: "high" })), write("agents/agent-worker.meta.json", JSON.stringify({ toolUseId: "toolu-launch" })),
    start("resumed", "Go on."), assistant([use("toolu-send", "SendMessage", { to: "worker", message: "Go on." })]),
    agentStarted("worker", "toolu-send", { prompt: "Go on.", run_id: "run-2" }), returned("toolu-send", [say("Resuming.")]),
    assistant([say("Resumed work.")], { parent_tool_use_id: "toolu-launch" }), agentEnded("worker", "toolu-send", "All done."), result("Done."),
  ] },
  effort: { model: "claude-opus-5-5", steps: [
    write("agents/agent-first.jsonl", wrote("e1", [say("Report one.")], "end_turn", { effort: "high" })), write("agents/agent-second.jsonl", wrote("e2", [say("Report two.")], "end_turn", { effort: "high" })),
    write("agents/agent-third.jsonl", wrote("e3", [say("Report three.")], "end_turn")),
    start("effort", "Audit."), assistant([use("toolu-1", "Agent", { model: "claude-opus-5-5" }), use("toolu-2", "Agent", { model: "opus", effort: "low" }), use("toolu-3", "Agent", {})]),
    agentStarted("first", "toolu-1"), agentStarted("second", "toolu-2"), agentStarted("third", "toolu-3"),
    agentEnded("first", "toolu-1", "Report one."), agentEnded("second", "toolu-2", "Report two."), agentEnded("third", "toolu-3", "Report three."), result("Audited."),
  ] },
  exit: { steps: [
    start("exit", "Audit."), agentStarted("worker", "toolu-agent"), assistant([use("toolu-bash", "Bash", { command: "ls" })], { parent_tool_use_id: "toolu-agent" }),
    ...launch(), roster(RUNNING, RUNNING), result("Auditing."), ended("completed"), { exit: true },
  ] },
};

const work_dir = fs.mkdtempSync("/tmp/claude-flows-");
fs.writeFileSync(path.join(work_dir, "scenarios.json"), JSON.stringify(scenarios));
let source = fs.readFileSync(path.join(adapters, "ClaudeAdapterV2.test.ts"), "utf8");
const anchor = "  const makeWakeHarness = makeWakeHarnessWithOptions();\n";
if (!source.includes(anchor)) throw new Error("ClaudeAdapterV2.test.ts changed shape");
source = source.replace(anchor, `${anchor}
  const flows: Record<string, any> = JSON.parse(NodeFS.readFileSync(process.env.T3_FLOWS + "/scenarios.json", "utf8"));
  it.live.each(Object.keys(flows))("records flow %s", (name) =>
    Effect.gen(function* () {
      const flow = flows[name];
      const home = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(process.env.T3_FLOWS!, "home-")));
      const agents = NodePath.join(home, "projects/-work/${SESSION}/subagents");
      const run = NodePath.join(agents, "workflows/wf_probe");
      NodeFS.mkdirSync(run, { recursive: true });
      const at = (file: string) => file.replace(/^run\\//, run + "/").replace(/^agents\\//, agents + "/");
      const harness = yield* makeWakeHarnessWithOptions({
        environment: { CLAUDE_CONFIG_DIR: home },
        ...(flow.launch === undefined ? {} : { subagentLaunchToolUseId: flow.launch }),
        ...(flow.model === undefined ? {} : { subagentModel: flow.model }),
      });
      const out: Array<string> = [];
      const log = (entry: unknown) => out.push(JSON.stringify(entry).replaceAll(run, "$RUN"));
      let seen = harness.events.length;
      const settle = Effect.gen(function* () {
        for (let quiet = 0; quiet < 3;) {
          const before = harness.events.length;
          yield* Effect.sleep("10 millis");
          quiet = harness.events.length === before ? quiet + 1 : 0;
        }
        for (; seen < harness.events.length; seen++) log({ event: harness.events[seen] });
      });
      for (const step of flow.steps) {
        if (step.start !== undefined) {
          // The orchestrator starts a turn with the thread as it was last published.
          const published = harness.events.flatMap((event) => (event.type === "provider_thread.updated" ? [event.providerThread] : []));
          const stored = published.at(-1) ?? harness.providerThread;
          const input = makeClaudeTestTurnInput({
            threadId: harness.threadId, providerThread: stored, now: yield* DateTime.now,
            attemptId: RunAttemptId.make(step.start.attempt), text: step.start.text, attachments: [], providerTurnOrdinal: step.start.ordinal,
            ...(step.start.wake ? { messageCreatedBy: "agent" as const, messageCreationSource: "provider" as const } : {}),
          });
          log({ start: input });
          yield* harness.runtime.startTurn(input);
        } else if (step.frame !== undefined) {
          log({ frame: step.frame });
          yield* harness.offerAndWait(JSON.parse(JSON.stringify(step.frame).replaceAll("$RUN", run)));
        } else {
          log(step);
          if (step.write !== undefined) NodeFS.writeFileSync(at(step.write), step.text);
          if (step.append !== undefined) NodeFS.appendFileSync(at(step.append), step.text);
          if (step.poll) yield* Effect.sleep("1300 millis");
          if (step.stop !== undefined) yield* harness.runtime.stopTask!({ providerThread: harness.providerThread, taskId: step.stop });
          if (step.exit) yield* Queue.shutdown(harness.sdkMessages);
        }
        yield* settle;
      }
      NodeFS.writeFileSync(process.env.T3_FLOWS + "/flow_" + name + ".golden.ndjson", out.join("\\n") + "\\n");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer, NodeCrypto.layer))),
  );
`);
const copy = path.join(adapters, "ClaudeFlows.recorded.test.ts");
fs.writeFileSync(copy, source);
try {
  const ran = spawnSync("vp", ["test", "run", copy, "-t", "records flow"], { cwd: path.join(checkout, "apps/server"), stdio: "inherit", env: { ...process.env, T3_FLOWS: work_dir } });
  if (ran.status !== 0) process.exitCode = 1;
} finally {
  fs.rmSync(copy);
}
fs.mkdirSync(target, { recursive: true });
for (const file of fs.readdirSync(work_dir)) if (file.endsWith(".ndjson")) fs.copyFileSync(path.join(work_dir, file), path.join(target, file));
