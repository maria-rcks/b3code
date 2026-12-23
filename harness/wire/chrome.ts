// The production web app in headless Chrome against one server: what its WebSocket agreed on and carried.
//   node wire/chrome.ts [ts-bundle|blood] [--shot file.png]
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createProject, launchThread, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { http } from "../lib/rpc.ts";
import { CHECKOUT, freePort, removeRoot, start, target } from "../lib/server.ts";

const name = process.argv[2] ?? "blood";
const shot = process.argv[3];
const t = target(name);
const api = await startFakeApi();
const server = await start(t, api.port, { env: { T3CODE_STATIC_DIR: path.join(CHECKOUT, "apps/web/dist") } });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-"));
const port = await freePort();
const chrome = spawn(
  "google-chrome",
  ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1280,800", "about:blank"],
  { stdio: "ignore" },
);
let failed = false;
try {
  const { token, rpc } = await session(server);
  const projectId = await createProject(rpc, server.project);
  const thread = await launchThread(rpc, projectId, "Say hello. bench-run-0");
  const watch = await watchThread(rpc, thread.threadId);
  await watch.runDone(thread.messageId);
  const link = await http(server.origin, "POST", "/api/auth/pairing-token", { token, json: {} });
  const credential = link.body?.credential ?? server.credential;
  let page: any;
  for (let i = 0; i < 50 && !page; i++) {
    await sleep(200);
    page = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json(), () => undefined);
  }
  const cdp = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => cdp.addEventListener("open", r, { once: true }));
  let id = 0;
  const waiting = new Map<number, (v: any) => void>();
  const seen = { extensions: "", frames: 0, bytes: 0, errors: [] as string[], console: [] as string[] };
  cdp.addEventListener("message", (event) => {
    const m = JSON.parse(event.data as string);
    if (m.id) return waiting.get(m.id)?.(m.result);
    if (m.method === "Network.webSocketHandshakeResponseReceived")
      seen.extensions = Object.entries(m.params.response.headers).find(([k]) => k.toLowerCase() === "sec-websocket-extensions")?.[1] as string;
    if (m.method === "Network.webSocketFrameReceived") {
      seen.frames++;
      seen.bytes += m.params.response.payloadData.length;
    }
    if (m.method === "Network.webSocketFrameError") seen.errors.push(m.params.errorMessage);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") seen.console.push(JSON.stringify(m.params.args[0]?.value ?? "").slice(0, 200));
  });
  const call = (method: string, params = {}) =>
    new Promise<any>((resolve) => {
      waiting.set(++id, resolve);
      cdp.send(JSON.stringify({ id, method, params }));
    });
  await call("Network.enable");
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Page.navigate", { url: `${server.origin}/pair#token=${credential}` });
  await sleep(9000);
  const text = await call("Runtime.evaluate", { expression: "document.body.innerText.slice(0, 600)" });
  if (shot) fs.writeFileSync(shot, Buffer.from((await call("Page.captureScreenshot")).data, "base64"));
  console.log(JSON.stringify({ name, ...seen, text: text.result.value }, null, 1));
  failed = !seen.extensions || seen.errors.length > 0 || seen.frames === 0;
  rpc.close();
} finally {
  chrome.kill("SIGKILL");
  await server.stop();
  removeRoot(server);
  api.stop();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
