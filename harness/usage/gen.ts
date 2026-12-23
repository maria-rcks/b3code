// Writes a large, awkward usage history for every reader, the same for the same seed and size.
//   node usage/gen.ts <dir> [--mb 300] [--seed 1] [--only claude,codex]
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1]!;
};
const root = path.resolve(args[0]!);
const totalMb = Number(option("mb", "300"));
const only = option("only", "claude,codex,pi,muse,grok,opencode,antigravity").split(",");
let state = Number(option("seed", "1")) >>> 0 || 1;

const rand = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (max: number) => Math.floor(rand() * max);
const pick = <A>(list: readonly A[]): A => list[int(list.length)]!;
const chance = (p: number) => rand() < p;
const hex = (n: number) => Array.from({ length: n }, () => int(16).toString(16)).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;

const DAY = 86_400_000;
/** History ends here; files are dated by their last record. */
export const END = Date.parse(option("end", "2026-12-20T00:00:00Z"));
const words = "the quick brown fox jumps over a lazy dog while “quoted” text, emoji 🦊 and CJK 漢字 pad the line \\ \" \n\t".split(" ");
const filler: string[] = Array.from({ length: 64 }, (_, i) => {
  let s = "";
  while (s.length < 200 + i * 120) s += pick(words) + " ";
  return s;
});
const prose = (min: number, max: number) => {
  let s = "";
  const want = min + int(max - min);
  while (s.length < want) s += pick(filler);
  return s.slice(0, want).toWellFormed();
};

/** Times cluster around midnight in several zones, and near a clock change. */
const startTime = () => {
  if (chance(0.15)) return Date.parse("2026-11-01T05:30:00Z") + int(7_200_000);
  const day = END - int(100) * DAY;
  return chance(0.4) ? day + pick([0, 5, 8, 18.5, 23.75]) * 3_600_000 - int(1_800_000) : day + int(DAY);
};
const stamp = (ms: number) => {
  const iso = new Date(ms).toISOString();
  if (chance(0.03)) return iso.replace(".000Z", "Z").replace("Z", "+00:00");
  if (chance(0.02)) return new Date(ms + 19_800_000).toISOString().replace("Z", "+05:30");
  if (chance(0.01)) return iso.replace("Z", "456Z");
  return iso;
};

class Out {
  readonly file: string;
  private parts: Buffer[] = [];
  private size = 0;
  private fd: number;
  bytes = 0;
  last = END - 60 * DAY;
  constructor(file: string) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.fd = fs.openSync(file, "w");
  }
  raw(data: Buffer | string) {
    const b = typeof data === "string" ? Buffer.from(data) : data;
    this.parts.push(b);
    this.size += b.length;
    this.bytes += b.length;
    if (this.size > 4_000_000) this.flush();
  }
  line(value: unknown) {
    this.raw(JSON.stringify(value) + (chance(0.005) ? "\r\n" : "\n"));
  }
  /** What a crash or a full disk leaves behind. */
  damage(value: unknown) {
    const text = JSON.stringify(value);
    const how = int(6);
    if (how === 0) this.raw(text.slice(0, int(text.length)) + "\n");
    else if (how === 1) this.raw(text + "}\n");
    else if (how === 2) this.raw(Buffer.concat([Buffer.from([0xff, 0xfe, 0x80]), Buffer.from(text + "\n")]));
    else if (how === 3) this.raw("\n\n   \n");
    else if (how === 4) this.raw(text.replace(":", " ") + "\n");
    // Bad UTF-8 inside a string: JavaScript reads it, with a replacement character.
    else this.raw(Buffer.concat([Buffer.from(text.slice(0, -1) + ',"junk":"'), Buffer.from([0xc3, 0x28, 0xe2, 0x82]), Buffer.from('"}\n')]));
  }
  flush() {
    if (this.size > 0) fs.writeSync(this.fd, Buffer.concat(this.parts, this.size));
    this.parts = [];
    this.size = 0;
  }
  close() {
    this.flush();
    fs.closeSync(this.fd);
    fs.utimesSync(this.file, this.last / 1000, (this.last + int(1000) / 7) / 1000);
    return this.bytes;
  }
}

