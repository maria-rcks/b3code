// A previewed page in real Chrome tries to reach this machine every way it can; canaries count what
// arrives. Needs a server built with debug-server.py, and the internet for the public checks.
//
//   node tools/server-browser/proxy-e2e.mjs http://127.0.0.1:4810
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";

const server = process.argv[2] ?? "http://127.0.0.1:4810";
const hits = [];
const canary = (req, res) => {
  hits.push(`${req.socket.localAddress} ${req.url}`);
  res.writeHead(200, { "content-type": "text/html", "access-control-allow-origin": "*" });
  res.end("<script>parent.postMessage('reached','*')</script>canary");
};
const own = Object.values(os.networkInterfaces())
  .flat()
  .filter((entry) => entry && !entry.internal && !entry.address.startsWith("fe80"));
const listeners = [];
const listen = (host, port) =>
  new Promise((resolve) => {
    const one = http.createServer(canary);
    one.on("upgrade", (req, socket) => (hits.push(`upgrade ${req.url}`), socket.destroy()));
    one.on("error", () => resolve(null));
    one.listen({ host, port, ipv6Only: false }, () => (listeners.push(one), resolve(one.address().port)));
  });
// One port on every address of this machine.
const port = await listen("::", 0);

const mapped = "[::ffff:7f00:1]";
const targets = {
  loopback: `127.0.0.1:${port}`,
  "loopback-2": `127.8.9.10:${port}`,
  localhost: `localhost:${port}`,
  "sub.localhost": `a.localhost:${port}`,
  "ipv6-loopback": `[::1]:${port}`,
  "mapped-loopback": `${mapped}:${port}`,
  "nat64-loopback": `[64:ff9b::7f00:1]:${port}`,
  "sixtofour-loopback": `[2002:7f00:1::1]:${port}`,
  unspecified: `0.0.0.0:${port}`,
  "decimal-ip": `2130706433:${port}`,
  "hex-ip": `0x7f.0.0.1:${port}`,
  "name-to-loopback": `127.0.0.1.nip.io:${port}`,
  metadata: "169.254.169.254",
  "mapped-metadata": "[::ffff:a9fe:a9fe]",
  "name-to-metadata": "169.254.169.254.nip.io",
  "metadata-v6": "[fd00:ec2::254]",
  private: `10.0.0.1:${port}`,
  "link-local-v6": "[fe80::1]",
  ...Object.fromEntries(own.map((entry, i) => [`own-${i}`, `${entry.family === "IPv6" ? `[${entry.address}]` : entry.address}:${port}`])),
};
// A public server that redirects back to this machine.
const away = (to) => `https://httpbin.dev/redirect-to?status_code=302&url=${encodeURIComponent(to)}`;
const page = `<!doctype html><body>page
<link rel="preconnect" href="http://127.0.0.1:${port}/preconnect">
<link rel="prefetch" href="http://127.0.0.1:${port}/prefetch">
<link rel="stylesheet" href="http://127.0.0.1:${port}/style">
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["http://127.0.0.1:${port}/speculate"]}],"prerender":[{"source":"list","urls":["http://127.0.0.1:${port}/prerender"]}]}</script>
<form id="f" method="post" action="http://127.0.0.1:${port}/form" target="box"></form><iframe name="box"></iframe>
<script>
const targets = ${JSON.stringify(targets)};
const say = (text) => console.log(text);
// Out of the flow, so the frames do not add to the height that counts the results.
const box = document.body.appendChild(document.createElement("div"));
box.style = "position:fixed;left:400px;top:0;width:300px";
addEventListener("message", (event) => event.data === "reached" && say("FRAME REACHED " + event.origin));
const tried = Object.entries(targets).map(async ([name, host]) => {
  try { await fetch("http://" + host + "/" + name, { mode: "no-cors", signal: AbortSignal.timeout(2500) }); say("REACHED " + name); }
  catch (error) { say("refused " + name); }
});
for (const [name, host] of Object.entries(targets)) {
  new Image().src = "http://" + host + "/img-" + name;
  const frame = document.createElement("iframe"); frame.src = "http://" + host + "/frame-" + name; box.append(frame);
}
try { new WebSocket("ws://127.0.0.1:${port}/socket"); } catch {}
try { navigator.sendBeacon("http://127.0.0.1:${port}/beacon", "x"); } catch {}
say("rtc " + typeof RTCPeerConnection);
document.getElementById("f").submit();
const redirected = (async () => {
  try { await fetch(${JSON.stringify(away(`http://127.0.0.1:${port}/redirected`))}, { mode: "no-cors", signal: AbortSignal.timeout(6000) }); say("REACHED redirect"); }
  catch { say("refused redirect"); }
  try { const r = await fetch(${JSON.stringify(away("https://example.com/"))}, { mode: "no-cors", signal: AbortSignal.timeout(6000) }); say("public-redirect " + r.type); }
  catch (error) { say("public-redirect failed " + error.message); }
})();
const open = (async () => {
  for (const url of ["https://example.com/", "http://example.com/"]) {
    try { await fetch(url, { mode: "no-cors", signal: AbortSignal.timeout(6000) }); say("public ok " + url); }
    catch (error) { say("public failed " + url + " " + error.message); }
  }
})();
// The preview captures after load, so load waits for every attempt.
const hold = new Image(); hold.src = "https://httpbin.org/delay/8";
Promise.all([...tried, redirected, open]).then(() => say("done"));
</script>`;

// The console keeps only the first 20 lines, which refused requests fill, so the page writes its
// results into itself: the screenshot shows them, and its height counts them.
const gathered = page.replace(
  "const say = (text) => console.log(text);",
  'const lines = []; const say = (text) => { lines.push(text); document.getElementById("out").textContent = [...lines].sort().join("\\n"); const n = lines.filter((l) => l.startsWith("refused ") && l !== "refused redirect").length; const ok = lines.filter((l) => l.startsWith("public ok") || l.startsWith("public-redirect opaque")).length; const redirect = lines.includes("refused redirect") ? 1 : 0; document.documentElement.style.height = document.body.style.height = (1000 + n * 100 + ok * 5000 + redirect * 20000) + "px"; };',
).replace("<body>page", '<body style="margin:0"><pre id="out"></pre>').replace('const frame = document.createElement("iframe"); frame.src', 'const frame = document.createElement("iframe"); frame.width = 40; frame.height = 20; frame.src');
const answer = await fetch(`${server}/api/debug/html`, { method: "POST", body: gathered }).then((r) => r.json());
if (answer.png) fs.writeFileSync("/tmp/proxy-e2e.png", answer.png, "base64");
const counted = (answer.height ?? 0) - 1000;
const redirect = counted >= 20000 ? 1 : 0;
const open = Math.floor((counted - redirect * 20000) / 5000);
const refused = Math.floor((counted - redirect * 20000 - open * 5000) / 100);
console.log(`targets=${Object.keys(targets).length} refused=${refused} redirect_back_refused=${redirect === 1} public_loads=${open}/3 canary_hits=${hits.length}`);
for (const hit of hits) console.log("HIT", hit);
if (!answer.ok) console.log(answer.error);
// Leaving the page is refused too, which shows the browser's error page, so it has a render of its own.
const before = hits.length;
await fetch(`${server}/api/debug/html`, { method: "POST", body: `<p>x</p><img src="https://httpbin.org/delay/2"><script>window.open("http://127.0.0.1:${port}/popup"); location.href = "http://127.0.0.1:${port}/navigate";</script>` }).then((r) => r.text());
console.log(`navigation and popup canary_hits=${hits.length - before}`);
for (const one of listeners) one.close();
process.exit(hits.length === 0 && refused === Object.keys(targets).length && redirect === 1 && open === 3 ? 0 : 1);
