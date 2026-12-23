// The one part of the Blood server that runs in a JavaScript runtime: user-written workflow files.
// It evaluates a file and runs one pass over one run's body. Every primitive that touches the world
// is a request to the server over stdout, answered on stdin; the server holds all state, journals
// every result and starts every agent. Bundled with `effect` by build.py into the server binary.
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

// Protocol lines only on stdout: a file's own logging goes to stderr.
const out = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
console.log = console.info = console.debug = console.warn = console.error;
const send = (message) => out(`${JSON.stringify(message)}\n`);

const lines = createInterface({ input: process.stdin });
const replies = new Map();
let onInit;
const init = new Promise((resolve) => (onInit = resolve));
lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return onInit(message);
  replies.get(message.id)?.(message);
  replies.delete(message.id);
});
// The server went away: nothing this process does can be recorded any more.
lines.on("close", () => process.exit(3));

const text = (error) => {
  if (typeof error === "string") return error;
  if (typeof error !== "object" || error === null) return String(error);
  const message =
    typeof error.message === "string" && error.message !== ""
      ? error.message
      : typeof error.reason === "string"
        ? error.reason
        : "Unknown error";
  return error.cause === undefined ? message : `${message}: ${text(error.cause)}`;
};

const durationOf = (what, input) =>
  Option.getOrThrowWith(
    Duration.fromInput(input),
    () => new Error(`${what} cannot read ${JSON.stringify(input)} as a duration. Write one such as "5 minutes".`),
  );

const checkOptions = (what, options, allowed) => {
  if (options === undefined || options === null) return;
  const unknown = Object.keys(options).filter((key) => !allowed.includes(key));
  if (unknown.length === 0) return;
  const listed = (keys) => keys.map((key) => `\`${key}\``).join(", ");
  throw new Error(`${what} does not take ${listed(unknown)}. It takes ${listed(allowed)}.`);
};

// --- the run in progress ---------------------------------------------------------------------

let run; // { id, workflow, names }
let nextId = 0;
let busy = 0; // step code running and requests waiting for their reply
let parked = 0; // waits the server has not ended yet
let failed; // why the run pauses, once a step failed
let finished = false;

const finish = (message) => {
  if (finished) return;
  finished = true;
  send({ op: "finish", ...message });
  out("", () => process.exit(0));
};

// With nothing left running and something left waiting, this pass is over. Parallel branches get to
// finish their own steps first; the next pass replays what they did from the journal.
const settle = () => {
  setTimeout(() => {
    if (busy > 0 || finished) return;
    if (failed !== undefined) finish({ outcome: "paused", reason: failed });
    else if (parked > 0) finish({ outcome: "suspended" });
  }, 20);
};

const request = (op, body) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    busy++;
    replies.set(id, (reply) => {
      busy--;
      if (reply.error !== undefined) reject(new Error(reply.error));
      else resolve(reply);
    });
    send({ id, op, ...body });
  });
const call = (op, body) =>
  Effect.promise(() => request(op, body)).pipe(Effect.ensuring(Effect.sync(settle)));

const park = Effect.suspend(() => {
  parked++;
  settle();
  return Effect.never;
});
const halt = (reason) =>
  Effect.suspend(() => {
    failed ??= reason;
    settle();
    return Effect.never;
  });

const claim = (name, internal = false) => {
  if (run === undefined) return Effect.die(new Error("Only a workflow body can use this."));
  if (name.startsWith("@pool:") && !internal) return Effect.die(new Error(`Names starting with "@pool:" are kept for the steps that queue for a place in a pool. Name "${name}" in workflow ${run.workflow} something else.`));
  if (name === "onEnd" && !internal) return Effect.die(new Error(`"onEnd" is the name of workflow ${run.workflow}'s cleanup step. Name this step something else.`));
  if (run.names.has(name)) return Effect.die(new Error(`Two steps in workflow ${run.workflow} are named "${name}". Names are unique in a run.`));
  run.names.add(name);
  return Effect.void;
};

class InStep extends Context.Service()("t3/runner/InStep") {}

// --- schemas ---------------------------------------------------------------------------------

const ANY_JSON = Schema.UndefinedOr(Schema.Json);
const encodeWith = (schema, value) =>
  Effect.runSync(Effect.exit(Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value)));
const decodeWith = (schema, value) =>
  Effect.runSync(Effect.exit(Schema.decodeUnknownEffect(Schema.toCodecJson(schema))(value)));
const jsonOf = (schema, value, what) => {
  const encoded = encodeWith(schema, value);
  if (Exit.isFailure(encoded)) throw new Error(`${what}: ${text(Cause.squash(encoded.cause))}`);
  return encoded.value === undefined ? null : JSON.parse(JSON.stringify(encoded.value));
};
const valueOf = (schema, json, what) => {
  const decoded = decodeWith(schema, schema === ANY_JSON && json === null ? undefined : json);
  if (Exit.isFailure(decoded)) throw new Error(`${what}: ${text(Cause.squash(decoded.cause))}`);
  return decoded.value;
};
const jsonSchemaOf = (schema, closed = false) => {
  const document = Schema.toJsonSchemaDocument(schema, closed ? { onExcessProperty: "error" } : undefined);
  return { ...document.schema, $defs: document.definitions };
};

// --- the journal -----------------------------------------------------------------------------
// The names and order below are `workflow.ts` and `workflowAgent.ts`: the server writes them as
// `@effect/cluster` rows, so either server can go on with a run the other started.

const PLACE_PREFIX = "@pool:";
const END_STEP = "onEnd";

const store = (fn, args) => call("s", { fn, ...args });
const isoIn = (ms) => new Date(Date.now() + ms).toISOString();

const unwrap = (exit, name) => {
  if (exit._tag === "Success") return exit.value;
  throw new Error(`The journal holds a failure at ${name}.`);
};

/** Runs `execute` once per run; a replay returns what it stored. */
const activity = (name, execute) =>
  Effect.gen(function* () {
    const hit = yield* call("j.get", { activity: name });
    if (hit.found) return unwrap(hit.exit, name);
    busy++;
    yield* (execute ?? Effect.void).pipe(Effect.ensuring(Effect.sync(() => busy--)));
    // Every plain activity returns nothing.
    yield* call("j.put", { activity: name, value: null });
    return null;
  });

/**
 * One journaled action of the step `name`. A failure marks the step failed and pauses the run here;
 * resuming the run executes it again.
 */
