// Random input for every way into the server, repeatable from its seed. Nothing may end the process, silence it,
// or leave it working forever.
//   T3_BLOOD=<binary> node fuzz/run.ts [--only rpc,git,http,frames,terminal,rows,files,forge,deep] [--seconds 60] [--seed 1] [--jobs 6]
//   node fuzz/run.ts --again              # only the inputs in regressions.json, which once ended it
//   node fuzz/run.ts --only rows --seed 4711 --rounds 1
// Provider transcripts are `replays/run.ts --fuzz`. Methods that update, install or stop the server are left out.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { sleep } from "../lib/clock.ts";
import { http, PROTOCOL, Rpc } from "../lib/rpc.ts";
import { git } from "../lib/server.ts";
import { replayRoots } from "../reads/replaySeed.ts";
import { sendRaw } from "./raw.ts";
import { copyRoot, type Death, Rig, trapIn } from "./rig.ts";
import { bend, bytes, mutate, number, Rng, text } from "./wild.ts";

const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "rpc,git,http,frames,terminal,rows,files,forge,deep" },
    seconds: { type: "string", default: "60" },
    rounds: { type: "string", default: "1000000" },
    seed: { type: "string", default: "1" },
    jobs: { type: "string", default: "6" },
    file: { type: "string", default: `${os.homedir()}/payloads.ndjson` },
    home: { type: "string", default: "/dev/shm/h/fuzz-home" },
    again: { type: "boolean", default: false },
  },
});
const here = path.dirname(fileURLToPath(import.meta.url));
const SKIP = /update|install|reclaim|restart|shutdown|cleanup|removeTool|retention|relay|cloud|speech|voice/i;

// ---- what there is to talk about ---------------------------------------------------------------

