// node compare.mjs <deflate-compare binary> [messages.json|--reconnect] [folder of files]: sizes and time of one connection's messages against
// zlib at its defaults, which is what `ws` uses, and both ways across: each side restores what the other wrote.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

const [binary, source, folder] = process.argv.slice(2);
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "deflate-")), "in");
const frame = (list) =>
  Buffer.concat(list.flatMap((b) => [Buffer.from(Uint32Array.of(b.length).buffer), b]));
const unframe = (all) => {
  const list = [];
  for (let at = 0; at < all.length; ) {
    const n = all.readUInt32LE(at);
    list.push(all.subarray(at + 4, at + 4 + n));
    at += 4 + n;
  }
  return list;
};
const run = (list, ...mode) => {
  fs.writeFileSync(file, frame(list));
  const us = Number(execFileSync(binary, [file, ...mode], { encoding: "utf8" }));
  return { us, list: unframe(fs.readFileSync(`${file}.out`)) };
};
const TRAILER = Buffer.from([0, 0, 0xff, 0xff]);
const through = async (stream, list) => {
  const out = [];
  let parts = [];
  stream.on("data", (d) => parts.push(d));
  for (const b of list) {
    stream.write(b);
    await new Promise((resolve, reject) => {
      stream.once("error", reject);
      stream.flush(zlib.constants.Z_SYNC_FLUSH, () => {
        stream.removeListener("error", reject);
        resolve();
      });
    });
    out.push(Buffer.concat(parts));
    parts = [];
  }
  return out;
};
const same = (a, b, what) => {
  if (a.length !== b.length || a.some((x, i) => !x.equals(b[i]))) throw new Error(`${what} differ`);
};

const bodies = (name, list) => {
  const from = performance.now();
  const theirs = list.map((b) =>
    zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }),
  );
  const us = Math.round((performance.now() - from) * 1000);
  const ours = run(list, "brotli");
  same(ours.list.map((b) => zlib.brotliDecompressSync(b)), list, `${name}: brotli`);
  const sum = (l) => l.reduce((s, b) => s + b.length, 0);
  console.log(`brotli ${name.padEnd(28)} ${String(list.length).padStart(5)} ${String(sum(list)).padStart(9)} B  theirs ${String(sum(theirs)).padStart(8)} B ${String(us).padStart(8)} us  ours ${String(sum(ours.list)).padStart(8)} B ${String(ours.us).padStart(8)} us`);
};

const messages = async (name, texts) => {
  const list = texts.map((t) => Buffer.from(t));
  bodies(name, list);
  const from = performance.now();
  const theirs = (await through(zlib.createDeflateRaw(), list)).map((b) => b.subarray(0, -4));
  const zlibUs = Math.round((performance.now() - from) * 1000);
  const ours = run(list);
  const parked = run(list, "park");
  for (const r of [ours, parked])
    same(await through(zlib.createInflateRaw(), r.list.map((b) => Buffer.concat([b, TRAILER]))), list, `${name}: ours through zlib`);
  same(run(theirs, "restore").list, list, `${name}: zlib's through ours`);
  same(run(ours.list, "restore").list, list, `${name}: ours through ours`);
  const sum = (l) => l.reduce((s, b) => s + b.length, 0);
  const worse = ours.list.filter((b, i) => b.length > theirs[i].length).length;
  console.log(
    `${name.padEnd(28)} ${String(list.length).padStart(5)} msgs ${String(sum(list)).padStart(9)} B  zlib ${String(sum(theirs)).padStart(8)} B ${String(zlibUs).padStart(7)} us  ours ${String(sum(ours.list)).padStart(8)} B ${String(ours.us).padStart(7)} us  parked ${String(sum(parked.list)).padStart(8)} B ${String(parked.us).padStart(7)} us  larger ${worse}`,
  );
};

