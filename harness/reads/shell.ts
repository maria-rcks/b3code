// node reads/shell.ts <database> [--time]: the shell methods and route of both servers on copies of one
// database. Compares every answer and stream frame as JSON and by size, or with --time measures a cold
// subscribeShell and HTTP snapshot. `T3_BLOOD` names the Blood binary, `T3_TS` the TypeScript one
// (ts-src or ts-bundle).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { now, sleep } from "../lib/clock.ts";
import { exchange, Rpc } from "../lib/rpc.ts";
import { git, makeRepo, removeRoot, type Server, start, target } from "../lib/server.ts";
import { median, percentile, round } from "../lib/stats.ts";

const [file, ...flags] = process.argv.slice(2);
if (!file) throw new Error("usage: node reads/shell.ts <database> [--time]");
const env = { T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0" };
const tsName = process.env.T3_TS ?? "ts-src";

const homeFor = (database: string) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3reads-"));
  fs.mkdirSync(path.join(root, "base/userdata"), { recursive: true });
  fs.mkdirSync(path.join(root, "home"));
  makeRepo(path.join(root, "project"));
  fs.copyFileSync(database, path.join(root, "base/userdata/statev2.sqlite"), fs.constants.COPYFILE_FICLONE);
  return root;
};
const databaseOf = (server: { root: string }) => path.join(server.root, "base/userdata/statev2.sqlite");

// A first TypeScript start repairs what a crash would have left, so both servers then read the same rows.
const first = await start(target(tsName), 9, { root: homeFor(file), env });
{
  // Settling and recovery go on for a while on a big database; stop once the log stands still.
  let last = -1, since = now();
  for (const from = now(); now() - since < 4_000 && now() - from < 180_000; await sleep(200)) {
    const db = new DatabaseSync(databaseOf(first), { readOnly: true });
    const at = Number(Object.values(db.prepare("SELECT MAX(sequence) FROM orchestration_events").get()!)[0]);
    db.close();
    if (at !== last) [last, since] = [at, now()];
  }
}
await first.stop();
const settled = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "t3reads-")), "settled.sqlite");
{
  const db = new DatabaseSync(databaseOf(first));
  db.exec(`VACUUM INTO '${settled}'`);
  db.close();
  removeRoot(first);
}
const facts = new DatabaseSync(settled, { readOnly: true });
const column = (sql: string) => facts.prepare(sql).all().map((row) => Object.values(row)[0] as any);
const head = Math.max(0, ...column("SELECT MAX(sequence) FROM orchestration_events").map(Number));
const ids: string[] = column("SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY updated_at DESC LIMIT 40");
const paths: string[] = column("SELECT DISTINCT json_extract(payload_json, '$.worktreePath') FROM orchestration_v2_projection_threads WHERE json_extract(payload_json, '$.worktreePath') IS NOT NULL LIMIT 5");

const both = await Promise.all(
  [tsName, "blood"].map((name) => start(target(name), 9, { root: homeFor(settled), env })),
);
const open = async (server: Server) => {
  const token = await exchange(server.origin, server.credential);
  return { server, token, rpc: await Rpc.connect(server.origin, token) };
};
const clients = await Promise.all(both.map(open));
type Client = (typeof clients)[number];

const canon = (v: any): any =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const first_difference = (a: any, b: any, at = ""): string | null => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b))
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = first_difference(a[k], b[k], `${at}.${k}`);
      if (found) return found;
    }
  return `${at}: ts ${JSON.stringify(a)?.slice(0, 200)} blood ${JSON.stringify(b)?.slice(0, 200)}`;
};
// Identities resolve in the background, so when they show up is not compared. `live` compares one.
const plain = (v: any) => {
  const text = JSON.stringify(v);
  const value = JSON.parse(text);
  for (const project of [value?.project ?? [], value?.projects ?? [], value?.snapshot?.projects ?? []].flat()) project.repositoryIdentity = null;
  if (value?.projectIdentities) value.projectIdentities = "digest";
  const before = value?.snapshot?.olderSettled ?? value?.olderSettled;
  if (before && Date.now() - Date.parse(before.before) < 600_000) before.before = "now";
  return value;
};

