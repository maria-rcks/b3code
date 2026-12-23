// A desktop app for either server: starts it with the bootstrap envelope and the two browser
// descriptors, and renders its tabs in a Chrome of its own through the desktop's real CDP relay
// (apps/desktop/src/preview/CdpRelay.ts). Then e2e.mjs runs against the port.
//
//   node tools/server-browser/desktop.mjs --port 4820 --base ~/dhome --chrome <path> -- <server command>
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";

import { exchange, Rpc } from "../../harness/lib/rpc.ts";

const checkout = process.env.T3_CHECKOUT ?? path.join(os.homedir(), "t3code");
const { createCdpRelayConnection } = await import(`${checkout}/apps/desktop/src/preview/CdpRelay.ts`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(`--${name}`) + 1];
const command = args.slice(args.indexOf("--") + 1);
const port = Number(option("port"));
const secret = "desktop-bootstrap-secret-0123456789";
// The token the desktop signs in with, derived from its secret for a half day.
const token = createHmac("sha256", secret).update(`t3-desktop-bootstrap:${Math.floor(Date.now() / 43_200_000)}`).digest("hex");

// ---- the window: a Chrome of our own

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "fake-desktop-"));
const chrome = spawn(option("chrome"), ["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-sandbox", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const endpoint = await new Promise((resolve) => {
  readline.createInterface({ input: chrome.stderr }).on("line", (line) => {
    const found = /DevTools listening on (ws:\S+)/.exec(line);
    if (found) resolve(found[1]);
  });
});
const socket = new WebSocket(endpoint);
await new Promise((resolve) => (socket.onopen = resolve));
let next = 0;
const waiting = new Map();
/** Session id to the tab that owns it, child frames included. */
const sessions = new Map();
const cdp = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id !== undefined) {
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(new Error(message.error.message));
    else call?.resolve(message.result);
    return;
  }
  const tab = sessions.get(message.sessionId);
  if (!tab) return;
  if (message.method === "Target.attachedToTarget") sessions.set(message.params.sessionId, tab);
  if (message.method === "Page.frameNavigated" && !message.params.frame.parentId) tab.url = message.params.frame.url;
  tab.relay?.event(message.method, message.params, message.sessionId === tab.session ? "" : message.sessionId);
};

// ---- the server, started as the desktop starts it

const server = spawn(command[0], [...command.slice(1), "serve", "--bootstrap-fd", "3"], { stdio: ["ignore", "inherit", "inherit", "pipe", "pipe", "pipe"] });
const [, , , bootstrap, events, commands] = server.stdio;
bootstrap.end(
  `${JSON.stringify({ mode: "desktop", noBrowser: true, port, t3Home: option("base"), host: "127.0.0.1", desktopBootstrapToken: token, desktopBootstrapSecret: secret, tailscaleServeEnabled: false, tailscaleServePort: 443, desktopBrowserFd: 4, desktopBrowserControlFd: 5 })}\n`,
);
const emit = (event) => events.write(`${JSON.stringify(event)}\n`);
const seen = new Map();
const count = (name) => seen.set(name, (seen.get(name) ?? 0) + 1);

const tabs = new Map();
const relayFor = (tab) =>
  createCdpRelayConnection(
    {
      // Electron's page session takes the deprecated download switch; a headless target refuses it.
      send: (method, params, sessionId) => (method === "Page.setDownloadBehavior" ? Promise.resolve({}) : cdp(method, params, sessionId ?? tab.session)),
      receivesScreencast: () => true,
      ackScreencastFrame: (frameId) => void cdp("Page.screencastFrameAck", { sessionId: frameId }, tab.session).catch(() => {}),
      targetId: async () => tab.target,
      url: () => tab.url,
      title: () => "",
      userAgent: () => "Mozilla/5.0 Electron",
      setDownloadDirectory: () => {},
    },
    (message) => emit({ type: "cdp", ...tab.key, message }),
    () => (tab.relay = undefined),
  );

const attach = async (threadId, tabId, url) => {
  const id = `${threadId}\n${tabId}`;
  if (tabs.has(id)) return;
  const tab = { key: { threadId, tabId }, url: "about:blank" };
  tabs.set(id, tab);
  tab.target = (await cdp("Target.createTarget", { url: "about:blank", newWindow: true, width: 1280, height: 800 })).targetId;
  tab.session = (await cdp("Target.attachToTarget", { targetId: tab.target, flatten: true })).sessionId;
  sessions.set(tab.session, tab);
  // The desktop's webview has loaded the session's page, or a blank one, before the server
  // connects; a tab still on Chrome's initial empty document would not count as loaded.
  await cdp("Page.navigate", { url: url || "about:blank" }, tab.session);
  emit({ type: "attached", ...tab.key });
  emit({ type: "shown", ...tab.key, shown: true });
};

const detach = async (threadId, tabId) => {
  const id = `${threadId}\n${tabId}`;
  const tab = tabs.get(id);
  if (!tab) return;
  tabs.delete(id);
  emit({ type: "detached", ...tab.key });
  await cdp("Target.closeTarget", { targetId: tab.target }).catch(() => {});
};

readline.createInterface({ input: commands }).on("line", (line) => {
  const message = JSON.parse(line);
  const tab = tabs.get(`${message.threadId}\n${message.tabId}`);
  if (message.type === "cdp" && tab) {
    count(JSON.parse(message.message).method);
    tab.relay ??= relayFor(tab);
    tab.relay.receive(message.message);
  } else {
    count(message.type);
    if (message.type === "release" && tab) tab.relay = undefined;
  }
});

// ---- the renderer: mounts every tab the server announces

let rpc;
let refused;
for (let i = 0; !rpc && i < 300; i++) {
  try {
    const origin = `http://127.0.0.1:${port}`;
    rpc = await Rpc.connect(origin, await exchange(origin, token));
  } catch (error) {
    refused = error;
    await sleep(100);
  }
}
if (!rpc) throw new Error(`the server never answered: ${refused?.message}`);
rpc.request("subscribePreviewEvents", {}, (event) => {
  if (event.type === "closed") void detach(event.threadId, event.tabId);
  else if (event.tabId) void attach(event.threadId, event.tabId, event.snapshot?.navStatus?.url);
});
console.log("fake desktop ready");

process.on("SIGUSR1", () => console.log("desktop commands", JSON.stringify([...seen].sort())));
const stop = () => {
  server.kill("SIGKILL");
  chrome.kill("SIGKILL");
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", stop);
server.on("exit", stop);