const claudeModels = ["claude-opus-4-6", "claude-sonnet-4-6[1m]", "claude-fable-5", "claude-haiku-4-5-20251001", "anthropic/claude-opus-4-6", "<synthetic>", "claude-unlisted-9"];

function claude(dir: string, budget: number) {
  let written = 0;
  let previous: string[] = [];
  let files = 0;
  while (written < budget) {
    const session = uuid();
    const sub = chance(0.25);
    const project = path.join(dir, "projects", `-home-dev-${pick(["app", "api", "web", "infra", "docs"])}-${int(12)}`);
    const out = new Out(sub ? path.join(project, uuid(), "subagents", `agent-${hex(8)}.jsonl`) : path.join(project, `${session}.jsonl`));
    let ts = startTime();
    // A resumed session starts with copies of another file's lines.
    if (chance(0.12)) for (const line of previous) out.raw(line);
    const kept: string[] = [];
    const messages = 5 + int(chance(0.1) ? 900 : 120);
    for (let m = 0; m < messages; m++) {
      ts += int(90_000);
      out.line({ type: "user", timestamp: stamp(ts), sessionId: session, uuid: uuid(), message: { role: "user", content: prose(50, chance(0.1) ? 60_000 : 3000) } });
      const id = `msg_${hex(24)}`;
      const requestId = `req_${hex(24)}`;
      const model = pick(claudeModels);
      const creation = int(30_000);
      const usage: any = {
        input_tokens: int(4000), cache_creation_input_tokens: creation, cache_read_input_tokens: int(chance(0.1) ? 900_000 : 150_000), output_tokens: 1 + int(8),
        service_tier: "standard",
      };
      if (chance(0.5)) usage.cache_creation = { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: chance(0.1) ? creation + 5 : int(creation + 1) };
      if (chance(0.05)) usage.speed = "fast";
      if (chance(0.03)) usage.iterations = [{ type: "message", input_tokens: 1 }, { type: "advisor_message", model: "claude-opus-4-6", input_tokens: int(5000), output_tokens: int(900), cache_read_input_tokens: int(9000) }, null, 3];
      const blocks = 1 + int(4);
      for (let b = 0; b < blocks; b++) {
        ts += int(4000);
        if (b === blocks - 1 || chance(0.3)) usage.output_tokens += int(3000);
        const line: any = {
          parentUuid: uuid(), isSidechain: sub, type: "assistant", timestamp: stamp(ts), sessionId: session, uuid: uuid(),
          message: { id, type: "message", role: "assistant", model, content: [b % 2 ? { type: "tool_use", id: `toolu_${hex(20)}`, name: "Write", input: { content: prose(20, 9000), usage: { input_tokens: 999999 } } } : { type: "text", text: prose(20, 4000) }], usage },
        };
        if (!chance(0.03)) line.requestId = requestId;
        if (chance(0.02)) line.costUSD = int(1000) / 997;
        if (chance(0.01)) out.damage(line);
        else out.line(line);
        if (kept.length < 40) kept.push(JSON.stringify(line) + "\n");
      }
      if (chance(0.01)) out.line({ type: "assistant", timestamp: pick(["not a date", "", null, "2026-13-01T00:00:00Z"]), message: { id: "x", model, usage } });
      if (chance(0.005)) out.line({ type: "assistant", timestamp: stamp(ts), sessionId: session, message: { model, usage: { input_tokens: -5, output_tokens: 7.9, cache_read_input_tokens: "12" } } });
      if (chance(0.02)) out.line({ type: "summary", summary: 'mentions "usage" and "type":"assistant"' });
    }
    if (files === 3) {
      // One line past the TypeScript reader's 8 MB streaming limit.
      const line = { type: "assistant", timestamp: stamp(ts), sessionId: session, requestId: "req_big", message: { id: "msg_big", model: "claude-opus-4-6", content: [{ type: "text", text: "x".repeat(9_500_000) + "\\\"" }], usage: { input_tokens: 11, output_tokens: 22 } } };
      out.line(line);
    }
    if (chance(0.05)) out.raw(JSON.stringify({ type: "assistant", timestamp: stamp(ts), sessionId: session, requestId: `req_${hex(8)}`, message: { id: `msg_${hex(8)}`, model: "claude-opus-4-6", usage: { input_tokens: 5, output_tokens: 6 } } }) + (chance(0.5) ? "" : "   "));
    out.last = chance(0.05) ? END - 200 * DAY : ts;
    written += out.close();
    previous = kept;
    files++;
  }
}