/** One folder with real threads, made once by the TypeScript server and copied for every rig. */
const seeded = async () => {
  if (!fs.existsSync(path.join(args.home, "base"))) {
    const [first, ...rest] = await replayRoots("ts-src", {});
    fs.rmSync(args.home, { recursive: true, force: true });
    fs.cpSync(first!, args.home, { recursive: true, verbatimSymlinks: true });
    fs.writeFileSync(path.join(args.home, "was"), first!);
    for (const r of [first!, ...rest]) fs.rmSync(r, { recursive: true, force: true });
  }
  return args.home;
};
const fresh = () => {
  const root = copyRoot(args.home);
  const was = fs.readFileSync(path.join(args.home, "was"), "utf8");
  const db = new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"));
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%'").all() as any[])
    for (const c of db.prepare(`PRAGMA table_info("${name}")`).all() as any[])
      try {
        db.prepare(`UPDATE "${name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE typeof("${c.name}") = 'text' AND instr("${c.name}", ?) > 0`).run(was, root, was);
      } catch {}
  db.close();
  return root;
};
/** Ids of what a folder holds, by the names payloads use. */
const known = (root: string): Record<string, string[]> => {
  const db = new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"), { readOnly: true });
  const all = (sql: string) => {
    try {
      return (db.prepare(sql).all() as any[]).map((r) => String(Object.values(r)[0]));
    } catch {
      return [];
    }
  };
  const table = (name: string, column: string) => all(`SELECT ${column} FROM orchestration_v2_projection_${name} LIMIT 40`);
  const threads = table("threads", "thread_id");
  const cwd = path.join(root, "project");
  const files = spawnSync("git", ["ls-files", "-z"], { cwd, encoding: "latin1" }).stdout.split("\0").filter(Boolean).map((f) => Buffer.from(f, "latin1").toString("utf8"));
  const refs = spawnSync("git", ["for-each-ref", "--format=%(refname:short)"], { cwd, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const shas = spawnSync("git", ["log", "--all", "--format=%H"], { cwd, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const out: Record<string, string[]> = {
    threadId: threads, sourceThreadId: threads, parentThreadId: threads, threadIds: threads,
    projectId: all("SELECT project_id FROM projection_projects"),
    runId: table("runs", "run_id"), turnItemId: table("turn_items", "turn_item_id"), itemId: table("turn_items", "turn_item_id"),
    checkpointId: table("checkpoints", "checkpoint_id"), scopeId: table("checkpoints", "scope_id"), nodeId: table("execution_nodes", "node_id"),
    messageId: table("messages", "message_id"), providerThreadId: table("provider_threads", "provider_thread_id"),
    cwd: [cwd, cwd, path.join(cwd, "sub"), "/nope", root], workspaceRoot: [cwd], worktreePath: [cwd], projectPath: [cwd],
    instanceId: ["claudeAgent", "codex", "cursor", "opencode", "grok", "antigravity", "devReplay", "pi", "muse", "kiro"], providerInstanceId: ["claudeAgent", "codex", "devReplay"],
    path: [...files, "", ".", "sub"], relativePath: files, filePath: files, oldPath: files, newPath: files, file: files,
    refName: refs, baseRef: [...refs, ...shas], branch: refs, ref: [...refs, ...shas], newRefName: ["new", "é/x", ...refs], sha: shas, commit: shas,
    terminalId: ["term-1", "default"], query: ["a", "é", "line", "TODO", "the", "日"],
  };
  db.close();
  return out;
};

/** File, branch, author and remote names git allows and people have, and some only programs make. */
const oddRepository = (r: Rng, project: string) => {
  const run = (...a: string[]) => spawnSync("git", ["-c", "user.name=ü <x", "-c", "user.email=é@", "-c", "core.quotePath=false", ...a], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
  const NAMES = ["é.txt", "日本/語.md", "😀", "a\nb", "a\tb", '"q"', "-dash", "--", " lead", "trail ", "a\\b", "x".repeat(200), "sub/😀/é", ".gitattributes", "CON", "a'b", "$(id)", "%41", "%zz", "a:b", "a*b", "[x]", "{a,b}", "R100", "=>", "a => b", "{a => b}/c"];
  const write = (name: string | Buffer, body: Buffer | string) => {
    const at = Buffer.concat([Buffer.from(`${project}/`), Buffer.from(name)]);
    try {
      fs.mkdirSync(at.subarray(0, at.lastIndexOf(47)), { recursive: true });
      fs.writeFileSync(at, body);
    } catch {}
  };
  const body = () => r.pick([() => bytes(r, 400), () => Buffer.from(Array.from({ length: 30 }, () => text(r)).join("\n")), () => Buffer.from(""), () => Buffer.from("é".repeat(9000)), () => Buffer.from("a\r\nb\r\n\\ No newline"), () => Buffer.from([0xff, 0xfe, 0, 10])])();
  for (let i = 0; i < 6; i++) write(r.pick(NAMES), body());
  write(Buffer.from([0xe9, 0x2e, 0x74]), body());
  write(Buffer.concat([Buffer.from("sub/"), Buffer.from([0xff, 0x80])]), body());
  run("add", "-A");
  run("-c", "i18n.commitEncoding=latin1", "commit", "-q", "-m", Buffer.from(text(r).replaceAll("\0", ""), "utf8").toString("latin1") || "x", "--author", `${r.pick(["é", "😀", "a <b"])} <${r.pick(["", "é", "a@b"])}>`);
  for (const b of ["é", "日本/語", "😀", "feature/é-x", "a.b", "x".repeat(180)]) if (r.chance(0.6)) run("branch", "--", b);
  if (r.chance(0.5)) run("checkout", "-q", r.pick(["é", "日本/語", "😀"]));
  if (r.chance(0.2)) run("checkout", "-q", "--detach");
  const REMOTES = ["https://dev.azure.com", "https://dev.azure.com/", "https://dev.azure.com/é", "https://x.visualstudio.com/", "https://x.visualstudio.com/DefaultCollection", "git@ssh.dev.azure.com:v3/a/b/c", "git@ssh.dev.azure.com:v3/a", "https://github.com", "https://github.com/", "https://github.com/a", "https://github.com/a/b/c.git", "git@github.com:", "git@github.com:é/é.git", "ssh://git@[::1]:22/a", "https://gitlab.com/a/b/c/d.git", "https://bitbucket.org/é", "file:///é", "../x", "é", ":", "@", "https://user:p@é@h/a/b", "https://codeberg.org/a/b", "ext::é", "git@bitbucket.org:a/b", "https://git.cafe/a/b"];
  for (const name of ["origin", "upstream", "é"]) if (r.chance(0.7)) run("config", `remote.${name}.url`, r.chance(0.8) ? r.pick(REMOTES) : text(r).replaceAll("\0", ""));
  if (r.chance(0.3)) fs.appendFileSync(path.join(project, ".git/config"), `\n[branch "é"]\n\tremote = ${r.pick(["é", ".", ""])}\n\tmerge = ${r.pick(["refs/heads/é", "é", ""])}\n[é]\n`);
  if (r.chance(0.3)) write(".gitmodules", mutate(r, { t: `[submodule "é"]\n\tpath = sub/é\n\turl = ../é\n` }).t ?? "");
  for (let i = 0; i < 5; i++) write(r.pick(NAMES), body());
  if (r.chance(0.5)) run("mv", "é.txt", "é → 日.txt");
  if (r.chance(0.3)) run("add", "-A");
  if (r.chance(0.2)) fs.writeFileSync(path.join(project, ".git/HEAD"), r.pick(["ref: refs/heads/é\n", "é", "", "ref: ", "0".repeat(40)]));
  if (r.chance(0.2)) fs.writeFileSync(path.join(project, ".git", r.pick(["MERGE_HEAD", "REBASE_HEAD", "packed-refs"])), text(r));
  for (const f of ["package.json", ".t3/config.json", ".vscode/settings.json", "AGENTS.md", ".claude/skills/é/SKILL.md", ".gitignore"]) if (r.chance(0.4)) write(f, r.chance(0.5) ? JSON.stringify(mutate(r, { name: "x", scripts: { dev: "vite", é: "é" }, setup: [{ name: "a", command: "b" }] })) : body());
};

// ---- targets -----------------------------------------------------------------------------------

interface Finding extends Death {
  target: string;
  seed: number;
  input: unknown;
}
const findings: Finding[] = [];
const counts: Record<string, { cases: number; deaths: number; answers: Record<string, number> }> = {};
const tally = (name: string) => (counts[name] ??= { cases: 0, deaths: 0, answers: {} });
const note = (name: string, answer: string) => (tally(name).answers[answer] = (tally(name).answers[answer] ?? 0) + 1);
const found = (f: Finding) => {
  // One report for each place it stops at.
  const place = / at (\S+\.blood:\d+)/.exec(f.why)?.[1] ?? f.why.split("\n")[0]!;
  tally(f.target).deaths++;
  const first = !findings.some((o) => o.why.includes(place) && o.what === f.what);
  findings.push(f);
  if (first) console.log(`${f.what} ${f.target} seed ${f.seed}\n   ${f.why.replaceAll("\n", "\n   ")}\n   ${JSON.stringify(f.input).slice(0, 900)}`);
};

interface Case { method: string; input: any }
const corpus: Case[] = fs.existsSync(args.file)
  ? fs.readFileSync(args.file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c.kind === "valid" && !SKIP.test(c.method)).map((c) => ({ method: c.method, input: JSON.parse(c.input) }))
  : [];
const byMethod = new Map<string, Case[]>();
for (const c of corpus) byMethod.set(c.method, [...(byMethod.get(c.method) ?? []), c]);
const methods = [...byMethod.keys()].sort();
/** Methods that read a folder, for the odd repositories. */
const folderMethods = methods.filter((m) => byMethod.get(m)!.some((c) => c.input && typeof c.input === "object" && ("cwd" in c.input || "projectId" in c.input || "workspaceRoot" in c.input)));

const place = (r: Rng, v: any, names: Record<string, string[]>): any => {
  if (Array.isArray(v)) return v.map((x) => place(r, x, names));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    const real = names[k];
    if (real?.length && r.chance(0.85)) return [k, Array.isArray(x) ? [r.pick(real)] : r.pick(real)];
    return [k, place(r, x, names)];
  }));
};
const wellFormed = (v: any): string => JSON.stringify(v) ?? "null";

/** Sends requests together and waits for what comes back. */
const send = async (rig: Rig, name: string, list: Array<{ method: string; payload: string }>) => {
  const client = await Rpc.connect(rig.server.origin, rig.token);
  let left = list.length;
  let done = () => {};
  const all = new Promise<void>((resolve) => (done = resolve));
  client.socket.addEventListener("message", (event) => {
    for (const m of [JSON.parse(event.data as string)].flat()) {
      if (m._tag === "Chunk") client.socket.send(JSON.stringify({ _tag: "Ack", requestId: m.requestId }));
      if (m._tag !== "Exit") continue;
      note(name, m.exit._tag === "Success" ? "success" : m.exit.cause?.[0]?._tag === "Fail" ? "typed failure" : "defect");
      if (--left === 0) done();
    }
  });
  client.socket.addEventListener("close", () => done());
  list.forEach((c, i) => client.socket.send(`{"_tag":"Request","id":"f${i}","tag":${JSON.stringify(c.method)},"payload":${c.payload},"headers":[]}`));
  await Promise.race([all, sleep(1500)]);
  client.close();
};
const rpcBatch = (r: Rng, names: Record<string, string[]>, from: string[], n: number) =>
  Array.from({ length: n }, () => {
    const c = r.pick(byMethod.get(r.pick(from))!);
    let input = place(r, c.input, names);
    if (r.chance(0.6)) input = mutate(r, input);
    return { method: c.method, payload: wellFormed(input) };
  });
const rpcTarget = (name: string, from: () => string[], prepare?: (r: Rng, root: string) => void) => async (seed: number, once: boolean) => {
  const r = new Rng(seed);
  const root = fresh();
  prepare?.(r, path.join(root, "project"));
  const names = known(root);
  const rig = new Rig(() => ({ root }));
  await rig.open();
  try {
    for (let i = 0; i < (once ? 60 : 25); i++) {
      const list = rpcBatch(r, names, from(), 24);
      tally(name).cases += list.length;
      await send(rig, name, list).catch(() => {});
      const bad = rig.alive() && i % 5 !== 4 ? undefined : await rig.check();
      if (bad) return found({ ...bad, target: name, seed, input: list });
    }
  } finally {
    await rig.close();
  }
};

const ROUTES = [
  "GET /", "GET /ws", "GET /assets/x.js", "GET /.well-known/t3/environment", "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-protected-resource/mcp", "GET /.well-known/oauth-authorization-server",
  "GET /api/assets/{x}/{x}", "GET /api/auth/session", "GET /api/connect/link-state", "GET /api/links/thread/history", "GET /api/links/thread/item", "GET /api/links/thread/stream", "GET /api/orchestration/shell", "GET /api/orchestration/threads/{threadId}",
  "GET /api/orchestration/threads/{threadId}/bounded", "GET /api/orchestration/threads/{threadId}/history", "GET /api/orchestration/threads/{threadId}/transcript", "GET /api/preview-stream/download", "GET /api/projects", "GET /api/voice/models", "GET /api/voice/status",
  "GET /api/voice/cloud/keys", "GET /oauth/mcp/authorize", "GET /ws/voice", "HEAD /api/preview-stream/download", "GET /api/guest/session", "GET /api/guest/item", "GET /api/guest/history", "GET /api/guest/stream", "GET /api/guest/media", "GET /api/guest/render", "GET /api/guest/attachment",
  "GET /api/guest/command-output", "POST /api/guest/messages", "POST /api/guest/redeem", "POST /api/attachments/upload/{x}", "POST /api/auth/browser-session", "POST /api/auth/pairing-token", "POST /api/auth/websocket-ticket", "POST /api/auth/websocket-ticket/{x}", "POST /api/auth/connect-devices/approve",
  "POST /api/connect/link-proof", "POST /api/connect/preferences", "POST /api/connect/reachability", "POST /api/connect/relay-config", "POST /api/connect/live-activity-preference", "POST /api/observability/v1/traces", "POST /api/peer-link/client-pairing", "POST /api/preview-stream/upload", "POST /api/projects/mutate",
  "POST /api/pull-requests/diff", "POST /api/t3-connect/health", "POST /api/t3-connect/mint-credential", "POST /api/voice/transcribe", "POST /api/voice/post-process", "POST /api/voice/cloud/{x}/key", "POST /oauth/mcp/register", "POST /oauth/mcp/token", "POST /oauth/mcp/approval", "POST /oauth/mcp/decision", "POST /oauth/mcp/revoke",
  "POST /oauth/token", "POST /mcp", "GET /mcp", "DELETE /mcp", "OPTIONS /api/auth/session",
];
const HEADERS = ["Cookie", "Range", "If-Range", "If-None-Match", "If-Modified-Since", "Accept-Encoding", "Content-Encoding", "Transfer-Encoding", "Content-Length", "Expect", "Origin", "Host", "DPoP", "User-Agent", "X-Forwarded-For", "Forwarded", "Accept", "Accept-Language", "Upgrade", "Connection", "Sec-WebSocket-Extensions", "Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol", "traceparent", "b3", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-Id", "X-T3-Orchestration-Protocol", "Content-Type"];
const line = (s: string) => s.replaceAll(/[\r\n\0]/g, "").toWellFormed();
const request = (r: Rng, names: Record<string, string[]>, token: string, port: number) => {
  const [method, where] = r.pick(ROUTES).split(" ") as [string, string];
  const url = where.replaceAll(/\{(\w+)\}/g, (_, k) => (names[k]?.length && r.chance(0.7) ? encodeURIComponent(r.pick(names[k]!)) : r.chance(0.5) ? encodeURIComponent(line(text(r)).slice(0, 300)) : line(text(r)).slice(0, 300)));
  const keys = ["orchestrationProtocol", "wsTicket", "id", "state", "cwd", "code", "token", "threadId", "itemId", "before", "after", "limit", "cursor", "client_id", "redirect_uri", "scope", "code_challenge", "w", "format", "sequence"];
  const q = r.chance(0.6) ? `?${Array.from({ length: 1 + r.int(4) }, () => { const k = r.pick(keys); return `${k}=${encodeURIComponent(line(names[k]?.length && r.chance(0.5) ? r.pick(names[k]!) : r.chance(0.3) ? String(number(r)) : text(r)).slice(0, 400))}`; }).join("&")}` : "";
  const auth = r.pick([`Bearer ${token}`, `Bearer ${token}`, `Bearer ${token}`, `Bearer ${bend(r, token)}`, `Bearer ${text(r)}`, `DPoP ${text(r)}`, text(r), `Basic ${Buffer.from(text(r)).toString("base64")}`, undefined]);
  const json = mutate(r, { jsonrpc: "2.0", id: 1, method: r.pick(["initialize", "tools/list", "tools/call", "resources/read", "ping", "x"]), params: { name: r.pick(["preview_status", "list_threads", "x"]), arguments: { threadId: r.pick(names.threadId!) }, protocolVersion: "2025-06-18", capabilities: {} }, credential: "ABCDEFGHJKLM", code: "x", type: "project.create", projectId: r.pick(names.projectId!), scopes: ["a"], resourceSpans: [{ scopeSpans: [{ spans: [{ name: "x", startTimeUnixNano: "1", endTimeUnixNano: "2", attributes: [{ key: "a", value: { intValue: "1" } }] }] }] }] }, 1 + r.int(4));
  const form = ["grant_type", "subject_token_type", "requested_token_type", "subject_token", "code", "client_id", "scope", "code_verifier", "refresh_token"].map((k) => `${k}=${encodeURIComponent(line(k === "grant_type" ? r.pick(["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:token-exchange"]) : text(r)))}`).join("&");
  const [kind, body] = method === "GET" || method === "HEAD" || method === "OPTIONS" ? ["", Buffer.alloc(0)] : r.pick([["application/json", Buffer.from(wellFormed(json))], ["application/json", Buffer.from(wellFormed(json))], ["application/json", Buffer.from(bend(r, wellFormed(json)))], ["application/x-www-form-urlencoded", Buffer.from(form)], ["multipart/form-data; boundary=x", Buffer.from(`--x\r\nContent-Disposition: form-data; name="audio"; filename="é"\r\nContent-Type: ${line(text(r))}\r\n\r\n${text(r)}\r\n--x--`)], ["application/octet-stream", bytes(r, 300)]] as Array<[string, Buffer]>);
  const extra = Array.from({ length: r.int(4) }, () => `${r.pick(HEADERS)}: ${line(r.pick([text(r), `bytes=${number(r)}-${number(r)}`, `t3_session=${text(r)}`, "gzip;q=é, br;q=9", `"${text(r)}"`, "chunked", "websocket"]))}`);
  return Buffer.concat([Buffer.from([`${method} ${r.chance(0.9) ? (url + q).replaceAll(" ", "%20") : url + q} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `X-T3-Orchestration-Protocol: ${PROTOCOL}`, ...(kind ? [`Content-Type: ${kind}`, `Content-Length: ${body.length}`] : []), ...(auth === undefined ? [] : [`Authorization: ${line(auth)}`]), ...extra, "Connection: close"].join("\r\n") + "\r\n\r\n"), body]);
};
const httpTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const names = known(root);
  const rig = new Rig(() => ({ root }));
  await rig.open();
  try {
    for (let i = 0; i < 40; i++) {
      const list = Array.from({ length: 40 }, () => request(r, names, rig.token, rig.server.port));
      tally("http").cases += list.length;
      for (const got of await Promise.all(list.map((d) => sendRaw(rig.server.port, d)))) note("http", got.split(" ")[1] ?? "closed");
      const bad = rig.alive() && i % 5 !== 4 ? undefined : await rig.check();
      if (bad) return found({ ...bad, target: "http", seed, input: list.map((d) => d.toString("base64")) });
    }
  } finally {
    await rig.close();
  }
};

/** WebSocket frames as no client library would send them, on a socket with a valid ticket. */
const frame = (r: Rng, op: number, body: Buffer, more = {} as { fin?: boolean; rsv?: number; mask?: boolean; length?: number }) => {
  const n = more.length ?? body.length;
  const head = [(more.fin === false ? 0 : 128) | ((more.rsv ?? 0) << 4) | op];
  const m = more.mask === false ? 0 : 128;
  if (n < 126) head.push(m | n);
  else if (n < 65536) head.push(m | 126, n >> 8, n & 255);
  else head.push(m | 127, 0, 0, 0, 0, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  const key = m ? randomBytesOf(r, 4) : Buffer.alloc(0);
  return Buffer.concat([Buffer.from(head), key, m ? Buffer.from(body.map((b, i) => b ^ key[i % 4]!)) : body]);
};
const randomBytesOf = (r: Rng, n: number) => Buffer.from(Array.from({ length: n }, () => r.int(256)));
const envelope = (r: Rng, names: Record<string, string[]>) => {
  const [c] = rpcBatch(r, names, methods, 1);
  const whole = { _tag: r.pick(["Request", "Request", "Request", "Ack", "Interrupt", "Ping", "Pong", "Eof", "x"]), id: r.pick(["1", 1, "é", "", "99999999999999999999"]), requestId: r.pick(["1", "é", 7]), tag: c!.method, payload: JSON.parse(c!.payload), headers: r.pick([[], [["a", "b"]], [["é"]], {}, null]), traceId: "x", spanId: "é", sampled: true };
  const json = wellFormed(mutate(r, r.chance(0.2) ? [whole, whole] : whole));
  return r.chance(0.3) ? bend(r, json) : json;
};
const framesTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const names = known(root);
  const rig = new Rig(() => ({ root }));
  await rig.open();
  try {
    for (let i = 0; i < 60; i++) {
      const socketsOf = await Promise.all(Array.from({ length: 6 }, async () => {
        const ticket = (await http(rig.server.origin, "POST", "/api/auth/websocket-ticket", { token: rig.token })).body?.ticket;
        const compress = r.chance(0.5);
        const hello = Buffer.from([`GET /ws?orchestrationProtocol=${PROTOCOL}&wsTicket=${encodeURIComponent(ticket)}&clientCapabilities=${encodeURIComponent(line(text(r)).slice(0, 80))} HTTP/1.1`, `Host: 127.0.0.1:${rig.server.port}`, "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`, "Sec-WebSocket-Version: 13", ...(compress ? [`Sec-WebSocket-Extensions: permessage-deflate${r.pick(["", "; client_max_window_bits", "; client_no_context_takeover", "; server_max_window_bits=9", "; server_max_window_bits=é"])}`] : [])].join("\r\n") + "\r\n\r\n");
        const out: Buffer[] = [hello];
        for (let k = 0; k < 12; k++) {
          const body = Buffer.from(envelope(r, names));
          switch (r.int(9)) {
            case 0: { const at = r.int(body.length + 1); out.push(frame(r, 1, body.subarray(0, at), { fin: false }), frame(r, 9, Buffer.from("é")), frame(r, 0, body.subarray(at))); break; }
            case 1: out.push(frame(r, r.int(16), body.subarray(0, 120), { rsv: r.int(8) })); break;
            case 2: out.push(frame(r, 1, randomBytesOf(r, r.int(300)))); break;
            case 3: out.push(frame(r, 1, randomBytesOf(r, 1 + r.int(300)), { rsv: 4 })); break;
            case 4: out.push(frame(r, 8, Buffer.concat([Buffer.from([3, r.int(256)]), Buffer.from(text(r))]).subarray(0, 125))); break;
            case 5: out.push(frame(r, 2, body)); break;
            case 6: if (r.chance(0.2)) out.push(frame(r, 1, body, { length: r.pick([0, 1, body.length + 1, 4294967295]) })); break;
            default: out.push(frame(r, 1, body));
          }
        }
        return out;
      }));
      tally("frames").cases += socketsOf.length * 12;
      await Promise.all(socketsOf.map((o) => sendRaw(rig.server.port, [o[0]!, Buffer.concat(o.slice(1))], 400)));
      const bad = rig.alive() && i % 6 !== 5 ? undefined : await rig.check();
      if (bad) return found({ ...bad, target: "frames", seed, input: socketsOf.map((o) => Buffer.concat(o.slice(1)).toString("base64")) });
    }
  } finally {
    await rig.close();
  }
};

