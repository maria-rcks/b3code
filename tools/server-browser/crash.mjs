// Kills each server's page renderer, then its browser, and compares what the tools say after.
// Both servers need the test route (debug-server.py, ts-debug-route.py).
//
//   node tools/server-browser/crash.mjs
import * as http from "node:http";
import * as fs from "node:fs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<title>crash me</title><p>hi"); });
await new Promise((r) => pages.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${pages.address().port}/`;
const procs = () => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).map((p) => { try { return { pid: +p, cmd: fs.readFileSync(`/proc/${p}/cmdline`, "utf8").replace(/\0/g, " ") }; } catch { return { pid: 0, cmd: "" }; } });
for (const [name, base, home] of [["ts", "http://127.0.0.1:4811", "/home/user/thome"], ["blood", "http://127.0.0.1:4810", "/home/user/bhome"]]) {
  const thread = "crash-" + name + Date.now();
  const q = async (operation, input = {}) => { const a = await (await fetch(base + "/api/debug/browser", { method: "POST", body: JSON.stringify({ threadId: thread, agent: "a", operation, input, timeoutMs: 30000 }), headers: { "content-type": "application/json" } })).json(); const r = a.result ?? a.error; return a.ok ? { ok: true, url: r?.url?.replace(origin, "O/"), title: r?.title, loadError: r?.loadError?.description, value: typeof r === "string" ? r : undefined } : { error: r._tag, message: r.message.slice(0, 160) }; };
  await q("open", { url: origin, open: false });
  const renderers = () => { return procs().filter((p) => p.cmd.includes("--type=renderer") && p.cmd.startsWith(home)); };
  for (const p of renderers()) process.kill(p.pid, "SIGKILL");
  await sleep(2000);
  console.log(name, "after renderer kill: status", JSON.stringify(await q("status")));
  console.log(name, "  evaluate", JSON.stringify(await q("evaluate", { expression: "document.title" })));
  console.log(name, "  navigate", JSON.stringify(await q("navigate", { url: origin })));
  console.log(name, "  evaluate", JSON.stringify(await q("evaluate", { expression: "document.title" })));
  for (const p of procs().filter((p) => p.cmd.startsWith(home) && p.cmd.includes("chrome-headless-shell") && !p.cmd.includes("--type="))) process.kill(p.pid, "SIGKILL");
  await sleep(2000);
  console.log(name, "after browser kill: status", JSON.stringify(await q("status")));
  console.log(name, "  open", JSON.stringify(await q("open", { url: origin, open: false })));
  console.log(name, "  evaluate", JSON.stringify(await q("evaluate", { expression: "document.title" })));
}
pages.close();