const codexUsage = (input: number, cached: number, written: number, output: number, reasoning: number) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output,
});
type CodexUsage = ReturnType<typeof codexUsage>;
const add = (a: CodexUsage, b: CodexUsage) => Object.fromEntries(Object.keys(a).map((k) => [k, (a as any)[k] + (b as any)[k]])) as CodexUsage;
const zero = codexUsage(0, 0, 0, 0, 0);
const oneUsage = () => {
  const input = 100 + int(200_000);
  const cached = int(input);
  const written = chance(0.3) ? int(input - cached) : 0;
  const output = int(5000);
  return codexUsage(input, cached, written, output, int(output + 1));
};

function codex(dir: string, budget: number) {
  let written = 0;
  let parent: { id: string; lines: any[] } | undefined;
  while (written < budget) {
    const id = uuid();
    let ts = startTime();
    const day = new Date(ts).toISOString().slice(0, 10).split("-");
    const file = path.join(dir, "sessions", day[0]!, day[1]!, day[2]!, `rollout-${new Date(ts).toISOString().slice(0, 19).replaceAll(":", "-")}-${id}.jsonl`);
    const out = new Out(file);
    const lines: any[] = [];
    const put = (type: string, payload: unknown, at = ts) => {
      const line = { timestamp: stamp(at), type, payload };
      if (chance(0.004)) out.damage(line);
      else out.line(line);
      lines.push(line);
    };
    const forked = parent !== undefined && chance(0.2);
    put("session_meta", {
      id, model_provider: chance(0.8) ? "openai" : "azure", cwd: "/work", instructions: prose(100, 6000),
      ...(forked ? (chance(0.5) ? { forked_from_id: parent!.id } : { source: { subagent: { thread_spawn: { parent_thread_id: parent!.id } } } }) : {}),
    });
    let total = zero;
    if (forked) {
      for (const line of parent!.lines.slice(0, 60)) {
        ts += int(40);
        out.line({ ...line, timestamp: stamp(ts) });
        const t = line.payload?.info?.total_token_usage;
        if (t) total = t;
      }
      ts += 6000;
    }
    const ledger = chance(0.35);
    if (chance(0.3)) put("event_msg", { type: "thread_settings_applied", thread_settings: { service_tier: pick(["priority", "default", "ultrafast", null, "fast"]) } });
    const turns = 1 + int(25);
    for (let t = 0; t < turns; t++) {
      ts += int(300_000);
      put("turn_context", { turn_id: chance(0.9) ? uuid() : undefined, model: chance(0.97) ? pick(["gpt-5.4", "gpt-6-astra", "gpt-5.5-codex", "o9-unlisted"]) : undefined, cwd: "/work", summary: prose(10, 400) });
      const requests = 1 + int(8);
      for (let r = 0; r < requests; r++) {
        ts += 200 + int(40_000);
        put("response_item", { type: "function_call_output", output: prose(20, chance(0.1) ? 90_000 : 5000) });
        const last = oneUsage();
        if (ledger) put("token_usage_record", { usage: last, ...(chance(0.8) ? { response_id: `resp_${hex(20)}` } : {}) });
        if (chance(0.03)) total = zero;
        // A lost snapshot leaves a gap.
        total = chance(0.02) ? add(add(total, last), oneUsage()) : add(total, last);
        const info: any = { last_token_usage: last, total_token_usage: total, model_context_window: 400_000 };
        const odd = rand();
        if (odd < 0.02) delete info.total_token_usage;
        else if (odd < 0.03) info.last_token_usage = null;
        else if (odd < 0.04) info.last_token_usage = { ...last, cached_input_tokens: last.input_tokens + 1 };
        else if (odd < 0.05) info.total_token_usage = { ...total, total_tokens: 1 };
        else if (odd < 0.06) info.last_token_usage = { ...zero, total_tokens: 12_345 };
        else if (odd < 0.07) info.last_token_usage = { input_tokens: last.input_tokens, output_tokens: last.output_tokens };
        else if (odd < 0.08) info.last_token_usage = { ...last, total_tokens: last.total_tokens + 5 };
        if (chance(0.95)) put("event_msg", { type: "token_count", info, rate_limits: { primary: { used_percent: 3 } } });
        if (chance(0.1)) put("event_msg", { type: "token_count", info });
        if (chance(0.02) && lines.length > 10) {
          // An old snapshot written again.
          const old = lines.at(-int(9) - 1);
          if (old?.payload?.type === "token_count") out.line({ ...old, timestamp: stamp(chance(0.5) ? ts : ts - 500_000) });
        }
      }
    }
    if (chance(0.05)) out.raw(JSON.stringify({ timestamp: stamp(ts + 1), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: oneUsage(), total_token_usage: null } } }));
    out.last = ts;
    written += out.close();
    if (lines.length > 20) parent = { id, lines };
    const roll = rand();
    if (roll < 0.05) {
      const packed = zlib.zstdCompressSync(fs.readFileSync(file));
      fs.writeFileSync(`${file}.zst`, packed);
      fs.utimesSync(`${file}.zst`, ts / 1000, ts / 1000);
      if (chance(0.8)) fs.rmSync(file);
    } else if (roll < 0.1) {
      // Moved after it was read: a copy in both places.
      const copy = path.join(dir, "sessions", "moved", path.basename(file));
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.copyFileSync(file, copy);
      fs.utimesSync(copy, ts / 1000, ts / 1000);
    }
  }
}

