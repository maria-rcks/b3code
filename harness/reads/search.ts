// node reads/search.ts <database>... [--time] [--find]: `searchThreads`, and with `--find` `searchThread`
// and `searchThreadStream`, of both servers on copies of each database. Compares every answer and frame as
// JSON and by size; `--time` measures p50 and p99 instead. `T3_BLOOD` names the Blood binary, `T3_TS` the
// TypeScript one. `--moving` leaves sequences out, for a database the servers still write to after they
// start. `searchSeed.mjs` makes databases with something to find.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { now, sleep } from "../lib/clock.ts";
import { exchange, Rpc } from "../lib/rpc.ts";
import { makeRepo, removeRoot, start, target } from "../lib/server.ts";
import { median, percentile, round } from "../lib/stats.ts";

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
if (files.length === 0) throw new Error("usage: node reads/search.ts <database>... [--time] [--find] [--moving]");
const env = { T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0" };
const tsName = process.env.T3_TS ?? "ts-src";
const time = args.includes("--time"), find = args.includes("--find"), moving = args.includes("--moving");

const databaseOf = (root: string) => path.join(root, "base/userdata/statev2.sqlite");
const homeFor = (database: string) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3search-"));
  fs.mkdirSync(path.join(root, "base/userdata"), { recursive: true });
  fs.mkdirSync(path.join(root, "home"));
  makeRepo(path.join(root, "project"));
  fs.copyFileSync(database, databaseOf(root), fs.constants.COPYFILE_FICLONE);
  return root;
};

const canon = (v: any): any =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, moving && k === "snapshotSequence" ? 0 : canon(v[k])])) : v;
const difference = (a: any, b: any, at = ""): string | null => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b))
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference(a[k], b[k], `${at}.${k}`);
      if (found) return found;
    }
  return `${at}: ts ${JSON.stringify(a)?.slice(0, 300)} blood ${JSON.stringify(b)?.slice(0, 300)}`;
};

const QUERIES = [
  "sidebar", "Sidebar crash", "fix sidebar", "crash sidebar fix", '"fix the sidebar"', '"sidebar crash"', "“sidebar on two”", '"lakebed perf"', '"sidebar"', '"side"',
  "resume", "résumé", "RÉSUMÉ", "re\u0301sume\u0301", "fermée", "fermee", "café", "cafe", "łódź", "lodz", "Đà", "da nang", "nẵng", "istanbul", "İstanbul",
  "検索", "日本", "テスト", "검색", "한국어", "线性代数", "搜索", "ОШИБКА", "ошибка", "किताब", "शक्ति", "ภาษา", "го сервера",
  "fi", "a", "ts", "VS", "vs code", "vscode", "in the", "the", "of", "sidebar in", "x sidebar", "fix it", "mov", "ing",
  "7cafe52", "0d1e2f3", "cafe52", "don't", "don’t touch", "julius's", ".ts", "index.ts", "docs/plans", "main.ts:42", "t3/fix", "t3-abcd", "node server.js",
  "zzzzzz", "qwertyuiop asdf", '"no such phrase here"', "👩‍👩‍👧‍👦", "🦀", "🇺🇸", "⚠️ warning", "tok_SECRET", "withheld", "SECRET-1", "quoted sidebar", "look here",
  "githbu", "sidebra", "lakebde perf", "jsonschema", "JSON", "schema", "httpserver", "gomod", "in thread", "inth", "#107", "107", "pr 107", "acme/app#107", "https://github.com/acme/app/pull/107", "pull request 114",
  '"', '""', "' '", "\"a\"", "*", "NEAR(", 'say "hi" now', "a\"b", "pinned: true", "( )", "%", "first step", "bold sidebar", "hidden crash", "answer in a card", "attached files", "New thread 4", "web app", "lakebed sidebar",
].filter((q) => q.trim().length >= 2);
const PROJECTS = [undefined, ["p-lakebed"], ["p-web", "p-ja"], ["nobody"], []];

const threadCases = () => {
  const cases: Array<[string, object]> = [];
  const before = "2026-11-10T00:00:00.000Z";
  for (const [i, query] of QUERIES.entries()) {
    cases.push([query, { query }], [`${query} older`, { query, olderSettledBefore: before }], [`${query} titles`, { query, olderSettledBefore: "2030-01-01T00:00:00.000Z", titlesOnly: true }]);
    const projectIds = PROJECTS[1 + (i % 4)];
    cases.push([`${query} in ${projectIds}`, { query, projectIds, limit: 1 + (i % 50), olderSettledBefore: before, environmentLabel: i % 2 ? "Crash laptop" : "Home" }]);
  }
  cases.push(["no query", {}], ["one letter", { query: "x" }], ["spaces", { query: "   " }], ["limit 0", { query: "sidebar", limit: 0 }], ["limit 51", { query: "sidebar", limit: 51 }], ["limit 1.5", { query: "sidebar", limit: 1.5 }], ["long", { query: "sidebar ".repeat(80) }], ["titles without a cursor", { query: "sidebar", titlesOnly: true }]);
  return cases;
};
const findCases = (ids: string[], entries: Map<string, string[]>) => {
  const cases: Array<[string, object]> = [];
  for (const [i, threadId] of ids.entries()) {
    for (const [k, query] of QUERIES.entries()) {
      if (ids.length > 12 && (i + k) % 5) continue;
      cases.push([`${threadId} ${query}`, { threadId, query }]);
      const own = entries.get(threadId) ?? [];
      const entryId = own[(i * 7 + k * 3) % Math.max(1, own.length)] ?? "nobody";
      const more = [{ index: k % 7 }, { index: 100000 }, { offset: -1 }, { offset: 3 }, { start: { entryId, occurrence: k % 3 } }, { start: { entryId, occurrence: 0 }, offset: 1 }, { start: { entryId: "nobody", occurrence: 2 } }, { theme: "dark" }, { skills: [{ name: "fix", displayName: "Fix Things" }] }][k % 9]!;
      cases.push([`${threadId} ${query} ${JSON.stringify(more)}`, { threadId, query, ...more }]);
    }
  }
  cases.push(["nobody", { threadId: "nobody", query: "sidebar" }], ["no query", { threadId: ids[0] }], ["empty query", { threadId: ids[0], query: "" }], ["bad index", { threadId: ids[0], query: "a", index: -1 }]);
  return cases;
};

