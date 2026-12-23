// The local pages the automation script drives, on two origins so that one frame is out of process.
import * as http from "node:http";

const main = (other) => `<!doctype html><html><head><title>E2E home</title></head><body>
<h1>Automation page</h1>
<nav><a href="/second">Second page</a> <a href="/second" target="_blank">Popup link</a>
<a href="/file.txt" download="report.txt">Download report</a></nav>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'submitted ' + this.name.value">
  <label>Name <input name="name" id="name" placeholder="Your name"></label>
  <label>Password <input type="password" id="secret" value="hunter2secret"></label>
  <label>Notes <textarea id="notes"></textarea></label>
  <label>Date <input type="date" id="date"></label>
  <label><input type="checkbox" id="agree"> I agree</label>
  <label>Color <select id="color"><option value="r">Red</option><option value="g">Green</option><option value="b">Blue</option></select></label>
  <label>Upload <input type="file" id="file" onchange="out.textContent = 'file ' + this.files[0].name + ' ' + this.files[0].size"></label>
  <button type="submit">Send</button>
  <button type="button" disabled>Never</button>
</form>
<div id="editor" contenteditable="true" aria-label="Editor" role="textbox">editable</div>
<div role="group" aria-label="Dialogs">
  <button onclick="alert('hello alert'); out.textContent = 'alerted'">Alert</button>
  <button onclick="out.textContent = 'confirm ' + confirm('sure?')">Confirm</button>
  <button onclick="out.textContent = 'prompt ' + prompt('who?', 'nobody')">Prompt</button>
</div>
<button id="later" onclick="setTimeout(() => { const b = document.createElement('button'); b.textContent = 'Appeared'; document.body.appendChild(b); }, 400)">Show later</button>
<button onclick="out.textContent = 'row one'">Row</button><button onclick="out.textContent = 'row two'">Row</button>
<button id="hidden" style="display:none">Hidden</button>
<div id="hover" onmouseenter="out.textContent = 'hovered'" style="width:120px;padding:10px;border:1px solid">Hover me</div>
<div id="covered" style="position:relative;width:140px"><button onclick="out.textContent = 'under'">Covered</button><div style="position:absolute;inset:0;background:rgba(0,0,0,.2)" id="shade"></div></div>
<div id="drag" draggable="true" style="width:80px;padding:8px;border:1px solid" ondragstart="event.dataTransfer.setData('text/plain','payload')">Drag me</div>
<div id="drop" style="width:120px;height:60px;border:1px dashed" ondragover="event.preventDefault()" ondrop="event.preventDefault(); out.textContent = 'dropped ' + event.dataTransfer.getData('text/plain')">Drop here</div>
<div id="scroller" style="height:60px;width:200px;overflow:auto"><div style="height:600px">scrolling</div></div>
<div id="keys" tabindex="0" onkeydown="out.textContent = 'key ' + [event.key, event.ctrlKey, event.shiftKey].join(',')">Key target</div>
<p id="out" aria-live="polite">nothing</p>
<shadow-host></shadow-host>
<iframe src="/frame" title="same frame" width="300" height="80"></iframe>
<iframe src="${other}/frame" title="cross frame" width="300" height="80"></iframe>
<div style="height:1200px"></div>
<button onclick="out.textContent = 'bottom clicked'">Bottom button</button>
<script>
  const out = document.getElementById("out");
  customElements.define("shadow-host", class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = '<button>Shadow button</button><input type="password" value="shadowpass9">';
      root.querySelector("button").onclick = () => { out.textContent = "shadow clicked"; };
    }
  });
  console.log("page loaded", { answer: 42 }, [1, 2]);
  console.warn("careful");
  console.log("masked echo hunter2secret");
  fetch("/missing").catch(() => {});
</script></body></html>`;

export const startPages = async () => {
  const listen = (handler, host) =>
    new Promise((resolve) => {
      const server = http.createServer(handler);
      server.listen(0, host, () => resolve(server));
    });
  let other;
  const handler = (request, response) => {
    const url = new URL(request.url, "http://x");
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      response.end(body);
    };
    if (url.pathname === "/") return send(200, main(other));
    if (url.pathname === "/second") return send(200, "<!doctype html><title>Second</title><h1>Second page</h1><a href='/'>Home</a>");
    if (url.pathname === "/frame") return send(200, "<!doctype html><button onclick=\"this.textContent='frame clicked'\">Frame button</button><input aria-label='Frame input' type='text'>");
    if (url.pathname === "/slow") return setTimeout(() => send(200, "<!doctype html><title>Slow</title>slow"), 1500);
    if (url.pathname === "/stall") return;
    if (url.pathname === "/redirect") return send(302, "", { location: "/second" });
    if (url.pathname === "/file.txt") return send(200, "report contents\n", { "content-type": "text/plain", "content-disposition": "attachment; filename=report.txt" });
    if (url.pathname === "/auth") {
      if (request.headers.authorization === "Basic dXNlcjpwYXNz") return send(200, "<title>In</title>signed in");
      return send(401, "who are you", { "www-authenticate": 'Basic realm="e2e"' });
    }
    if (url.pathname === "/title") return send(200, "<!doctype html><title>Before</title><script>setTimeout(() => { document.title = 'After' }, 200)</script>title");
    if (url.pathname === "/busy") return send(200, "<!doctype html><title>Busy</title><button onclick='for(;;){}'>Spin</button>");
    if (url.pathname === "/leave") return send(200, "<!doctype html><title>Leave</title><button onclick=\"addEventListener('beforeunload', e => e.preventDefault()); this.textContent='armed'\">Arm</button>");
    if (url.pathname === "/anim") return send(200, "<!doctype html><title>Anim</title><style>div{width:60px;height:60px;background:#c33;animation:m 2s linear infinite}@keyframes m{to{transform:translateX(900px)}}</style><div></div><h1>moving</h1>");
    if (url.pathname === "/favicon.ico") return send(404, "");
    return send(404, "<!doctype html><title>Missing</title>missing");
  };
  const first = await listen(handler, "127.0.0.1");
  const second = await listen(handler, "127.0.0.1");
  other = `http://localhost:${second.address().port}`;
  const origin = `http://127.0.0.1:${first.address().port}`;
  return {
    origin,
    other,
    port: first.address().port,
    close: () => {
      for (const server of [first, second]) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
};