function pi(dir: string, budget: number) {
  let written = 0;
  let previous: any[] = [];
  while (written < budget) {
    const id = uuid();
    let ts = startTime();
    const out = new Out(path.join(dir, "sessions", `--work-${int(9)}--`, `${id}.jsonl`));
    out.line({ type: "session", id, version: 3, timestamp: stamp(ts), cwd: "/work" });
    if (chance(0.2)) for (const line of previous) out.line(line);
    const kept: any[] = [];
    for (let m = 0; m < 5 + int(150); m++) {
      ts += int(120_000);
      const usage: any = { input: int(9000), output: int(3000), cacheRead: int(90_000), cacheWrite: int(9000), totalTokens: 1, ...(chance(0.3) ? { reasoning: int(4000) } : {}), ...(chance(0.8) ? { cost: { input: 0, total: chance(0.5) ? 0 : int(5000) / 3331 } } : {}) };
      const base = { id: hex(8), parentId: hex(8), timestamp: stamp(ts) };
      const kind = rand();
      const line: any =
        kind < 0.7
          ? { ...base, type: "message", message: { role: "assistant", provider: pick(["anthropic", "openai", "openrouter"]), model: pick(["claude-opus-4-6", "gpt-5.4", "vendor/unknown-x"]), ...(chance(0.1) ? { responseModel: "gpt-5.4" } : {}), content: [{ type: "text", text: prose(20, 6000) }], usage } }
          : kind < 0.8
            ? { ...base, type: "message", message: { role: "toolResult", content: prose(10, 9000), usage } }
            : kind < 0.85
              ? { ...base, type: "usage", provider: "openai", model: "gpt-5.4", usage }
              : kind < 0.9
                ? { ...base, type: pick(["compaction", "branch_summary"]), summary: prose(5, 900), usage }
                : { ...base, type: "message", message: { role: "user", content: prose(5, 2000) } };
      if (chance(0.01)) line.message = null;
      if (chance(0.01)) usage.cost = {};
      if (chance(0.01)) out.damage(line);
      else out.line(line);
      if (kept.length < 25) kept.push(line);
      if (chance(0.05)) out.line(line);
    }
    out.last = ts;
    written += out.close();
    previous = kept;
  }
}

