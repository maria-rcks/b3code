// The TypeScript repo's replay fixtures through both whole servers: each scenario's own steps over RPC, with
// `cli.mjs` playing the recorded transcript as the provider's program, and the final projections compared.
//   T3_BLOOD=<binary> node replays/run.ts [--only name,driver/] [--jobs 6] [--verbose]
// REPLAY_OUT=<folder> keeps what both servers left, REPLAY_REST=<ms> looks that much later, and
// REPLAY_AGAINST=ts-src compares TypeScript with itself: what differs there too is timing.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sleep } from "../lib/clock.ts";
import { session } from "../lib/client.ts";
import { SERVER_DIR, start, target } from "../lib/server.ts";
import { trapIn } from "../fuzz/rig.ts";
import { bend, mutate, Rng } from "../fuzz/wild.ts";

const flag = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const only = flag("--only")?.split(",");
const jobs = Number(flag("--jobs") ?? 6);
const verbose = process.argv.includes("--verbose");
const kit = path.join(SERVER_DIR, "src/orchestration-v2/testkit");
const load = (file: string) => import(pathToFileURL(file).href);
const { ORCHESTRATOR_REPLAY_FIXTURES } = await load(path.join(kit, "fixtures/index.ts"));
const { materializeFixtureInput } = await load(path.join(kit, "fixtures/shared.ts"));
const { provideDeterministicTestRuntime } = await load(path.join(kit, "DeterministicRuntime.ts"));
// The same files the fixtures import, so there is one Effect.
const Effect = await load(path.join(SERVER_DIR, "node_modules/effect/dist/Effect.js"));
const IdAllocator = await load(path.join(SERVER_DIR, "node_modules/@t3tools/provider-core/src/server/IdAllocator.ts"));

const PROTOCOLS: Record<string, string> = { codex: "codex", claudeAgent: "claude", acpRegistry: "acp", kiro: "acp", fx: "acp", muse: "muse", pi: "pi" };
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.mjs");
const DONE = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
// `--fuzz <rounds>`: only the Blood server, with changed and broken frames in the recording; it must survive them.
const began = Date.now();
const fuzz = Number(flag("--fuzz") ?? 0);
const firstSeed = Number(flag("--seed") ?? 1);
const WAIT_MS = fuzz ? 2_500 : 30_000;

interface Case { name: string; fixture: any; variant: any }

/** Why a scenario cannot run against a whole server, or nothing. */
const unrunnable = ({ variant }: Case, steps: any[]) => {
  if (PROTOCOLS[variant.driver] === undefined) return `${variant.driver} is recorded below its process`;
  if (steps.some((s) => s.type === "finish_held_run")) return "needs the test clock";
  if (steps.some((s) => s.type === "advance_clock" && s.duration !== "1 millis")) return "needs the test clock";
  return undefined;
};