const journaled = (name, action, returns, execute, held = false) =>
  Effect.gen(function* () {
    const hit = yield* call("j.get", { activity: action });
    if (hit.found) return returns === Schema.Void ? undefined : valueOf(returns, unwrap(hit.exit, action), name);
    const row = yield* store("runRow", {});
    if (row.status === "paused") return yield* halt(`${name}: The run is paused.`);
    busy++;
    const exit = yield* Effect.exit(execute).pipe(Effect.ensuring(Effect.sync(() => busy--)));
    let failure;
    if (Exit.isSuccess(exit)) {
      try {
        const json = returns === Schema.Void ? null : jsonOf(returns, exit.value, "the result");
        yield* call("j.put", { activity: action, value: json });
        return exit.value;
      } catch (error) {
        failure = text(error);
      }
    } else {
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause);
      failure = text(Cause.squash(exit.cause));
    }
    yield* store("stepEnded", { name, status: "failed", detail: failure });
    yield* store("runPaused", { detail: `${name}: ${failure}`, held });
    yield* call("j.fail", { activity: action, step: name, reason: failure });
    return yield* halt(`${name}: ${failure}`);
  });

const tokenOf = (name) =>
  Buffer.from(JSON.stringify([`${run.workflow}@${run.version}`, run.id, name])).toString("base64url");

/** `DurableDeferred.await`: the value once the server has written it, else this pass ends here. */
const awaited = (name) =>
  Effect.gen(function* () {
    const reply = yield* call("d.get", { deferred: name });
    if (!reply.found) return yield* park;
    return unwrap(reply.exit, name);
  });

// --- primitives ------------------------------------------------------------------------------

const attemptOf = (returns) =>
  Schema.Union([
    Schema.Struct({ outcome: Schema.Literal("done"), value: returns }),
    Schema.Struct({ outcome: Schema.Literal("failed"), reason: Schema.String }),
  ]);

const checkStep = (what, options) => {
  checkOptions(what, options, ["returns", "retry"]);
  checkOptions(`${what}'s retry`, options?.retry, ["times", "schedule"]);
};

const stepAs = (name, returns, retry, code, settle = (tried) => tried) => {
  // Made per try, so a retry numbers its signals from the start again and counts as an attempt.
  const execute = Effect.andThen(
    store("stepStarted", { name, kind: "step" }),
    Effect.suspend(() => code.pipe(Effect.provideService(InStep, { name, sent: new Map() }))),
  );
  const retried =
    retry === undefined || retry.times === 0
      ? execute
      : Effect.retry(execute, { times: retry.times, ...(retry.schedule === undefined ? {} : { schedule: retry.schedule }) });
  return journaled(
    name,
    `step/${name}`,
    returns,
    settle(retried).pipe(
      Effect.tap((value) =>
        Effect.suspend(() => {
          // A value that does not encode fails the step, so it is never marked done first.
          const json = jsonOf(returns, value, "the result");
          return Effect.andThen(
            store("stepEnded", { name, status: "completed" }),
            store("stepResult", { name, value: json }),
          );
        }),
      ),
    ),
  );
};

const step = Object.assign(
  (name, options, code) => {
    checkStep(`step("${name}")`, options);
    return Effect.andThen(claim(name), () => stepAs(name, options.returns, options.retry, code));
  },
  {
    try: (name, options, code) => {
      checkStep(`step.try("${name}")`, options);
      return Effect.andThen(claim(name), () =>
        stepAs(name, attemptOf(options.returns), options.retry, code, (tried) =>
          tried.pipe(
            Effect.map((value) => ({ outcome: "done", value })),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.succeed({ outcome: "failed", reason: text(Cause.squash(cause)) }),
            ),
          ),
        ),
      );
    },
  },
);

const sleep = (name, duration) => {
  const length = durationOf(`sleep("${name}")`, duration);
  if (!Duration.isFinite(length)) throw new Error(`sleep("${name}") needs a finite duration. Use wait(...) to wait without a timeout.`);
  const ms = Duration.toMillis(length);
  return Effect.gen(function* () {
    yield* claim(name);
    yield* activity(
      `sleep/${name}/open`,
      Effect.gen(function* () {
        const wakes = isoIn(ms);
        yield* store("stepStarted", { name, kind: "sleep" });
        yield* store("stepDetail", { name, detail: wakes });
        yield* store("runStatus", { status: "waiting", detail: `sleep ${name}` });
      }),
    );
    if (ms > 0) {
      const reply = yield* call("d.get", { deferred: `DurableClock/sleep/${name}` });
      if (!reply.found) {
        const clock = yield* call("clock", { name: `sleep/${name}`, ms });
        if (!clock.done) return yield* park;
      }
    }
    yield* activity(
      `sleep/${name}/close`,
      Effect.andThen(store("stepEnded", { name, status: "completed" }), store("runResumed", {})),
    );
  });
};

const closedDetail = (woke) => {
  if (woke.withdrawn !== undefined) {
    const { by, reason } = woke.withdrawn;
    return `withdrawn by ${by}${reason === null ? "" : `: ${reason}`}`;
  }
  return woke.expired ? "timed out" : undefined;
};

