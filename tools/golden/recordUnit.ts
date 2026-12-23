// Records what each OpenCode2AdapterV2 unit test asked of the adapter and what came back:
// `<test>.transcript.ndjson` (the replayed server) and `<test>.golden.ndjson` (calls, results,
// emitted events and host answers, each with the transcript position it happened at).
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import { expect } from "vitest";

const dir = process.env.T3_RECORD_UNIT;
let file: string | undefined;
let controller: any;
const used = new Map<string, number>();
export const log = (line: Record<string, unknown>) => {
  if (file === undefined) return;
  NodeFS.appendFileSync(file, `${JSON.stringify({ ...line, at: controller?.cursor ?? 0, handled: (globalThis as any).__t3handled ?? 0 })}\n`);
};
(globalThis as any).__t3record = log;
export const begin = (entries: ReadonlyArray<unknown>, options: any) => {
  if (!dir) return;
  NodeFS.mkdirSync(dir, { recursive: true });
  const name = (expect.getState().currentTestName ?? "unnamed")
    .replace(/^.*> /, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 100);
  const n = (used.get(name) ?? 0) + 1;
  used.set(name, n);
  const base = `${dir}/${name}${n > 1 ? `__${n}` : ""}`;
  NodeFS.writeFileSync(`${base}.transcript.ndjson`, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  file = `${base}.golden.ndjson`;
  NodeFS.writeFileSync(file, "");
  controller = undefined;
  (globalThis as any).__t3handled = 0;
  log({ setup: { version: options?.version ?? "2.0.18", external: options?.external ?? false, hooks: Object.keys(options ?? {}) } });
};
export const watch = (c: unknown) => { controller = c; };
const ops = new Set(["ensureThread", "resumeThread", "compactThread", "resumeTurn", "startTurn", "steerTurn", "interruptTurn", "awaitBackgroundTasks", "stopTask", "unloadThread", "respondToRuntimeRequest", "readThreadSnapshot", "rollbackThread", "forkThread", "hasPendingBackgroundWorkForThread"]);
let calls = 0;
export const wrap = (runtime: any, input: unknown): any => {
  log({ call: "openSession", input, id: ++calls });
  log({ result: "openSession", value: runtime.providerSession, id: calls });
  return new Proxy(runtime, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof key !== "string" || !ops.has(key) || typeof value !== "function") return value;
      return (arg: unknown) =>
        Effect.suspend(() => {
          const id = ++calls;
          log({ call: key, input: arg, id });
          return (value.call(target, arg) as Effect.Effect<unknown, any>).pipe(
            Effect.tap((result) => Effect.sync(() => log({ result: key, value: result ?? null, id }))),
            Effect.tapError((error) => Effect.sync(() => log({ failed: key, error: { _tag: error._tag, detail: error.detail, reason: error.reason }, id }))),
            Effect.onInterrupt(() => Effect.sync(() => log({ interrupted: key, id }))),
          );
        });
    },
  });
};
