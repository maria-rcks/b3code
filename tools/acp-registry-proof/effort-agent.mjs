// An ACP agent that reports reasoning levels for its current model only (driver.test.ts).
import { createInterface } from "node:readline";
const levels = JSON.parse(process.argv[2]);
const modelIds = Object.keys(levels);
let current = modelIds[0];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const select = (id, name, category, currentValue, values) => ({ id, name, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value })) });
const configOptions = () => [
  select("model", "Model", "model", current, modelIds),
  ...(levels[current] === null ? [] : [select("effort", "Effort", "thought_level", levels[current][0], levels[current])]),
];
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  else if (method === "session/new") {
    send({ id, result: { sessionId: "s", configOptions: configOptions() } });
    send({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
  } else if (method === "session/set_config_option") {
    current = params.value;
    send({ id, result: { configOptions: configOptions() } });
  } else send({ id, result: {} });
});