const transcriptOf = (variant: any) => {
  const [header, ...entries] = fs.readFileSync(variant.transcriptFile, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const label = variant.transcriptEntriesThroughLabel;
  const end = label === undefined ? entries.length : entries.findIndex((e: any) => e.type === "emit_inbound" && e.label === label) + 1;
  return { header, entries: entries.slice(0, end) };
};

const versionOf = (driver: string, header: any, entries: any[]) => {
  const own = header.metadata?.kiroVersion ?? header.metadata?.fxVersion ?? header.metadata?.piVersion ?? header.metadata?.claudeCodeVersion ?? (driver === "claudeAgent" ? entries.find((e) => e.frame?.claude_code_version)?.frame.claude_code_version : undefined);
  return own ?? (driver === "claudeAgent" ? "2.1.160" : driver === "acpRegistry" ? "1.0.0" : header.version);
};

/** Some frames changed, some cut or with bytes no program should print. */
const broken = (entries: any[], seed: number) => {
  const r = new Rng(seed);
  return entries.map((e) => {
    if (e.type !== "emit_inbound" || !r.chance(0.2)) return e;
    if (r.chance(0.12)) return { ...e, raw: bend(r, JSON.stringify(e.frame)).replaceAll("\n", " ") };
    return { ...e, frame: mutate(r, e.frame) };
  });
};
const runServer = async (server: string, c: Case, scenario: any, input: any, seed = 0) => {
  const { variant } = c;
  const driver: string = variant.driver;
  const instanceId: string = variant.modelSelection.instanceId;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-replay-"));
  const project = path.join(root, "project");
  const plan = path.join(root, "plan");
  fs.mkdirSync(plan);
  const { header, entries: recorded } = transcriptOf(variant);
  const entries = seed ? broken(recorded, seed) : recorded;
  const gates = scenario.steps.filter((s: any) => /^release_replay_gate/.test(s.type)).map((s: any) => s.label);
  fs.writeFileSync(path.join(plan, "plan.json"), JSON.stringify({ entries, gates, workspace: project, cliVersion: versionOf(driver, header, recorded), model: variant.modelSelection.model }));
  const program = path.join(root, `replay-${driver}`);
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${CLI}" ${PROTOCOLS[driver]} "${plan}" "$@"\n`, { mode: 0o755 });
  const config = driver === "acpRegistry" ? { source: "local", commandPath: program, commandArgs: [] } : { enabled: true, binaryPath: program };
  const running = await start(target(server), 9, {
    root,
    settings: undefined,
    ...prepare(root, project, input.workspaceFiles ?? {}, { providerInstances: { [instanceId]: { driver, enabled: true, config } }, textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" } }),
  });
  const db = new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"), { readOnly: true });
  const all = (sql: string, ...values: any[]): any[] => {
    for (let i = 0; ; i++) {
      try {
        return db.prepare(sql).all(...values) as any[];
      } catch (error) {
        if (i > 50) throw error;
      }
    }
  };
  const payloads = (table: string, threadId: string) => all(`SELECT payload_json FROM orchestration_v2_projection_${table} WHERE thread_id = ?`, threadId).map((r) => JSON.parse(r.payload_json));
  const until = async (what: string, is: () => boolean) => {
    const end = Date.now() + WAIT_MS;
    while (!is()) {
      if (Date.now() > end) throw new Error(`gave up waiting: ${what}`);
      await sleep(15);
    }
  };
  const run = (threadId: string, id: string) => payloads("runs", threadId).find((r) => r.id === id);
  const outbox = () => all("SELECT count(*) AS n FROM orchestration_v2_effect_outbox WHERE status IN ('pending','running')")[0].n;
  const idle = async (threadId: string) => {
    for (let quiet = 0; quiet < 12; quiet++) {
      await until(`thread idle, runs ${payloads("runs", threadId).map((r) => r.status)}`, () => {
        const runs = payloads("runs", threadId);
        return runs.length > 0 && runs.every((r) => DONE.has(r.status)) && outbox() === 0;
      }).catch((error) => { throw new Error(`${error.message}; now ${payloads("runs", threadId).map((r) => r.status)}`); });
      await sleep(15);
    }
  };
  const gate = async (label: string) => {
    const key = Buffer.from(label).toString("base64url");
    await until(`gate ${label}`, () => fs.existsSync(path.join(plan, `reached-${key}`)));
    fs.writeFileSync(path.join(plan, `open-${key}`), "");
  };
  let problem = "";
  let at = "";
  try {
    const { rpc } = await session(running);
    // Which modes fx takes is known from its first check; a turn sent before that is refused once and retried.
    if (driver === "fx") await sleep(3000);
    const send = (command: any) => rpc.call("orchestration.dispatchCommand", command);
    const existing = all("SELECT project_id FROM projection_projects WHERE deleted_at IS NULL")[0]?.project_id;
    if (existing) await rpc.call("projects.mutate", { type: "project.delete", commandId: "drop-project", projectId: existing }).catch(() => {});
    await rpc.call("projects.mutate", { type: "project.create", commandId: "make-project", projectId: scenario.commands[0].projectId, title: "replay", workspaceRoot: project, defaultModelSelection: variant.modelSelection });
    // A run's own policy cannot be asked for over RPC; the mode that means the same can.
    if (variant.runtimePolicyOverride && variant.runtimePolicyOverride.approvalPolicy !== "never") scenario.commands[0].runtimeMode = "approval-required";
    for (const step of scenario.steps) {
      at = `${step.type} ${step.command?.type ?? step.label ?? step.status ?? ""}`;
      switch (step.type) {
        case "dispatch": {
          // A command is answered when it is accepted, not when its run ends, so none has to go on beside the steps.
          await send(JSON.parse(JSON.stringify(step.command)));
          break;
        }
        case "advance_clock": break;
        case "await": case "await_all": break;
        case "await_thread_idle": await idle(step.threadId); break;
        case "await_no_background_work": await idle(step.threadId); await sleep(300); break;
        case "await_run_steerable":
          await until("run steerable", () => run(step.threadId, step.runId)?.status === "running" && payloads("provider_turns", step.threadId).some((t) => t.status === "running" && t.runAttemptId?.includes(run(step.threadId, step.runId).activeAttemptId ?? "-")));
          break;
        case "await_run_status": await until(`run ${step.status}`, () => run(step.threadId, step.runId)?.status === step.status); break;
        case "await_run_turn_item":
          await until(`item ${step.itemType}`, () => {
            const items = step.inSubagentThreads ? all("SELECT payload_json FROM orchestration_v2_projection_turn_items").map((r) => JSON.parse(r.payload_json)) : payloads("turn_items", step.threadId).filter((i) => i.runId === step.runId);
            return items.some((i) => i.type === step.itemType && (step.itemStatus === undefined || i.status === step.itemStatus));
          });
          break;
        case "release_replay_gate_after_waiting": await until("run waiting", () => run(step.threadId, step.runId)?.status === "waiting"); await gate(step.label); break;
        case "release_replay_gate": await gate(step.label); break;
        case "capture_shell_snapshot": break;
        case "respond_to_next_runtime_request": {
          let request: any;
          // Its row is stored just before its item; a person answers what the item shows.
          await until("a request", () => {
            request = payloads("runtime_requests", step.threadId).find((r) => r.status === "pending");
            return request !== undefined && payloads("turn_items", step.threadId).some((i) => i.requestId === request.id);
          });
          await send({ type: "runtime-request.respond", commandId: step.commandId, threadId: step.threadId, requestId: request.id, ...(step.decision ? { decision: step.decision } : {}), ...(step.answers ? { answers: step.answers } : {}) });
          break;
        }
        default: throw new Error(`unknown step ${step.type}`);
      }
    }
    for (const id of scenario.projectionThreadIds) await idle(id);
    await sleep(Number(process.env.REPLAY_REST ?? 400));
  } catch (error: any) {
    const failure = error.exit?.cause?.[0]?.error;
    problem = `${at}: ${failure ? `${failure._tag}: ${failure.message}` : String(error.message ?? error)}`.slice(0, 500);
  }
  const exited = !fs.existsSync(`/proc/${running.pid}`) || /blood (trap|crash)/.test(running.output());
  const rows = seed ? {} : dump(all, project, root);
  const status = all("SELECT payload_json FROM orchestration_v2_projection_runs ORDER BY rowid").map((r) => JSON.parse(r.payload_json).status).join(",");
  // For looking into a difference; the order of events is not compared here.
  const events = all("SELECT sequence, stream_id, event_type, payload_json FROM orchestration_events ORDER BY sequence");
  db.close();
  await running.stop();
  const log = fs.existsSync(path.join(plan, "cli.log")) ? fs.readFileSync(path.join(plan, "cli.log"), "utf8") : "";
  const played = fs.existsSync(path.join(plan, "state.json")) ? JSON.parse(fs.readFileSync(path.join(plan, "state.json"), "utf8")).used.length : 0;
  const serverLog = fs.readFileSync(running.logFile, "utf8").slice(-6000);
  fs.rmSync(root, { recursive: true, force: true });
  return { rows, events, status, problem, log, serverLog, played, of: entries.length, exited };
};

const prepare = (root: string, project: string, files: Record<string, string>, settings: object) => {
  fs.mkdirSync(path.join(root, "base/userdata"), { recursive: true });
  fs.mkdirSync(path.join(root, "home"), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const git = (...args: string[]) => {
    const env = { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_CONFIG_GLOBAL: "/dev/null" };
    const done = spawnSync("git", ["-c", "user.name=replay", "-c", "user.email=replay@example.com", ...args], { cwd: project, env });
    if (done.status !== 0) throw new Error(String(done.stderr));
  };
  git("init", "-q", "-b", "main");
  for (const [name, body] of Object.entries({ "README.md": "# replay\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), body);
  }
  git("add", ".");
  git("commit", "-qm", "init");
  fs.writeFileSync(path.join(root, "base/userdata/settings.json"), JSON.stringify(settings));
  return {};
};

const SKIPPED = /_metadata$|_search_|_fts|_idx|thread_search|_effect_outbox$/;
/** Every projection row, without what a clock, a random id or the folder's name decides. */
const dump = (all: (sql: string) => any[], project: string, root: string) => {
  const out: Record<string, string[]> = {};
  for (const { name } of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_projection_%' ORDER BY name")) {
    if (SKIPPED.test(name)) continue;
    out[name] = all(`SELECT * FROM ${name}`).map((row) =>
      JSON.stringify(row)
        .replaceAll(project, "<workspace>")
        .replaceAll(root, "<root>")
        .replaceAll(encodeURIComponent(project), "<workspace>")
        .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>")
        .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
        // A plan step done within its first millisecond has no duration at all.
        .replaceAll(/,\\?"durationMs\\?":[\d.]+/g, "")
        .replaceAll(/(\\?"elapsedMs\\?":)[\d.]+/g, "$10"),
    ).sort();
  }
  return out;
};

const missing = (from: string[], other: string[]) => {
  const left = [...other];
  return from.filter((line) => {
    const i = left.indexOf(line);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
};
const differences = (a: any, b: any) => {
  const out: string[] = [];
  if (a.status !== b.status) out.push(`runs: ts ${a.status}, blood ${b.status}`);
  if (a.problem !== b.problem) out.push(`problem\n      ts    ${a.problem}\n      blood ${b.problem}`);
  for (const table of new Set([...Object.keys(a.rows), ...Object.keys(b.rows)])) {
    const [ts, blood] = [missing(a.rows[table] ?? [], b.rows[table] ?? []), missing(b.rows[table] ?? [], a.rows[table] ?? [])];
    if (!ts.length && !blood.length) continue;
    const show = (who: string, lines: string[]) => lines.slice(0, verbose ? 20 : 1).map((l) => `\n      ${who} ${l.slice(0, verbose ? 6000 : 500)}`).join("");
    out.push(`${table.replace("orchestration_v2_projection_", "")}: ${ts.length} only in TypeScript, ${blood.length} only in Blood${show("ts   ", ts)}${show("blood", blood)}`);
  }
  return out;
};

const cases: Case[] = ORCHESTRATOR_REPLAY_FIXTURES.flatMap((fixture: any) => fixture.providers.map((variant: any) => ({ name: `${variant.driver}/${fixture.name}`, fixture, variant })));
const chosen = cases.filter((c) => !only || only.some((part) => c.name.includes(part)));
const tally = new Map<string, { all: number; same: number; differ: number; stuck: number; skipped: number }>();
const work = [...chosen];
const worker = async () => {
  for (let c = work.shift(); c !== undefined; c = work.shift()) {
    const driver: string = c.variant.driver;
    const count = tally.get(driver) ?? { all: 0, same: 0, differ: 0, stuck: 0, skipped: 0 };
    tally.set(driver, count);
    count.all++;
    try {
      const input = c.fixture.buildInput();
      const scenario: any = await Effect.runPromise(
        materializeFixtureInput({ scenario: c.fixture.name, fixtureInput: input, driver, modelSelection: c.variant.modelSelection }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime),
      );
      const why = unrunnable(c, scenario.steps);
      if (why) {
        count.skipped++;
        console.log(`skipped ${c.name}: ${why}`);
        continue;
      }
      if (fuzz) {
        for (let seed = firstSeed; seed < firstSeed + fuzz; seed++) {
          if (Date.now() - began > Number(flag("--seconds") ?? 600) * 1000) break;
          const blood = await runServer("blood", c, scenario, input, seed);
          count.same += blood.exited ? 0 : 1;
          if (!blood.exited) continue;
          count.differ++;
          console.log(`DIED ${c.name} seed ${seed} at ${blood.problem.slice(0, 120)}\n   ${trapIn(blood.serverLog).replaceAll("\n", "\n   ")}`);
        }
        continue;
      }
      const ts = await runServer("ts-src", c, scenario, input);
      const blood = await runServer(process.env.REPLAY_AGAINST ?? "blood", c, scenario, input);
      if (process.env.REPLAY_OUT) fs.writeFileSync(path.join(process.env.REPLAY_OUT, `${c.name.replaceAll("/", "-")}.json`), JSON.stringify({ ts, blood }));
      const found = differences(ts, blood);
      // The recording did not carry TypeScript through either: the comparison says little.
      const stuck = ts.problem !== "";
      if (stuck) count.stuck++;
      else if (found.length) count.differ++;
      else count.same++;
      console.log(`${stuck ? "stuck  " : found.length ? "DIFFER " : "same   "} ${c.name} [${ts.status}] played ts ${ts.played}/${ts.of} blood ${blood.played}/${blood.of}${stuck ? ` ${ts.problem}${found.length ? "" : " (both alike)"}` : ""}`);
      for (const line of found) console.log(`    ${line}`);
    } catch (error: any) {
      count.stuck++;
      console.log(`ERROR   ${c.name}: ${String(error.stack ?? error).slice(0, 1500)}`);
    }
  }
};
await Promise.all(Array.from({ length: jobs }, worker));
for (const [driver, n] of [...tally].sort()) console.log(`${driver}: ${n.all} scenarios, ${n.same} same, ${n.differ} differ, ${n.stuck} stuck on both servers' harness, ${n.skipped} not runnable`);
if (fuzz) {
  const n = [...tally.values()];
  const deaths = n.reduce((all, t) => all + t.differ, 0);
  console.log(`REPLAYS fuzzed ${n.reduce((all, t) => all + t.same, 0) + deaths} runs with changed transcripts, ${deaths} deaths`);
  process.exit(deaths ? 1 : 0);
}
const sum = (key: "all" | "same" | "differ" | "stuck" | "skipped") => [...tally.values()].reduce((n, t) => n + t[key], 0);
console.log(`REPLAYS ${sum("all")} scenarios: ${sum("same")} same, ${sum("differ")} differ, ${sum("stuck")} stuck, ${sum("skipped")} not runnable`);
process.exit(0);
