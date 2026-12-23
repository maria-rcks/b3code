// Wraps the real Pi adapter so its own unit tests leave one ordered timeline per case: processes,
// every record in and out, every call with its result, every event. record.sh runs it.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Sink from "effect/Sink";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as Real from "./adapter.ts";

export type { PiAdapterV2Options } from "./adapter.ts";
export const PI_PROVIDER = Real.PI_PROVIDER;

const dir = process.env.T3_RECORD_PI!;
const used = new Map<string, number>();

function openFile(): string {
  const name = (expect.getState().currentTestName ?? "unknown").split(" > ").at(-1)!;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 90);
  const n = (used.get(slug) ?? 0) + 1;
  used.set(slug, n);
  const file = NodePath.join(dir, `${slug}${n === 1 ? "" : `__${n}`}.ndjson`);
  NodeFS.writeFileSync(file, "");
  return file;
}

const errorOf = (error: any): unknown => ({
  tag: error?._tag,
  message: error?.message,
  ...(error?.reason === undefined ? {} : { reason: error.reason }),
  ...(error?.cause === undefined ? {} : { cause: errorOf(error.cause) }),
});

class Recorder {
  readonly file = openFile();
  now = 0;
  processes = 0;
  calls = 0;
  readonly seen = new Map<string, string>();
  readonly tick = Effect.map(Clock.currentTimeMillis, (now) => {
    this.now = now;
  });
  log(line: Record<string, unknown>) {
    // The capability block is the same in every session; the session goldens compare it.
    const body = JSON.stringify({ now: this.now, ...line }, (key, value) => (key === "capabilities" ? undefined : value));
    NodeFS.appendFileSync(this.file, `${body}\n`);
  }
  blobs(folder: string, input: any) {
    for (const attachment of input?.message?.attachments ?? []) {
      const path = NodePath.join(folder, attachment.id);
      if (NodeFS.existsSync(path)) this.log({ blob: path, base64: NodeFS.readFileSync(path).toString("base64") });
    }
  }
  attachments = "";
  // Session files a record names, with their folder, as they are now.
  files(value: unknown) {
    const text = JSON.stringify(value) ?? "";
    for (const [path] of text.matchAll(/\/[^"\\\s]+\.jsonl/g)) {
      const folder = NodePath.dirname(path);
      if (!NodeFS.existsSync(folder)) continue;
      const files: Record<string, string> = {};
      for (const name of NodeFS.readdirSync(folder)) {
        const full = NodePath.join(folder, name);
        if (!name.endsWith(".jsonl") || !NodeFS.statSync(full).isFile()) continue;
        const body = NodeFS.readFileSync(full, "utf8");
        if (this.seen.get(full) === body) continue;
        this.seen.set(full, body);
        files[full] = body;
      }
      if (Object.keys(files).length > 0) this.log({ files });
    }
  }
}

const lines = () => {
  let buffer = "";
  const decoder = new TextDecoder();
  return (chunk: Uint8Array) => {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    return parts.filter((line) => line.length > 0);
  };
};

function recordingSpawner(recorder: Recorder, live: ChildProcessSpawner.ChildProcessSpawner["Service"]) {
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const process = ++recorder.processes;
      yield* recorder.tick;
      const standard = ChildProcess.isStandardCommand(command);
      const env = standard ? Object.fromEntries(Object.entries(command.options.env ?? {}).filter(([key]) => /^T3/.test(key))) : {};
      recorder.log({ spawn: process, args: standard ? command.args.map(String) : [], env });
      const handle = yield* live.spawn(command);
      const inbound = lines();
      const outbound = lines();
      return ChildProcessSpawner.makeHandle({
        ...handle,
        stdin: handle.stdin.pipe(
          Sink.mapInputEffect((chunk: Uint8Array) =>
            Effect.map(recorder.tick, () => {
              for (const line of outbound(chunk)) recorder.log({ out: process, record: JSON.parse(line) });
              return chunk;
            }),
          ),
        ),
        stdout: handle.stdout.pipe(
          Stream.tap((chunk) =>
            Effect.map(recorder.tick, () => {
              for (const line of inbound(chunk)) {
                recorder.files(line);
                recorder.log({ in: process, line });
              }
            }),
          ),
          Stream.onEnd(Effect.map(recorder.tick, () => recorder.log({ exit: process }))),
        ),
      });
    }),
  );
}

function recordCall<A, E, R>(recorder: Recorder, op: string, input: unknown, effect: Effect.Effect<A, E, R>) {
  return Effect.suspend(() => {
    const id = ++recorder.calls;
    return recorder.tick.pipe(
      Effect.andThen(
        Effect.sync(() => {
          recorder.files(input);
          recorder.blobs(recorder.attachments, input);
          recorder.log({ call: id, op, input: input ?? null });
        }),
      ),
      Effect.andThen(effect),
      Effect.tap((value: any) =>
        Effect.map(recorder.tick, () => recorder.log({ done: id, op, value: (Option.isOption(value) ? Option.isSome(value) : value) ?? null })),
      ),
      Effect.tapError((error) => Effect.map(recorder.tick, () => recorder.log({ failed: id, op, error: errorOf(error) }))),
      Effect.onInterrupt(() => Effect.map(recorder.tick, () => recorder.log({ interrupted: id, op }))),
    ) as Effect.Effect<A, E, R>;
  });
}