function muse(dir: string, budget: number) {
  let written = 0;
  let previous: any[] = [];
  while (written < budget) {
    const id = uuid();
    let ts = startTime();
    const d = new Date(ts).toISOString().slice(0, 10).split("-");
    const out = new Out(path.join(dir, "sessions", d[0]!, d[1]!, d[2]!, id, "session.jsonl"));
    fs.writeFileSync(path.join(path.dirname(out.file), "other.jsonl"), "{}\n");
    if (chance(0.2)) for (const line of previous) out.line({ ...line, id: uuid(), stream: { kind: "session", id } });
    const kept: any[] = [];
    for (let m = 0; m < 5 + int(150); m++) {
      ts += int(120_000);
      const input = int(90_000);
      const line: any = {
        schema_version: 1, record_type: "event", payload_type: "runtime.session", payload_schema_version: pick([1, 1, 1, 3, 2]), id: uuid(), recorded_at: ts * 1000 + int(1000), stream: { kind: "session", id },
        payload: {
          ...(chance(0.7) ? { source_run_record_id: uuid() } : {}),
          event: { kind: chance(0.1) ? "automated_review_completed" : "model_completed", model: chance(0.5) ? "muse-1-pro" : { model_id: "gpt-5.4" }, text: prose(10, 6000), usage: { input_tokens: input, output_tokens: int(3000), [pick(["cached_tokens", "cached_input_tokens", "cache_read_tokens"])]: int(input * 1.1), cache_write_tokens: int(9000), reasoning_tokens: int(4000) } },
        },
      };
      if (chance(0.01)) line.recorded_at = -1;
      if (chance(0.01)) out.damage(line);
      else out.line(line);
      if (kept.length < 25) kept.push(line);
    }
    out.last = ts;
    written += out.close();
    previous = kept;
  }
}

function grok(dir: string, budget: number) {
  let written = 0;
  while (written < budget) {
    const id = uuid();
    let ts = startTime();
    const out = new Out(path.join(dir, "sessions", `%2Fwork%2F${int(9)}`, id, "updates.jsonl"));
    for (let m = 0; m < 5 + int(150); m++) {
      ts += int(120_000);
      out.line({ timestamp: ts / 1000, method: "session/update", params: { sessionId: id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: prose(10, 6000) } } } });
      const part = () => ({ inputTokens: int(90_000), outputTokens: int(3000), cachedReadTokens: int(50_000), ...(chance(0.3) ? { cacheCreationTokens: int(900) } : {}), reasoningTokens: int(4000), modelCalls: int(6), ...(chance(0.7) ? { costUsdTicks: int(9_000_000_000) } : {}) });
      const line: any = {
        timestamp: chance(0.5) ? Math.floor(ts / 1000) : ts,
        params: { sessionId: id, ...(chance(0.8) ? { _meta: { agentTimestampMs: ts } } : {}), update: { sessionUpdate: "turn_completed", ...(chance(0.95) ? { prompt_id: `p${m % 40}` } : {}), usage: { ...part(), ...(chance(0.7) ? { modelUsage: Object.fromEntries(["grok-4.5", "grok-5", "10", "grok-code"].slice(0, 1 + int(4)).map((name) => [name, part()])) } : {}) } } },
      };
      if (chance(0.01)) out.damage(line);
      else out.line(line);
      if (chance(0.05)) out.line(line);
    }
    out.last = ts;
    written += out.close();
  }
}

