// node reads/threads.ts [--seed 1] [--threads 40] [--time] [--candidate blood] [--reference ts-src]: a thread as both
// servers give it, from copies of one database filled with random threads. Compares every answer as JSON and by size:
// getThreadProjection, subscribeThread with every option, resumes from many cursors, and the HTTP snapshots and
// history pages, walked to the oldest row. `--time` measures a snapshot instead.
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { now, sleep } from "../lib/clock.ts";
import { exchange, Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../lib/server.ts";
import { median, percentile, round } from "../lib/stats.ts";
import { replayRoots } from "./replaySeed.ts";
import { ageThreads, insertThreads, random, randomThread } from "./threadRows.mjs";

const { values: args } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    threads: { type: "string", default: "40" },
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    show: { type: "string", default: "8" },
    only: { type: "string", default: "" },
    time: { type: "boolean", default: false },
    /** Threads the reference made with Replay (dev) turns, forks, a rewind and a stop, instead of random rows. */
    replay: { type: "boolean", default: false },
    /** Rows as an older build stored them: no fields that have a default, and some that nobody knows. */
    old: { type: "boolean", default: false },
    /** Pruning has passed the middle of the log. */
    pruned: { type: "boolean", default: false },
  },
});
const env = { T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0" };
const roots: Array<string | undefined> = [undefined, undefined];
if (args.replay) roots.splice(0, 2, ...(await replayRoots(args.reference, env)));
const servers = await Promise.all([args.reference, args.candidate].map((name, i) => start(target(name), 9, { env, ...(roots[i] ? { root: roots[i] } : {}) })));
const clients = await Promise.all(
  servers.map(async (server) => {
    const token = await exchange(server.origin, server.credential);
    return { server, token, rpc: await Rpc.connect(server.origin, token) };
  }),
);
type Client = (typeof clients)[number];
const databases = servers.map((server) => new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { timeout: 20_000 }));

