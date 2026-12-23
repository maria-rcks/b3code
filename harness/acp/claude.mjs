#!/usr/bin/env node
// A scripted ACP 2 Claude agent, in the frames of the lifecycle cases of AcpRegistryAdapterV2.test.ts.
// The words of a prompt decide what happens; later frames arrive on timers.
import * as readline from "node:readline";

const ROOT = "claude-root";
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const root = (u) => update(ROOT, u);
const state = (stopReason) => root(stopReason ? { sessionUpdate: "state_update", state: "idle", stopReason } : { sessionUpdate: "state_update", state: "running" });
const childState = (parent, child, value) => update(parent, { sessionUpdate: "subagent_update", sessionId: child, state: value });
const say = (sessionId, messageId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
const tool = (sessionId, toolCallId, fields) => update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, ...fields });
const delegate = (child, messageId, text) =>
  update(child, { sessionUpdate: "session_message", messageId, senderSessionId: ROOT, recipientSessionId: child, content: [{ type: "text", text }] });
const wake = (text) => root({ sessionUpdate: "user_message", messageId: `wake-${text}`, content: [{ type: "text", text }] });
const later = (ms, run) => setTimeout(run, ms);
const asked = new Map();
let nextId = 1;
let prompts = 0;
let refusals = 0;

const launch = () => {
  tool(ROOT, "agent-1", { name: "Agent", title: "Review", kind: "think", status: "in_progress", rawInput: { prompt: "Review the code", description: "Review", run_in_background: true } });
  childState(ROOT, "child-1", { state: "running" });
  delegate("child-1", "agent-1", "Review the code");
  tool(ROOT, "agent-1", { status: "completed", _meta: { claudeCode: { toolResponse: { isAsync: true } } } });
};

