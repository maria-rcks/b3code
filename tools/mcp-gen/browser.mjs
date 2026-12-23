// The preview tools over the Blood server's own browser and a real page: browser.mjs <mcp url>
import * as http from "node:http";
import * as fs from "node:fs";
import { open, post, rpc, token } from "./client.mjs";

const url = process.argv[2];
const page = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/two") return res.end("<title>Two</title><h1>Second page</h1>");
  res.end(`<!doctype html><title>One</title><h1>Hello</h1><label>Name <input id=name></label><button onclick="document.querySelector('#out').textContent='Hi '+document.querySelector('#name').value;console.log('clicked')">Greet</button>
<select id=pick><option value=a>A<option value=b>B</select><p id=out></p><div style="height:3000px"></div>`);
}).listen(0, "127.0.0.1");
await new Promise((r) => page.once("listening", r));
const port = page.address().port;
const site = `http://127.0.0.1:${port}`;
const caller = (session) => token({ thread: session, subagent: true, capabilities: ["orchestration", "preview"] });
const { headers } = await open(url, caller("thread-live"));
const other = (await open(url, caller("thread-other"))).headers;

let failed = 0;
const times = [];
const call = async (name, args = {}, as = headers) => {
  const at = performance.now();
  const r = JSON.parse((await post(url, rpc(1, "tools/call", { name, arguments: args }), as)).text);
  times.push([name, Math.round(performance.now() - at)]);
  const text = (r.result?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  return { error: r.result?.isError !== false, data: r.result?.structuredContent, text: text || JSON.stringify(r.error), images: (r.result?.content ?? []).filter((b) => b.type === "image") };
};
const check = (what, ok, saw) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n     ${JSON.stringify(saw)?.slice(0, 700)}`}`);
};

let r = await call("preview_status");
check("no tab at first", !r.error && r.data?.tabId === null, r);
r = await call("preview_open", { url: site });
const tab = r.data?.tabId;
check("open a page", !r.error && tab && r.data?.url === `${site}/` && r.data?.title === "One", r);
r = await call("preview_status");
check("status names the caller's tab", r.data?.tabId === tab && r.data?.control?.ownedByCaller === true, r);
r = await call("preview_snapshot", { includeImage: true });
check("snapshot: text, tree and pixels", r.data?.visibleText?.includes("Hello") && /button "Greet" \[ref=[\w-]+\]/.test(r.data?.accessibilityTree) && r.images[0]?.data.startsWith("iVBOR"), r);
const ref = (label) => new RegExp(`${label}.*?\\[ref=([\\w-]+)\\]`).exec(r.data?.accessibilityTree ?? "")?.[1];
const button = ref('button "Greet"');
r = await call("preview_act", { action: "type", selector: "#name", text: "Ada" });
check("type", !r.error && r.data?.toolIcon?.pageUrl === `${site}/`, r);
r = await call("preview_act", { action: "click", locator: `aria-ref=${button}` });
check("click by the snapshot's ref", !r.error, r);
r = await call("preview_wait_for", { text: "Hi Ada" });
check("wait for what the click did", !r.error, r);
r = await call("preview_evaluate", { expression: "({ out: document.querySelector('#out').textContent, list: [1, null] })" });
check("evaluate", JSON.stringify(r.data?.value) === '{"out":"Hi Ada","list":[1,null]}', r);
r = await call("preview_act", { action: "select", selector: "#pick", values: ["b"] });
check("select says what it chose", JSON.stringify(r.data?.selected) === '["b"]', r);
r = await call("preview_act", { action: "scroll", deltaY: 500 });
r = await call("preview_evaluate", { expression: "new Promise(r => setTimeout(() => r(window.scrollY), 200))" });
check("scroll", r.data?.value > 0, r);
r = await call("preview_wait_for", { text: "never there", timeoutMs: 400 });
check("a wait that runs out says so", r.error && /timed out after/.test(r.text), r);
r = await call("preview_act", { action: "click", selector: "#nothing", timeoutMs: 400 });
check("a click on nothing says so", r.error && r.text.length > 20, r);
r = await call("preview_resize", { mode: "freeform", width: 500, height: 400 });
check("resize", r.data?.setting?.width === 500, r);
r = await call("preview_set_appearance", { colorScheme: "dark" });
r = await call("preview_evaluate", { expression: "[innerWidth, matchMedia('(prefers-color-scheme: dark)').matches]" });
check("the page sees size and appearance", JSON.stringify(r.data?.value) === "[500,true]", r);
r = await call("preview_navigate", { target: { kind: "environment-port", port, path: "/two" } });
check("navigate to a dev server's path", r.data?.title === "Two", r);
r = await call("preview_act", { action: "click", locator: `aria-ref=${button}`, timeoutMs: 1000 });
check("an old ref is stale", r.error && /stale|not find|No element/i.test(r.text), r);
r = await call("preview_snapshot", { save: true });
check("a saved screenshot is a PNG", r.data?.screenshotPath && fs.readFileSync(r.data?.screenshotPath).subarray(1, 4).toString() === "PNG", r);
r = await call("preview_evaluate", { expression: "1", tabId: tab }, other);
check("another thread may not use the tab", r.error, r);
r = await call("preview_open", { url: `${site}/two`, reuseExistingTab: false });
const second = r.data?.tabId;
check("a second tab", second && second !== tab, r);
r = await call("t3_preview_list");
check("both are listed", r.data?.sessions?.length === 2 && r.data?.sessions?.every((s) => s.runtime === "server"), r);
r = await call("preview_recording_start", { tabId: tab });
check("recording starts", r.data?.recording === true && r.data?.maxSizeBytes === 52428800, r);
await call("preview_evaluate", { tabId: tab, expression: "new Promise(r => { let n = 0; const t = setInterval(() => { document.body.style.background = n % 2 ? 'red' : 'blue'; if (++n > 20) { clearInterval(t); r(n); } }, 50); })" });
r = await call("preview_recording_stop", { tabId: tab });
check("the recording is the thread's own file", !r.error && /attachments\/thread-live-/.test(r.data?.path) && fs.statSync(r.data.path).size === r.data.sizeBytes, r);
// Two calls on two tabs at once: neither waits for the other.
const at = performance.now();
const pair = await Promise.all([tab, second].map((tabId) => call("preview_evaluate", { tabId, expression: "new Promise(r => setTimeout(() => r(1), 1500))" })));
check("two tabs work at the same time", pair.every((p) => p.data?.value === 1) && performance.now() - at < 2700, [pair, performance.now() - at]);
r = await call("t3_preview_close", { tabId: second });
r = await call("t3_preview_list");
check("closing one leaves the other", r.data?.sessions?.length === 1 && r.data?.sessions?.[0]?.tabId === tab, r);
r = await call("preview_status", { tabId: second });
check("the closed one is gone", !r.error && r.data?.tabId === null, r);
r = await call("t3_preview_close", { tabId: tab });
r = await call("preview_snapshot");
check("nothing left to look at", r.error && /preview_open/.test(r.text), r);
console.log(`browser: ${failed === 0 ? "all passed" : `${failed} failed`}; ms: ${times.map(([n, ms]) => `${n.replace("preview_", "")} ${ms}`).join(", ")}`);
page.close();
process.exit(failed === 0 ? 0 : 1);