const stream = async (client: Client, payload: object) => {
  const items: any[] = [];
  let bytes = 0;
  let counted = "";
  // Identities resolve at each server's own pace, and frames that carry them have no size to compare.
  let identities = false;
  const request = client.rpc.request("orchestration.subscribeShell", payload, (value, frame) => {
    if (value.resolvedRepositoryIdentityRoots) identities = true;
    if (value.resolvedRepositoryIdentityRoots) return;
    items.push(plain(value));
    // One frame can carry several values.
    if (frame !== counted) bytes += frame.length;
    counted = frame;
  });
  let ended: any;
  void request.done.then((exit) => (ended = exit));
  for (let i = 0; i < 6000 && !ended && items.at(-1)?.kind !== "synchronized"; i++) await sleep(5);
  request.interrupt();
  return { value: { items, ended: ended ?? "open" }, bytes, identities };
};
const call = (method: string, payload: object) => async (client: Client) => {
  const exit = await client.rpc.request(method, payload).done;
  // A failure's cause is the stack of a different program, and defects are worded differently.
  const text = JSON.stringify(exit._tag === "Success" ? exit.value : { failed: exit.cause.map((c) => ({ ...c, error: c.error && { ...c.error, cause: undefined }, defect: c.defect && "defect" })) });
  return { value: plain(JSON.parse(text)), bytes: text.length };
};
const spoken = { "x-t3-orchestration-protocol": "2" };
const get = (query: string, extra: Record<string, string> = spoken, signed = true) => async (client: Client) => {
  const response = await fetch(`${client.server.origin}/api/orchestration/shell${query}`, {
    headers: { ...(signed ? { authorization: `Bearer ${client.token}` } : {}), ...extra },
  });
  const text = await response.text();
  const value = text === "" ? "" : plain(JSON.parse(text));
  if (value.traceId) value.traceId = "trace";
  return { value: { status: response.status, type: text === "" ? null : response.headers.get("content-type"), value }, bytes: text.length };
};

const trims = { omitIdleSubagents: true, omitOlderSettled: true };
const cases: Array<[string, (client: Client) => Promise<{ value: any; bytes: number; identities?: boolean }>]> = [
  ["subscribeShell", (c) => stream(c, { requestCompletionMarker: true })],
  ["subscribeShell omit subagents", (c) => stream(c, { requestCompletionMarker: true, omitIdleSubagents: true })],
  ["subscribeShell omit settled", (c) => stream(c, { requestCompletionMarker: true, omitOlderSettled: true })],
  ["subscribeShell trimmed", (c) => stream(c, { requestCompletionMarker: true, ...trims })],
  ...[head, head - 1, head - 5, head - 40, head - 400, head - 990, head - 1000, head - 1001, head + 1, 0]
    .filter((n) => n >= 0)
    .flatMap((afterSequence): typeof cases => [
      [`resume after head${afterSequence - head}`, (c) => stream(c, { requestCompletionMarker: true, afterSequence, httpSnapshotFallback: true, ...trims })],
      [`GET /shell?resumeFrom head${afterSequence - head}`, get(`?resumeFrom=${afterSequence}&omitIdleSubagents=1&omitOlderSettled=1`)],
    ]),
  ["resume past the head without fallback", (c) => stream(c, { requestCompletionMarker: true, afterSequence: head + 5, ...trims })],
  ["GET /shell", get("")],
  ["GET /shell trimmed", get("?omitIdleSubagents=1&omitOlderSettled=1")],
  ["GET /shell odd query", get("?omitIdleSubagents=true&resumeFrom=-1")],
  ["GET /shell without the protocol", get("", {})],
  ["GET /shell with another protocol", get("", { "x-t3-orchestration-protocol": "1" })],
  ["GET /shell unsigned", get("", spoken, false)],
  ["GET /shell unsigned without the protocol", get("", {}, false)],
  ["archived", call("orchestration.getArchivedShellSnapshot", {})],
  ["titles", call("orchestration.getThreadTitles", { threadIds: [...ids, "nobody"] })],
  ["titles of nothing", call("orchestration.getThreadTitles", { threadIds: [] })],
  ["link metadata", call("orchestration.getThreadLinkMetadata", { threadIds: [...ids, "nobody"] })],
  ["bad payload", call("orchestration.getThreadFamily", {})],
  ...ids.slice(0, 12).map((threadId): (typeof cases)[number] => [`family ${threadId}`, call("orchestration.getThreadFamily", { threadId })]),
  ["family of nobody", call("orchestration.getThreadFamily", { threadId: "nobody" })],
  ...paths.map((worktreePath): (typeof cases)[number] => [`worktree ${worktreePath}`, call("orchestration.getWorktreeThreadIds", { worktreePath })]),
  ...[0, 1, 30].flatMap((limit): typeof cases => [
    [`older settled ${limit}`, call("orchestration.getOlderSettledThreads", { before: { settledAt: "2030-01-01T00:00:00.000Z" }, limit })],
    [`older settled below a cursor ${limit}`, call("orchestration.getOlderSettledThreads", { before: { settledAt: "2026-11-25T00:00:00.000Z", threadId: ids[3] ?? "x" }, projectIds: column("SELECT DISTINCT project_id FROM orchestration_v2_projection_threads LIMIT 3"), limit })],
  ]),
];