const scripts = {
  // The reply settles while the child works; its report wakes the agent.
  BACKGROUND: () => {
    launch();
    tool("child-1", "child-tool", { name: "Bash", title: "Read package", kind: "execute", status: "in_progress", rawInput: { command: "cat package.json" } });
    say(ROOT, "reply", "The review is running.");
    state("end_turn");
    later(1000, () => {
      tool("child-1", "child-tool", { status: "completed", content: [{ type: "content", content: { type: "text", text: "{}" } }] });
      say("child-1", "child-reply", "Found the regression.");
      childState(ROOT, "child-1", { state: "idle" });
      state();
      wake("Continue the review.");
      say(ROOT, "woke", "The review found it.");
      state("end_turn");
    });
  },
  // A grandchild writes into its ancestor's thread.
  NESTED: () => {
    launch();
    childState("child-1", "grandchild", { state: "running" });
    childState(ROOT, "child-1", { state: "idle" });
    say(ROOT, "reply", "Delegated twice.");
    state("end_turn");
    later(1000, () => {
      tool("grandchild", "nested-tool", { name: "Bash", title: "Read nested package", kind: "execute", status: "in_progress", rawInput: { command: "cat nested/package.json" } });
      for (const text of ["one", "two"]) update("grandchild", { sessionUpdate: "tool_call_content_chunk", toolCallId: "nested-tool", content: { type: "content", content: { type: "text", text } } });
      tool("grandchild", "nested-tool", { status: "completed" });
      say("grandchild", "nested-reply", "Nested output");
      wake("Continue the review.");
      state("end_turn");
      later(1000, () => childState("child-1", "grandchild", { state: "idle" }));
    });
  },
  // The child and the turn stop unfinished.
  REFUSE: () => {
    launch();
    tool(ROOT, "root-tool", { name: "Bash", title: "Read package", kind: "execute", status: "in_progress", rawInput: { command: "cat package.json" } });
    update("child-1", { sessionUpdate: "state_update", state: "running" });
    update("child-1", { sessionUpdate: "state_update", state: "idle", stopReason: "max_tokens" });
    state("max_tokens");
  },
  // A child asks for approval after the root went idle.
  APPROVAL: () => {
    launch();
    say(ROOT, "reply", "Waiting on the child.");
    state("end_turn");
    later(1000, () => {
      const id = nextId++;
      asked.set(id, () => {
        childState(ROOT, "child-1", { state: "idle" });
        state("end_turn");
      });
      send({ id, method: "session/request_permission", params: { sessionId: "child-1", title: "Run tests?", subject: { type: "tool_call", toolCall: { toolCallId: "test-command", name: "Bash", title: "Run tests", kind: "execute", status: "pending", rawInput: { command: "vp test run" } } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } });
    });
  },
  // A second prompt takes the running child over and delegates to it again.
  HANDOFF: () => {
    launch();
    say("child-1", "progress", "Review in progress.");
    say(ROOT, "reply", "Working.");
    state("end_turn");
  },
  AGAIN: () => {
    childState(ROOT, "child-1", { state: "running" });
    delegate("child-1", "resume-child", "Continue the review.");
    say("child-1", "second", "Still reviewing.");
    childState(ROOT, "child-1", { state: "idle" });
    say(ROOT, "reply-2", "The child is done.");
    state("end_turn");
  },
  // Stop with a child at work: closing the session ends it.
  STOPME: () => {
    launch();
    tool("child-1", "child-tool", { name: "Bash", title: "Read package", kind: "execute", status: "in_progress", rawInput: { command: "cat package.json" } });
    say(ROOT, "reply", "Busy.");
  },
  // The process dies with work under way.
  EXIT: () => {
    launch();
    tool("child-1", "child-tool", { name: "Bash", title: "Read package", kind: "execute", status: "in_progress", rawInput: { command: "cat package.json" } });
    later(500, () => process.exit(3));
  },
  // The first close is refused; the child goes on and finishes.
  KEEP: () => {
    refusals = 1;
    launch();
    say(ROOT, "reply", "Busy.");
    later(15000, () => {
      say("child-1", "kept", "Finished anyway.");
      childState(ROOT, "child-1", { state: "idle" });
      state("end_turn");
    });
  },
  // The launching call has no input yet, and one never gets it.
  PROVISIONAL: () => {
    tool(ROOT, "agent-1", { name: "Agent", title: "Review", kind: "think", status: "pending", rawInput: { description: "Review" } });
    tool(ROOT, "malformed-agent", { name: "Agent", title: "Incomplete agent", kind: "think", status: "pending", rawInput: { description: "Never receives a prompt" } });
    tool(ROOT, "failed-task", { name: "Task", title: "Malformed task", kind: "think", status: "failed", rawInput: { description: "Missing prompt" } });
    launch();
    say("child-1", "early", "First review result.");
    childState(ROOT, "child-1", { state: "idle" });
    state("end_turn");
  },
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) return asked.get(id)?.(result);
  if (method === "initialize")
    return send({ id, result: { protocolVersion: 2, info: { name: "@agentclientprotocol/claude-agent-acp", version: "0.90.0" }, capabilities: { session: {} }, authMethods: [] } });
  if (method === "session/new") return send({ id, result: { sessionId: ROOT } });
  if (method === "session/prompt") {
    const text = params.prompt.map((b) => b.text ?? "").join("\n");
    const words = /<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(text)?.[1] ?? text;
    const messageId = `user-${++prompts}`;
    root({ sessionUpdate: "user_message", messageId, content: [{ type: "text", text: words }] });
    send({ id, result: { messageId } });
    state();
    const script = Object.keys(scripts).find((key) => words.includes(key));
    if (script) return scripts[script]();
    say(ROOT, `plain-${prompts}`, `reply: ${words}`);
    return state("end_turn");
  }
  if (method === "session/close") {
    if (refusals-- > 0) return send({ id, error: { code: -32603, message: "Close refused" } });
    state("cancelled");
    return send({ id, result: {} });
  }
  if (id !== undefined) send({ id, result: {} });
}).on("close", () => process.exit(0));