/** Programs that print anything, in terminals several clients watch while they are resized and cleared. */
const terminalTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const rig = new Rig(() => ({ root }));
  await rig.open();
  const cwd = path.join(root, "project");
  try {
    for (let i = 0; i < 12; i++) {
      const input: string[] = [];
      await Promise.all(Array.from({ length: 4 }, async (_, k) => {
        const at = { threadId: `t${i}-${k}`, terminalId: r.pick(["term-1", "é", "default"]) };
        const file = path.join(root, `out-${i}-${k}`);
        const data = bytes(r, r.pick([200, 2000, 30_000]));
        input.push(data.toString("base64").slice(0, 60_000));
        fs.writeFileSync(file, data);
        const size = () => ({ cols: r.pick([1, 2, 20, 80, 200, 400]), rows: r.pick([1, 2, 24, 60, 200]) });
        const calls: Array<[string, any]> = [
          ["terminal.open", { ...at, cwd, ...size() }], ["terminal.write", { ...at, data: `cat ${file}; head -c 40 ${file}\n` }], ["terminal.resize", { ...at, ...size() }],
          ["terminal.write", { ...at, data: r.pick(["\x1b[200~é\x1b[201~", "\x03", text(r).toWellFormed(), "stty -echo\n", "exit\n"]) }], ["terminal.clear", at], ["terminal.write", { ...at, data: `cat ${file}\n` }], ["terminal.restart", { ...at, cwd, ...size() }], ["terminal.close", { ...at, deleteHistory: r.chance(0.5) }],
        ];
        const watchers = await Promise.all([1, 2].map(() => Rpc.connect(rig.server.origin, rig.token)));
        for (const [n, [method, payload]] of calls.entries()) {
          tally("terminal").cases++;
          await rig.rpc.call(method, payload, 4000).then(() => note("terminal", "success"), () => note("terminal", "failure"));
          if (n === 0) for (const w of watchers) void w.request("terminal.attach", { ...at, ...size(), ...(r.chance(0.5) ? { maxHistoryBytes: r.pick([0, 1, 100, 5000]) } : {}) }, () => {});
          await sleep(r.int(60));
        }
        for (const w of watchers) w.close();
      }));
      const bad = await rig.check();
      if (bad) return found({ ...bad, target: "terminal", seed, input });
    }
  } finally {
    await rig.close();
  }
};