function opencode(dir: string, budget: number) {
  fs.mkdirSync(dir, { recursive: true });
  const message = (ts: number) => ({
    role: chance(0.9) ? "assistant" : "user", modelID: pick(["claude-opus-4-6", "gpt-5.4", "big-pickle-free", "kimi-k3"]), providerID: pick(["anthropic", "openai", "opencode", "opencode-go"]),
    cost: chance(0.5) ? 0 : int(9000) / 7777, time: { created: ts, completed: ts + 5 }, summary: { diffs: prose(10, 8000) },
    tokens: { input: int(9000), output: int(3000), reasoning: chance(0.4) ? int(900) : 0, cache: { read: int(90_000), write: int(900) } },
  });
  const ids: string[] = [];
  for (const [n, name] of ["opencode.db", "opencode-beta.db"].entries()) {
    const file = path.join(dir, name);
    fs.rmSync(file, { force: true });
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL); CREATE INDEX message_time ON message (time_created)");
    if (n === 1) {
      db.exec("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, fork_session_id TEXT, fork_boundary TEXT, time_created INTEGER NOT NULL); CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)");
    }
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
    let written = 0;
    let session = uuid();
    while (written < budget * (n === 0 ? 0.6 : 0.2)) {
      if (chance(0.02)) session = `ses_${hex(20)}`;
      const ts = startTime();
      const id = chance(0.03) && ids.length > 0 ? `${pick(ids)}` : `msg_${hex(24)}`;
      let data = JSON.stringify(message(ts));
      if (chance(0.01)) data = data.slice(0, 30);
      try {
        insert.run(id, session, ts, ts + int(9) * 1000, data);
      } catch {}
      ids.push(id);
      written += data.length;
    }
    if (n === 1) {
      const add = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (let s = 0; s < 60; s++) {
        const parentId = `ses_${hex(20)}`;
        let ts = startTime();
        db.prepare("INSERT INTO session_v2 VALUES (?, NULL, NULL, ?)").run(parentId, ts);
        const rows: any[] = [];
        for (let i = 0; i < 40; i++) {
          ts += int(90_000);
          const m: any = message(ts);
          delete m.role;
          m.model = { id: m.modelID, providerID: m.providerID };
          const row = [`m_${hex(20)}`, parentId, pick(["assistant", "assistant", "user", "compaction"]), i, ts, ts, JSON.stringify(m)];
          rows.push(row);
          (add.run as any)(...row);
        }
        if (chance(0.6)) {
          const forkId = `ses_${hex(20)}`;
          const boundary = rows[10 + int(20)]!;
          const kind = pick(["through", "before"]);
          db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run(forkId, parentId, JSON.stringify({ type: kind, messageID: chance(0.9) ? boundary[0] : "gone" }), ts + 1000);
          for (const row of rows) if (row[3] < boundary[3] || (kind === "through" && row[3] === boundary[3])) (add.run as any)(`m_${hex(20)}`, forkId, ...row.slice(2));
          for (let i = 0; i < 5; i++) (add.run as any)(`m_${hex(20)}`, forkId, "assistant", 100 + i, ts + 5000 + i, ts + 5000 + i, JSON.stringify({ ...message(ts + 5000 + i), role: undefined }));
        }
      }
    }
    db.exec("COMMIT");
    db.close();
  }
  // Before the database, one file per message.
  for (let s = 0; s < 40; s++) {
    const ses = `ses_${hex(20)}`;
    const at = path.join(dir, "storage", "message", ses);
    fs.mkdirSync(at, { recursive: true });
    for (let i = 0; i < 50; i++) {
      const ts = startTime();
      const id = chance(0.1) ? pick(ids) : `msg_${hex(24)}`;
      const file = path.join(at, `${id}.json`);
      fs.writeFileSync(file, chance(0.02) ? "{" : JSON.stringify({ ...message(ts), id, sessionID: ses }));
      fs.utimesSync(file, ts / 1000, ts / 1000);
    }
  }
}

// --- protobuf, enough of it for Antigravity's metadata
const varint = (n: number | bigint): number[] => {
  let v = BigInt(n);
  const out: number[] = [];
  do {
    const byte = Number(v & 127n);
    v >>= 7n;
    out.push(v > 0n ? byte | 128 : byte);
  } while (v > 0n);
  return out;
};
const field = (n: number, value: number | string | Uint8Array | number[]): number[] =>
  typeof value === "number" ? [...varint(n * 8), ...varint(value)] : (() => {
    const bytes = typeof value === "string" ? [...Buffer.from(value)] : [...value];
    return [...varint(n * 8 + 2), ...varint(bytes.length), ...bytes];
  })();

