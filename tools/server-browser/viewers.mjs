// The live view (`/api/preview-stream/*`) of both servers: the same viewer session with its
// messages compared, then frame rate, input latency and CPU.
//
//   node tools/server-browser/viewers.mjs --ts http://127.0.0.1:4811 --blood http://127.0.0.1:4810 \
//     --ts-log /tmp/ts.log --blood-log /tmp/trim.log [--only protocol|perf]
import * as fs from "node:fs";
import * as http from "node:http";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const only = option("only");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const servers = ["ts", "blood"].filter((name) => option(name)).map((name) => ({ name, base: option(name), log: option(`${name}-log`) }));

const PAGE = `<!doctype html><title>Viewer</title><style>body{margin:0;font:20px sans-serif}
#a{position:absolute;left:20px;top:20px;width:200px;height:40px}
#s{position:absolute;left:20px;top:80px;width:200px;height:30px}
#t{position:absolute;left:20px;top:130px;width:300px;height:30px}
#c{position:absolute;left:20px;top:180px;width:160px;height:40px}
#f{position:absolute;left:20px;top:240px}
#d{position:absolute;left:20px;top:300px;width:200px;height:30px}
#p{position:absolute;left:20px;top:350px}
#w{position:absolute;left:20px;top:390px}</style>
<button id="a" onclick="confirm('viewer sure?') && (document.title='yes')">Confirm</button>
<select id="s" onchange="document.title='picked '+this.value"><option value="1">One</option><option value="2">Two</option><option value="3" disabled>Three</option></select>
<input id="t" value="copy me" oninput="document.title='typed '+this.value">
<button id="c" onclick="document.title='clicked'">Click</button>
<input id="f" type="file" multiple onchange="document.title=[...this.files].map(f=>f.name+':'+f.size).join(',')">
<a id="d" download="note.txt" href="data:text/plain,downloaded%20text">Download</a>
<a id="p" href="/other" target="_blank">Popup</a>`;
const NOISE = `<!doctype html><title>Latency</title><style>body{margin:0}canvas{display:block}</style><canvas id="c" width="1280" height="800"></canvas><script>
const x = c.getContext("2d");
const noise = () => { for (let i = 0; i < 1280; i += 16) for (let j = 0; j < 800; j += 16) { x.fillStyle = "hsl(" + (i * 7 + j * 13) % 360 + ",70%,50%)"; x.fillRect(i, j, 16, 16); } };
let flat = false;
noise();
addEventListener("mousedown", () => { flat = !flat; if (flat) { x.fillStyle = "#fff"; x.fillRect(0, 0, 1280, 800); } else noise(); });
</script>`;
const MOVING = `<!doctype html><title>Moving</title><canvas id="c" width="1280" height="800"></canvas><script>
const x = c.getContext("2d"); let n = 0;
const draw = () => { n++; x.fillStyle = "#123"; x.fillRect(0, 0, 1280, 800); for (let i = 0; i < 60; i++) { x.fillStyle = "hsl(" + (i * 37 + n) % 360 + ",70%,50%)"; x.fillRect((i * 97 + n * 9) % 1200, (i * 53 + n * 5) % 760, 90, 50); } x.fillStyle = "#fff"; x.font = "60px sans-serif"; x.fillText("frame " + n, 40, 90); requestAnimationFrame(draw); };
draw();
</script><style>body{margin:0}</style>`;

