// File search of the TypeScript server against the candidate's, over the same folders.
//   node ranking.ts [--repos ~/t3code,~/blood-src] [--queries 120] [--verbose]
//   node ranking.ts --bench 100000          latency and server memory on a generated tree
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { startFakeApi } from "../lib/fakeApi.ts";
import { session } from "../lib/client.ts";
import { CHECKOUT, start, target } from "../lib/server.ts";
import { descendants } from "../lib/proc.ts";

const { values: args } = parseArgs({
  options: {
    repos: { type: "string", default: `${os.homedir()}/t3code,${os.homedir()}/blood-src` },
    queries: { type: "string", default: "120" },
    bench: { type: "string" },
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    verbose: { type: "boolean", default: false },
  },
});

let seed = 7;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

/** Queries shaped like what people type, cut from names that are really there. */
const queriesFor = (files: string[], count: number) => {
  const out: { query: string; kind?: "file" | "directory" }[] = [];
  const pick = () => files[random(files.length)]!;
  while (out.length < count) {
    const file = pick();
    const base = path.basename(file);
    const stem = base.replace(/\.[^.]*$/, "");
    const folder = path.basename(path.dirname(file));
    const shape = out.length % 10;
    let query = base;
    if (shape === 1) query = stem.slice(0, 3 + random(5));
    if (shape === 2) query = [...stem].filter((_, i) => i === 0 || random(2) === 0).join("");
    if (shape === 3) query = `${folder}/${stem.slice(0, 5)}`;
    if (shape === 4) query = `${folder.slice(0, 4)} ${stem.slice(0, 5)}`;
    if (shape === 5) query = `${stem.slice(0, 6)} *${path.extname(base)}`;
    if (shape === 6 && stem.length > 5) query = stem.slice(0, 2) + stem.slice(3);
    if (shape === 7) query = file.slice(-18);
    if (shape === 8) query = stem.slice(0, 1 + random(2));
    if (shape === 9) query = folder;
    query = query.trim();
    if (!query || query === ".") continue;
    out.push({ query, ...(shape === 9 ? { kind: "directory" as const } : shape === 1 ? { kind: "file" as const } : {}) });
  }
  return out;
};

/** The scores the TypeScript finder itself gives, to tell a different ranking from a tie broken differently. */
const { FileFinder } = createRequire(path.join(CHECKOUT, "apps/server/package.json"))("@ff-labs/fff-node");
const scorer = async (repo: string) => {
  const finder = FileFinder.create({ basePath: repo, disableMmapCache: true, disableContentIndexing: true, aiMode: false }).value;
  await finder.waitForIndexReady(30_000);
  await new Promise((r) => setTimeout(r, 2000));
  return async (q: { query: string; kind?: string }) => {
    const query = q.query.trim().replace(/^(?:[@/]|\.{1,2}(?=\/|$))+/, "").toLowerCase().replaceAll("[", "");
    const call = q.kind === "file" ? "fileSearch" : q.kind === "directory" ? "directorySearch" : "mixedSearch";
    // T3 Code's fff patch returns no scores for pages over 200.
    const { items, scores } = finder[call](query, { pageSize: 200 }).value;
    const out = new Map<string, number>();
    items.forEach((entry: any, i: number) => {
      const item = entry.item ?? entry;
      const directory = q.kind === "directory" || entry.type === "directory";
      const name = item.relativePath.replace(/\/$/, "");
      if (name) out.set(`${directory ? "d " : ""}${name}`, scores[i].total);
    });
    return out;
  };
};

const rssOf = (pid: number) => {
  let total = 0;
  for (const p of [pid]) {
    const match = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, "utf8"));
    total += match ? Number(match[1]) : 0;
  }
  return Math.round(total / 1024);
};

const quantile = (values: number[], q: number) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]!;

const api = await startFakeApi();
const boot = async (name: string) => {
  const server = await start(target(name), api.port);
  const { rpc } = await session(server);
  return { server, rpc };
};
const search = async (side: Awaited<ReturnType<typeof boot>>, cwd: string, q: { query: string; kind?: string }, limit = 20) => {
  const started = performance.now();
  const result = await side.rpc.call("projects.searchEntries", { cwd, limit, ...q });
  return { ms: performance.now() - started, paths: result.entries.map((e: any) => `${e.kind === "directory" ? "d " : ""}${e.path}`) as string[] };
};

