#!/usr/bin/env node
// Stands in for cloudflared: notes how it was started, answers /ready and /config on its metrics port,
// and says what the real client says once its connections are up. Contacts nobody.
import * as fs from "node:fs";
import * as http from "node:http";

if (process.argv.includes("version")) {
  console.log("cloudflared version 2026.10.4 (built 2026-10-01-00:00 UTC)");
  process.exit(0);
}
fs.appendFileSync(process.env.FAKE_TUNNEL_LOG, `${JSON.stringify({ args: process.argv.slice(2), token: process.env.TUNNEL_TOKEN, pid: process.pid })}\n`);
const server = http.createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/ready") return response.end(JSON.stringify({ status: 200, readyConnections: 4, connectorId: "c" }));
  response.end(JSON.stringify({ version: 1, config: { ingress: [{ hostname: "env.t3.invalid", service: process.env.FAKE_TUNNEL_ORIGIN }, { service: "http_status:404" }] } }));
});
server.listen(0, "127.0.0.1", () => {
  const line = (text) => console.error(`2026-12-23T00:00:00Z INF ${text}`);
  line(`Starting metrics server on 127.0.0.1:${server.address().port}/metrics`);
  for (let i = 0; i < 4; i++) line(`Registered tunnel connection connIndex=${i} connection=x event=0 ip=192.0.2.1 location=x protocol=quic`);
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
