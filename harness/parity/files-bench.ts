// File-serving throughput of signed asset URLs: node parity/files-bench.ts <server>...
import * as fs from "node:fs";
import * as http from "node:http";

import { target } from "../lib/server.ts";
import { Side } from "./core.ts";
import { pattern, raw } from "./steps/assets.ts";

const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve, reject) => {
    http
      .get(url, { agent, headers }, (response) => {
        let bytes = 0;
        response.on("data", (chunk) => (bytes += chunk.length));
        response.on("end", () => (response.statusCode! < 300 ? resolve(bytes) : reject(new Error(`${response.statusCode}`))));
      })
      .on("error", reject);
  });

const cpu = (pid: number) => {
  const fields = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
  return (Number(fields[11]) + Number(fields[12])) * 10;
};
const rss = (pid: number) => Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024;

for (const name of process.argv.slice(2)) {
  const side = new Side(target(name));
  await side.boot();
  const pid = (side.server as any).pid ?? (side.server as any).child?.pid;
  const rpc = await side.rpc();
  const dir = side.path("bench");
  const mint = async (file: string, bytes: number) => {
    side.write(`${dir}/${file}`, pattern(bytes, 5));
    const exit: any = await rpc.request("assets.createUrl", { resource: { _tag: "media-file", threadId: "x", path: `${dir}/${file}` } }).done;
    return side.server.origin + exit.value.relativeUrl;
  };
  const image = await mint("small.png", 40 * 1024);
  const video = await mint("video.mp4", 16 * 1024 * 1024);
  const huge = await mint("huge.mp4", 200 * 1024 * 1024);
  const run = async (label: string, concurrency: number, seconds: number, one: () => Promise<number>) => {
    const before = pid ? cpu(pid) : 0;
    const until = Date.now() + seconds * 1000;
    let requests = 0;
    let bytes = 0;
    const started = Date.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (Date.now() < until) {
          bytes += await one();
          requests++;
        }
      }),
    );
    const took = (Date.now() - started) / 1000;
    const used = pid ? cpu(pid) - before : 0;
    console.log(
      `${name} ${label}: ${(requests / took).toFixed(0)} req/s ${(bytes / took / 1048576).toFixed(0)} MiB/s cpu ${((used / (took * 1000)) * 100).toFixed(0)}% ${((used * 1000) / requests).toFixed(0)}us/req peak rss ${pid ? rss(pid).toFixed(0) : "?"} MiB`,
    );
  };
  await run("40KiB image x8", 8, 4, () => get(image));
  await run("64KiB range x8", 8, 4, () => get(video, { range: "bytes=1048576-1114111" }));
  await run("16MiB file x4", 4, 5, () => get(video));
  await run("200MiB file x1", 1, 5, () => get(huge));
  await side.close();
}
process.exit(0);