/** What a client reads after it connects. */
const readAll = async (rig: Rig, name: string, names: Record<string, string[]>) => {
  const { rpc } = rig;
  const watch = (tag: string, payload: object) => void rpc.request(tag, payload, () => {});
  for (const omit of [true, false]) watch("orchestration.subscribeShell", { requestCompletionMarker: true, omitIdleSubagents: omit, omitOlderSettled: omit });
  for (const t of ["subscribeServerConfig", "subscribeServerLifecycle", "scheduledTasks.subscribe", "workflows.subscribe"]) if (byMethod.has(t)) watch(t, {});
  for (const threadId of names.threadId!) watch("orchestration.subscribeThread", { threadId, requestCompletionMarker: true });
  const calls: Array<[string, any]> = [["server.getConfig", {}], ["server.getSettings", {}], ["server.getUsageSummary", { sinceDay: "2020-01-01", untilDay: "2030-01-01", timeZone: "UTC" }], ["orchestration.searchThreads", { query: "a" }], ["orchestration.searchThreads", { query: "é line" }]];
  for (const threadId of names.threadId!.slice(0, 5)) for (const m of ["orchestration.getThreadHistory", "orchestration.getFullThreadDiff", "orchestration.getThreadFamily", "orchestration.findInThread"]) if (byMethod.has(m)) calls.push([m, { ...byMethod.get(m)![0]!.input, threadId, query: "a" }]);
  for (const turnItemId of names.turnItemId!.slice(0, 12)) calls.push(["orchestration.getTurnItem", { threadId: names.threadId![0], turnItemId }]);
  await Promise.all([
    ...calls.map(([m, p]) => rpc.call(m, p, 4000).then(() => note(name, "read"), () => note(name, "refused"))),
    ...names.threadId!.flatMap((id) => ["", "/bounded", "/history", "/transcript"].map((s) => fetch(`${rig.server.origin}/api/orchestration/threads/${encodeURIComponent(id)}${s}`, { headers: { authorization: `Bearer ${rig.token}`, "x-t3-orchestration-protocol": String(PROTOCOL) }, signal: AbortSignal.timeout(5000) }).then((x) => x.arrayBuffer().then(() => note(name, `HTTP ${x.status}`)), () => note(name, "no answer")))),
  ]);
  await sleep(150);
};
/** Rows as a newer, older or broken server might have left them. */
const rowsTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const changed: string[] = [];
  const names = known(root);
  const db = new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE '%WITHOUT ROWID%' AND name NOT LIKE '%fts%' AND name <> 'effect_sql_migrations'").all() as any[]).map((t) => t.name as string).filter((t) => (db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as any).n > 0);
  for (let i = 0; i < 25; i++) {
    const table = r.pick(tables);
    const read = db.prepare(`SELECT rowid AS rid, * FROM "${table}" LIMIT 300`);
    read.setReadBigInts(true);
    const rows = (read.all() as any[]).map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])));
    const row = r.pick(rows);
    const column = r.pick(Object.keys(row).filter((k) => k !== "rid"));
    const old = row[column];
    let next: any;
    if (typeof old === "string" && /^[[{]/.test(old)) {
      try {
        next = JSON.stringify(mutate(r, JSON.parse(old)));
      } catch {
        next = bend(r, old);
      }
      if (r.chance(0.05)) next = bend(r, next);
    } else if (typeof old === "number") next = Math.max(-9e15, Math.min(9e15, Math.trunc(number(r))));
    else next = r.chance(0.1) ? null : r.chance(0.5) && typeof old === "string" ? bend(r, old) : text(r);
    if (typeof next === "string") next = next.toWellFormed();
    try {
      db.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`).run(typeof next === "number" ? BigInt(next) : next, row.rid);
      changed.push(`${table}.${column}[${row.rid}] = ${JSON.stringify(typeof next === "string" ? next.slice(0, 1500) : next)}`);
    } catch {}
  }
  db.close();
  tally("rows").cases += changed.length;
  await openAndRead("rows", seed, root, names, changed);
};
const openAndRead = async (name: string, seed: number, root: string, names: Record<string, string[]>, input: unknown, options = {}) => {
  const rig = new Rig(() => ({ root, options }));
  try {
    await rig.open();
  } catch (error) {
    const said = String((error as Error).message);
    note(name, /blood (trap|crash)/.test(said) ? "died at start" : "refused to start");
    if (/blood (trap|crash)/.test(said)) found({ what: "DIED", why: trapIn(said), target: name, seed, input });
    fs.rmSync(root, { recursive: true, force: true });
    return;
  }
  try {
    await readAll(rig, name, names).catch(() => {});
    const bad = await rig.check();
    if (bad) found({ ...bad, target: name, seed, input });
  } finally {
    await rig.close();
  }
};

/** Settings, keybindings, secrets, policy and the other files people and tools edit. */
const SETTINGS = {
  textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5", options: [{ id: "effort", value: "high" }] }, enableProviderUpdateChecks: false, observability: { otlpTracesUrl: "http://é/v1", headers: "a=b,c" }, guestSharingEnabled: true, linkedEnvironmentsEnabled: true, usageAlerts: { enabled: true, thresholds: [50, 90] },
  providerInstances: { devReplay: { driver: "acpRegistry", displayName: "é", accentColor: "#fff", enabled: true, environment: [{ name: "A", value: "b", sensitive: false }], config: { source: "local", commandPath: "/bin/cat", commandArgs: ["é"] } }, claude_work: { driver: "claudeAgent", enabled: true, config: { binaryPath: "claude", homePath: "~/é", customModels: ["a", "é"], launchArgs: "--x 'é" } }, codex: { driver: "codex", enabled: true, config: { binaryPath: "codex", homePath: "" } } },
  projectSettingsOverrides: { x: { defaultModelSelection: { instanceId: "codex", model: "é" } } }, defaultThreadEnvMode: "worktree", worktreeBranchPrefix: "é/", favorites: [{ provider: "codex", model: "x" }], automaticThreadSettlement: { enabled: true, afterDays: 3 }, workflows: { enabled: true, directory: "~/é" }, mcpServers: { a: { command: "é", args: ["x"], env: { A: "é" } }, b: { url: "https://é" } },
};
const filesTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const names = known(root);
  const dir = path.join(root, "base/userdata");
  const input: Record<string, string> = {};
  const write = (name: string, body: string | Buffer) => {
    const at = path.join(name.startsWith("~") ? path.join(root, "home", name.slice(1)) : dir, name.startsWith("~") ? "" : name);
    input[name] = body.toString("utf8").slice(0, 3000);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, body);
  };
  const json = (v: unknown) => (r.chance(0.92) ? JSON.stringify(mutate(r, v, 1 + r.int(5))) : bend(r, JSON.stringify(v)));
  write("settings.json", json(SETTINGS));
  if (r.chance(0.6)) write("keybindings.json", json([{ key: "ctrl+é", command: "terminal.toggle", when: "!a && (b || é)" }, { key: "mod+k mod+s", command: "script.é.run" }]));
  const policy = path.join(root, "policy.json");
  if (r.chance(0.4)) fs.writeFileSync(policy, (input.policy = json({ version: 1, settings: { locks: { enableProviderUpdateChecks: false, "providerInstances.codex.enabled": false }, defaults: { worktreeBranchPrefix: "é" } }, providers: { allow: ["codex", "claudeAgent"] }, forges: { allow: ["github.com", "*.é"] }, network: { allowRemote: false } })));
  write("~/.claude/settings.json", json({ env: { A: "é" }, permissions: { allow: ["Bash(é:*)"], defaultMode: "plan", disableBypassPermissionsMode: "disable" }, model: "é", enabledPlugins: { "a@b": true } }));
  write("~/.codex/config.toml", bend(r, 'model = "é"\n[projects."/é"]\ntrust_level = "trusted"\n[mcp_servers.é]\ncommand = "x"\nargs = ["é"]\n'));
  write("~/.codex/auth.json", json({ tokens: { id_token: "a.é.b", access_token: "x.eyJleHAiOjF9.y", account_id: "é" }, last_refresh: "2026" }));
  write("~/.claude/.credentials.json", json({ claudeAiOauth: { accessToken: "é", expiresAt: 1, scopes: ["é"], subscriptionType: "max" } }));
  for (const p of ["projects/-é/a.jsonl", "projects/x/b.jsonl"]) write(`~/.claude/${p}`, Array.from({ length: 8 }, () => json({ type: r.pick(["user", "assistant", "summary", "system"]), sessionId: "a", uuid: "é", parentUuid: null, cwd: path.join(root, "project"), timestamp: r.pick(["2026-12-01T00:00:00.000Z", "é", "9999-12-31T23:59:59Z"]), message: { role: "assistant", id: "m", model: "claude-é", content: [{ type: "text", text: "é" }, { type: "tool_use", id: "t", name: "Bash", input: { command: "é" } }], usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 } } })).join("\n"));
  write("~/.codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-é.jsonl", Array.from({ length: 8 }, () => json(r.pick([{ timestamp: "2026-12-01T00:00:00Z", type: "session_meta", payload: { id: "é", cwd: path.join(root, "project"), originator: "é" } }, { timestamp: "é", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1, cached_input_tokens: 2, output_tokens: 3, total_tokens: 4 }, last_token_usage: { input_tokens: 9007199254740991 } }, rate_limits: { primary: { used_percent: 5, window_minutes: 300, resets_at: 1 } } } }, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "é" }] } }]))).join("\n"));
  tally("files").cases += Object.keys(input).length;
  await openAndRead("files", seed, root, names, input, { env: fs.existsSync(policy) ? { T3CODE_DEV_MANAGED_POLICY_PATH: policy } : {} });
};

/** Programs of the forges and helpers, answering with changed JSON or noise. */
const forgeTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const said: Record<string, string> = {};
  const user = { login: "é", name: "日", avatarUrl: "https://é/x.png", id: "U_é", __typename: "User" };
  const pull = { number: 7, id: "PR_é", iid: 7, title: "é `x`", url: "https://github.com/a/b/pull/7", web_url: "https://gitlab.com/a/b/-/merge_requests/7", html_url: "x", state: "OPEN", isDraft: false, draft: false, author: user, body: "- [ ] é\n<!-- x -->\n```suggestion\né\n```", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00.000Z", headRefName: "é", baseRefName: "main", head: { ref: "é", sha: "a".repeat(40), repo: { full_name: "a/b" } }, base: { ref: "main", sha: "b".repeat(40), repo: { full_name: "a/b" } }, headRefOid: "a".repeat(40), baseRefOid: "b".repeat(40), mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", additions: 1, deletions: 2, changedFiles: 3, labels: { nodes: [{ name: "é", color: "ff" }] }, statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [{ __typename: "CheckRun", name: "é", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/a/b/actions/runs/1/job/2", startedAt: "2026-12-01T00:00:00Z" }] } }, comments: { nodes: [{ id: "é", body: "é", author: user, createdAt: "2026-12-01T00:00:00Z" }] }, reviewThreads: { nodes: [{ id: "x", isResolved: false, path: "é", line: 3, startLine: 1, diffSide: "RIGHT", comments: { nodes: [{ id: "c", body: "x", diffHunk: "@@ -1,2 +1,3 @@ é\n a\n+é\n-b", author: user }] } }] }, files: { nodes: [{ path: "é", additions: 1, deletions: 0, changeType: "MODIFIED" }] } };
  const answers = () => r.pick([
    () => ({ data: { repository: { id: "R", nameWithOwner: "a/b", pullRequest: pull, pullRequests: { nodes: [pull, pull], pageInfo: { hasNextPage: r.chance(0.2), endCursor: "é" }, totalCount: 2 }, viewerPermission: "WRITE", defaultBranchRef: { name: "main" } }, viewer: user, search: { nodes: [pull], issueCount: 1 }, rateLimit: { remaining: 5, resetAt: "2026-12-01T00:00:00Z", cost: 1 } } }),
    () => [pull, pull], () => pull, () => ({ full_name: "a/b", clone_url: "https://é", ssh_url: "git@é", default_branch: "main", owner: user }), () => ({ message: "é", errors: [{ message: "é", type: "x" }] }), () => ({ value: [pull], count: 1 }),
  ])();
  for (const name of ["gh", "glab", "az", "tea", "cafe", "bb", "cursor-agent", "agent", "claude", "codex", "opencode", "agy", "kiro-cli", "pi", "muse", "tailscale", "code", "fx"]) {
    const body = r.chance(0.7) ? wellFormed(mutate(r, answers())) : r.chance(0.5) ? bytes(r, 400) : `${text(r)}\n${name} version 2.${number(r)}.é (x)\nHTTP/2.0 200 OK\nLink: <é>; rel="next"\r\n\r\n${JSON.stringify(mutate(r, answers()))}`;
    said[name] = body.toString("utf8").slice(0, 1500);
    fs.writeFileSync(path.join(bin, `.${name}`), body);
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\ncase "$*" in *--version*|*version*) ${r.chance(0.6) ? `echo "${name} version 2.60.${r.int(9)} (2026-01-01)"; exit 0` : "true"} ;; esac\ncat "${bin}/.${name}"\nexit ${r.pick([0, 0, 0, 1])}\n`, { mode: 0o755 });
  }
  const project = path.join(root, "project");
  spawnSync("git", ["config", "remote.origin.url", r.pick(["https://github.com/a/b.git", "https://gitlab.com/a/b.git", "https://dev.azure.com/o/p/_git/r", "https://bitbucket.org/a/b", "https://codeberg.org/a/b", "https://git.cafe/a/b", "git@github.com:a/b.git"])], { cwd: project });
  const names = { ...known(root), repository: ["a/b", "a", "é/é"], host: ["github.com", "gitlab.com", "dev.azure.com", "bitbucket.org", "codeberg.org", "git.cafe"], provider: ["github", "gitlab", "azure-devops", "bitbucket", "forgejo", "gitcafe"] };
  const from = methods.filter((m) => /pull|issue|forge|source|vcs|git|provider|tailscale|project|review/i.test(m));
  const rig = new Rig(() => ({ root, options: { env: { PATH: `${bin}:${process.env.PATH}`, GH_TOKEN: "x", GITHUB_TOKEN: "x" } } }));
  await rig.open();
  try {
    for (let i = 0; i < 12; i++) {
      const list = rpcBatch(r, names as any, from, 24);
      tally("forge").cases += list.length;
      await send(rig, "forge", list).catch(() => {});
      const bad = rig.alive() && i % 4 !== 3 ? undefined : await rig.check();
      if (bad) return found({ ...bad, target: "forge", seed, input: { list, said } });
    }
  } finally {
    await rig.close();
  }
};