// Every server gets the same rows while it runs, so nothing settles what a restart would.
const r = random(Number(args.seed));
const threads: any[] = [];
const add = (options: object) => {
  const thread = randomThread(r, `t${threads.length}`, options);
  threads.push(thread);
  return thread;
};
const shapes: Array<() => object> = [
  () => ({ runs: 1 + r.int(5) }),
  () => ({ runs: 8 + r.int(20), items: 6 }),
  () => ({ runs: 3 + r.int(4), items: 40, live: true }),
  () => ({ runs: 2 + r.int(3), work: 200 }),
  () => ({ runs: 14 + r.int(10), work: 260, items: 30, live: r.chance(0.5) }),
  () => ({ runs: 3, work: 900, live: true }),
  () => ({ runs: 12 + r.int(20), items: 8, wakes: true }),
  () => ({ runs: 6, items: 30, big: true }),
  () => ({ runs: 4, imported: true }),
  () => ({ runs: 170, items: 2, wakes: r.chance(0.5) }),
  // Long enough that a jump leaves a gap.
  () => ({ runs: 45, items: 90, wakes: r.chance(0.3) }),
];
if (args.replay) {
  const db = databases[0]!;
  // Each server settles interrupted work at its own time when it starts; give both the reference's rows.
  await sleep(3_000);
  const other = databases[1]!;
  other.exec(`ATTACH '${path.join(servers[0]!.baseDir, "userdata/statev2.sqlite")}' AS ref; BEGIN IMMEDIATE`);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'orchestration_v2_projection_*' AND name NOT GLOB '*_counts'").all() as any[]).map((t) => t.name);
  for (const table of ["orchestration_events", ...tables]) other.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} SELECT * FROM ref.${table}`);
  other.exec("COMMIT; DETACH ref");
  for (const row of db.prepare("SELECT thread_id AS id FROM orchestration_v2_projection_threads").all() as any[])
    threads.push({
      id: row.id,
      events: [],
      runIds: [],
      rows: (db.prepare("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ?").all(row.id) as any[]).map((item) => ["turn_items", item]),
    });
  console.log(`${threads.length} threads: ${threads.map((t) => t.rows.length).join(" ")} rows`);
} else if (args.time) {
  add({ runs: 12, items: 30 });
  add({ runs: 60, items: 60 });
  add({ runs: 20, items: 40, work: 300 });
  add({ runs: 300, items: 80 });
} else {
  for (let i = 0; i < Number(args.threads); i++) {
    const source = threads.length > 0 && r.chance(0.3) ? r.pick(threads) : undefined;
    const fork = source && source.runIds.length > 0 ? r.int(source.runIds.length) : -1;
    add({
      ...shapes[i % shapes.length]!(),
      ...(fork < 0 ? {} : { fork: { thread: source.id, run: source.runIds[fork], runs: r.chance(0.7) ? source.runIds.slice(0, fork + 1).filter(() => r.chance(0.95)) : undefined }, sideChat: r.chance(0.1) }),
      deleted: r.chance(0.04),
    });
  }
}
if (args.old) ageThreads(r, threads);
if (!args.replay) for (const db of databases) insertThreads(db, threads, 400);
if (args.pruned)
  for (const db of databases) {
    const middle = db.prepare("SELECT MAX(sequence) / 2 AS n FROM orchestration_events").get()!.n;
    db.prepare("INSERT OR REPLACE INTO orchestration_v2_projection_metadata (projection_name, schema_version, last_sequence, updated_at) VALUES ('event-log-pruned-through', 1, ?, '2026-12-01T00:00:00.000Z')").run(middle);
  }
const facts = databases[0]!;
const sequences = (id: string): number[] =>
  facts.prepare("SELECT sequence FROM orchestration_events WHERE stream_id = ? ORDER BY sequence").all(id).map((row: any) => Number(row.sequence));

// The TypeScript codec writes these as null where the value is absent; both decode to absent.
const absent = new Set(["progress", "explanation", "output", "opens"]);
const canon = (v: any): any =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== null || !absent.has(k)).map((k) => [k, canon(v[k])])) : v;
const difference = (a: any, b: any, at = ""): string | null => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b))
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference(a[k], b[k], `${at}.${k}`);
      if (found) return found;
    }
  return `${at}: ts ${JSON.stringify(a)?.slice(0, 260)} blood ${JSON.stringify(b)?.slice(0, 260)}`;
};
interface Answer { value: any; bytes: number }

const call = (method: string, payload: object) => async (client: Client): Promise<Answer> => {
  const exit = await client.rpc.request(method, payload).done;
  const value = exit._tag === "Success" ? exit.value : { failed: exit.cause.map((c) => ({ ...c, error: c.error && { ...c.error, cause: undefined }, defect: c.defect && "defect" })) };
  return { value, bytes: exit._tag === "Success" ? JSON.stringify(value).length : 0 };
};
const stream = (payload: object) => async (client: Client): Promise<Answer> => {
  const items: any[] = [];
  let bytes = 0;
  const request = client.rpc.request("orchestration.subscribeThread", { requestCompletionMarker: true, ...payload }, (value) => {
    items.push(value);
    bytes += JSON.stringify(value).length;
  });
  let ended: any;
  void request.done.then((exit: any) => (ended = exit));
  for (let i = 0; i < 6000 && !ended && items.at(-1)?.kind !== "synchronized"; i++) await sleep(2);
  const early = ended;
  request.interrupt();
  await request.done;
  const failed = early?._tag === "Failure" ? early.cause.map((c: any) => ({ ...c, error: { ...c.error, cause: undefined }, defect: c.defect && "defect" })) : "open";
  return { value: { items, failed }, bytes };
};
const get = (route: string) => async (client: Client): Promise<Answer> => {
  const response = await fetch(`${client.server.origin}/api/orchestration/threads/${route}`, { headers: { authorization: `Bearer ${client.token}`, "x-t3-orchestration-protocol": "2" } });
  const text = await response.text();
  const value = response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text;
  if (value.traceId) value.traceId = "trace";
  return { value: { status: response.status, type: text === "" ? null : response.headers.get("content-type"), value }, bytes: text.length };
};

// How often the reference took each path, so a run shows what it proved.
const paths = new Map<string, number>();
const took = (what: string, yes: unknown) => yes && paths.set(what, (paths.get(what) ?? 0) + 1);
const note = (v: any) => {
  const page = v?.value ?? {};
  took("detached page", page.detached);
  took("older page", Array.isArray(page.items) && !page.detached);
  took("earlier message", page.hasEarlierUserMessage);
  took("page with tasks", page.subagents);
  for (const item of v?.items ?? []) {
    took("replayed event", item.kind === "event");
    took("snapshot", item.kind === "snapshot");
    const rows: any[] = item.projection?.visibleTurnItems ?? [];
    took("folded snapshot", rows.some((row) => row.item.deferredWork));
    took("fork snapshot", rows.some((row) => row.visibility === "synthetic"));
    took("blanked body", rows.some((row) => row.item.textOmitted || row.item.filesOmitted || row.item.promptOmitted));
  }
};
let same = 0;
let differ = 0;
const bytes = [0, 0];
const compare = async (name: string, run: (client: Client) => Promise<Answer>) => {
  const [a, b] = await Promise.all(clients.map(run));
  note(a!.value);
  const found = difference(canon(a!.value), canon(b!.value));
  if (found) {
    if (differ++ < Number(args.show)) console.log(`DIFFER ${name} ${found}`);
  } else if (b!.bytes > a!.bytes) {
    if (differ++ < Number(args.show)) console.log(`BIGGER ${name}: ts ${a!.bytes} blood ${b!.bytes} bytes`);
  } else same++;
  bytes[0]! += a!.bytes;
  bytes[1]! += b!.bytes;
  return a!.value;
};
const accepts = ["acceptBoundedSnapshot", "acceptDeferredWork", "acceptCompactTurnItems", "acceptDedupedBodies", "acceptCompactIds"];
const everything = Object.fromEntries(accepts.map((key) => [key, true]));
const wants = (group: string) => args.only === "" || args.only.split(",").includes(group);

/** Older pages from a cursor to the oldest row, or `limit` of them. */
const walk = async (name: string, id: string, cursor: string | null, query: string, limit = 12) => {
  for (let page = 0; cursor && page < limit; page++) {
    const answer = await compare(`${name} page ${page}`, get(`${id}/history?cursor=${encodeURIComponent(cursor)}${query}`));
    cursor = answer.value?.nextCursor ?? null;
  }
};

if (args.time) {
  const measure = async (client: Client, run: (client: Client) => Promise<unknown>) => {
    const times: number[] = [];
    for (let i = 0, began = now(); i < 220 && (i < 25 || now() - began < 2_500); i++) {
      const from = now();
      await run(client);
      if (i >= 5) times.push(now() - from);
    }
    return times;
  };
  for (const { id } of threads) {
    const opened: any = (await get(`${id}/bounded?deferWork=1`)(clients[0]!)).value.value;
    for (const [name, run] of [
      ["getThreadProjection", call("orchestration.getThreadProjection", { threadId: id })],
      ["subscribeThread bounded", stream({ threadId: id, ...everything })],
      ["GET bounded", get(`${id}/bounded?deferWork=1&compactTurnItems=1&dedupeBodies=1&compactIds=1`)],
      ["GET whole", get(id)],
      ["GET history", get(`${id}/history?cursor=${opened.historyCursor}&deferWork=1&compactIds=1`)],
    ] as const) {
      const row = [];
      for (const client of clients) {
        const times = await measure(client, run);
        row.push(`${client.server.target.name} p50 ${round(median(times), 2)} p99 ${round(percentile(times, 99), 2)}`);
      }
      console.log(`${id} ${name}: ${row.join(", ")} ms, ${round((await run(clients[1]!)).bytes / 1024, 1)} kB`);
    }
  }
} else {
  for (const thread of threads) {
    const id: string = thread.id;
    if (wants("projection")) await compare(`${id} getThreadProjection`, call("orchestration.getThreadProjection", { threadId: id }));
    if (wants("subscribe")) {
      await compare(`${id} subscribe`, stream({ threadId: id }));
      await compare(`${id} subscribe deduped`, stream({ threadId: id, acceptDedupedBodies: true }));
      for (let mask = 0; mask < 16; mask++)
        await compare(`${id} subscribe bounded ${mask}`, stream({ threadId: id, acceptBoundedSnapshot: true, ...Object.fromEntries(accepts.slice(1).filter((_, i) => mask & (1 << i)).map((key) => [key, true])) }));
    }
    // The TypeScript server compacts a deleted thread's events after a while; the logs then differ.
    const logs = databases.map((db) => db.prepare("SELECT COUNT(*) AS n FROM orchestration_events WHERE stream_id = ?").get(id)!.n);
    if (wants("resume") && logs[0] === logs[1]) {
      const all = sequences(id);
      const head = all.at(-1) ?? 0;
      for (const afterSequence of new Set([0, head, head + 1, ...[1, 2, 3, 10, 40, 100, 127, 128, 129, 200].map((n) => all.at(-1 - n)).filter((n) => n !== undefined)]))
        for (const options of [{}, everything]) await compare(`${id} resume ${afterSequence - head} ${Object.keys(options).length}`, stream({ threadId: id, afterSequence, ...options }));
    }
    if (wants("http")) {
      await compare(`${id} GET`, get(id));
      for (const query of ["", "?deferWork=1", "?deferWork=1&compactTurnItems=1&dedupeBodies=1&compactIds=1", "?compactIds=1"]) await compare(`${id} GET bounded${query}`, get(`${id}/bounded${query}`));
    }
    if (args.only.split(",").includes("transcript")) await compare(`${id} transcript`, get(`${id}/transcript`));
    if (wants("history")) {
      const plain: any = (await get(`${id}/bounded`)(clients[0]!)).value.value;
      const folded: any = (await get(`${id}/bounded?deferWork=1`)(clients[0]!)).value.value;
      for (const query of ["", "&compactIds=1", "&view=conversation", "&view=activity"]) await walk(`${id} history${query}`, id, plain.historyCursor ?? null, query);
      for (const query of ["&deferWork=1", "&deferWork=1&view=conversation&compactIds=1"]) await walk(`${id} history${query}`, id, folded.historyCursor ?? null, query);
      // Folded work opens from its anchor row.
      for (const row of (folded.projection?.visibleTurnItems ?? []).filter((x: any) => x.item.deferredWork).slice(0, 3))
        await walk(`${id} work`, id, row.item.deferredWork.cursor, `&view=work&throughEntryId=${encodeURIComponent(row.item.id)}`);
      // Jumps to an entry far back, with and without room for a gap.
      const items = thread.rows.filter(([table]: any) => table === "turn_items").map(([, row]: any) => JSON.parse(row.payload_json));
      for (let i = 0; i < (items.length > 1000 ? 16 : 6) && items.length > 0 && folded.historyCursor; i++) {
        const goal = r.pick(items) as any;
        for (const query of ["", "&deferWork=1", "&deferWork=1&detach=1", "&detach=1&view=conversation"])
          await compare(`${id} jump ${goal.id}${query}`, get(`${id}/history?cursor=${folded.historyCursor}&throughEntryId=${encodeURIComponent(goal.messageId ?? goal.id)}${query}`));
      }
    }
  }
  for (const [name, run] of [
    ["missing thread", call("orchestration.getThreadProjection", { threadId: "nope" })],
    ["missing subscribe", stream({ threadId: "nope" })],
    ["missing bounded subscribe", stream({ threadId: "nope", ...everything })],
    ["missing resume", stream({ threadId: "nope", afterSequence: 0 })],
    ["missing resume ahead", stream({ threadId: "nope", afterSequence: 5 })],
    ["bad payload", call("orchestration.getThreadProjection", {})],
    ["bad subscribe", stream({})],
    ["GET missing", get("nope")],
    ["GET missing bounded", get("nope/bounded")],
    ["GET missing history", get("nope/history?cursor=eyJ2IjoxLCJzZXEiOjAsInN0IjoiYSIsInNpIjoiYiIsInAiOjB9")],
    ["GET history without a cursor", get("t0/history")],
    ["GET history with a bad cursor", get("t0/history?cursor=abc")],
    ["GET history with a bad view", get("t0/history?cursor=abc&view=all")],
  ] as const)
    await compare(name, run);
  console.log(`seed ${args.seed}: ${same} same, ${differ} differ, bytes ts ${bytes[0]} blood ${bytes[1]}; ${[...paths].map(([k, n]) => `${n} ${k}`).join(", ")}`);
}
for (const db of databases) db.close();
for (const client of clients) client.rpc.close();
await Promise.all(servers.map((server: Server) => server.stop()));
for (const server of servers) removeRoot(server);
process.exit(differ > 0 ? 1 : 0);
