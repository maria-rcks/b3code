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

const claim = (name) => {
  if (run === undefined) return Effect.die(new Error("Only a workflow body can use this."));
  if (name === "onEnd") return Effect.die(new Error(`"onEnd" is the name of workflow ${run.workflow}'s cleanup step. Name this step something else.`));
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
const jsonSchemaOf = (schema) => {
  const document = Schema.toJsonSchemaDocument(schema);
  return { ...document.schema, $defs: document.definitions };
};

// --- primitives ------------------------------------------------------------------------------

const journaled = (name, returns, code, { retry, kind = "step", attempt = false } = {}) =>
  Effect.gen(function* () {
    const execute = Effect.gen(function* () {
      const begun = yield* call("step.begin", { name, kind });
      if (begun.done) return valueOf(returns, begun.value, name);
      if (begun.paused) return yield* halt(begun.reason ?? "The run is paused.");
      busy++;
      return yield* code.pipe(
        Effect.provideService(InStep, { name }),
        Effect.ensuring(Effect.sync(() => busy--)),
      );
    });
    const retried =
      retry === undefined || retry.times === 0
        ? execute
        : Effect.retry(execute, { times: retry.times, ...(retry.schedule === undefined ? {} : { schedule: retry.schedule }) });
    const exit = yield* Effect.exit(retried);
    if (Exit.isSuccess(exit)) {
      const settled = attempt ? { outcome: "done", value: exit.value } : exit.value;
      const shape = attempt ? attemptOf(returns) : returns;
      let json;
      try {
        json = jsonOf(shape, settled, "the result");
      } catch (error) {
        yield* call("step.fail", { name, reason: text(error) });
        return yield* halt(`${name}: ${text(error)}`);
      }
      yield* call("step.end", { name, value: json });
      return settled;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause);
    const reason = text(Cause.squash(exit.cause));
    if (attempt) {
      const settled = { outcome: "failed", reason };
      yield* call("step.end", { name, value: settled });
      return settled;
    }
    yield* call("step.fail", { name, reason });
    return yield* halt(`${name}: ${reason}`);
  });

const attemptOf = (returns) =>
  Schema.Union([
    Schema.Struct({ outcome: Schema.Literal("done"), value: returns }),
    Schema.Struct({ outcome: Schema.Literal("failed"), reason: Schema.String }),
  ]);

const checkStep = (what, options) => {
  checkOptions(what, options, ["returns", "retry"]);
  checkOptions(`${what}'s retry`, options?.retry, ["times", "schedule"]);
};
const step = Object.assign(
  (name, options, code) => {
    checkStep(`step("${name}")`, options);
    return Effect.andThen(claim(name), () => journaled(name, options.returns, code, { retry: options.retry }));
  },
  {
    try: (name, options, code) => {
      checkStep(`step.try("${name}")`, options);
      return Effect.andThen(claim(name), () =>
        Effect.flatMap(call("step.stored", { name }), (stored) =>
          stored.done
            ? Effect.succeed(valueOf(attemptOf(options.returns), stored.value, name))
            : journaled(name, options.returns, code, { retry: options.retry, attempt: true }),
        ),
      );
    },
  },
);

const sleep = (name, duration) => {
  const length = durationOf(`sleep("${name}")`, duration);
  if (!Duration.isFinite(length)) throw new Error(`sleep("${name}") needs a finite duration. Use wait(...) to wait without a timeout.`);
  return Effect.andThen(claim(name), () =>
    Effect.flatMap(call("sleep", { name, ms: Duration.toMillis(length) }), (reply) => (reply.done ? Effect.void : park)),
  );
};

const waitAs = (kind, name, { returns, timeout, channel, request: asked }) =>
  Effect.gen(function* () {
    yield* claim(name);
    const length = timeout === undefined ? undefined : durationOf(`${kind}("${name}")'s timeout`, timeout);
    const body = {
      name,
      kind,
      schema: jsonSchemaOf(returns),
      ...(asked === undefined ? {} : { request: asked }),
      ...(channel === undefined ? {} : { channel }),
      ...(length === undefined || !Duration.isFinite(length) ? {} : { timeoutMs: Duration.toMillis(length) }),
    };
    let problem;
    for (;;) {
      const reply = yield* call("wait", { ...body, ...(problem === undefined ? {} : { problem }) });
      if (!reply.done) return yield* park;
      if (reply.expired) return Option.none();
      const decoded = decodeWith(returns, reply.value);
      if (Exit.isSuccess(decoded)) return Option.some(decoded.value);
      problem = `It was signalled with a value it cannot read, and waits again: ${text(Cause.squash(decoded.cause))}`;
    }
  });
const wait = (name, options) => {
  checkOptions(`wait("${name}")`, options, ["returns", "timeout", "channel"]);
  return waitAs("wait", name, options);
};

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

const agentOutcome = (name, options) =>
  Effect.gen(function* () {
    checkOptions(`agent("${name}")`, options, ["prompt", "returns", "model", "options", "effort", "thread", "project", "workspace", "runtimeMode", "interactionMode", "timeout", "instance", "environment", "title"]);
    yield* claim(name);
    const { returns, prompt, timeout, ...rest } = options;
    const length = timeout === undefined ? undefined : Duration.toMillis(durationOf(`agent("${name}")'s timeout`, timeout));
    const reply = yield* call("agent", {
      name,
      prompt,
      ...(returns === undefined ? {} : { schema: jsonSchemaOf(returns) }),
      ...(length === undefined ? {} : { timeoutMs: length }),
      options: rest,
    });
    if (!reply.done) return yield* park;
    if (reply.failed !== undefined) return { outcome: "failed", reason: reply.failed };
    return { outcome: "done", value: returns === undefined ? reply.value : valueOf(returns, reply.value, name) };
  });
const agent = Object.assign(
  (name, options) =>
    Effect.flatMap(agentOutcome(name, options), (ended) =>
      ended.outcome === "done" ? Effect.succeed(ended.value) : halt(`${name}: ${ended.reason}`),
    ),
  { try: agentOutcome },
);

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

const nameless = (what, value) =>
  Effect.suspend(() => {
    let n = 0;
    while (run?.names.has(`${what}/${n}`)) n++;
    return Effect.andThen(claim(`${what}/${n}`), () => Effect.asVoid(call(what, { value })));
  });
const title = (value, ...rest) => {
  if (typeof value !== "string" || rest.length > 0) throw new Error("title takes only the text, as in title(`Release ${name}`), and no step name.");
  return nameless("title", value);
};
const tags = (values, ...rest) => {
  if (!Array.isArray(values) || rest.length > 0 || values.some((value) => typeof value !== "string" || value.trim() === ""))
    throw new Error('tags takes one list of words, as in tags(["pr", "backlog"]).');
  return nameless("tags", [...new Set(values)]);
};

const invoke = (name, workflow, payload, options) => {
  if (typeof workflow !== "object" || workflow === null || typeof workflow.name !== "string")
    return Effect.die(new Error(`invoke takes the workflow definition, not its name: pass what workflow(…) returned to invoke("${name}", …).`));
  checkOptions(`invoke("${name}")`, options, ["key"]);
  return Effect.gen(function* () {
    yield* claim(name);
    const reply = yield* call("invoke", {
      name,
      workflow: workflow.name,
      version: workflow.version,
      input: jsonOf(workflow.payload, payload, `invoke("${name}")'s payload`),
      ...(options?.key === undefined ? {} : { key: options.key }),
    });
    if (!reply.done) return yield* park;
    const ended = reply.value;
    if (ended.outcome !== "completed") return { outcome: ended.outcome, reason: ended.reason ?? "" };
    return { outcome: "completed", value: valueOf(workflow.returns, ended.value, name) };
  });
};

const inStep = (what, effect) =>
  Effect.gen(function* () {
    yield* InStep;
    return yield* effect;
  });
const store = {
  get: (key, schema) =>
    inStep("store.get", Effect.map(call("store.get", { key }), (reply) => (reply.found ? Option.some(valueOf(schema ?? Schema.Json, reply.value, key)) : Option.none()))),
  set: (key, value) => inStep("store.set", Effect.asVoid(call("store.set", { key, value }))),
  delete: (key) => inStep("store.delete", Effect.asVoid(call("store.delete", { key }))),
};

const unavailable = (what) => () => {
  throw new Error(`${what} is not available on this server yet.`);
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
  if (options.concurrency !== undefined) throw new Error(`workflow("${name}")'s concurrency is not available on this server yet.`);
  for (const trigger of options.triggers ?? []) {
    if (trigger?.kind !== "schedule" && trigger?.kind !== "webhook") throw new Error(`workflow("${name}") has a trigger this server does not run.`);
  }
  const definition = {
    name,
    version: options.version,
    payload: options.payload,
    returns: options.returns ?? ANY_JSON,
    resumeAfter: (options.resumeAfter ?? ["5 minutes", "20 minutes", "80 minutes"]).map((rest) => Duration.toMillis(durationOf(`workflow("${name}")'s resumeAfter`, rest))),
    triggers: options.triggers ?? [],
    asks: options.asks ?? {},
    onEnd: options.onEnd,
    body,
  };
  registered.push(definition);
  return definition;
};

const T3 = {
  Tick, WebhookRequest, every, daily, webhook,
  step, sleep, wait, ask, agent, invoke, stop, skip, title, tags, store,
  workflow,
  within: unavailable("within"), subject: unavailable("subject"), signal: unavailable("signal"), signalAll: unavailable("signalAll"),
  cancel: unavailable("cancel"), withdraw: unavailable("withdraw"), start: unavailable("start"), runs: unavailable("runs"),
  issues: { opened: unavailable("issues.opened"), list: unavailable("issues.list") },
  pullRequests: { opened: unavailable("pullRequests.opened"), list: unavailable("pullRequests.list") },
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
  triggers: definition.triggers.map(({ kind, id, name, schedule }) => ({ kind, id, name, schedule })),
  asks: Object.entries(definition.asks).map(([kind, label]) => ({ kind, label })),
});

