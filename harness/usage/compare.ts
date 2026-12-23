// Asks both servers the same usage questions about the same history and compares every field.
//   usage/run.sh <vm> --data <dir> [--servers ts-bundle,blood] [--rounds 1] [--out file.json]
// Runs inside its own network (run.sh), so nothing can reach the real price list.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { exchange, Rpc } from "../lib/rpc.ts";
import { start, target, type Server } from "../lib/server.ts";
import { sleep } from "../lib/clock.ts";
import { startFakes, writeMuse, type CursorEvent } from "./fakes.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1]!;
};
const data = path.resolve(option("data", "data"));
const names = option("servers", "ts-bundle,blood").split(",");
const quick = args.includes("--quick");
const verbose = args.includes("--verbose");
const present = (name: string) => fs.existsSync(path.join(data, name));

const instance = (driver: string, config: object = {}, more: object = {}) => ({ driver, enabled: true, usageAccess: "allowed", config, ...more });
const providers = option("providers", "claude,codex,pi,grok,muse,opencode,antigravity,cursor").split(",");
const settings = {
  textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
  usageHistoryRetentionDays: "unlimited",
  usageModelAliases: { "big-pickle-free": "claude-opus-4-6", a: "b", b: "a" },
  usagePriceOverrides: { "vendor/unknown-x": { inputCostPerMillionTokens: 1.7, outputCostPerMillionTokens: 3.3 }, "o9-unlisted": { inputCostPerMillionTokens: 9, outputCostPerMillionTokens: 90, cacheReadCostPerMillionTokens: 0.9 } },
  providerInstances: Object.fromEntries(Object.entries({
    claudeAgent: instance("claudeAgent", { homePath: path.join(data, "claude") }),
    codex: instance("codex", { homePath: path.join(data, "codex") }),
    pi: instance("pi", {}, { environment: [{ name: "PI_CODING_AGENT_DIR", value: path.join(data, "pi"), sensitive: false }] }),
    grok: instance("grok", {}, { environment: [{ name: "GROK_HOME", value: path.join(data, "grok"), sensitive: false }] }),
    ...(present("muse") ? { muse: instance("muse") } : {}),
    opencode: instance("opencode", {}, { environment: [{ name: "OPENCODE_DATA_DIR", value: path.join(data, "opencode"), sensitive: false }] }),
    antigravity: instance("antigravity", {}, { environment: [{ name: "ANTIGRAVITY_DATA_DIR", value: path.join(data, "antigravity"), sensitive: false }] }),
    cursor: instance("cursor", {}, { environment: [{ name: "CURSOR_API_KEY", value: "key-1", sensitive: false }] }),
  }).filter(([id]) => providers.includes(id === "claudeAgent" ? "claude" : id))),
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const END = Date.parse("2026-12-20T00:00:00Z");
const span = (days: number, timeZone = "UTC", more: object = {}) => ({ sinceDay: day(END - days * 86_400_000), untilDay: day(END), timeZone, ...more });
const hours = (from: string, timeZone: string) => ({ sinceDay: from.slice(0, 10), untilDay: day(Date.parse(from) + 86_400_000), timeZone, resolution: "hour", sinceTime: from, untilTime: new Date(Date.parse(from) + 86_400_000).toISOString() });

/** Every question after the first is asked with the caches warm. */
const questions: [string, object][] = [
  ["100 days, New York", span(100, "America/New_York")],
  ["100 days again", span(100, "America/New_York")],
  ["7 days, UTC", span(7)],
  ["30 days, Kolkata by its old name", span(30, "Asia/Calcutta")],
  ["100 days, Lord Howe", span(100, "Australia/Lord_Howe")],
  ["100 days, fixed offset", span(100, "+05:45")],
  ["100 days, no such zone", span(100, "Mars/Olympus")],
  ["one day", { sinceDay: "2026-11-01", untilDay: "2026-11-01", timeZone: "America/New_York" }],
  ["clock change by hour", hours("2026-11-01T04:00:00.000Z", "America/New_York")],
  ["by hour, half past", hours("2026-12-10T18:30:00Z", "Asia/Kolkata")],
  ["only two models", span(60, "UTC", { modelFilter: { include: [{ model: "gpt-5.4" }, { provider: "claude", model: "claude-opus-4-6" }] } })],
  ["all but some", span(60, "UTC", { modelFilter: { exclude: [{ model: "gpt-5.4" }, { provider: "claude", model: "claude-opus-4-6" }, { model: "gpt-5.4" }] } })],
  ["empty window", { sinceDay: "2024-01-01", untilDay: "2024-01-02", timeZone: "UTC" }],
  ["400 days", span(400, "Europe/Berlin")],
  ["from memory", span(30, "UTC", { provisional: true })],
  ["recent enough", span(30, "Europe/Berlin", { maxStaleMs: 600_000 })],
  ["backwards", { sinceDay: "2026-02-02", untilDay: "2026-02-01", timeZone: "UTC" }],
  ["by hour without times", span(1, "UTC", { resolution: "hour" })],
  ["too many hours", { ...hours("2026-12-10T00:00:00Z", "UTC"), untilTime: "2026-12-12T00:00:00Z" }],
  ["bad day", { sinceDay: "2026-13-01", untilDay: "2026-13-02", timeZone: "UTC" }],
];

const peakMb = (pid: number) => Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024;
const cpuSeconds = (pid: number) => {
  const f = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
  return (Number(f[11]) + Number(f[12])) / 100;
};

interface Asked {
  label: string;
  ms: number;
  answer: any;
}

/** What may differ between two servers, or between two moments. */
const settled = (raw: any, side: Side) => {
  const answer = JSON.parse(JSON.stringify(raw ?? null).replaceAll(side.root, "ROOT"));
  // The answer of a price refresh, which just happened on both sides: only its moment differs.
  if (answer?.knownModels !== undefined) return { ...answer, fetchedAt: answer.fetchedAt === null ? null : "set" };
  if (answer?.buckets === undefined) return answer;
  const { readAt: _a, scanDurationMs: _b, ...rest } = answer;
  // Whether the list was fetched by this process or read from its file depends on how long ago the
  // last fetch was.
  // Likewise whether Cursor's records are older than a minute.
  for (const source of rest.sources) if (source.fingerprint.provider === "cursor") delete source.refreshing;
  const status = rest.pricing.status === "fresh" ? "cached" : rest.pricing.status;
  return { ...rest, pricing: { ...rest.pricing, status, fetchedAt: rest.pricing.fetchedAt === null ? null : "set" } };
};

const ask = async (rpc: Rpc, label: string, payload: object): Promise<Asked> => {
  const from = performance.now();
  const refresh = label.startsWith("refresh prices");
  const exit: any = await rpc.request(refresh ? "server.refreshUsageRates" : "server.getUsageSummary", payload).done;
  const ms = performance.now() - from;
  return { label, ms, answer: exit._tag === "Success" ? exit.value : exit.cause };
};

const connect = async (server: Server) => Rpc.connect(server.origin, await exchange(server.origin, server.credential));

const certs = option("certs", "/tmp/usage-certs");
const fakes = await startFakes(certs);
const bin = writeMuse(path.join(os.tmpdir(), `usage-fake-bin-${process.pid}`), path.join(data, "muse"));
{
  let seed = 7;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const event = (): CursorEvent => ({
    timestamp: String(END - next(90) * 86_400_000 - next(86_400_000)), model: ["claude-opus-4-6", "cursor-grok-4.5-high-fast", "gpt-5.4-thinking-medium", "default"][next(4)]!, conversationId: `c${next(50)}`,
    ...(next(20) === 0 ? {} : { tokenUsage: { inputTokens: next(9000), outputTokens: next(900), cacheReadTokens: next(90_000), cacheWriteTokens: next(900), totalCents: next(500) / 7 } }),
  });
  fakes.cursor.events = Array.from({ length: 3400 }, event);
  fakes.cursor.events.push(...fakes.cursor.events.slice(0, 30));
  fakes.cursor.team = Array.from({ length: 1200 }, event);
}

const env = { PATH: `${bin}:${process.env.PATH}`, NODE_EXTRA_CA_CERTS: path.join(certs, "ca.pem"), T3CODE_HOST_ID: "usage-compare" };

interface Side {
  name: string;
  root: string;
  phases: Record<string, Asked[]>;
  facts: Record<string, number>;
}
const sides: Side[] = [];

const phase = async (side: Side, label: string, list: [string, object][], prefix: string) => {
  const server = await start(target(side.name), 1, side.root === "" ? { settings, env } : { root: side.root, env });
  side.root = server.root;
  try {
    const rpc = await connect(server);
    const idle = peakMb(server.pid);
    const asked: Asked[] = [];
    for (const [name, payload] of list) {
      const got = await ask(rpc, name, payload);
      asked.push(got);
      if (asked.length === 1) {
        side.facts[`${prefix}First ms`] = got.ms;
        side.facts[`${prefix}First cpu s`] = cpuSeconds(server.pid);
        side.facts[`${prefix}First peak MB`] = peakMb(server.pid);
        side.facts[`${prefix}Idle peak MB`] = idle;
      }
      if (asked.length === 2) side.facts[`${prefix}Second ms`] = got.ms;
    }
    side.facts[`${prefix}All peak MB`] = peakMb(server.pid);
    side.phases[label] = asked;
    rpc.close();
    // Debounced cache writes.
    await sleep(2600);
    const cache = path.join(side.root, "base/userdata/usage-scan-cache-v18.json");
    if (fs.existsSync(cache)) side.facts[`${prefix}Cache MB`] = fs.statSync(cache).size / 1e6;
  } catch (error) {
    console.error(server.output().slice(-3000));
    throw error;
  } finally {
    await server.stop();
  }
};

for (const name of names) sides.push({ name, root: "", phases: {}, facts: {} });
const wait = { awaitRefresh: true };
const list = (quick ? questions.slice(0, 3) : questions).map(([label, payload], i): [string, object] => [label, i === 0 ? { ...payload, ...wait } : payload]);
for (const side of sides) await phase(side, "cold", list, "cold");
for (const side of sides) await phase(side, "restart", [list[0]!, list[2]!, ["saved answer", { ...span(7), provisional: true }]], "restart");

// The history moves on: files grow, one is rewritten, one shrinks, one goes away.
if (!quick) {
  const files = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".jsonl")).map((e) => path.join(e.parentPath, e.name)).sort() : []);
  const claude = files(path.join(data, "claude"));
  const codex = files(path.join(data, "codex"));
  const now = END - 3_600_000;
  const run = Date.now().toString(36);
  const touch = (file: string, at = now) => fs.utimesSync(file, at / 1000, at / 1000);
  for (const file of claude.slice(0, 40)) {
    const text = fs.readFileSync(file, "utf8");
    fs.appendFileSync(file, (text.endsWith("\n") ? "" : "\n") + text.split("\n").filter((l) => l.includes('"usage"')).slice(0, 3).map((l) => l.replaceAll("msg_", `msg_${run}`).replaceAll("req_", `req_${run}`)).join("\n") + "\n");
    touch(file);
  }
  for (const file of codex.slice(0, 40)) {
    fs.appendFileSync(file, `\n${JSON.stringify({ timestamp: new Date(now).toISOString(), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 50 + (Date.now() % 1000), output_tokens: 5 }, total_token_usage: null } } })}\n`);
    touch(file);
  }
  for (const file of [claude[41], codex[41]]) if (file) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    fs.writeFileSync(file, lines.slice(0, Math.floor(lines.length / 2)).join("\n") + "\n");
    touch(file);
  }
  for (const file of [claude[42], claude[43], codex[42]]) if (file) fs.rmSync(file);
  for (const side of sides) await phase(side, "grown", list.slice(0, 14).filter((_, i) => i !== 1), "grown");
  // This server ran some of the turns whose rollouts do not name a tier, so it can say.
  const turns: { session: string; turn: string; model: string }[] = [];
  for (const file of codex.filter((f) => fs.existsSync(f)).slice(0, 200)) {
    let session = "";
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line.includes('"session_meta"') && !line.includes('"turn_context"')) continue;
      try {
        const { type, payload } = JSON.parse(line);
        if (type === "session_meta" && session === "") session = payload.id;
        if (type === "turn_context" && payload.turn_id && payload.model) turns.push({ session, turn: payload.turn_id, model: payload.model });
      } catch {}
    }
  }
  for (const side of sides) {
    const db = new DatabaseSync(path.join(side.root, "base/userdata/statev2.sqlite"));
    const insert = (table: string, row: Record<string, string | number | null>) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
    db.exec("PRAGMA foreign_keys = OFF; BEGIN");
    for (const [n, { session, turn, model }] of turns.entries()) {
      if (n % 3 === 0) continue;
      const tier = [["serviceTier", "priority"], ["serviceTier", "ultrafast"], ["fastMode", true], ["serviceTier", "default"], ["serviceTier", "odd"], undefined][n % 6];
      const selection = { instanceId: "codex", model: n % 11 === 0 ? "another-model" : model, options: tier ? [{ id: tier[0], value: tier[1] }] : [] };
      const run = { id: `run-u${n}`, activeAttemptId: `attempt-u${n}`, status: "running", modelSelection: selection };
      insert("orchestration_v2_projection_run_attempts", { attempt_id: `attempt-u${n}`, thread_id: `thread-u${n}`, run_id: run.id, attempt_ordinal: 1, root_node_id: `node-u${n}`, provider: "codex", provider_thread_id: `pt-u${n}`, provider_turn_id: `turn-u${n}`, status: "completed", payload_json: JSON.stringify({ nativeThreadId: n % 13 === 0 ? "elsewhere" : session }) });
      insert("orchestration_v2_projection_provider_turns", { provider_turn_id: `turn-u${n}`, thread_id: `thread-u${n}`, provider_thread_id: `pt-u${n}`, node_id: `node-u${n}`, run_attempt_id: `attempt-u${n}`, ordinal: 1, status: "completed", payload_json: JSON.stringify({ nativeTurnRef: { driver: "codex", nativeId: turn, strength: "strong" } }) });
      const later = { ...run, modelSelection: { ...selection, options: [{ id: "serviceTier", value: "ultrafast" }] } };
      for (const [index, payload] of [{ ...later, activeAttemptId: "earlier" }, { ...later, status: "queued" }, run, later].entries())
        insert("orchestration_events", { event_id: `event-u${n}-${index}`, aggregate_kind: "thread", stream_id: `thread-u${n}`, stream_version: index + 1, event_type: "run.updated", occurred_at: "2026-08-01T10:00:00Z", actor_kind: "system", metadata_json: "{}", application_event_version: 2, payload_json: JSON.stringify(payload) });
    }
    db.exec("COMMIT");
    db.close();
  }
  for (const side of sides) await phase(side, "known tiers", [["7 days, UTC", { ...span(7), ...wait }], list[0]!, list[3]!], "tiers");
  // The database forgets and the files are written again: what was found out stays.
  for (const side of sides) {
    const db = new DatabaseSync(path.join(side.root, "base/userdata/statev2.sqlite"));
    db.exec("DELETE FROM orchestration_v2_projection_provider_turns WHERE provider_turn_id LIKE 'turn-u%'");
    db.close();
  }
  for (const file of codex.slice(60, 120)) {
    if (!fs.existsSync(file)) continue;
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n[^\n]*\n?$/, "\n"));
    touch(file, now + 1000);
  }
  for (const side of sides) await phase(side, "forgotten tiers", [list[0]!, list[2]!], "forgot");
  // A server reads the other one's cache file and answers the same.
  if (sides.length === 2) {
    const [a, b] = sides as [Side, Side];
    const cacheOf = (side: Side) => path.join(side.root, "base/userdata/usage-scan-cache-v18.json");
    const [first, second] = [fs.readFileSync(cacheOf(a)), fs.readFileSync(cacheOf(b))];
    for (const side of sides) fs.rmSync(path.join(side.root, "base/userdata/usage-summary-cache-v1.json"), { force: true });
    fs.writeFileSync(cacheOf(a), second);
    fs.writeFileSync(cacheOf(b), first);
    for (const side of sides) await phase(side, "swapped caches", [list[0]!, list[3]!], "swapped");
  }
}
// The saved price list is two hours old and the published one has grown: a refresh fetches it once, a
// second one right after does not, and answers use it.
fakes.setRates(true);
for (const side of sides) {
  const file = path.join(side.root, "base/userdata/usage-model-rates.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), fetchedAtMs: Date.now() - 7_200_000 }));
  const before = fakes.requests.length;
  await phase(side, "prices", [["refresh prices", {}], ["7 days, new prices", span(7)], ["refresh prices again", {}]], "prices");
  const asked = fakes.requests.slice(before).filter((r) => /litellm/i.test(r.path)).map((r) => r.host + r.path);
  side.phases.prices!.push({ label: "requests for prices", ms: 0, answer: { asked } });
  const [refreshed] = side.phases.prices!;
  console.log(`${side.name}: ${JSON.stringify(refreshed!.answer)} after ${asked.length} request(s)`);
}
fakes.close();

let differ = 0;
const [left, right] = sides;
const firstDifference = (a: any, b: any, at: string): string | undefined => {
  if (Object.is(a, b)) return undefined;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return `${at}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const found = firstDifference(a[key], b[key], `${at}.${key}`);
    if (found) return found;
  }
  return undefined;
};
if (left && right) {
  for (const label of Object.keys(left.phases)) {
    for (const [i, asked] of left.phases[label]!.entries()) {
      const other = right.phases[label]![i]!;
      const a = settled(asked.answer, left);
      const b = settled(other.answer, right);
      const found = firstDifference(a, b, "");
      if (found) differ++;
      else assert.deepEqual(b, a);
      const size = asked.answer?.buckets ? `${asked.answer.buckets.length} buckets, ${asked.answer.buckets.reduce((n: number, x: any) => n + x.records, 0)} records` : (JSON.stringify(asked.answer) ?? "").slice(0, 90);
      if (found || verbose || i === 0) console.log(`${found ? "DIFFER" : "equal "} ${label} / ${asked.label}: ${size}; ${asked.ms.toFixed(0)} ms, ${other.ms.toFixed(0)} ms${found ? `\n        ${found}` : ""}`);
    }
  }
  const compared = Object.values(left.phases).reduce((n, l) => n + l.length, 0);
  const fast = Object.entries(left.phases).map(([label, l]) => `${label} ${l.flatMap((x) => x.answer?.buckets ?? []).reduce((n: number, b: any) => n + (b.fastCostUsd ?? 0) + (b.ultrafastCostUsd ?? 0), 0).toFixed(2)}`);
  console.log(`${compared} answers compared, ${differ} differ; fast and ultrafast USD: ${fast.join(", ")}`);
}
const facts = [...new Set(sides.flatMap((s) => Object.keys(s.facts)))];
for (const fact of facts) console.log(`${fact.padEnd(24)} ${sides.map((s) => `${s.name} ${(s.facts[fact] ?? NaN).toFixed(1).padStart(9)}`).join("   ")}`);
if (option("out", "") !== "") fs.writeFileSync(option("out", ""), JSON.stringify({ data, sides: sides.map(({ name, facts, phases }) => ({ name, facts, phases: args.includes("--full") ? phases : undefined })), differ }, null, 1));
if (args.includes("--keep")) console.log(sides.map((s) => s.root).join(" "));
else for (const side of sides) fs.rmSync(side.root, { recursive: true, force: true });
process.exit(differ > 0 ? 1 : 0);
