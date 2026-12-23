// A four second recording on each server, checked with ffprobe; a frame of each goes to /tmp.
// Both servers need the test route (debug-server.py, ts-debug-route.py).
//
//   node tools/server-browser/recording.mjs
import { execFileSync } from "node:child_process";
import * as http from "node:http";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = http.createServer((q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end('<title>anim</title><body style="margin:0"><canvas id=c width=800 height=600></canvas><script>let n=0;const x=c.getContext("2d");(function f(){n++;x.fillStyle="hsl("+n*3%360+",80%,50%)";x.fillRect(0,0,800,600);x.fillStyle="#000";x.font="80px sans-serif";x.fillText(n,100,200);requestAnimationFrame(f)})()</script>'); });
await new Promise((r) => pages.listen(0, "127.0.0.1", r));
for (const [name, base] of [["ts", "http://127.0.0.1:4811"], ["blood", "http://127.0.0.1:4810"]]) {
  
  const thread = "rec-" + name + Date.now();
  const q = async (operation, input = {}) => (await fetch(base + "/api/debug/browser", { method: "POST", body: JSON.stringify({ threadId: thread, agent: "a", operation, input, timeoutMs: 120000 }), headers: { "content-type": "application/json" } })).json();
  await q("open", { url: `http://127.0.0.1:${pages.address().port}/`, open: false });
  const opened = await q("status"); const started = await q("recordingStart"); if (!started.ok) console.log(name, "start", JSON.stringify(started).slice(0, 600), JSON.stringify(opened).slice(0, 300));
  await sleep(4000);
  const stopped = await q("recordingStop");
  const file = stopped.result?.path;
  const probe = file ? JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,nb_read_frames:format=duration", "-of", "json", file])) : stopped;
  console.log(name, stopped.result?.sizeBytes, JSON.stringify(probe.streams?.[0] ?? probe), "duration", probe.format?.duration);
  if (file) execFileSync("ffmpeg", ["-y", "-v", "error", "-ss", "2", "-i", file, "-frames:v", "1", `/tmp/rec-${name}.png`]);
}
pages.close();