const waitClaimed = (kind, name, { returns, timeout, channel, request: asked, watch, pool }) =>
  Effect.gen(function* () {
    const length = timeout === undefined ? undefined : Duration.toMillis(durationOf(`${kind}("${name}")'s timeout`, timeout));
    const fits = (value) => Exit.isSuccess(decodeWith(returns, value));
    // Signals sent before this wait opened.
    const deliverEarly = (deferred) =>
      Effect.gen(function* () {
        const passed = [];
        for (;;) {
          const early = yield* store("mailNext", { name, channel, passed, request: asked !== undefined });
          if (!early.found) return;
          if (!fits(early.value)) {
            if (early.own) yield* store("mailDelete", { signal: early.signal });
            passed.push(early.signal);
            continue;
          }
          const woke = { expired: false, value: early.value };
          const { outcome } = yield* store("mailDeliver", { signal: early.signal, name, woke });
          if (outcome === "gone") continue;
          if (outcome === "claimed") return;
          yield* call("d.put", { deferred, value: woke });
          return;
        }
      });
    let deferred = `wait/${name}`;
    yield* activity(
      `wait/${name}/open`,
      Effect.gen(function* () {
        yield* store("stepStarted", { name, kind });
        yield* store("waitOpened", {
          name,
          channel,
          token: tokenOf(deferred),
          schema: jsonSchemaOf(returns),
          ...(asked === undefined ? {} : { request: asked }),
          ...(watch === undefined ? {} : { watch }),
          ...(length === undefined || !Number.isFinite(length) ? {} : { deadline: isoIn(length) }),
        });
        if (pool !== undefined) {
          yield* store("stepDetail", { name, detail: pool.name });
          yield* store("placeAsked", { name, pool: pool.name, size: pool.size });
        }
        yield* store("runStatus", { status: "waiting", detail: pool === undefined ? name : `queue ${pool.name}` });
        if (pool === undefined) yield* deliverEarly(deferred);
      }),
    );
    for (let again = 1; ; again++) {
      const woke = yield* awaited(deferred);
      const decoded = woke.expired ? undefined : decodeWith(returns, woke.value);
      if (decoded !== undefined && Exit.isFailure(decoded)) {
        const problem = `It was signalled with a value it cannot read, and waits again: ${text(Cause.squash(decoded.cause))}`;
        deferred = `wait/${name}/again/${again}`;
        const next = deferred;
        yield* activity(
          `wait/${name}/again/${again}`,
          Effect.gen(function* () {
            yield* store("waitReopened", { name, token: tokenOf(next) });
            yield* store("stepDetail", { name, detail: problem });
            yield* deliverEarly(next);
          }),
        );
        continue;
      }
      yield* activity(
        `wait/${name}/close`,
        Effect.gen(function* () {
          yield* store("waitClosed", { name });
          yield* store("stepEnded", { name, status: "completed", detail: closedDetail(woke) });
          if (!woke.expired) yield* store("stepResult", { name, value: woke.value });
          else if (woke.withdrawn !== undefined) yield* store("stepResult", { name, value: { withdrawn: woke.withdrawn } });
          yield* store("runResumed", {});
        }),
      );
      return decoded === undefined ? Option.none() : Option.some(decoded.value);
    }
  });
const waitAs = (kind, name, options) => Effect.andThen(claim(name), () => waitClaimed(kind, name, options));
const wait = (name, options) => {
  checkOptions(`wait("${name}")`, options, ["returns", "timeout", "channel"]);
  return waitAs("wait", name, options);
};

const checkLimit = (what, limit) => {
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) throw new Error(`${what} takes a whole number of places of 1 or more, as in { limit: 4 }.`);
};
const PoolsHeld = Context.Reference("t3/runner/PoolsHeld", { defaultValue: () => new Map() });
const holding = (name, pool, limit, body, untilRunEnds = false) =>
  Effect.gen(function* () {
    const around = yield* PoolsHeld;
    if (around.has(pool)) {
      const outer = around.get(pool) === "concurrency";
      return yield* Effect.die(
        new Error(
          `within("${pool}") in workflow ${run.workflow} is called inside ${outer ? `its concurrency, which is the pool "${pool}"` : `within("${pool}")`}. A run cannot wait for a place in a pool it already holds one in: it could wait for itself. Take the inner one out, or name it another pool.`,
        ),
      );
    }
    yield* claim(name, true);
    yield* waitClaimed("queue", name, { returns: Schema.Null, pool: { name: pool, size: limit } });
    const inside = Effect.provideService(body, PoolsHeld, new Map(around).set(pool, untilRunEnds ? "concurrency" : "within"));
    if (untilRunEnds) return yield* inside;
    const leave = activity(`${name}/leave`, Effect.asVoid(store("placeLeft", { name })));
    // A step that failed keeps the place: the pause gives it up and the resume takes it back.
    const value = yield* inside.pipe(Effect.tapError(() => leave));
    yield* leave;
    return value;
  });
const within = (pool, options, body) => {
  if (typeof pool !== "string" || pool.trim() === "") throw new Error('within takes the pool\'s name first, as in within("builders", { limit: 4 }, …).');
  checkOptions(`within("${pool}")`, options, ["limit"]);
  checkLimit(`within("${pool}")`, options?.limit);
  return Effect.suspend(() => {
    let n = 1;
    const named = (index) => `${PLACE_PREFIX}${pool}${index === 1 ? "" : `#${index}`}`;
    while (run.names.has(named(n))) n++;
    return holding(named(n), pool, options.limit, body);
  });
};

class WorkflowStop {
  constructor(reason, skipped) {
    this._tag = "WorkflowStop";
    this.reason = reason;
    this.message = reason;
    this.skipped = skipped;
  }
}
const stop = (reason) => Effect.fail(new WorkflowStop(reason, false));
const skip = (reason) => Effect.fail(new WorkflowStop(reason, true));

const nameless = (what, effect) =>
  Effect.suspend(() => {
    let n = 0;
    while (run?.names.has(`${what}/${n}`)) n++;
    return Effect.andThen(claim(`${what}/${n}`), () => Effect.asVoid(activity(`${what}/${n}`, Effect.asVoid(effect))));
  });
const title = (value, ...rest) => {
  if (typeof value !== "string" || rest.length > 0) throw new Error("title takes only the text, as in title(`Release ${name}`), and no step name.");
  return nameless("title", store("runTitle", { value }));
};
const tags = (values, ...rest) => {
  if (!Array.isArray(values) || rest.length > 0 || values.some((value) => typeof value !== "string" || value.trim() === ""))
    throw new Error('tags takes one list of words, as in tags(["pr", "backlog"]).');
  return nameless("tags", store("runTags", { value: [...new Set(values)] }));
};

// --- subjects and references -----------------------------------------------------------------

