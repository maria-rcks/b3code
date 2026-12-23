// Odd HTTP requests to every route of one server, with and without a session: none may end the process, and none may
// leave the server without an answer to the next one.
//   node wire/requests.ts [--server blood] [--rounds 40]
import * as net from "node:net";
import { parseArgs } from "node:util";

import { session } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { PROTOCOL } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({ options: { server: { type: "string", default: "blood" }, rounds: { type: "string", default: "40" } } });
const ROUTES = [
  "GET /", "GET /ws", "GET /assets/x.js", "GET /.well-known/t3/environment", "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-authorization-server",
  "GET /api/auth/session", "POST /api/auth/browser-session", "POST /api/auth/pairing-token", "POST /api/auth/pairing-links/revoke", "POST /api/auth/clients/revoke",
  "POST /api/auth/connect-devices/approve", "POST /api/auth/connect-devices/revoke", "POST /api/auth/websocket-ticket", "POST /oauth/token", "GET /oauth/mcp/authorize",
  "POST /oauth/mcp/token", "POST /oauth/mcp/register", "POST /mcp", "GET /mcp", "POST /mcp/up/x", "GET /api/assets/x/y", "POST /api/attachments", "PUT /api/attachments/x",
  "GET /api/orchestration/threads/x/transcript", "GET /api/pull-requests/diff", "POST /api/speech/transcribe", "GET /api/guest/x", "POST /api/guest/x", "GET /api/device/x",
  "POST /api/hooks/x", "GET /api/connect/health", "POST /api/connect/link-proof", "GET /api/preview/x", "HEAD /", "OPTIONS /api/auth/session", "DELETE /mcp",
];
const ODD = ["é", "日本", "😀", "\u0000", "%", "%zz", "%ff", "%ed%a0%80", "%00", "..", "/", "\\", "\"", "'", ";", ",", "=", " ", "0", "-1", "9".repeat(40), "x".repeat(3000), "\ud800", "{}", "[", "null", ""];
let seed = 11;
const pick = <T>(list: readonly T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length]!;
const odd = () => Array.from({ length: 1 + (seed % 3) }, () => pick(ODD)).join("");
// Twelve and seven bytes that are fewer characters: lengths the server compares with.
const FIXED = ["é".repeat(6), "日".repeat(4), "Beareré", "Bear日", "Dpo日", "日本日本日本日本日本日本日"];

const api = await startFakeApi();
let server = await start(target(args.server), api.port);
let { token, rpc } = await session(server);
const alive = () => {
  try {
    process.kill(server.pid, 0);
    return true;
  } catch {
    return false;
  }
};
const send = (bytes: Buffer) =>
  new Promise<string>((resolve) => {
    const socket = net.connect(server.port, "127.0.0.1", () => socket.write(bytes));
    let got = "";
    const end = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(got.split("\r\n")[0]!);
    };
    const timer = setTimeout(end, 1500);
    socket.on("data", (d) => {
      got += d.toString("latin1");
      end();
    });
    socket.on("error", end);
    socket.on("close", end);
  });
const make = (route: string) => {
  const [method, path] = route.split(" ") as [string, string];
  const at = pick([0, 1, 2, 3]);
  const url = (at === 1 ? path.replace(/x(?=\/|$)/, encodeURIComponent(odd().toWellFormed())) : at === 2 ? `${path}/${odd()}` : path).replaceAll(/[ \u0000]/g, "%20");
  const query = pick([0, 1, 2]) ? `?${["orchestrationProtocol=2", `wsTicket=${odd()}`, `id=${odd()}`, `state=${odd()}`, `cwd=${odd()}`, odd()].join("&").replaceAll(/[ \u0000]/g, "%20")}` : "";
  const text = (s: string) => s.replaceAll(/[\u0000\r\n]/g, "");
  const auth = pick([`Bearer ${token}`, `Bearer ${odd()}`, `DPoP ${odd()}`, ...FIXED, odd(), undefined]);
  const names = ["Cookie", "Range", "If-Range", "If-None-Match", "If-Modified-Since", "Accept-Encoding", "Origin", "Host", "DPoP", "User-Agent", "X-Forwarded-For", "Content-Type", "Sec-WebSocket-Extensions", "Sec-WebSocket-Key", "traceparent", "Mcp-Session-Id", "Last-Event-Id", "X-T3-Orchestration-Protocol"];
  const extra = Array.from({ length: 3 }, () => `${pick(names)}: ${text(pick([odd(), pick(FIXED), `bytes=${odd()}-${odd()}`, `t3_session=${odd()}`, "bytes=5-2", "bytes=-", "gzip;q=é"]))}`);
  const json = JSON.stringify({ code: pick(FIXED), credential: pick(FIXED), token: odd(), id: odd(), deviceId: odd(), sessionId: odd(), method: odd(), jsonrpc: "2.0", params: { [odd()]: odd() } });
  const form = `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:token-exchange")}&subject_token_type=${encodeURIComponent("urn:t3:params:oauth:token-type:environment-bootstrap")}&requested_token_type=${encodeURIComponent("urn:ietf:params:oauth:token-type:access_token")}&subject_token=${encodeURIComponent(pick(FIXED))}&code=${odd()}&client_id=${odd()}&scope=${odd()}`;
  const body = method === "GET" || method === "HEAD" ? "" : pick([json, form, odd(), JSON.stringify(odd()), `${json}x`]);
  const kind = body === form ? "application/x-www-form-urlencoded" : "application/json";
  // Unescaped, most of these stop at the parser.
  const line = pick([0, 1, 2, 3]) ? encodeURI((url + query).toWellFormed()).replaceAll("%25", "%") : url + query;
  return Buffer.from(
    `${[`${method} ${line} HTTP/1.1`, `Host: 127.0.0.1:${server.port}`, `X-T3-Orchestration-Protocol: ${PROTOCOL}`, `Content-Type: ${kind}`, `Content-Length: ${Buffer.byteLength(body)}`, ...(auth === undefined ? [] : [`Authorization: ${text(auth)}`]), ...extra, "Connection: close"].join("\r\n")}\r\n\r\n${body}`,
  );
};
const seen: Record<string, number> = {};
let deaths = 0;
let sent = 0;
for (let round = 0; round < Number(args.rounds) && deaths < 6; round++)
  for (const route of ROUTES) {
    const list = Array.from({ length: 6 }, () => make(route));
    for (const status of await Promise.all(list.map(send))) seen[status.split(" ")[1] ?? "none"] = (seen[status.split(" ")[1] ?? "none"] ?? 0) + 1;
    sent += list.length;
    if (alive() && (await send(Buffer.from("GET /.well-known/t3/environment HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"))).includes("200")) continue;
    deaths++;
    console.log(`${alive() ? "STUCK" : "DIED"} after ${route}: ${server.output().split("\n").filter((l) => /trap|failure/.test(l)).slice(-2).join("\n")}`);
    for (const one of list) console.log(`   ${JSON.stringify(one.toString().slice(0, 300))}`);
    await server.stop().catch(() => {});
    server = await start(target(args.server), api.port);
    ({ token, rpc } = await session(server));
  }
rpc.close();
await server.stop();
removeRoot(server);
api.stop();
console.log(`${sent} requests, ${deaths} deaths, ${JSON.stringify(seen)}`);
process.exit(deaths ? 1 : 0);