const OPERATIONS = new Set([
  "ensureThread", "resumeThread", "startTurn", "compactThread", "steerTurn", "interruptTurn", "respondToRuntimeRequest",
  "readThreadSnapshot", "rollbackThread", "forkThread",
]);

function wrapRuntime(recorder: Recorder, runtime: any): any {
  const out: any = {};
  for (const key of Object.keys(runtime)) {
    if (key === "providerSession") {
      Object.defineProperty(out, key, { get: () => runtime.providerSession, enumerable: true });
    } else if (key === "events") {
      out.events = runtime.events.pipe(
        Stream.tap((event: unknown) => Effect.map(recorder.tick, () => recorder.log({ event }))),
        Stream.tapError((error: unknown) => Effect.map(recorder.tick, () => recorder.log({ ended: errorOf(error) }))),
        Stream.onEnd(Effect.map(recorder.tick, () => recorder.log({ ended: null }))),
      );
    } else if (OPERATIONS.has(key)) {
      out[key] = (input: any) => recordCall(recorder, key, input, runtime[key](input));
    } else if (key === "hasPendingBackgroundWork") {
      out[key] = recordCall(recorder, "hasPendingBackgroundWork", null, runtime[key]);
    } else if (key === "hasPendingBackgroundWorkForThread") {
      out[key] = (thread: any, probe: any) =>
        recordCall(recorder, key, { id: thread.id, includeSubagents: probe?.includeSubagents === true }, runtime[key](thread, probe));
    } else if (key === "getModelContextWindow") {
      out[key] = (selection: unknown) => {
        const value = runtime[key](selection);
        const id = ++recorder.calls;
        recorder.log({ call: id, op: key, input: selection });
        recorder.log({ done: id, op: key, value: value ?? null });
        return value;
      };
    } else {
      out[key] = runtime[key];
    }
  }
  return out;
}

function wrapAdapter(recorder: Recorder, adapter: any, options: { launchArgs: string; wakes: boolean }): any {
  return {
    ...adapter,
    openSession: (input: any) =>
      Effect.gen(function* () {
        const host = yield* Effect.serviceOption(ProviderHost.ProviderHost);
        const mcp = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
        const session = Option.isSome(mcp) ? yield* mcp.value.read(input.threadId) : undefined;
        recorder.attachments = Option.isSome(host) ? host.value.paths.attachmentsDir : "";
        recorder.log({
          config: {
            ...options,
            cwd: Option.isSome(host) ? host.value.paths.cwd : process.cwd(),
            attachments: Option.isSome(host) ? host.value.paths.attachmentsDir : "",
            endpoint: session?.endpoint ?? "",
            authorization: session?.authorizationHeader ?? "",
          },
        });
        const runtime = yield* recordCall(recorder, "openSession", input, Effect.map(adapter.openSession(input), (runtime: any) => {
          recorder.log({ opened: runtime.providerSession });
          return runtime;
        }) as any);
        const wrapped = wrapRuntime(recorder, runtime);
        // A case can end before its reader took the last events; they were emitted all the same.
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const rest = yield* wrapped.events.pipe(Stream.runDrain, Effect.ignore, Effect.forkChild);
            for (let i = 0; i < 200; i += 1) yield* Effect.yieldNow;
            yield* Fiber.interrupt(rest);
            recorder.log({ closed: true });
          }) as any,
        );
        return wrapped;
      }),
  };
}

const withRecorder = (launchArgs: string, wakes: boolean, make: () => Effect.Effect<any, any, any>) =>
  Effect.gen(function* () {
    const recorder = new Recorder();
    const live = yield* ChildProcessSpawner.ChildProcessSpawner;
    const adapter = yield* make().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner(recorder, live)),
      Effect.updateService(ProviderContinuationRequests.ProviderContinuationRequests, (requests: any) => ({
        ...requests,
        offer: (request: any) => {
          recorder.log({ wake: { threadId: request.threadId, providerThreadId: request.providerThreadId } });
          return requests.offer({
            ...request,
            dispatchIfCurrent: (effect: any) => recordCall(recorder, "dispatchWake", null, request.dispatchIfCurrent(effect)),
            clearIfCurrent: () => recordCall(recorder, "clearWake", null, request.clearIfCurrent()),
          });
        },
      })),
    );
    return wrapAdapter(recorder, adapter, { launchArgs, wakes });
  });

export const makePiAdapterV2 = (options: any): any =>
  withRecorder(options.settings.launchArgs, options.continuationRequests !== undefined, () => Real.makePiAdapterV2(options) as any);

export const PiAdapterV2Driver: any = {
  ...Real.PiAdapterV2Driver,
  create: (input: any) => withRecorder(input.config.launchArgs, true, () => Real.PiAdapterV2Driver.create(input) as any),
};