// A fresh compression window per client, as in harness/bench/scenarios.ts.
// Synthetic shell, status and ten thread snapshots, with the same items in both views.
if (source === "--reconnect") {
  for (let sample = 0; sample < 24; sample++) {
    let state = 90210 + sample;
    const hex = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0).toString(16).padStart(8, "0");
    const id = () => [hex(), hex(), hex(), hex()].join("").replace(/(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
    const frameText = (requestId, value) => JSON.stringify({ _tag: "Chunk", requestId: String(requestId), values: [value] });
    const projectId = id(), snapshots = [], threads = [];
    for (let n = 0; n < 10; n++) {
      const threadId = id(), runId = id(), attemptId = id();
      const createdAt = new Date(1700000000000 + sample * 50000 + n * 1777).toISOString();
      const updatedAt = new Date(Date.parse(createdAt) + 321).toISOString();
      const thread = {
        id: threadId, projectId, title: "Say hello. bench-run-" + n,
        modelSelection: { providerInstanceId: "claude", model: "synthetic" },
        runtimeMode: "full-access", interactionMode: "default", createdAt, updatedAt,
        archivedAt: null, branch: null, worktreePath: null, deletedAt: null,
      };
      threads.push(thread);
      const runs = [{ id: runId, threadId, createdAt, updatedAt, status: "completed", latestAttemptId: attemptId }];
      const attempts = [{ id: attemptId, threadId, runId, providerSessionId: id(), startedAt: createdAt, completedAt: updatedAt, status: "completed" }];
      const messages = ["user", "assistant"].map((role, i) => ({
        id: id(), threadId, runId, role, text: i ? "Hello!" : thread.title, streaming: false,
        attachments: [], createdAt: i ? updatedAt : createdAt, updatedAt,
      }));
      const turnItems = Array.from({ length: 15 }, (_, ordinal) => ({
        id: id(), threadId, runId, attemptId, ordinal, kind: ordinal % 2 ? "message" : "activity",
        createdAt, updatedAt, providerItemId: id(), payload: messages[ordinal % 2],
      }));
      const visibleTurnItems = turnItems.map((item) => ({ threadId, origin: "local", item }));
      const projection = { thread, runs, attempts, messages, activities: [], plans: [], turnItems, visibleTurnItems, updatedAt };
      snapshots.push(
        frameText(n + 3, { kind: "snapshot", snapshotSequence: 200, projection, historyCursor: null, hasMoreHistory: false, latestLocalTurnOrdinal: 1 }),
        frameText(n + 3, { kind: "synchronized", sequence: 200 }),
      );
    }
    await messages("reconnect-" + sample, [
      frameText(1, { kind: "snapshot", snapshotSequence: 200, projects: [{ id: projectId, cwd: "/tmp/project" }], threads }),
      frameText(1, { kind: "synchronized", sequence: 200 }),
      frameText(2, { branch: "main", cwd: "/tmp/project", changes: [] }),
      ...snapshots,
    ]);
  }
} else if (source) {
  const all = JSON.parse(fs.readFileSync(source, "utf8"));
  for (const [name, texts] of Object.entries(all)) await messages(name, texts);
}
// Shapes the captured messages do not have.
let seed = 7;
const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) / 2 ** 24;
const word = () => Math.floor(random() * 2 ** 24).toString(36);
await messages("empty and tiny", ["", "a", "", '{"_tag":"Pong"}', '{"_tag":"Pong"}', "ab", "abc", "abcd"]);
await messages("one byte repeated", ["x".repeat(400_000), "x".repeat(300), "x"]);
await messages("random text", Array.from({ length: 40 }, () => Array.from({ length: 1 + random() * 9000 }, word).join(" ")));
await messages("small updates", Array.from({ length: 800 }, (_, i) => `{"_tag":"Chunk","requestId":"7","values":[{"sequence":${i},"id":"${word()}-${word()}","text":"${word()} ${word()}"}]}`));
await messages("window edges", Array.from({ length: 60 }, (_, i) => word() + "q".repeat(32_700 + i * 3) + word()));
if (folder)
  for (const end of [".js", ".css", ".wasm", ".html", ".json", ".svg"]) {
    const files = fs.readdirSync(folder, { recursive: true }).filter((f) => f.endsWith(end));
    if (files.length) bodies(end, files.map((f) => fs.readFileSync(path.join(folder, f))));
  }
