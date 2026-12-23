// Drives live/main.blood through whole Codex sessions. This process is the orchestrator on its
// standard input and output, and the model: a Responses API on loopback that says what each prompt asks for.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import * as readline from "node:readline";

const [live, codex, dir] = process.argv.slice(2);
const home = path.join(dir, "codex-home"), cwd = path.join(dir, "work");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(cwd, { recursive: true });

// ---- the model ----
const seen = [];
let calls = 0;
const text = (body) => JSON.stringify(body.input ?? []);
const lastUser = (body) => {
  const all = (body.input ?? []).filter((i) => i.type === "message" && i.role === "user");
  return all.at(-1)?.content?.map((c) => c.text ?? "").join("") ?? "";
};
const server = http.createServer((request, response) => {
  let raw = "";
  request.on("data", (d) => (raw += d));
  request.on("end", async () => {
    if (!request.url.includes("/responses")) return response.writeHead(404).end("{}");
    const body = JSON.parse(raw);
    seen.push({ url: request.url, body });
    if (process.env.DUMP) fs.appendFileSync(path.join(dir, "api.log"), `${request.url} ${raw}\n`);
    const id = `resp_${++calls}`;
    const compact = request.url.endsWith("/compact");
    const user = lastUser(body);
    if (user.includes("LIMIT")) {
      response.writeHead(429, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: { type: "usage_limit_reached", message: "limit", plan_type: "plus", resets_at: 1893456000 } }));
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, fields) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    send("response.created", { response: { id } });
    const answered = (body.input ?? []).at(-1)?.type?.endsWith("_output");
    const run = /RUN\[(.+?)\]/.exec(user);
    const output = [];
    if (run && !answered) {
      const shell = (body.tools ?? []).map((t) => t.name).find((n) => ["exec_command", "shell_command", "shell"].includes(n));
      const args = shell === "exec_command" ? { cmd: run[1] } : shell === "shell" ? { command: ["bash", "-lc", run[1]] } : { command: run[1] };
      output.push({ type: "function_call", id: `fc_${calls}`, call_id: `call_${calls}`, name: shell ?? "shell_command", arguments: JSON.stringify(args) });
      send("response.output_item.done", { output_index: 0, item: output[0] });
    } else {
      const said = compact || /summar/i.test(JSON.stringify(body.input?.at(-1) ?? "")) ? "SUMMARY of the talk" : `ECHO ${user.slice(0, 60)}`;
      const item = { type: "message", id: `msg_${calls}`, role: "assistant", status: "in_progress", content: [] };
      send("response.output_item.added", { output_index: 0, item });
      for (const part of said.match(/.{1,6}/gs) ?? []) {
        send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: part });
        if (user.includes("SLOWLY")) await new Promise((r) => setTimeout(r, 80));
      }
      output.push({ ...item, status: "completed", content: [{ type: "output_text", text: said, annotations: [] }] });
      send("response.output_item.done", { output_index: 0, item: output[0] });
    }
    send("response.completed", { response: { id, output, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 120 } } });
    response.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
fs.writeFileSync(
  path.join(home, "config.toml"),
  `model = "gpt-5.4"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "Fake"\nbase_url = "http://127.0.0.1:${server.address().port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`,
);