const SUBJECT_EXAMPLE = "a web address, or an issue or pull request as a trigger or a listing gives it";
const nonEmpty = (value) => typeof value === "string" && value !== "";
const issueReference = (ref, seen) => ({
  kind: "issue",
  key: JSON.stringify([ref.tracker, ref.host ?? "", ref.scope.toLowerCase(), ref.key]),
  address: { projectId: ref.projectId, tracker: ref.tracker, ...(ref.host === undefined ? {} : { host: ref.host }), scope: ref.scope, key: ref.key },
  title: seen?.title ?? "",
  url: seen?.url,
  state: seen?.state?.category,
});
const pullRequestReference = (ref, seen) => ({
  kind: "pullRequest",
  key: JSON.stringify([ref.host, ref.repository, ref.number]),
  address: { projectId: ref.projectId, host: ref.host, repository: ref.repository, number: ref.number },
  title: seen?.title ?? "",
  url: seen?.url,
  state: seen?.state,
});
const subjectReference = (what, subject) => {
  if (typeof subject === "string") {
    if (!URL.canParse(subject) || !/^https?:$/.test(new URL(subject).protocol)) throw new Error(`${what} takes ${SUBJECT_EXAMPLE}; "${subject}" is not a web address.`);
    return { kind: "url", key: subject, address: { url: subject }, title: "", url: subject };
  }
  if (typeof subject !== "object" || subject === null || Array.isArray(subject)) throw new Error(`${what} takes ${SUBJECT_EXAMPLE}.`);
  const seen = { ...(nonEmpty(subject.title) ? { title: subject.title } : {}), ...(nonEmpty(subject.url) ? { url: subject.url } : {}) };
  if (nonEmpty(subject.projectId) && nonEmpty(subject.host) && nonEmpty(subject.repository) && Number.isInteger(subject.number)) return pullRequestReference(subject, seen);
  if (nonEmpty(subject.projectId) && nonEmpty(subject.tracker) && typeof subject.scope === "string" && nonEmpty(subject.key)) return issueReference(subject, seen);
  throw new Error(`${what} takes ${SUBJECT_EXAMPLE}.`);
};
const subject = (value, ...rest) => {
  if (rest.length > 0) throw new Error("subject takes only what the run is about, and no step name.");
  const reference = subjectReference("subject", value);
  return nameless("subject", store("runSubject", { subject: reference }));
};

// --- agents ----------------------------------------------------------------------------------

const CORRECTIONS = 2;
const AGENT_OPTIONS = ["brief", "returns", "model", "project", "environment", "thread", "issue", "timeout", "quiet", "title", "workspace", "runtimeMode", "interactionMode"];
const NEW_THREAD_OPTIONS = ["project", "environment", "model", "title", "workspace", "runtimeMode", "interactionMode"];
const Raw = Schema.Unknown;