let failures = 0;
for (const file of files) {
  // A first TypeScript start repairs what a crash would have left, so both servers read the same rows.
  // The copy keeps every rowid, which the search index points at.
  const root = homeFor(file);
  const first = await start(target(tsName), 9, { root, env });
  for (let last = -1, since = now(), from = now(); now() - since < 3_000 && now() - from < 120_000; await sleep(200)) {
    const db = new DatabaseSync(databaseOf(root), { readOnly: true });
    const at = Number(Object.values(db.prepare("SELECT MAX(sequence) FROM orchestration_events").get()!)[0]);
    db.close();
    if (at !== last) [last, since] = [at, now()];
  }
  await first.stop();
  const settled = new DatabaseSync(databaseOf(root));
  settled.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const ids = settled.prepare("SELECT thread_id t FROM orchestration_v2_projection_threads ORDER BY (SELECT COUNT(*) FROM orchestration_v2_projection_turn_items i WHERE i.thread_id = t) DESC, t LIMIT ?").all(time ? 8 : 40).map((r: any) => r.t);
  const entries = new Map<string, string[]>();
  for (const id of ids) entries.set(id, settled.prepare("SELECT COALESCE(json_extract(payload_json, '$.messageId'), turn_item_id) e FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal").all(id).map((r: any) => r.e));
  settled.close();
  const servers = await Promise.all([tsName, "blood"].map((name) => start(target(name), 9, { root: homeFor(databaseOf(root)), env })));
  const clients = await Promise.all(servers.map(async (server) => Rpc.connect(server.origin, await exchange(server.origin, server.credential))));
  removeRoot(first);

  const ask = async (rpc: (typeof clients)[number], method: string, payload: object) => {
    const frames: any[] = [];
    let bytes = 0, counted = "";
    const from = performance.now();
    let firstMs = 0;
    const exit = await rpc.request(method, payload, (value, frame) => {
      if (frames.length === 0) firstMs = performance.now() - from;
      frames.push(value);
      // One frame can carry several values.
      if (frame !== counted) bytes += frame.length;
      counted = frame;
    }).done;
    const ms = performance.now() - from;
    // A failure's cause is worded by a different program, and so are defects.
    const value = JSON.parse(JSON.stringify(exit._tag === "Success" ? { value: exit.value } : { failed: exit.cause.map((c: any) => ({ ...c, error: c.error && { ...c.error, cause: undefined }, defect: c.defect && "defect" })) }));
    return { value: { ...value, frames }, bytes: exit._tag === "Success" ? bytes + JSON.stringify(exit.value ?? null).length : 0, ms, firstMs };
  };
  const methods = find ? ["orchestration.searchThread", "orchestration.searchThreadStream"] : ["orchestration.searchThreads"];
  const cases = find ? findCases(ids, entries) : threadCases();
  if (time) {
    for (const method of methods) {
      const spent: number[][] = [[], []], early: number[][] = [[], []];
      const slowest: Array<[number, string]>[] = [[], []];
      for (let r = 0; r < (find ? 1 : 3); r++)
        for (const [name, payload] of cases)
          // One server at a time, so they do not take the processor from each other.
          for (const [k, client] of clients.entries()) {
            const got = await ask(client, method, payload);
            spent[k]!.push(got.ms), early[k]!.push(got.firstMs), slowest[k]!.push([got.ms, name]);
          }
      for (const [k, list] of spent.entries())
        console.log(path.basename(file), method, k ? "blood" : tsName, "p50", round(median(list)), "p99", round(percentile(list, 99)), "ms", method.endsWith("Stream") ? `first frame p50 ${round(median(early[k]!))}` : "", "slowest", slowest[k]!.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([ms, name]) => `${name} ${round(ms)}`).join(", "));
    }
  } else {
    let same = 0, found = 0;
    const bytes = [0, 0];
    for (const method of methods)
      for (const [name, payload] of cases) {
        const [a, b] = await Promise.all(clients.map((client) => ask(client, method, payload)));
        const wrong = difference(canon(a!.value), canon(b!.value)) ?? (b!.bytes > a!.bytes ? `bytes: ts ${a!.bytes} blood ${b!.bytes}` : null);
        bytes[0]! += a!.bytes, (bytes[1]! += b!.bytes);
        if (a!.value.value?.matches?.length || a!.value.value?.totalMatches || a!.value.frames.at(-1)?.totalMatches) found++;
        if (wrong) {
          if (failures++ < 25) console.log(`DIFFERENT ${path.basename(file)} ${method} ${name}\n  ${wrong}`);
        } else same++;
      }
    console.log(`${path.basename(file)}: ${same} of ${cases.length * methods.length} the same, ${found} with matches, bytes ts ${bytes[0]} blood ${bytes[1]}`);
  }
  for (const client of clients) client.close();
  for (const server of servers) await server.stop(), removeRoot(server);
}
process.exit(failures ? 1 : 0);
