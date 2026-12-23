// The fake every host call reaches, from both implementations: an HTTP(S) proxy that answers each
// request itself, and the backend of the fake CLIs in bin/. It never connects anywhere.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import * as tls from "node:tls";

// Headers that depend on the HTTP client, not on the host code.
const NOISE = /^(host|connection|content-length|accept-encoding|accept-language|user-agent|traceparent|b3|sec-.*|proxy-.*|keep-alive|transfer-encoding)$/;

export async function startFake(dir) {
  const ssl = (...args) => cp.execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  ssl("req", "-x509", ...ec, "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=fake ca",
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  const contexts = new Map();
  const context = (host) => {
    if (!contexts.has(host)) {
      const n = contexts.size;
      fs.writeFileSync(path.join(dir, `${n}.ext`), `subjectAltName=DNS:${host}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nauthorityKeyIdentifier=keyid\n`);
      ssl("req", ...ec, "-keyout", `${n}.key`, "-out", `${n}.csr`, "-subj", `/CN=${host}`);
      ssl("x509", "-req", "-in", `${n}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", `${n + 2}`, "-days", "2", "-extfile", `${n}.ext`, "-out", `${n}.crt`);
      contexts.set(host, tls.createSecureContext({ key: fs.readFileSync(path.join(dir, `${n}.key`)), cert: fs.readFileSync(path.join(dir, `${n}.crt`)) }));
    }
    return contexts.get(host);
  };

  let replies = [];
  let log = [];
  const take = (kind, subject) => {
    const reply = replies.find((r) => {
      if (r.used && !r.repeat) return false;
      if ((r.stdout !== undefined || r.code !== undefined) !== (kind === "cli")) return false;
      const when = r.when ?? {};
      if (when.method && when.method !== subject.method) return false;
      if (when.body && !subject.body?.includes(when.body)) return false;
      return !when.match || subject.text.includes(when.match);
    });
    if (reply) reply.used = true;
    return reply;
  };

  const body = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });

  const answer = async (scheme, req, res) => {
    const url = req.url.startsWith("/") ? `${scheme}://${req.headers.host}${req.url}` : req.url;
    const text = await body(req);
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!NOISE.test(name)) headers[name] = value;
    if (headers.accept === "*/*") delete headers.accept;
    log.push({ kind: "http", method: req.method, url, headers, body: text });
    const reply = take("http", { method: req.method, text: url, body: text });
    if (!reply) return void res.writeHead(599).end("no reply for this request");
    // Lets requests sent beside this one arrive before a refusal cancels them.
    if (reply.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
    if (reply.drop) return void req.socket.destroy();
    // "times" repeats a text body, for answers past a size limit.
    if (reply.times) reply.body = reply.body.repeat(reply.times);
    const out = typeof reply.body === "string" || Buffer.isBuffer(reply.body) ? reply.body : reply.body === undefined ? "" : JSON.stringify(reply.body);
    const sent = { "content-type": typeof reply.body === "string" ? "text/plain" : "application/json", ...reply.headers, "content-length": Buffer.byteLength(out) };
    res.writeHead(reply.status ?? 200, sent).end(out);
  };

  const secure = http.createServer((req, res) => answer("https", req, res));
  const server = http.createServer(async (req, res) => {
    if (req.url !== "/__cli") return answer("http", req, res);
    const call = JSON.parse(await body(req));
    log.push({ kind: "cli", ...call });
    // `delay` lets requests sent beside this one arrive before its answer does.
    const reply = take("cli", { text: [call.program, ...call.argv].join(" "), body: call.stdin });
    if (reply?.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
    for (const [file, content] of Object.entries(reply?.files ?? {})) fs.writeFileSync(path.resolve(call.cwd, file), content);
    // "out": {arg, base64} writes the file the command was told to, for a CLI that answers in one.
    if (reply?.out) fs.writeFileSync(call.argv[call.argv.indexOf(reply.out.arg) + 1], Buffer.from(reply.out.base64, "base64"));
    // `pad: [text, count]` grows the output past a size limit; `base64` is output that is not text.
    const padding = reply?.pad ? reply.pad[0].repeat(reply.pad[1]) : "";
    const stdout = (typeof reply?.stdout === "object" ? JSON.stringify(reply.stdout) : (reply?.stdout ?? "")) + padding;
    res.end(JSON.stringify(reply ? { stdout, base64: reply.base64, stderr: reply.stderr ?? "", code: reply.code ?? 0 } : { stdout: "", stderr: "no reply for this command", code: 99 }));
  });
  server.on("connect", (req, socket, head) => {
    const host = req.url.split(":")[0];
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) socket.unshift(head);
    const wrapped = new tls.TLSSocket(socket, { isServer: true, secureContext: context(host), ALPNProtocols: ["http/1.1"] });
    wrapped.on("error", () => {});
    secure.emit("connection", wrapped);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    ca: path.join(dir, "ca.pem"),
    load(next) {
      replies = next.map((r) => ({ ...r }));
      log = [];
    },
    log: () => log,
    close: () => (server.closeAllConnections(), server.close()),
  };
}