/** Nesting far past what anyone writes: recursion that is not bounded overflows a stack. */
const deepTarget = async (seed: number) => {
  const r = new Rng(seed);
  const root = fresh();
  const names = known(root);
  const rig = new Rig(() => ({ root }));
  await rig.open();
  const nest = (open: string, close: string, n: number, inner = "1") => open.repeat(n) + inner + close.repeat(n);
  const depth = () => r.pick([300, 1000, 5000, 50_000, 400_000]);
  const json = () => { const n = depth(); return r.pick([() => nest("[", "]", n), () => nest('{"a":', "}", n), () => nest('[{"a":', "}]", n), () => "[".repeat(n), () => nest('{"type":"object","properties":{"a":', "}}", n)])(); };
  const words = () => { const n = r.pick([300, 3000, 20_000]); return r.pick([() => "> ".repeat(n) + "é", () => Array.from({ length: Math.min(n, 1500) }, (_, i) => `${" ".repeat(i * 2)}- a`).join("\n"), () => nest("[", "](x)", n, "é"), () => nest("*a **b ", " c** d*", n, "é"), () => nest("<div><b>", "</b></div>", n, "é"), () => "<svg>".repeat(n), () => nest("(", ")", n, "é"), () => "`".repeat(n), () => nest("{", "}", n), () => "![".repeat(n), () => `|${"a|".repeat(n)}\n|${"-|".repeat(n)}`])(); };
  try {
    for (let i = 0; i < 10; i++) {
      const list = Array.from({ length: 12 }, () => {
        const c = r.pick(byMethod.get(r.pick(methods))!);
        const input = place(r, c.input, names);
        if (!input || typeof input !== "object" || Array.isArray(input)) return { method: c.method, payload: json() };
        const key = r.pick([...Object.keys(input), "zzz"]);
        const rest = Object.fromEntries(Object.entries(input).filter(([k]) => k !== key));
        const body = JSON.stringify(rest);
        return { method: c.method, payload: `${body.slice(0, -1)}${body === "{}" ? "" : ","}${JSON.stringify(key)}:${r.chance(0.6) ? json() : JSON.stringify(words())}}` };
      });
      tally("deep").cases += list.length + 6;
      await send(rig, "deep", list).catch(() => {});
      await rig.rpc.call("orchestration.dispatchCommand", { type: "message.dispatch", commandId: `d${seed}-${i}`, threadId: r.pick(names.threadId!), messageId: `m${seed}-${i}`, text: words(), attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } }, 5000).catch(() => {});
      await Promise.all(["/mcp", "/api/projects/mutate", "/api/auth/browser-session", "/oauth/mcp/register", "/api/observability/v1/traces"].map((at) => fetch(rig.server.origin + at, { method: "POST", headers: { authorization: `Bearer ${rig.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: json(), signal: AbortSignal.timeout(5000) }).then((x) => x.text(), () => "")));
      const bad = await rig.check();
      if (bad) return found({ ...bad, target: "deep", seed, input: list.map((c) => ({ ...c, payload: c.payload.slice(0, 300) })) });
    }
    await readAll(rig, "deep", names).catch(() => {});
    const bad = await rig.check();
    if (bad) found({ ...bad, target: "deep", seed, input: "reading back the messages" });
  } finally {
    await rig.close();
  }
};

// ---- the run -----------------------------------------------------------------------------------

const TARGETS: Record<string, (seed: number, once: boolean) => Promise<unknown>> = {
  rpc: rpcTarget("rpc", () => methods),
  git: rpcTarget("git", () => folderMethods, oddRepository),
  http: httpTarget, frames: framesTarget, terminal: terminalTarget, rows: rowsTarget, files: filesTarget, forge: forgeTarget, deep: deepTarget,
};
await seeded();
/** Inputs that once ended the server, as small as they get. `send`: a request's text; `print`: what a program writes to a
 *  terminal; `remote`: the project's remote, read by everything that takes a folder; `calls`: RPC payloads. */
interface Regression { why: string; send?: string; print?: string; remote?: string; calls?: Array<{ method: string; input: any }> }
const regressions: Regression[] = JSON.parse(fs.readFileSync(path.join(here, "regressions.json"), "utf8"));
const again = async () => {
  for (const old of regressions) {
    tally("again").cases++;
    const root = fresh();
    if (old.remote) git(path.join(root, "project"), "config", "remote.origin.url", old.remote);
    const rig = new Rig(() => ({ root }));
    await rig.open();
    const names = known(root);
    if (old.send) await sendRaw(rig.server.port, Buffer.from(old.send.replaceAll("<token>", rig.token)));
    if (old.print) {
      const at = { threadId: "t", terminalId: "term-1" };
      fs.writeFileSync(path.join(root, "out"), old.print);
      await rig.rpc.call("terminal.open", { ...at, cwd: path.join(root, "project"), cols: 80, rows: 24 }).catch(() => {});
      void rig.rpc.request("terminal.attach", { ...at, cols: 80, rows: 24 }, () => {});
      await rig.rpc.call("terminal.write", { ...at, data: `cat ${path.join(root, "out")}\n` }).catch(() => {});
      await sleep(700);
    }
    const all = { ...names, cwd: [path.join(root, "project")] };
    const place2 = (v: any): any => (Array.isArray(v) ? v.map(place2) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (all as any)[k]?.length && typeof x === "string" ? (all as any)[k][0] : place2(x)])) : v);
    const calls = [...(old.calls ?? []).map((c) => ({ method: c.method, payload: wellFormed(place2(c.input)) })), ...(old.remote ? folderMethods.map((method) => ({ method, payload: wellFormed(place2(byMethod.get(method)![0]!.input)) })) : [])];
    for (let i = 0; i < calls.length && rig.alive(); i += 24) await send(rig, "again", calls.slice(i, i + 24)).catch(() => {});
    const bad = await rig.check();
    if (bad) found({ ...bad, target: "again", seed: 0, input: old });
    await rig.close();
  }
};
await again();
if (!args.again) {
  const until = Date.now() + Number(args.seconds) * 1000;
  const list = args.only.split(",");
  let next = Number(args.seed);
  const last = next + Number(args.rounds) * list.length;
  await Promise.all(Array.from({ length: Number(args.jobs) }, async () => {
    while (Date.now() < until && next < last) {
      const seed = next++;
      const name = list[seed % list.length]!;
      try {
        await TARGETS[name]!(Number(args.rounds) < 1000 ? Number(args.seed) : seed, false);
      } catch (error) {
        const said = String((error as Error).stack ?? error);
        if (/blood (trap|crash)/.test(said)) found({ what: "DIED", why: trapIn(said), target: name, seed, input: "while opening" });
        else console.log(`${name} seed ${seed}: ${said.slice(0, 500)}`);
      }
    }
  }));
}
fs.writeFileSync(path.join(os.tmpdir(), "fuzz-findings.json"), JSON.stringify(findings, null, 1));
const places = new Map<string, number>();
for (const f of findings) {
  const at = `${f.what} ${/ in (\S+) at (\S+\.blood:\d+)/.exec(f.why)?.slice(1).join(" ") ?? f.why.split("\n")[0]!.slice(0, 160)}`;
  places.set(at, (places.get(at) ?? 0) + 1);
}
for (const [at, n] of [...places].sort((a, b) => b[1] - a[1])) console.log(`${n} ${at}`);
console.log(JSON.stringify(counts));
console.log(`${Object.values(counts).reduce((n, c) => n + c.cases, 0)} cases, ${findings.length} deaths at ${places.size} places`);
process.exit(findings.length ? 1 : 0);