const attempt = (name, options, onFailure) =>
  Effect.gen(function* () {
    checkOptions(`agent("${name}")`, options, AGENT_OPTIONS);
    if (options.thread !== undefined) {
      const shaping = NEW_THREAD_OPTIONS.filter((key) => options[key] !== undefined);
      if (shaping.length > 0) return yield* Effect.die(new Error(`agent("${name}") continues \`thread\`, which keeps how it started. Drop ${shaping.map((key) => `\`${key}\``).join(", ")}.`));
    }
    yield* claim(name);
    const outputSchema = options.returns === undefined ? undefined : jsonSchemaOf(options.returns, true);
    const quietMs = options.quiet === undefined || outputSchema === undefined ? undefined : Duration.toMillis(durationOf(`agent("${name}")'s quiet`, options.quiet));
    const timeoutMs = options.timeout === undefined ? undefined : Duration.toMillis(durationOf(`agent("${name}")'s timeout`, options.timeout));
    const threadOf = (turn) => ({ threadId: turn.threadId, ...(turn.environment === undefined ? {} : { environment: turn.environment }) });
    const launch = options.workspace === undefined && options.runtimeMode === undefined && options.interactionMode === undefined
      ? undefined
      : { workspace: options.workspace, runtimeMode: options.runtimeMode, interactionMode: options.interactionMode };
    const start = (key, prompt, thread) =>
      Effect.gen(function* () {
        const reply = yield* call("agent.start", {
          name,
          input: {
            key: `${run.id}/${name}/${key}`,
            origin: { runId: run.id, workflow: run.workflow, step: name },
            title: options.title ?? `${run.workflow}: ${name}`,
            launch: thread === undefined || thread === options.thread ? launch : undefined,
            prompt,
            outputSchema,
            model: options.model,
            project: options.project,
            environment: thread === undefined ? options.environment : thread.environment,
            thread: thread?.threadId,
            issue: options.issue,
          },
        });
        if (reply.failed !== undefined) {
          if (onFailure === "pause") return yield* Effect.fail(reply.failed);
          return { threadId: "", turnId: "", failed: reply.failed };
        }
        const turn = reply.turn;
        yield* store("stepThread", { name, thread: turn.threadId, environment: turn.environment, turn: turn.turnId });
        return { ...turn, startedAt: Date.now() };
      });
    const interrupt = (turn) => call("agent.interrupt", { turn: { ...threadOf(turn), turnId: turn.turnId } });
    const ended = (turn, startedAt, round, correction) =>
      Effect.gen(function* () {
        const watch = { agent: { step: name, turn, startedAt, timeoutMs, quietMs, owesOutput: outputSchema !== undefined, onFailure } };
        const first = `agent/${name}/${round}/result/${correction}`;
        for (let lost = 0; ; lost++) {
          const at = lost === 0 ? first : `${first}/again/${lost}`;
          const opened = yield* journaled(
            name,
            at,
            Raw,
            Effect.gen(function* () {
              yield* store("runStatus", { status: "waiting", detail: `agent ${name}` });
              yield* store("waitOpened", { name: at, token: tokenOf(`wait/${at}`), schema: { not: {} }, watch });
              return { ending: "watching" };
            }),
          );
          if (opened.ending !== "watching") return opened;
          const woke = yield* awaited(`wait/${at}`);
          yield* activity(`${at}/close`, Effect.asVoid(store("waitClosed", { name: at })));
          const end = woke.value;
          if (end.result !== undefined) return end.result;
          // The watch lost the turn: looked at once more, then it is the step's failure.
          yield* journaled(
            name,
            `${at}/lost`,
            Schema.Void,
            Effect.flatMap(store("mark", { name: `${at}/lost` }), ({ count }) => (count > 1 ? Effect.void : Effect.fail(end.lost))),
          );
        }
      });
    const done = (round, produced, said) =>
      journaled(
        name,
        `agent/${name}/${round}/done`,
        Schema.Void,
        Effect.all(
          [
            store("stepEnded", { name, status: "completed" }),
            store("stepResult", { name, value: produced, ...(said === undefined ? {} : { said }) }),
            store("runResumed", {}),
          ],
          { discard: true },
        ),
      );
    for (let round = 0; ; round++) {
      let turn = yield* journaled(
        name,
        `agent/${name}/${round}/start`,
        Raw,
        Effect.andThen(store("stepStarted", { name, kind: "agent" }), start(`${round}`, options.brief, options.thread)),
      );
      const startedAt = turn.startedAt;
      let problem = turn.failed === undefined ? "" : `the agent could not be started: ${turn.failed}`;
      let died = false;
      for (let correction = 0; turn.failed === undefined; correction++) {
        const result = yield* ended(turn, startedAt, round, correction);
        if (result.ending !== "completed") {
          died = result.ending === "failed";
          problem = `the agent's turn was ${result.ending === "stopped" ? "stopped" : "cut short"}: ${result.detail}`;
          break;
        }
        if (options.returns === undefined) {
          yield* done(round, result.reply);
          return { outcome: "done", value: result.reply, thread: threadOf(turn) };
        }
        let misfit;
        if (result.output !== undefined) {
          const decoded = decodeWith(options.returns, result.output);
          if (Exit.isSuccess(decoded)) {
            yield* done(round, result.output, result.reply);
            return { outcome: "done", value: decoded.value, thread: threadOf(turn) };
          }
          misfit = text(Cause.squash(decoded.cause));
        }
        problem = misfit === undefined ? "the agent did not return a result: its turn ended with none accepted" : `the agent's result did not fit: ${misfit}`;
        if (correction >= CORRECTIONS) break;
        const corrected = yield* journaled(
          name,
          `agent/${name}/${round}/correct/${correction}`,
          Raw,
          start(
            `${round}/correct/${correction}`,
            misfit === undefined
              ? "Your turn ended without an accepted result. Do not redo the work: call `t3_submit_output` now with the result of what you did."
              : `The result you submitted does not fit: ${misfit}\nDo not redo the work: call \`t3_submit_output\` again with a corrected result.`,
            threadOf(turn),
          ),
        );
        if (corrected.failed !== undefined) {
          problem = `${problem}, and it could not be asked again: ${corrected.failed}`;
          break;
        }
        turn = corrected;
      }
      let lingers = false;
      if (died && turn.failed === undefined) {
        const lost = turn;
        lingers = !(yield* journaled(name, `agent/${name}/${round}/stop`, Schema.Boolean, Effect.as(interrupt(lost), true)));
        if (lingers) problem = `${problem}; its turn could not be stopped`;
      }
      // A turn that died under the agent is tried once more on its own.
      if (round % 2 === 0 && died && !lingers) continue;
      if (onFailure === "return") {
        yield* journaled(name, `agent/${name}/${round}/failed`, Schema.Void, Effect.andThen(store("stepEnded", { name, status: "failed", detail: problem }), store("runResumed", {})));
        return { outcome: "failed", reason: problem, ...(turn.failed === undefined ? { thread: threadOf(turn) } : {}) };
      }
      yield* journaled(
        name,
        `agent/${name}/${round}/pause`,
        Schema.Void,
        Effect.flatMap(store("mark", { name: `${name}/pause/${round}` }), ({ count }) => (count > 1 ? Effect.void : Effect.fail(problem))),
        true,
      );
    }
  });
const agent = Object.assign(
  (name, options) =>
    Effect.flatMap(attempt(name, options, "pause"), (result) =>
      result.outcome === "done" ? Effect.succeed({ value: result.value, thread: result.thread }) : Effect.die(new Error(`Agent step ${name} failed without pausing: ${result.reason}`)),
    ),
  { try: (name, options) => attempt(name, options, "return") },
);

// --- asking a person -------------------------------------------------------------------------

const readChoice = (name, choice) => {
  if (typeof choice === "string") return { value: choice };
  if (typeof choice !== "object" || choice === null) throw new Error(`ask("${name}")'s choices are text or \`{ value, description?, requireReason? }\`.`);
  checkOptions(`ask("${name}")'s choice`, choice, ["value", "description", "requireReason"]);
  const { value, description, requireReason } = choice;
  if (typeof value !== "string" || (description !== undefined && typeof description !== "string") || (requireReason !== undefined && typeof requireReason !== "boolean"))
    throw new Error(`ask("${name}")'s choice takes \`value\` and \`description\` as text and \`requireReason\` as true or false.`);
  return { value, ...(description === undefined || description.trim() === "" ? {} : { description }), ...(requireReason === true ? { requireReason } : {}) };
};
const readLink = (name, link) => {
  if (typeof link === "object" && link !== null) {
    checkOptions(`ask("${name}")'s link`, link, ["label", "url"]);
    const { label, url } = link;
    if (typeof label === "string" && label.trim() !== "" && typeof url === "string" && /^https?:\/\//.test(url)) return { label, url };
  }
  throw new Error(`ask("${name}")'s links are a list of \`{ label, url }\` with an http or https url.`);
};
const ask = (name, options) =>
  Effect.suspend(() => {
    checkOptions(`ask("${name}")`, options, ["title", "choices", "kind", "data", "links", "timeout"]);
    const kind = options.kind;
    if (kind !== undefined && typeof kind !== "string") throw new Error(`ask("${name}")'s kind is the name of one of the workflow's \`asks\`, as text.`);
    if (options.links !== undefined && !Array.isArray(options.links)) throw new Error(`ask("${name}")'s links are a list of \`{ label, url }\`.`);
    const choices = options.choices.map((choice) => readChoice(name, choice));
    const links = (options.links ?? []).map((link) => readLink(name, link));
    const values = choices.map((choice) => choice.value);
    const needReason = choices.filter((choice) => choice.requireReason).map((choice) => choice.value);
    const free = values.filter((value) => !needReason.includes(value));
    const answered = {
      answeredBy: Schema.optional(Schema.String),
      answeredBySession: Schema.optional(Schema.String),
      answeredAt: Schema.optional(Schema.String),
    };
    const answer = (picks, reason) => Schema.Struct({ choice: Schema.Literals(picks), reason, ...answered });
    const optionalReason = answer(free, Schema.optional(Schema.String));
    const requiredReason = answer(needReason, Schema.String.check(Schema.isPattern(/\S/)));
    const returns = needReason.length === 0 ? optionalReason : free.length === 0 ? requiredReason : Schema.Union([optionalReason, requiredReason]);
    const described = choices.filter((choice) => choice.description !== undefined || choice.requireReason);
    return waitAs("ask", name, {
      returns,
      timeout: options.timeout,
      request: {
        title: options.title,
        choices: values,
        ...(described.length === 0 ? {} : { choiceDetails: described }),
        ...(links.length === 0 ? {} : { links }),
        ...(kind === undefined ? {} : { kind }),
        ...(options.data === undefined ? {} : { data: options.data }),
      },
    });
  });

// --- invoking another workflow ---------------------------------------------------------------

const ChildEnd = Schema.Struct({
  outcome: Schema.Literals(["completed", "stopped", "skipped", "cancelled"]),
  value: Schema.Json,
  reason: Schema.optional(Schema.String),
});
const invoke = (name, workflow, payload, options) => {
  if (typeof workflow !== "object" || workflow === null || typeof workflow.name !== "string")
    return Effect.die(new Error(`invoke takes the workflow definition, not its name: invoke("${name}", …) was given ${JSON.stringify(workflow)}. Pass what workflow(…) returned.`));
  checkOptions(`invoke("${name}")`, options, ["key"]);
  return Effect.gen(function* () {
    yield* claim(name);
    yield* step(
      `${name}/start`,
      { returns: Schema.String },
      Effect.map(
        startRun(workflow, payload, { key: options?.key ?? `${run.id}/${name}`, parent: { runId: run.id, wait: name } }),
        (started) => started.runId,
      ),
    );
    const ended = yield* waitClaimed("wait", name, { returns: ChildEnd });
    if (Option.isNone(ended)) return yield* halt(`${name}: the wait ended without an outcome`);
    if (ended.value.outcome !== "completed") return { outcome: ended.value.outcome, reason: ended.value.reason ?? "" };
    return { outcome: "completed", value: valueOf(workflow.returns, ended.value.value, name) };
  });
};

// --- what a step may do ----------------------------------------------------------------------

const inStep = (effect) => Effect.flatMap(InStep, () => effect);
/** A request whose refusal is the step's failure. */
const ask_ = (op, body) => Effect.tryPromise({ try: () => request(op, body), catch: (error) => error }).pipe(Effect.ensuring(Effect.sync(settle)));

const startRun = (workflow, payload, { key, parent, subject: about }) =>
  ask_("start", {
    workflow: workflow.name,
    version: workflow.version,
    input: jsonOf(workflow.payload, payload, `The payload of ${workflow.name}`),
    key,
    ...(parent === undefined ? {} : { parent }),
    ...(about === undefined ? {} : { subject: about }),
  });
const start = (workflow, payload, options) =>
  inStep(
    Effect.suspend(() => {
      checkOptions("start", options, ["key", "subject"]);
      return startRun(workflow, payload, {
        key: options.key,
        ...(options.subject === undefined ? {} : { subject: subjectReference("start's subject", options.subject) }),
      });
    }),
  );
const nameOf = (workflow) => (typeof workflow === "string" ? workflow : workflow.name);
const signal = (address, value, options) =>
  Effect.flatMap(InStep, (current) => {
    checkOptions("signal's address", address, "runId" in address ? ["runId", "wait"] : ["workflow", "channel"]);
    checkOptions("signal", options, ["id", "ttl"]);
    const to = "runId" in address ? address : { workflow: nameOf(address.workflow), channel: address.channel };
    const parts = "runId" in to ? ["run", to.runId, to.wait] : ["key", to.workflow, to.channel];
    const path = parts.map(encodeURIComponent).join("/");
    const before = current.sent.get(path) ?? 0;
    current.sent.set(path, before + 1);
    let ttlMs;
    if (options?.ttl !== undefined) ttlMs = Duration.toMillis(durationOf("signal's ttl", options.ttl));
    return Effect.map(
      ask_("signal", { address: to, value, signal: options?.id ?? `${run.id}/${current.name}/signal/${path}/${before}`, ...(ttlMs === undefined ? {} : { ttlMs: Number.isFinite(ttlMs) ? ttlMs : -1 }) }),
      (reply) => reply.outcome,
    );
  });
const signalAll = (address, value) =>
  inStep(
    Effect.suspend(() => {
      checkOptions("signalAll's address", address, ["channel", "workflow"]);
      return Effect.map(
        ask_("signalAll", { channel: address.channel, ...(address.workflow === undefined ? {} : { workflow: nameOf(address.workflow) }), value }),
        (reply) => reply.woken,
      );
    }),
  );
const cancel = (runId, reason) =>
  inStep(
    Effect.suspend(() => {
      if (runId === run.id) return Effect.die(new Error("A run cannot cancel itself. End it from its body with `stop`."));
      return Effect.asVoid(ask_("cancel", { runId, reason }));
    }),
  );
const withdraw = (runId, wait, reason) => inStep(Effect.map(ask_("withdraw", { runId, wait, reason }), (reply) => reply.outcome));
const runs = (filter) => inStep(Effect.map(ask_("runs", { filter: filter === undefined ? {} : { ...filter, ...(filter.workflow === undefined ? {} : { workflow: nameOf(filter.workflow) }) } }), (reply) => reply.runs));

const entry = (key, schema) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));
  const problem = (error) => new Error(`The stored value at ${key} does not fit its schema: ${text(error)}`);
  const decode = (stored) => Effect.mapError(Schema.decodeEffect(codec)(stored), problem);
  const read = Effect.flatMap(ask_("kv.get", { key }), (reply) => (reply.found ? Effect.map(decode(reply.text), Option.some) : Effect.succeed(Option.none())));
  const write = (value) =>
    Schema.encodeEffect(codec)(value).pipe(
      Effect.mapError(problem),
      Effect.flatMap((stored) => Effect.asVoid(ask_("kv.set", { key, text: stored }))),
    );
  const remove = Effect.asVoid(ask_("kv.delete", { key }));
  return {
    key,
    get: inStep(read),
    set: (value) => inStep(write(value)),
    delete: inStep(remove),
    update: (change) =>
      inStep(
        transaction(
          Effect.gen(function* () {
            const next = change(yield* read);
            if (next === undefined) {
              yield* remove;
              return Option.none();
            }
            yield* write(next);
            return Option.some(next);
          }),
        ),
      ),
  };
};
const entries = (prefix, schema) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));
  return inStep(
    Effect.flatMap(ask_("kv.list", { prefix }), (reply) =>
      Effect.forEach(reply.rows, (row) =>
        Effect.mapBoth(Schema.decodeEffect(codec)(row.text), {
          onFailure: (error) => new Error(`The stored value at ${row.key} does not fit its schema: ${text(error)}`),
          onSuccess: (value) => ({ key: row.key, value }),
        }),
      ),
    ),
  );
};
// One store transaction at a time across every run; the server holds the lock for this process.
let transactions = 0;
const transaction = (effect) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      if (transactions++ > 0) return;
      while (!(yield* call("kv.lock", {})).locked) yield* Effect.sleep("20 millis");
    }),
    () => effect,
    () => (--transactions > 0 ? Effect.void : Effect.asVoid(call("kv.unlock", {}))),
  );