const problemOf = (error, path) => {
  const name = path.split("/").at(-1);
  const at = (error?.stack ?? "").split(name).find((rest) => /^:\d+/.test(rest));
  const line = at === undefined ? undefined : Number(/^:(\d+)/.exec(at)[1]);
  return { message: text(error), ...(line === undefined ? {} : { line }) };
};

// --- modes -----------------------------------------------------------------------------------

const runBody = async (message) => {
  let definition;
  for (const path of message.files) {
    try {
      definition = (await loadFile(path)).find((one) => one.name === message.workflow && one.version === message.version) ?? definition;
    } catch {}
  }
  if (definition === undefined) return finish({ outcome: "paused", reason: `${message.workflow}@${message.version} is not defined by any file.` });
  run = { id: message.runId, workflow: message.workflow, names: new Set() };
  let payload;
  try {
    payload = valueOf(definition.payload, message.input, `The payload does not fit workflow ${message.workflow}`);
  } catch (error) {
    return finish({ outcome: "paused", reason: text(error) });
  }
  const ending = message.ending;
  const main =
    ending === undefined
      ? definition.body(payload, { id: run.id })
      : journaled("onEnd", ANY_JSON, Effect.asVoid(definition.onEnd?.(payload, ending) ?? Effect.void), { retry: { times: 3, schedule: Schedule.exponential("2 seconds") } });
  const exit = await Effect.runPromiseExit(main);
  if (failed !== undefined) return finish({ outcome: "paused", reason: failed });
  if (ending !== undefined) return finish({ outcome: "ended" });
  if (Exit.isSuccess(exit)) {
    try {
      return finish({ outcome: "completed", value: jsonOf(definition.returns, exit.value, "The run's result is not what it returns") });
    } catch (error) {
      return finish({ outcome: "paused", reason: text(error) });
    }
  }
  const error = Cause.squash(exit.cause);
  if (error?._tag === "WorkflowStop") return finish({ outcome: error.skipped ? "skipped" : "stopped", reason: error.reason });
  finish({ outcome: "paused", reason: text(error) });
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
