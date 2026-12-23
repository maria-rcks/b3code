// A turn refused at a usage limit whose error does not say when it ends, through a hub that knows: the failure
// both servers store. The hub is the Messages API and its management routes on one origin, as CLIProxyAPI is.
//   T3_BLOOD=<binary> node runs/limit-reset.ts
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import * as path from "node:path";

import { createProject, launchThread, session, watchThread } from "../lib/client.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const RESET = "2099-01-02T03:04:05.000Z";
const hub = http.createServer((request, response) => {
  request.resume().on("end", () => {
    const send = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" }).end(JSON.stringify(value));
    const url = request.url ?? "";
    if (url.startsWith("/v1/messages")) return send({ type: "error", error: { type: "rate_limit_error", message: "All credentials for this model are cooling down" } }, 429);
    if (url.includes("/auth-files/models")) return send({ models: [{ id: "claude-haiku-4-5" }] });
    if (url.endsWith("/auth-files")) return send({ files: [{ id: "claude.json", auth_index: "c", provider: "claude", email: "one@example.com" }] });
    if (url.includes("api-call")) return send({ status_code: 200, body: JSON.stringify({ five_hour: { utilization: 100, resets_at: RESET }, seven_day: { utilization: 20, resets_at: "2099-01-05T00:00:00Z" } }) });
    send({}, 404);
  });
});
await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
const port = (hub.address() as AddressInfo).port;
const failure = async (name: string) => {
  const usageLimitSources = { hub: { kind: "cliproxy", url: `http://127.0.0.1:${port}/management.html`, managementKey: "k", enabled: true } };
  const server = await start(target(name), port, { settings: { usageLimitSources, textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" } } });
  try {
    const { rpc } = await session(server);
    // The account's endpoint is known from the provider's first check.
    await rpc.call("server.refreshProviders", {});
    const thread = await launchThread(rpc, await createProject(rpc, server.project), "hello");
    await (await watchThread(rpc, thread.threadId)).runDone(thread.messageId).catch(() => {});
    const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    const found = db.prepare("SELECT json_extract(payload_json, '$.failure') f FROM orchestration_v2_projection_turn_items WHERE type = 'error'").all().map((r: any) => r.f);
    db.close();
    (rpc as any).socket.close();
    return found.join("\n");
  } finally {
    await server.stop();
    removeRoot(server);
  }
};
const [ts, blood] = [await failure("ts-src"), await failure("blood")];
console.log(ts);
console.log(ts !== blood ? `DIFFER\n${blood}` : ts.includes(RESET) ? "same, with the hub's reset time" : "same, but without a reset time");
process.exit(0);