// ---- the orchestrator ----
const selection = { instanceId: "codex", model: "gpt-5.4" };
const policy = (runtimeMode) => ({ runtimeMode, interactionMode: "default", cwd });
const app = (id) => ({
  createdBy: "user", creationSource: "web", id, projectId: "project-live", title: "Live check", providerInstanceId: "codex", modelSelection: selection,
  runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null,
  createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T00:00:00.000Z", archivedAt: null, deletedAt: null,
});
function open(threadId) {
  const { PATH, HOME } = process.env;
  const child = spawn(live, [cwd, path.join(dir, "base"), codex, JSON.stringify({ threadId, modelSelection: selection, runtimePolicy: policy("full-access") })], {
    env: { PATH, HOME, CODEX_HOME: home }, stdio: ["pipe", "pipe", "inherit"],
  });
  child.stdin.on("error", () => {}); // The bridge ended; `ended` says why.
  const lines = [], waiting = new Set();
  let next = 0;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const entry = JSON.parse(line);
    if (process.env.VERBOSE) console.error(line.slice(0, 400));
    if (entry.kind === "bad") throw new Error(`the bridge refused an operation: ${entry.why}`);
    lines.push(entry);
    for (const w of waiting) w();
  });
  const until = (what, test, from = 0, ms = 40_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(look); reject(new Error(`timed out waiting for ${what}`)); }, ms);
      const look = () => {
        const over = lines.find((l) => l.kind === "ended");
        const hit = lines.slice(from).map(test).find((v) => v);
        if (!hit && over) { clearTimeout(timer); waiting.delete(look); return reject(new Error(`the session ended while waiting for ${what}: ${over.failed}`)); }
        if (!hit) return;
        clearTimeout(timer);
        waiting.delete(look);
        resolve(hit);
      };
      waiting.add(look);
      look();
    });
  const ask = (op, input = {}) => {
    const id = ++next;
    child.stdin.write(`${JSON.stringify({ id, op, input })}\n`);
    return until(`${op}'s reply`, (l) => l.kind === "reply" && l.reply.id === id && l.reply);
  };
  let runs = 0;
  const turn = (thread, words, mode = "full-access") => {
    const n = ++runs, from = lines.length;
    const input = {
      appThread: app(threadId), threadId, runId: `run-${n}`, runOrdinal: n, providerTurnOrdinal: n, attemptId: `attempt-${n}`, rootNodeId: `node-${n}`,
      providerThread: thread, message: { messageId: `message-${n}`, text: words, attachments: [], createdBy: "user", creationSource: "web" }, modelSelection: selection, runtimePolicy: policy(mode),
    };
    const events = () => lines.slice(from).filter((l) => l.kind === "event").map((l) => l.event);
    return {
      input, from, events,
      items: (type) => events().filter((e) => e.type === "turn_item.updated" && e.turnItem.type === type).map((e) => e.turnItem),
      provider: () => until("the turn", (l) => l.event?.type === "provider_turn.updated" && l.event.providerTurn, from),
      done: () => until("the end of the turn", (l) => l.event?.type === "turn.terminal" && l.event, from),
      event: (what, test) => until(what, (l) => l.kind === "event" && test(l.event), from),
    };
  };
  const close = async () => { await ask("close"); await until("the end", (l) => l.kind === "ended"); await new Promise((r) => (child.exitCode === null ? child.on("exit", r) : r())); };
  return { ask, turn, until, close, lines, child };
}
const ok = (reply) => { assert.equal(reply.failed, undefined, `${reply.failed}: ${reply.message} (${reply.cause})`); return reply; };
const passed = [];
const step = async (name, work) => { const at = Date.now(); await work(); passed.push(name); console.log(`ok ${name} (${Date.now() - at} ms)`); };