const storeApi = { entry, entries, transaction: (effect) => inStep(transaction(effect)) };

// --- the forge -------------------------------------------------------------------------------

const forge = (kind, input) => inStep(Effect.map(ask_("forge", { kind, input }), (reply) => reply.value));
const PullRequestStanding = Schema.Struct({
  state: Schema.Literals(["open", "closed", "merged"]),
  checks: Schema.Literals(["passing", "failing", "pending", "none"]),
  mergeability: Schema.Literals(["mergeable", "conflicting", "unknown"]),
  url: Schema.String,
});
/** Noted on the step, as the forge calls of the TypeScript server note what they touch. */
const noted = (value, reference) => Effect.flatMap(InStep, (current) => Effect.as(store("note", { step: current.name, reference }), value));
const openedId = (kind, options) => JSON.stringify([kind, options.project, options.labels?.toSorted() ?? [], options.query ?? ""]);
const issues = {
  opened: (options) => {
    checkOptions("issues.opened", options, ["project", "labels", "query"]);
    return { kind: "issues", id: openedId("issues", options), ...options };
  },
  list: (query) => {
    checkOptions("issues.list", query, ["project", "state", "labels", "query", "assignee", "sort", "limit"]);
    return forge("issues.list", query);
  },
  read: (issue) => Effect.flatMap(forge("issues.read", { issue }), (detail) => noted(detail, issueReference(detail, detail))),
  comment: (issue, body) => Effect.asVoid(forge("issues.comment", { issue, body })),
  setState: (issue, state) => Effect.asVoid(forge("issues.setState", { issue, state })),
  create: (input) => {
    checkOptions("issues.create", input, ["project", "title", "body", "labels", "assignees"]);
    return forge("issues.create", input);
  },
};
const pullRequests = {
  opened: (options) => {
    checkOptions("pullRequests.opened", options, ["project", "query"]);
    return { kind: "pullRequests", id: openedId("pullRequests", options), ...options };
  },
  list: (query) => {
    checkOptions("pullRequests.list", query, ["project", "state", "query", "limit"]);
    return forge("pullRequests.list", query);
  },
  read: (pullRequest) => Effect.flatMap(forge("pullRequests.read", { pullRequest }), (detail) => noted(detail, pullRequestReference(detail, detail))),
  comment: (pullRequest, body) => Effect.asVoid(forge("pullRequests.comment", { pullRequest, body })),
  act: (pullRequest, action, options) => {
    checkOptions("pullRequests.act", options, ["mergeMethod"]);
    return Effect.asVoid(forge("pullRequests.act", { pullRequest, action, ...options }));
  },
  wait: (name, pullRequest, options) => {
    checkOptions(`pullRequests.wait("${name}")`, options, ["until", "timeout"]);
    return waitAs("wait", name, {
      returns: PullRequestStanding,
      timeout: options.timeout,
      watch: {
        kind: "pullRequest",
        until: options.until,
        pullRequest:
          "url" in pullRequest && "project" in pullRequest
            ? { project: pullRequest.project, url: pullRequest.url }
            : { projectId: pullRequest.projectId, host: pullRequest.host, repository: pullRequest.repository, number: pullRequest.number },
      },
    });
  },
};

