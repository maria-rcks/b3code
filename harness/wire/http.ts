// HTTP answers of two servers over the same static bundle: status, the headers compression touches, and the body.
//   node wire/http.ts [--servers ts-bundle,blood]
import * as fs from "node:fs";
import * as nodeHttp from "node:http";
import * as path from "node:path";
import { parseArgs } from "node:util";
import * as zlib from "node:zlib";

import { session } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { CHECKOUT, removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({ options: { servers: { type: "string", default: "ts-bundle,blood" } } });
const dist = path.join(CHECKOUT, "apps/web/dist");
const assets = fs.readdirSync(path.join(dist, "assets"));
const biggest = (end: string) =>
  assets
    .filter((f) => f.endsWith(end))
    .map((f) => [fs.statSync(path.join(dist, "assets", f)).size, f] as const)
    .sort((a, b) => b[0] - a[0])[0]![1];
const asks: Array<[string, string, Record<string, string>]> = [];
for (const accept of ["gzip, deflate, br, zstd", "gzip", "deflate", "identity", "br;q=0, *;q=0.5", "gzip;q=9", ""])
  asks.push(["GET", `/assets/${biggest(".css")}`, { "accept-encoding": accept }]);
for (const file of ["/", "/some/page", `/assets/${biggest(".js")}`, `/assets/${biggest(".wasm")}`, "/icon-512x512.png", "/manifest.webmanifest", "/third-party-licenses.json", "/.well-known/t3/environment", "/api/auth/session", "/api/nope", "/../x", "/%zz", "/a%00b.js", "/a%2fb.js", "/..%2fx.js", "/a//b.js", "/%2e%2e/x.js", "/a%5cb.js", "/.env", "/assets/", "/index.html", "/nope.js", "/a b", "/?q=%zz", "//x", "/api/%zz", "/api/assets/%zz/x", "/oauth/nope", "/.well-known/nope"])
  asks.push(["GET", file, { "accept-encoding": "gzip, deflate, br" }]);
asks.push(["HEAD", `/assets/${biggest(".js")}`, { "accept-encoding": "br" }]);
asks.push(["GET", `/assets/${biggest(".css")}`, { "if-none-match": "*", "accept-encoding": "br" }]);
asks.push(["OPTIONS", "/api/auth/session", { "access-control-request-method": "GET", origin: "http://a.b" }]);

const ask = (origin: string, method: string, url: string, headers: Record<string, string>, token: string) =>
  new Promise<any>((resolve, reject) => {
    const from = performance.now();
    const { hostname, port } = new URL(origin);
    const request = nodeHttp.request({ hostname, port, method, path: url, headers: { ...headers, authorization: `Bearer ${token}` } }, (r) => {
      const parts: Buffer[] = [];
      r.on("data", (d) => parts.push(d));
      r.on("end", () => {
        const raw = Buffer.concat(parts);
        const coding = r.headers["content-encoding"];
        const plain =
          raw.length === 0 ? raw : coding === "br" ? zlib.brotliDecompressSync(raw) : coding === "gzip" ? zlib.gunzipSync(raw) : coding === "deflate" ? zlib.inflateSync(raw) : raw;
        const pick = ["content-type", "content-encoding", "vary", "cache-control", "etag", "last-modified", "access-control-allow-origin", "location"];
        resolve({
          seen: {
            status: r.statusCode,
            // File times: each server may serve its own copy.
            ...Object.fromEntries(pick.map((k) => [k, k === "last-modified" ? !!r.headers[k] : r.headers[k]?.replace(/-[0-9a-f]+"$/, '-<time>"')])),
            plain: plain.length,
            text: plain.length < 300 ? plain.toString() : undefined,
          },
          wire: raw.length,
          ms: performance.now() - from,
          plain,
        });
      });
      r.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });

const api = await startFakeApi();
const names = args.servers.split(",");
const rows: Record<string, any[]> = {};
for (const name of names) {
  const server = await start(target(name), api.port, { env: { T3CODE_STATIC_DIR: dist } });
  try {
    const { token, rpc } = await session(server);
    rows[name] = [];
    for (const [method, url, headers] of asks) rows[name]!.push(await ask(server.origin, method, url, headers, token).catch((e) => ({ seen: { failed: e.message } })));
    rpc.close();
  } finally {
    await server.stop();
    removeRoot(server);
  }
}
api.stop();
let differ = 0;
asks.forEach(([method, url, headers], i) => {
  const [a, b] = names.map((n) => rows[n]![i]);
  const same = JSON.stringify(a.seen) === JSON.stringify(b.seen) && (a.plain?.length < 300 || Buffer.compare(a.plain, b.plain) === 0 || url.startsWith("/api/"));
  if (!same) differ++;
  console.log(`${same ? "same  " : "DIFFER"} ${method} ${url} ${JSON.stringify(headers)}  ${a.wire} B ${a.ms?.toFixed(0)} ms | ${b.wire} B ${b.ms?.toFixed(0)} ms`);
  if (!same) console.log(`   ${JSON.stringify(a.seen)}\n   ${JSON.stringify(b.seen)}`);
});
console.log(`${asks.length} requests, ${differ} differ`);
process.exit(differ ? 1 : 0);
