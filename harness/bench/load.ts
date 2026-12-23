// One load-generating process: keeps `inflight` requests open on each of `connections` sockets.
// It only scans replies for exit markers, so the client costs as little as it can.
import { http, PROTOCOL } from "../lib/rpc.ts";

const { origin, token, tag, payload, connections, inflight, seconds } = JSON.parse(process.argv[2]!);
const body = JSON.stringify(payload);
let done = 0;
let failed = 0;
let measuring = false;
let stopped = false;

const open = async () => {
  const ticket = (await http(origin, "POST", "/api/auth/websocket-ticket", { token })).body.ticket;
  const socket = new WebSocket(
    `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${PROTOCOL}&wsTicket=${encodeURIComponent(ticket)}`,
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const send = () =>
    socket.send(`{"_tag":"Request","id":"${++id}","tag":"${tag}","payload":${body},"headers":[]}`);
  socket.addEventListener("message", (event) => {
    const text = event.data as string;
    if (text.startsWith('{"_tag":"Ping"')) return socket.send('{"_tag":"Pong"}');
    for (const match of text.matchAll(/"_tag":"Exit","requestId":"\d+","exit":\{"_tag":"(\w+)"/g)) {
      if (measuring) {
        done++;
        if (match[1] !== "Success") failed++;
      }
      if (!stopped) send();
    }
  });
  for (let i = 0; i < inflight; i++) send();
  return socket;
};

const sockets = await Promise.all(Array.from({ length: connections }, open));
await new Promise((resolve) => setTimeout(resolve, 1000));
measuring = true;
const cpu = process.cpuUsage();
const start = performance.now();
process.stdout.write("measuring\n");
await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
measuring = false;
stopped = true;
const elapsed = (performance.now() - start) / 1000;
const used = process.cpuUsage(cpu);
process.stdout.write(
  `${JSON.stringify({ done, failed, elapsed, clientCpuPct: (used.user + used.system) / 1e4 / elapsed })}\n`,
);
for (const socket of sockets) socket.close();
process.exit(0);