const sides = [await boot(args.reference!), await boot(args.candidate!)] as const;
try {
  if (args.bench) {
    const count = Number(args.bench);
    const tree = path.join(os.tmpdir(), `t3-tree-${count}`);
    if (!fs.existsSync(path.join(tree, ".git"))) {
      const words = ["app", "core", "server", "client", "model", "view", "route", "store", "util", "test", "index", "config", "auth", "stream", "panel", "thread"];
      fs.rmSync(tree, { recursive: true, force: true });
      fs.mkdirSync(tree, { recursive: true });
      for (let i = 0; i < count; i++) {
        const dir = path.join(tree, words[random(words.length)]!, `${words[random(words.length)]}${random(20)}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${words[random(words.length)]}-${words[random(words.length)]}${i}.ts`), "x\n");
      }
      spawnSync("git", ["init", "-q"], { cwd: tree });
      spawnSync("git", ["add", "."], { cwd: tree });
      spawnSync("git", ["-c", "user.name=b", "-c", "user.email=b@t3.codes", "commit", "-qm", "init"], { cwd: tree });
    }
    const files = spawnSync("git", ["ls-files"], { cwd: tree, encoding: "utf8", maxBuffer: 1 << 28 }).stdout.split("\n").filter(Boolean);
    const queries = queriesFor(files, 60);
    for (const side of sides) {
      const name = side.server.target.name;
      const before = rssOf(side.server.pid);
      const first = await search(side, tree, { query: "index" });
      await new Promise((r) => setTimeout(r, 3000));
      const times: number[] = [];
      for (let round = 0; round < 3; round++) for (const q of queries) times.push((await search(side, tree, q)).ms);
      const after = rssOf(side.server.pid);
      const slow: { ms: number; q: string }[] = [];
      for (const [i, q] of queries.entries()) slow.push({ ms: times[i]!, q: `${q.query}${q.kind ? ` (${q.kind})` : ""}` });
      if (args.verbose) console.log("  slowest", slow.toSorted((a, b) => b.ms - a.ms).slice(0, 8).map((s) => `${JSON.stringify(s.q)} ${s.ms.toFixed(0)}`).join(", "));
      const kids = descendants(side.server.pid).length;
      console.log(`${name}: first ${first.ms.toFixed(0)}ms  p50 ${quantile(times, 0.5).toFixed(1)}ms  p95 ${quantile(times, 0.95).toFixed(1)}ms  max ${quantile(times, 1).toFixed(1)}ms  rss ${before} -> ${after} MB (+${after - before})  children ${kids}`);
    }
  } else {
    for (const repo of args.repos!.split(",")) {
      const files = spawnSync("git", ["ls-files"], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28 }).stdout.split("\n").filter((f) => f && !f.startsWith(".repos/"));
      const queries = queriesFor(files, Number(args.queries));
      for (const side of sides) await search(side, repo, { query: "a" });
      await new Promise((r) => setTimeout(r, 4000));
      let overlap = 0;
      let top1 = 0;
      let identical = 0;
      let top5 = 0;
      let asGood = 0;
      const score = await scorer(repo);
      const worst: { share: number; query: string; ts: string[]; blood: string[] }[] = [];
      for (const q of queries) {
        const a = (await search(sides[0], repo, q)).paths;
        const b = (await search(sides[1], repo, q)).paths;
        const share = a.length === 0 && b.length === 0 ? 1 : a.filter((p) => b.includes(p)).length / Math.max(a.length, b.length);
        overlap += share;
        const scores = await score(q);
        const floor = a.length ? Math.min(...a.map((p) => scores.get(p) ?? Infinity)) : 0;
        const good = b.filter((p) => a.includes(p) || (scores.get(p) ?? -Infinity) >= floor).length;
        const fair = b.length === 0 ? (a.length === 0 ? 1 : 0) : good / Math.max(a.length, b.length);
        asGood += fair;
        if (a[0] === b[0]) top1++;
        if (a.slice(0, 5).join() === b.slice(0, 5).join()) top5++;
        if (a.join() === b.join()) identical++;
        worst.push({ share: fair, query: `${q.query}${q.kind ? ` (${q.kind})` : ""}`, ts: a, blood: b });
      }
      const n = queries.length;
      console.log(`${repo}: ${files.length} files, ${n} queries: top-20 overlap ${((100 * overlap) / n).toFixed(1)}%  same first ${top1}/${n}  same top five in order ${top5}/${n}  identical top twenty ${identical}/${n}`);
      console.log(`  top-20 overlap counting fff score ties as equal: ${((100 * asGood) / n).toFixed(1)}%`);
      for (const w of worst.filter((w) => w.share < 1).toSorted((x, y) => x.share - y.share).slice(0, args.verbose ? 6 : 0))
        console.log(`  ${w.share.toFixed(2)} ${JSON.stringify(w.query)}\n     ts    ${w.ts.slice(0, 6).join(" | ")}\n     blood ${w.blood.slice(0, 6).join(" | ")}
     counts ${w.ts.length} vs ${w.blood.length}; only ts: ${w.ts.filter((p) => !w.blood.includes(p)).slice(0, 4).join(" | ")}
     only blood: ${w.blood.filter((p) => !w.ts.includes(p)).slice(0, 4).join(" | ")}`);
    }
  }
} finally {
  for (const side of sides) {
    side.rpc.close();
    await side.server.stop();
  }
  api.stop();
}