// --- definitions and triggers ----------------------------------------------------------------

const Tick = Schema.Struct({ scheduledAt: Schema.String });
const WebhookRequest = Schema.Struct({
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  query: Schema.String,
  body: Schema.String,
});
const every = (interval) => {
  const label = `every(${JSON.stringify(interval)})`;
  const everyMs = Duration.toMillis(durationOf(label, interval));
  if (!Number.isFinite(everyMs)) throw new Error(`${label} needs a finite interval.`);
  if (everyMs < 60_000) throw new Error(`${label} is shorter than the shortest, one minute.`);
  return { kind: "schedule", id: `every:${everyMs}`, schedule: { type: "interval", everyMs } };
};
const daily = (timeOfDay, options) => {
  checkOptions(`daily("${timeOfDay}")`, options, ["weekdays"]);
  const weekdays = options?.weekdays;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(timeOfDay).trim());
  if (!match) throw new Error(`daily("${timeOfDay}") needs a 24-hour time such as "09:00".`);
  const days = [...new Set(weekdays)].toSorted();
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error(`daily's weekdays are 0 (Sunday) to 6 (Saturday), not ${weekdays?.join(", ")}.`);
  const pad = (part) => String(Number(part)).padStart(2, "0");
  const id = `daily:${pad(match[1])}:${pad(match[2])}:${days.length === 0 || days.length === 7 ? "all" : days.join(",")}`;
  return { kind: "schedule", id, schedule: { type: "fixed_time", timeOfDay, ...(weekdays === undefined ? {} : { weekdays }) } };
};
const webhook = (name, options) => {
  checkOptions(`webhook("${name}")`, options, ["key"]);
  return { kind: "webhook", name, key: options?.key };
};

let registered = [];
const workflow = (name, options, body) => {
  checkOptions(`workflow("${name}")`, options, ["version", "payload", "returns", "resumeAfter", "triggers", "asks", "concurrency", "onEnd"]);
  if (typeof name !== "string" || typeof options?.version !== "number" || typeof body !== "function")
    throw new Error("workflow takes a name, { version, payload } and a body.");
  if (options.concurrency !== undefined) checkLimit(`workflow("${name}")'s concurrency`, options.concurrency);
  for (const trigger of options.triggers ?? []) {
    if (!["schedule", "webhook", "issues", "pullRequests"].includes(trigger?.kind)) throw new Error(`workflow("${name}") has a trigger this server does not run.`);
  }
  const definition = {
    name,
    version: options.version,
    payload: options.payload,
    returns: options.returns ?? ANY_JSON,
    resumeAfter: (options.resumeAfter ?? ["5 minutes", "20 minutes", "80 minutes"]).map((rest) => Duration.toMillis(durationOf(`workflow("${name}")'s resumeAfter`, rest))),
    triggers: options.triggers ?? [],
    asks: options.asks ?? {},
    concurrency: options.concurrency,
    onEnd: options.onEnd,
    body,
  };
  registered.push(definition);
  return definition;
};