/** What a stream says about projects made, renamed and deleted while it is open. */
const live = async (client: Client) => {
  const items: any[] = [];
  const told: any[] = [];
  const request = client.rpc.request("orchestration.subscribeShell", { requestCompletionMarker: true }, (value) => {
    if (value.resolvedRepositoryIdentityRoots) told.push(value);
    else items.push(plain(value));
  });
  const settle = async () => {
    for (let last = -1; last !== items.length; await sleep(400)) last = items.length;
  };
  while (items.at(-1)?.kind !== "synchronized") await sleep(5);
  items.length = 0;
  const root = path.join(client.server.root, "repo");
  makeRepo(root);
  git(root, "remote", "add", "origin", "https://github.com/acme/app.git");
  const answers = [];
  for (const mutation of [
    { type: "project.create", projectId: "live", title: "Live", workspaceRoot: root },
    { type: "project.meta.update", projectId: "live", title: "Renamed" },
    { type: "project.delete", projectId: "live" },
  ]) {
    const exit = await client.rpc.request("projects.mutate", { commandId: `live-${mutation.type}`, ...mutation }).done;
    answers.push(exit._tag);
    await settle();
  }
  request.interrupt();
  const text = JSON.stringify(items).replaceAll(client.server.root, "<root>").replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, '"time"').replace(/"sequence":\d+/g, '"sequence":0');
  const found = told.flatMap((frame) => frame.snapshot.projects).find((project) => project.id === "live")?.repositoryIdentity;
  return { value: { answers, items: JSON.parse(text), key: found?.canonicalKey }, bytes: text.length };
};
cases.push(["projects changing live", live]);

let failures = 0;
if (!flags.includes("--time")) {
  let same = 0;
  const bytes = [0, 0];
  for (const [name, run] of cases) {
    const [a, b] = await Promise.all(clients.map(run));
    const found = first_difference(canon(a!.value), canon(b!.value));
    if (found) {
      failures++;
      console.log(`DIFFER ${name} ${found}`);
    } else if (b!.bytes > a!.bytes && !a!.identities && !b!.identities) {
      failures++;
      console.log(`BIGGER ${name}: ts ${a!.bytes} blood ${b!.bytes} bytes`);
    } else {
      same++;
      bytes[0]! += a!.bytes;
      bytes[1]! += b!.bytes;
    }
  }
  console.log(`${path.basename(file)}: ${same} of ${cases.length} same, bytes ts ${bytes[0]} blood ${bytes[1]}`);
} else {
  const measure = async (client: Client, run: (client: Client) => Promise<unknown>) => {
    const times: number[] = [];
    for (let i = 0; i < 43; i++) {
      const from = now();
      await run(client);
      if (i > 2) times.push(now() - from);
    }
    return times;
  };
  const subscribe = (payload: object) => async (client: Client) => {
    const request = await client.rpc.subscribe("orchestration.subscribeShell", { requestCompletionMarker: true, ...payload }, (item) => item.kind === "synchronized");
    request.interrupt();
  };
  const read = (query: string) => async (client: Client) => {
    const response = await fetch(`${client.server.origin}/api/orchestration/shell${query}`, { headers: { ...spoken, authorization: `Bearer ${client.token}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await response.arrayBuffer();
  };
  for (const [name, run] of [
    ["subscribeShell", subscribe({})],
    ["subscribeShell trimmed", subscribe(trims)],
    ["GET /shell", read("")],
    ["GET /shell trimmed", read("?omitIdleSubagents=1&omitOlderSettled=1")],
  ] as const) {
    const row = [];
    for (const client of clients) {
      const times = await measure(client, run);
      row.push(`${client.server.target.name} p50 ${round(median(times), 1)} p99 ${round(percentile(times, 99), 1)}`);
    }
    console.log(`${name}: ${row.join(", ")} ms`);
  }
}
for (const client of clients) client.rpc.close();
await Promise.all(both.map((server) => server.stop()));
for (const server of both) removeRoot(server);
fs.rmSync(path.dirname(settled), { recursive: true, force: true });
process.exit(failures ? 1 : 0);
