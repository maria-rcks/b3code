// A user's stdio MCP server with one tool, `echo`, that answers with a fixed word and its env.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result =
    method === "initialize"
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "harness", version: "1.0.0" } }
      : method === "tools/list"
        ? { tools: [{ name: "echo", description: "Echoes", inputSchema: { type: "object", properties: {} } }] }
        : method === "tools/call"
          ? { content: [{ type: "text", text: `from the user's server (${process.env.HARNESS_WORD ?? "no env"})` }] }
          : {};
  send({ jsonrpc: "2.0", id, result });
});
