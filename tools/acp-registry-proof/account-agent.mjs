// An ACP agent with an account: signed in while its file exists. Offers a link, a terminal and a
// variable to sign in with.
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
const file = path.join(process.env.HOME, ".proof-account");
const lines = createInterface({ input: process.stdin });
if (process.argv.includes("--login")) {
  process.stdout.write("\x1b[1mType the code\x1b[0m: ");
  lines.on("line", (line) => {
    if (line.trim() === "right") {
      fs.writeFileSync(file, "terminal");
      console.log("welcome");
      process.exit(0);
    }
    console.log("\x1b[31mWrong code\x1b[0m");
    process.exit(4);
  });
} else {
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  let waiting;
  lines.on("line", (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === undefined) {
      if (id === "link" && result?.action === "accept") {
        fs.writeFileSync(file, "link");
        send({ id: waiting, result: {} });
      } else send({ id: waiting, error: { code: -32603, message: "The page was not opened" } });
      return;
    }
    if (id === undefined) return;
    if (method === "initialize")
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "account", version: "1.0.0" },
          agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, delete: {} }, auth: { logout: {} } },
          authMethods: [
            { id: "link", name: "With a page", description: "Opens a page" },
            { id: "terminal", name: "In a terminal", type: "terminal", args: ["--login"], env: { PROOF: "1" } },
            { id: "key", name: "With a key", type: "env_var", vars: [{ name: "PROOF_KEY" }] },
          ],
        },
      });
    else if (method === "authenticate") {
      waiting = id;
      if (params.methodId !== "link") send({ id, error: { code: -32602, message: `Not with ${params.methodId}` } });
      else send({ id: "link", method: "elicitation/create", params: { mode: "url", requestId: id, elicitationId: "e1", url: "https://sign.in/page", message: "Open it" } });
      // The TypeScript server sends version 2's name to version 1 agents too.
    } else if (method === "logout" || method === "auth/logout") {
      fs.rmSync(file, { force: true });
      send({ id, result: {} });
    } else if (!fs.existsSync(file)) send({ id, error: { code: -32000, message: "Authentication required" } });
    else if (method === "session/new") {
      send({ id, result: { sessionId: "s", models: { currentModelId: "m", availableModels: [{ modelId: "m", name: "M" }] } } });
      send({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
    } else if (method === "session/list") {
      // More than one answer carries.
      const from = params.cursor === "two" ? 300 : 0;
      send({ id, result: { sessions: Array.from({ length: from === 0 ? 300 : 2 }, (_, i) => ({ sessionId: `s${from + i}`, cwd: params.cwd, title: `Session ${from + i}` })), ...(from === 0 ? { nextCursor: "two" } : {}) } });
    } else if (method === "session/load") {
      const say = (sessionUpdate, text, messageId) => send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate, content: { type: "text", text }, ...(messageId ? { messageId } : {}) } } });
      say("user_message_chunk", "What is ");
      say("user_message_chunk", "this?");
      say("agent_thought_chunk", "Let me think");
      say("agent_message_chunk", "First ", "m1");
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t", title: "Read", status: "completed" } } });
      say("agent_message_chunk", "part", "m1");
      say("agent_message_chunk", "Second", "m2");
      say("user_message_chunk", " ");
      say("user_message_chunk", "Thanks");
      send({ id, result: {} });
    } else send({ id, result: {} });
  });
}