const pages = http.createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const path = new URL(request.url, "http://x").pathname;
  response.end(path === "/noise" ? NOISE : path === "/moving" ? MOVING : path === "/other" ? "<title>Other</title>other" : PAGE);
});
await new Promise((resolve) => pages.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${pages.address().port}`;

const request = async (server, path, init = {}) => {
  const response = await fetch(server.base + path, init);
  const body = await response.arrayBuffer();
  return { status: response.status, headers: response.headers, text: Buffer.from(body).toString() };
};

/** An access token from the pairing token the server printed. */
const signIn = async (server) => {
  const log = fs.readFileSync(server.log, "utf8");
  const pairing = [...log.matchAll(/token=([A-Z0-9]+)/g)].at(-1)[1];
  const answer = await request(server, "/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: pairing,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    }).toString(),
  });
  if (answer.status !== 200) throw new Error(`sign-in ${answer.status} ${answer.text}`);
  server.token = JSON.parse(answer.text).access_token;
};

const ticket = async (server) => {
  const answer = await request(server, "/api/auth/websocket-ticket/media", { method: "POST", headers: { authorization: `Bearer ${server.token}` } });
  if (answer.status !== 200) throw new Error(`ticket ${answer.status} ${answer.text}`);
  return JSON.parse(answer.text).ticket;
};

const automate = async (server, thread, operation, input = {}, tabId) => {
  const answer = await request(server, "/api/debug/browser", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId: thread, agent: "agent-1", operation, input, timeoutMs: 100000, ...(tabId ? { tabId } : {}) }),
  });
  return JSON.parse(answer.text);
};

const viewer = async (server, thread, tabId, params = {}) => {
  const query = new URLSearchParams({ threadId: thread, tabId, wsTicket: await ticket(server), maxWidth: "1280", maxHeight: "800", quality: "70", ...params });
  const socket = new WebSocket(`${server.base.replace("http", "ws")}/api/preview-stream/ws?${query}`);
  socket.binaryType = "arraybuffer";
  const state = { messages: [], frames: [], probes: 0, closed: null, socket };
  socket.onmessage = (event) => {
    if (typeof event.data === "string") return state.messages.push(JSON.parse(event.data));
    socket.send('{"type":"ack"}');
    if (event.data.byteLength === 0) state.probes++;
    else state.frames.push({ at: performance.now(), size: event.data.byteLength, jpeg: new Uint8Array(event.data)[0] === 0xff });
    state.onframe?.(event.data.byteLength);
  };
  socket.onclose = (event) => (state.closed = { code: event.code, reason: event.reason });
  await new Promise((resolve) => {
    socket.onopen = resolve;
    socket.onerror = resolve;
  });
  state.send = (message) => socket.send(JSON.stringify(message));
  state.take = () => state.messages.splice(0);
  return state;
};

const clean = (messages) =>
  messages
    // The agent's cursor and sequence numbers depend on timing.
    .map(({ sequence, generation, id, tabId, ...rest }) => ({ ...rest, ...(tabId ? { tabId: "TAB" } : {}), ...(id ? { id: "ID" } : {}) }));

const click = async (view, x, y) => {
  view.send({ type: "mouse", action: "move", x, y, button: "none", buttons: 0 });
  view.send({ type: "mouse", action: "down", x, y, button: "left", buttons: 1, clickCount: 1 });
  view.send({ type: "mouse", action: "up", x, y, button: "left", buttons: 0, clickCount: 1 });
  await sleep(400);
};

/** One person's visit, step by step. Each answer is what the viewer and the page then show. */
const protocol = async (server) => {
  const thread = `view-${server.name}-${Date.now()}`;
  const out = [];
  const opened = await automate(server, thread, "open", { url: origin + "/", open: false });
  const tab = opened.result.tabId;
  const title = async () => (await automate(server, thread, "evaluate", { expression: "document.title" }, tab)).result ?? "agent blocked";
  const step = async (name, view, extra = {}) => out.push({ name, value: { messages: clean(view.take()), ...extra } });

  const view = await viewer(server, thread, tab);
  await sleep(1500);
  await step("attach to an agent's tab", view, { jpeg: view.frames.length > 0 && view.frames.every((frame) => frame.jpeg) });
  view.send({ type: "text", text: "ignored" });
  await sleep(300);
  await step("input without control", view);
  view.send({ type: "takeControl" });
  await sleep(500);
  await step("take control", view);
  out.push({ name: "agent while a human controls", value: await automate(server, thread, "evaluate", { expression: "1" }, tab).then((a) => a.error?.message) });
  out.push({ name: "agent reads while a human controls", value: (await automate(server, thread, "status", {}, tab)).result?.control });

  await click(view, 100, 200);
  view.send({ type: "releaseControl" });
  await sleep(300);
  const clicked = await title();
  view.send({ type: "takeControl" });
  await sleep(300);
  await step("click", view, { title: clicked });
  const after = async () => {
    view.send({ type: "releaseControl" });
    await sleep(300);
    const value = await title();
    view.send({ type: "takeControl" });
    await sleep(300);
    return value;
  };

  await click(view, 150, 145);
  view.send({ type: "key", action: "down", key: "a", code: "KeyA", modifiers: 2, keyCode: 65 });
  view.send({ type: "key", action: "up", key: "a", code: "KeyA", modifiers: 2 });
  view.send({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 2, keyCode: 67 });
  view.send({ type: "key", action: "up", key: "c", code: "KeyC", modifiers: 2 });
  await sleep(600);
  await step("copy", view);
  view.send({ type: "text", text: "hello " });
  view.send({ type: "key", action: "down", key: "x", code: "KeyX", text: "x", keyCode: 88 });
  view.send({ type: "key", action: "up", key: "x", code: "KeyX" });
  await sleep(300);
  await step("type", view, { title: await after() });
  view.send({ type: "probe", x: 150, y: 145 });
  view.send({ type: "probe", x: 100, y: 200 });
  await sleep(500);
  await step("probe", view);

  await click(view, 100, 95);
  const menu = view.messages.find((message) => message.type === "selectMenu");
  await step("open a select", view);
  if (menu) view.send({ type: "selectMenu", id: menu.id, index: 1 });
  await sleep(400);
  await step("choose an option", view, { title: await after() });

  view.send({ type: "mouse", action: "down", x: 100, y: 40, button: "left", buttons: 1, clickCount: 1 });
  view.send({ type: "mouse", action: "up", x: 100, y: 40, button: "left", buttons: 0, clickCount: 1 });
  await sleep(600);
  await step("a dialog", view);
  view.send({ type: "dialog", accept: true });
  await sleep(500);
  await step("accept the dialog", view, { title: await after() });

  await click(view, 80, 252);
  await sleep(300);
  const chooser = view.messages.find((message) => message.type === "fileChooser");
  await step("open a file picker", view);
  if (chooser) {
    const form = new FormData();
    form.append("files", new Blob(["first"], { type: "text/plain" }), "a.txt");
    form.append("files", new Blob(["second file"], { type: "text/plain" }), "b.txt");
    const query = new URLSearchParams({ threadId: thread, tabId: tab, chooser: chooser.id, wsTicket: await ticket(server) });
    const sent = await request(server, `/api/preview-stream/upload?${query}`, { method: "POST", body: form });
    const again = await request(server, `/api/preview-stream/upload?${query.toString().replace(/wsTicket=[^&]+/, `wsTicket=${await ticket(server)}`)}`, { method: "POST", body: form });
    await sleep(400);
    await step("upload", view, { status: sent.status, again: [again.status, again.text], title: await after() });
  }

  await click(view, 60, 305);
  await sleep(1000);
  const download = view.messages.find((message) => message.type === "download");
  await step("download", view);
  if (download) {
    const query = new URLSearchParams({ threadId: thread, tabId: tab, id: download.id, wsTicket: await ticket(server) });
    const file = await request(server, `/api/preview-stream/download?${query}`);
    out.push({ name: "fetch the download", value: { status: file.status, text: file.text, disposition: file.headers.get("content-disposition"), policy: file.headers.get("content-security-policy"), type: file.headers.get("content-type") } });
    const anonymous = await request(server, `/api/preview-stream/download?threadId=${thread}&tabId=${tab}&id=${download.id}`);
    out.push({ name: "download without sign-in", value: anonymous.status });
  }

  view.send({ type: "resize", width: 900, height: 600 });
  await sleep(700);
  await step("resize", view);
  view.send({ type: "viewport", setting: { _tag: "freeform", width: 500, height: 400 } });
  await sleep(700);
  await step("fixed viewport", view);
  view.send({ type: "viewport", setting: { _tag: "fill" } });
  await sleep(700);
  await step("fill again", view);
  view.send({ type: "navigate", url: origin + "/other" });
  await sleep(900);
  await step("navigate", view, { url: (await automate(server, thread, "status", {}, tab)).result?.url.replace(origin, "") });
  view.send({ type: "history", delta: -1 });
  await sleep(900);
  await step("back", view, { url: (await automate(server, thread, "status", {}, tab)).result?.url.replace(origin, "") });
  view.send({ type: "reload" });
  await sleep(900);
  await step("reload", view);
  view.send({ type: "releaseControl" });
  await sleep(300);
  await step("release", view);

  const watcher = await viewer(server, thread, tab, { interactive: "false" });
  await sleep(600);
  await step("a viewer that only watches", watcher);
  watcher.send({ type: "takeControl" });
  await sleep(300);
  await step("it cannot take control", watcher);
  await automate(server, thread, "click", { locator: "text=Click" }, tab);
  await sleep(300);
  await step("sees the agent's pointer", watcher);
  await automate(server, thread, "close", {}, tab);
  await sleep(800);
  out.push({ name: "tab closed", value: { first: view.closed, second: watcher.closed } });
  const gone = await viewer(server, thread, tab);
  await sleep(800);
  out.push({ name: "attach to a closed tab", value: gone.closed });
  return out;
};

// ---- performance

const processes = () => {
  const out = [];
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      out.push({ pid: Number(pid), parent: Number(rest[1]), ticks: Number(rest[11]) + Number(rest[12]), command: fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "), rss: Number(rest[21]) * 4096 });
    } catch {}
  }
  return out;
};

/** CPU seconds and memory of the server process, and of the browser processes it started. */
const usage = (server) => {
  const all = processes();
  const root = all.find((p) => (server.name === "ts" ? /apps\/server\/src\/bin\.ts serve/.test(p.command) && p.command.startsWith("node") : p.command.startsWith("/tmp/t3-trim serve")));
  const family = new Set([root.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (!family.has(p.pid) && family.has(p.parent)) (family.add(p.pid), (grew = true));
  }
  const sum = (list, key) => list.reduce((total, p) => total + p[key], 0);
  const chrome = all.filter((p) => family.has(p.pid) && p.pid !== root.pid);
  return { server: root.ticks / 100, browser: sum(chrome, "ticks") / 100, serverRss: root.rss / 1e6 };
};

const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

const perf = async (server) => {
  const thread = `perf-${server.name}-${Date.now()}`;
  const result = {};
  const open = async (path) => (await automate(server, thread, "open", { url: origin + path, open: false, reuseExistingTab: false })).result.tabId;

  const moving = await open("/moving");
  for (const viewers of [1, 3]) {
    const views = [];
    for (let i = 0; i < viewers; i++) views.push(await viewer(server, thread, moving));
    await sleep(2000);
    for (const view of views) view.frames.length = 0;
    const before = usage(server);
    const started = performance.now();
    await sleep(8000);
    const seconds = (performance.now() - started) / 1000;
    const after = usage(server);
    const frames = views.flatMap((view) => view.frames);
    result[`stream, ${viewers} viewer${viewers > 1 ? "s" : ""}`] = {
      fps: +(views[0].frames.length / seconds).toFixed(1),
      frameKB: +(frames.reduce((t, f) => t + f.size, 0) / Math.max(1, frames.length) / 1000).toFixed(1),
      serverCpuPercent: +(((after.server - before.server) / seconds) * 100).toFixed(1),
      browserCpuPercent: +(((after.browser - before.browser) / seconds) * 100).toFixed(1),
      serverRssMB: +after.serverRss.toFixed(0),
    };
    for (const view of views) view.socket.close();
    await sleep(500);
  }
  await automate(server, thread, "close", {}, moving);

  const noise = await open("/noise");
  const view = await viewer(server, thread, noise);
  view.send({ type: "takeControl" });
  await sleep(2000);
  const latencies = [];
  let flat = false;
  for (let i = 0; i < 60; i++) {
    flat = !flat;
    const sizes = view.frames.map((f) => f.size);
    const noisy = flat ? sizes.at(-1) : undefined;
    const changed = new Promise((resolve) => {
      view.onframe = (size) => {
        if (size > 0 && (flat ? size < 20000 : size > 20000)) resolve(performance.now());
      };
    });
    const sent = performance.now();
    view.send({ type: "mouse", action: "down", x: 600, y: 400, button: "left", buttons: 1, clickCount: 1 });
    view.send({ type: "mouse", action: "up", x: 600, y: 400, button: "left", buttons: 0, clickCount: 1 });
    const at = await Promise.race([changed, sleep(2000).then(() => null)]);
    view.onframe = null;
    if (at !== null) latencies.push(at - sent);
    await sleep(150);
  }
  result["click to frame, ms"] = { samples: latencies.length, p50: +percentile(latencies, 0.5)?.toFixed(1), p90: +percentile(latencies, 0.9)?.toFixed(1), max: +Math.max(...latencies).toFixed(1) };
  const idleBefore = usage(server);
  view.onframe = null;
  await sleep(5000);
  const idleAfter = usage(server);
  result["idle viewer, server CPU %"] = +(((idleAfter.server - idleBefore.server) / 5) * 100).toFixed(1);
  view.socket.close();
  await automate(server, thread, "close", {}, noise);

  const timings = {};
  const main = await open("/");
  for (const [name, operation, input] of [
    ["status", "status", {}],
    ["evaluate", "evaluate", { expression: "1" }],
    ["click", "click", { locator: "text=Click" }],
    ["type 60 chars", "type", { locator: "#t", text: "x".repeat(60), clear: true }],
    ["snapshot", "snapshot", {}],
  ]) {
    const times = [];
    for (let i = 0; i < 12; i++) {
      const at = performance.now();
      await automate(server, thread, operation, input, main);
      times.push(performance.now() - at);
    }
    timings[name] = +percentile(times, 0.5).toFixed(1);
  }
  result["automation, median ms"] = timings;
  await automate(server, thread, "close", {}, main);
  return result;
};

for (const server of servers) await signIn(server);
if (only !== "perf") {
  const results = [];
  for (const server of servers) results.push(await protocol(server));
  const [a, b] = results;
  let same = 0;
  for (let i = 0; i < a.length; i++) {
    const left = JSON.stringify(a[i].value);
    const right = JSON.stringify(b?.[i]?.value);
    if (b === undefined) console.log(a[i].name, left.slice(0, 600));
    else if (a[i].name === b[i]?.name && left === right) same++;
    else console.log(`DIFF  ${a[i].name}\n  ts    ${left.slice(0, 900)}\n  blood ${right?.slice(0, 900)}`);
  }
  if (b) console.log(`protocol: ${same} same, ${a.length - same} different of ${a.length}`);
}
if (only !== "protocol") {
  for (const server of servers) console.log(server.name, JSON.stringify(await perf(server)));
}
pages.close();
process.exit(0);