function antigravity(dir: string, budget: number) {
  const at = path.join(dir, "conversations");
  fs.mkdirSync(at, { recursive: true });
  let written = 0;
  const responses: string[] = [];
  const names = ["Gemini 4 Argon (High)", "Claude 4.6 Opus (Thinking)", "gemini-3.8-flash-high", "model_placeholder_m12", "GPT-OSS 120B", ""];
  while (written < budget) {
    const file = path.join(at, `${uuid()}.db`);
    const db = new DatabaseSync(file);
    const kind = int(4);
    if (kind !== 0) db.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)");
    if (kind !== 1) db.exec("CREATE TABLE steps (idx INTEGER, metadata BLOB)");
    if (chance(0.5)) db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB)");
    let ts = Math.floor(startTime() / 1000);
    const time = (s: number) => [...field(1, s), ...field(2, int(999_999_999))];
    const usage = () => {
      const id = chance(0.2) && responses.length > 0 ? pick(responses) : `resp-${hex(16)}`;
      responses.push(id);
      return [...(chance(0.7) ? field(1, pick([1418, 1402, 1318, 246, 9999])) : []), ...field(2, int(9000)), ...field(3, int(3000)), ...(chance(0.3) ? field(4, int(900)) : []), ...field(5, int(90_000)), ...(chance(0.5) ? field(9, int(900)) : []), ...(chance(0.5) ? field(10, int(900)) : []), ...(chance(0.8) ? field(pick([7, 11, 12]), id) : []), ...(chance(0.2) ? field(11, id) : [])];
    };
    db.exec("BEGIN");
    if (kind !== 0) {
      const add = db.prepare("INSERT INTO gen_metadata VALUES (?, ?)");
      for (let i = 0; i < 10 + int(60); i++) {
        ts += int(300);
        const inner = [
          ...field(2, prose(100, 9000)), ...(chance(0.8) ? field(3, pick([1418, 1402, 1318, 246, 9999])) : []), ...field(4, usage()), ...(chance(0.8) ? field(9, field(4, time(ts))) : []),
          ...(chance(0.1) ? field(17, field(2, usage())) : []), ...field(19, pick(names)), ...(chance(0.3) ? field(21, pick(names)) : []),
        ];
        const blob = Uint8Array.from(field(1, inner));
        written += blob.length;
        add.run(i, chance(0.002) ? blob.slice(0, 40) : blob);
      }
    }
    if (kind !== 1) {
      const add = db.prepare("INSERT INTO steps VALUES (?, ?)");
      for (let i = 0; i < 10 + int(60); i++) {
        ts += int(300);
        const model = [...(chance(0.7) ? field(1, pick([1418, 1402, 1318, 246, 9999])) : []), ...field(8, pick(names)), ...field(12, pick(names))];
        const blob = Uint8Array.from([...field(1, time(ts)), ...(chance(0.5) ? field(8, time(ts + 3)) : []), ...field(5, prose(50, 5000)), ...(chance(0.9) ? field(9, usage()) : []), ...(chance(0.7) ? field(24, model) : []), ...(chance(0.05) ? field(28, field(2, usage())) : [])]);
        written += blob.length;
        add.run(i, chance(0.1) ? null : blob);
      }
    }
    if (chance(0.5)) {
      try {
        db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(Uint8Array.from(field(2, time(ts))));
      } catch {}
    }
    db.exec("COMMIT");
    db.close();
    fs.utimesSync(file, ts, ts);
  }
  const other = new DatabaseSync(path.join(dir, "conversations", "conversation_summaries.db"));
  other.exec("CREATE TABLE summaries (id TEXT)");
  other.close();
}

const share: Record<string, [number, (dir: string, bytes: number) => void]> = {
  claude: [0.45, claude], codex: [0.3, codex], pi: [0.05, pi], muse: [0.04, muse], grok: [0.04, grok], opencode: [0.07, opencode], antigravity: [0.05, antigravity],
};
if (import.meta.main) {
  fs.rmSync(root, { recursive: true, force: true });
  for (const name of only) {
    const [part, make] = share[name]!;
    make(path.join(root, name), totalMb * 1e6 * (only.length === 1 ? 1 : part));
  }
  let files = 0;
  let bytes = 0;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) walk(at);
      else {
        files++;
        bytes += fs.statSync(at).size;
      }
    }
  };
  walk(root);
  console.log(JSON.stringify({ root, files, mb: Math.round(bytes / 1e6) }));
}