let s = open("thread-live"), thread, first, second;
try {
  await step("a turn streams its reply", async () => {
    thread = ok(await s.ask("ensureThread", { threadId: "thread-live", modelSelection: selection, runtimePolicy: policy("full-access") })).thread;
    const t = s.turn(thread, "hello SLOWLY and with a longer sentence to stream");
    ok(await s.ask("startTurn", t.input));
    assert.equal((await t.done()).status, "completed");
    const said = t.items("assistant_message");
    assert.ok(said.some((i) => i.streaming), "nothing was streamed");
    assert.match(said.at(-1).text, /^ECHO hello SLOWLY/);
    const ends = t.events().filter((e) => e.type === "provider_turn.updated").map((e) => e.providerTurn);
    first = ends.at(-1);
    assert.equal(first.turnTokenUsage.inputTokens, 100);
    assert.equal(ends.find((e) => e.tokenUsage).tokenUsage.usedTokens, 120);
  });
  await step("a command runs in full access, with its output", async () => {
    const t = s.turn(thread, "RUN[echo from-codex > made.txt; echo printed-it]");
    ok(await s.ask("startTurn", t.input));
    assert.equal((await t.done()).status, "completed");
    const command = t.items("command_execution").at(-1);
    assert.equal(command.status, "completed");
    assert.match(command.output, /printed-it/);
    assert.equal(fs.readFileSync(path.join(cwd, "made.txt"), "utf8"), "from-codex\n");
    second = t.events().filter((e) => e.type === "provider_turn.updated").at(-1).providerTurn;
  });
  await step("an approval waits for the person, and a refusal is shown as declined", async () => {
    for (const decision of ["accept", "decline"]) {
      // Writes nothing: an approved command still runs in the read-only sandbox.
      const t = s.turn(thread, `RUN[python3 -c "print(6*7, '${decision}')"]`, "approval-required");
      ok(await s.ask("startTurn", t.input));
      const request = await t.event("the approval", (e) => e.type === "runtime_request.updated" && e.runtimeRequest);
      assert.equal(request.kind, "command");
      assert.match(t.items("approval_request").at(-1).prompt, /python3/);
      ok(await s.ask("respondToRuntimeRequest", { requestId: request.id, decision }));
      await t.done();
      const command = t.items("command_execution").at(-1);
      assert.equal(command.status, decision === "accept" ? "completed" : "cancelled");
      assert.equal(command.output, decision === "accept" ? "42 accept\n" : undefined);
    }
    assert.match((await s.ask("respondToRuntimeRequest", { requestId: "gone", decision: "accept" })).failed, /RuntimeRequestResponse/);
  });
  await step("a steer reaches the running turn", async () => {
    const t = s.turn(thread, "RUN[sleep 2]");
    ok(await s.ask("startTurn", t.input));
    const running = await t.provider();
    await t.event("the command", (e) => e.turnItem?.type === "command_execution");
    ok(await s.ask("steerTurn", { ...t.input, providerTurnId: running.id, message: { ...t.input.message, messageId: "steer-1", text: "STEERED instead" } }));
    await t.done();
    const steers = t.events().filter((e) => e.type === "steer.updated").map((e) => e.status);
    assert.deepEqual(steers, ["pending", "completed"]);
    assert.match(t.items("assistant_message").at(-1).text, /STEERED/);
  });
  await step("Stop ends a running command", async () => {
    const t = s.turn(thread, "RUN[sleep 300]");
    ok(await s.ask("startTurn", t.input));
    const running = await t.provider();
    await t.event("the command", (e) => e.turnItem?.type === "command_execution");
    ok(await s.ask("interruptTurn", { providerThread: thread, providerTurnId: running.id }));
    assert.equal((await t.done()).status, "interrupted");
    assert.equal(t.items("command_execution").at(-1).status, "interrupted");
    assert.equal(ok(await s.ask("hasBackgroundWork")).flag, false);
  });
  await step("/compact is one turn with a compaction row", async () => {
    const t = s.turn(thread, "/compact");
    ok(await s.ask("compactThread", t.input));
    assert.equal((await t.done()).status, "completed");
    assert.deepEqual(t.items("compaction").map((i) => i.status), ["running", "completed"]);
  });
  await step("a goal keeps Codex going until Stop pauses it, and is cleared", async () => {
    let g = s.turn(thread, "/goal say hello SLOWLY for ever");
    ok(await s.ask("startTurn", g.input));
    // Codex starts the second turn by itself; the run stays one run.
    const next = await g.event("a turn Codex started by itself", (e) => e.type === "provider_turn.updated" && e.providerTurn.status === "running" && e.providerTurn.ordinal > g.input.providerTurnOrdinal && e.providerTurn);
    assert.equal(g.events().filter((e) => e.type === "turn.terminal").length, 0);
    ok(await s.ask("interruptTurn", { providerThread: thread, providerTurnId: next.id }));
    assert.equal((await g.done()).status, "interrupted");
    g = s.turn(thread, "/goal");
    ok(await s.ask("startTurn", g.input));
    await g.done();
    assert.match(g.items("assistant_message").at(-1).text, /say hello SLOWLY for ever/);
    assert.match(g.items("assistant_message").at(-1).text, /paused/i);
    g = s.turn(thread, "/goal clear");
    ok(await s.ask("startTurn", g.input));
    await g.done();

    let t = s.turn(thread, "/goal");
    ok(await s.ask("startTurn", t.input));
    await t.done();
    assert.equal(t.items("assistant_message").at(-1).text, "No goal is set.");
    t = s.turn(thread, `/goal ${"x".repeat(4001)}`);
    const refused = await s.ask("startTurn", t.input);
    assert.match(refused.message, /4001 characters; Codex supports at most 4000/);
  });
  await step("a usage limit is told apart, with its reset", async () => {
    const t = s.turn(thread, "LIMIT please");
    ok(await s.ask("startTurn", t.input));
    const end = await t.done();
    assert.equal(end.status, "failed");
    assert.equal(end.failure.class, "usage_limit");
  });
  await step("a fork keeps the past and leaves its source alone", async () => {
    const fork = ok(await s.ask("forkThread", { providerThread: thread, threadId: "thread-fork" })).thread;
    assert.notEqual(fork.nativeThreadRef.nativeId, thread.nativeThreadRef.nativeId);
    assert.equal(fork.forkedFrom.providerThreadId, thread.id);
  });
  await step("a new process resumes the thread and knows its history", async () => {
    await s.close();
    s = open("thread-live");
    ok(await s.ask("resumeThread", { providerThread: thread, threadId: "thread-live", modelSelection: selection, runtimePolicy: policy("full-access") }));
    const t = s.turn(thread, "after the restart");
    ok(await s.ask("startTurn", t.input));
    assert.equal((await t.done()).status, "completed");
    assert.match(text(seen.at(-1).body), /SUMMARY of the talk|hello SLOWLY/);
  });
  await step("rollback removes later turns from Codex's own history", async () => {
    const turns = [first, { ...second, ordinal: 2 }];
    const reply = await s.ask("rollbackThread", { providerThread: thread, providerTurn: first, providerThreadTurns: turns });
    if (reply.failed) { assert.match(`${reply.cause}`, /legacy history/); console.log(`   this Codex keeps legacy history: ${reply.cause}`); return; }
    const t = s.turn(reply.thread, "after the rollback");
    ok(await s.ask("startTurn", t.input));
    await t.done();
    assert.doesNotMatch(text(seen.at(-1).body), /from-codex/);
  });
  await step("an app-server that dies ends the session with a reason", async () => {
    const pid = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).find((p) => {
      try { return fs.readFileSync(`/proc/${p}/environ`, "utf8").includes(`CODEX_HOME=${home}\0`) && /app-server/.test(fs.readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ")) && !fs.readFileSync(`/proc/${p}/cmdline`, "utf8").startsWith("/bin/sh"); } catch { return false; }
    });
    assert.ok(pid, "no app-server found");
    process.kill(Number(pid), "SIGKILL");
    const end = await s.until("the end", (l) => l.kind === "ended" && l);
    assert.match(end.failed, /stream|exit/i);
    console.log(`   ${end.failed}`);
  });
  console.log(`all ${passed.length} steps passed`);
} catch (error) {
  console.error(`FAILED after "${passed.at(-1) ?? "nothing"}": ${error.stack}`);
  process.exitCode = 1;
}
s.child.kill("SIGKILL");
server.close();
server.closeAllConnections();