const T3 = {
  Tick, WebhookRequest, every, daily, webhook,
  step, sleep, wait, ask, agent, invoke, stop, skip, title, tags, subject, within,
  store: storeApi, signal, signalAll, start, cancel, withdraw, runs,
  issues, pullRequests, PullRequestStanding,
  workflow,
};
Object.assign(globalThis, { T3, Effect, Schema, Option, Duration, Schedule });

const isDefinition = (value) => typeof value === "object" && value !== null && typeof value.name === "string" && typeof value.version === "number" && typeof value.body === "function";

const loadFile = async (path) => {
  registered = [];
  const loaded = await import(pathToFileURL(path).href);
  const commonJs = "module.exports" in loaded;
  let exported = loaded.default;
  if (commonJs && typeof exported === "object" && exported !== null && !Array.isArray(exported) && Object.keys(exported).length === 0) exported = undefined;
  const listed = exported === undefined ? [] : Array.isArray(exported) ? exported : isDefinition(exported) ? [exported] : undefined;
  if (listed === undefined) throw new Error("The default export is not a workflow or a list of them. Call T3.workflow(…), or export what it returned.");
  const definitions = [...new Set([...registered, ...listed])];
  if (!definitions.every(isDefinition)) throw new Error("Something it exports is not a workflow. Export only what `T3.workflow` returned.");
  return definitions;
};

const metaOf = (definition) => ({
  name: definition.name,
  version: definition.version,
  resumeAfter: definition.resumeAfter,
  triggers: definition.triggers.map(({ kind, id, name, schedule, project, labels, query }) => ({ kind, id, name, schedule, project, labels, query })),
  asks: Object.entries(definition.asks).map(([kind, label]) => ({ kind, label })),
  hasOnEnd: definition.onEnd !== undefined,
});

const problemOf = (error, path) => {
  const name = path.split("/").at(-1);
  const at = (error?.stack ?? "").split(name).find((rest) => /^:\d+/.test(rest));
  const line = at === undefined ? undefined : Number(/^:(\d+)/.exec(at)[1]);
  return { message: text(error), ...(line === undefined ? {} : { line }) };
};

// --- modes -----------------------------------------------------------------------------------

const Outcome = (definition, input) => (body) =>
  body.pipe(
    Effect.flatMap((value) =>
      Effect.sync(() => ({
        outcome: "completed",
        value: jsonOf(definition.returns, value, "The run's result is not what it returns"),
      })),
    ),
    Effect.catchIf(
      (error) => error?._tag === "WorkflowStop",
      (stopped) => Effect.succeed({ outcome: stopped.skipped ? "skipped" : "stopped", value: null, reason: stopped.reason }),
    ),
    Effect.tap((ended) =>
      definition.onEnd === undefined
        ? Effect.void
        : Effect.andThen(claim(END_STEP, true), () =>
            stepAs(END_STEP, Schema.Void, END_RETRY, Effect.asVoid(definition.onEnd(input, { id: run.id, outcome: ended.outcome, reason: ended.reason }))),
          ),
    ),
  );
const END_RETRY = { times: 3, schedule: Schedule.exponential("2 seconds") };

const runBody = async (message) => {
  let definition;
  for (const path of message.files) {
    try {
      definition = (await loadFile(path)).find((one) => one.name === message.workflow && one.version === message.version) ?? definition;
    } catch {}
  }
  if (definition === undefined) return finish({ outcome: "paused", reason: `${message.workflow}@${message.version} is not defined by any file.`, plain: true });
  run = { id: message.runId, workflow: message.workflow, version: message.version, names: new Set() };
  const ending = message.ending;
  const main = Effect.gen(function* () {
    if (ending === undefined) yield* activity("run/begin", Effect.asVoid(store("runStarted", {})));
    const input = valueOf(definition.payload, message.input, `The payload does not fit workflow ${message.workflow}`);
    if (ending !== undefined) {
      // A cancelled run's body is gone, so its `onEnd` runs on its own, outside the journal.
      yield* store("stepStarted", { name: END_STEP, kind: "step" });
      const exit = yield* Effect.exit(definition.onEnd?.(input, ending) ?? Effect.void).pipe(Effect.provideService(InStep, { name: END_STEP, sent: new Map() }));
      yield* store("stepEnded", { name: END_STEP, status: Exit.isSuccess(exit) ? "completed" : "failed", ...(Exit.isSuccess(exit) ? {} : { detail: text(Cause.squash(exit.cause)) }) });
      return { outcome: "ended" };
    }
    const body = definition.body(input, { id: run.id });
    const held = definition.concurrency === undefined ? body : holding(`${PLACE_PREFIX}${definition.name}`, definition.name, definition.concurrency, body, true);
    const outcome = yield* Outcome(definition, input)(held);
    yield* activity("run/end", Effect.asVoid(store("runEnded", { status: outcome.outcome, reason: outcome.reason, value: outcome.value })));
    yield* activity("run/told", Effect.asVoid(call("told", {})));
    return outcome;
  });
  const exit = await Effect.runPromiseExit(ending === undefined ? main : main.pipe(Effect.provideService(InStep, { name: END_STEP, sent: new Map() })));
  if (failed !== undefined) return finish({ outcome: "paused", reason: failed });
  if (Exit.isSuccess(exit)) return finish(exit.value);
  finish({ outcome: "paused", reason: text(Cause.squash(exit.cause)), plain: true });
};

const loadAll = async (message) => {
  const files = [];
  for (const path of message.files) {
    try {
      files.push({ path, workflows: (await loadFile(path)).map(metaOf) });
    } catch (error) {
      files.push({ path, workflows: [], problem: problemOf(error, path) });
    }
  }
  finish({ files });
};

// A webhook trigger's `key` is the author's code.
const hookKey = async (message) => {
  for (const path of message.files) {
    try {
      for (const definition of await loadFile(path)) {
        if (definition.name !== message.workflow) continue;
        const trigger = definition.triggers.find((one) => one.kind === "webhook" && one.name === message.hook);
        if (trigger) return finish({ key: trigger.key?.(message.request) ?? null });
      }
    } catch (error) {
      return finish({ problem: text(error) });
    }
  }
  finish({ key: null });
};

const first = await init;
const modes = { run: runBody, load: loadAll, key: hookKey };
modes[first.op](first).catch((error) => finish({ outcome: "paused", reason: text(error) }));
