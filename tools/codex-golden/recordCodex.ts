// Records everything that crosses CodexAdapterV2's boundary while its TypeScript tests run, one
// ndjson file per opened session: calls and their results, frames both ways, emitted events and what
// the host answered, each with the clock's time. pkg/provider_codex replays the inputs in this order.
import * as NodeFS from "node:fs";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect } from "vitest";

const dir = process.env.T3_RECORD_CODEX;
/** The test clock as of the last recorded line, for code that reads the wall clock instead. */
let lastMillis = 0;
export const now = () => DateTime.makeUnsafe(lastMillis);
const used = new Map<string, number>();
const plain = (value: any): any =>
  JSON.parse(JSON.stringify(value ?? null, (_k, v) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : typeof v === "bigint" ? String(v) : v)) ?? "null");
const failure = (e: any): any => ({
  ...(e?._tag === undefined ? {} : { _tag: e._tag }),
  ...(e?.code === undefined ? {} : { code: e.code }),
  ...(e?.errorMessage === undefined ? {} : { errorMessage: e.errorMessage }),
  ...(e?.detail === undefined ? {} : { detail: e.detail }),
  ...(e?.reason === undefined || typeof e.reason !== "string" ? {} : { reason: e.reason }),
  ...(e?.payload === undefined || e?.payload instanceof Error ? {} : { payload: safe(e.payload) }),
  message: String(e?.message ?? e),
  ...(e?.cause === undefined || e?.cause === null ? {} : { cause: typeof e.cause === "string" ? e.cause : failure(e.cause) }),
});
const safe = (v: any) => { try { return plain(v); } catch { return null; } };

export const begin = (options: Record<string, unknown>) => {
  let file: string | undefined;
  if (dir) {
    NodeFS.mkdirSync(dir, { recursive: true });
    const name = (expect.getState().currentTestName ?? "unnamed")
      .replace(/^.*> /, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 100);
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    file = `${dir}/${name}${n > 1 ? `__${n}` : ""}.ndjson`;
    NodeFS.writeFileSync(file, "");
  }
  let requests = 0, calls = 0, served = 0;
  const log = (line: Record<string, unknown>) =>
    Effect.clockWith((clock) =>
      Effect.sync(() => {
        lastMillis = clock.currentTimeMillisUnsafe();
        if (file) NodeFS.appendFileSync(file, `${JSON.stringify({ t: lastMillis, ...safe(line) })}\n`);
      }),
    );
  const host = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>, map: (a: A) => unknown = (a) => a) =>
    effect.pipe(
      Effect.tap((value) => log({ host: key, value: map(value) ?? null })),
      Effect.tapError((error) => log({ host: key, failed: failure(error) })),
    );
  const request = (send: any, raw: boolean) => (method: string, params: unknown) =>
    Effect.suspend(() => {
      const id = ++requests;
      return log({ out: "request", id, method, params: params ?? null, ...(raw ? { raw } : {}) }).pipe(
        Effect.andThen(send(method, params) as Effect.Effect<unknown, any>),
        Effect.tap((result) => log({ in: "response", id, result: result ?? null })),
        Effect.tapError((error) => log({ in: "response", id, error: failure(error) })),
        Effect.onInterrupt(() => log({ dropped: id })),
      );
    });
  const session = (value: any) =>
    value === undefined ? null : {
      endpoint: value.endpoint, authorizationHeader: value.authorizationHeader,
      browserToolsAvailable: value.browserToolsAvailable,
      capabilities: [...(value.capabilities ?? [])], tools: value.tools ?? null,
      hasPendingWake: value.hasPendingWake !== undefined, gateway: value.gatewaySignInRequired !== undefined,
    };
  const wrapOps = (target: any, prefix: string): any =>
    new Proxy(target, {
      get(object, key) {
        const value = Reflect.get(object, key, object);
        if (typeof key !== "string") return value;
        if (key === "mcpApps" || key === "mcpSignIn") return value === undefined ? value : wrapOps(value, `${key}.`);
        const probe = key === "hasPendingBackgroundWork";
        if (probe) return logged(prefix + key, null, value);
        if (typeof value !== "function" || ["canReuseContextUsage", "normalizeThreadLoadModelSelection"].includes(key)) return value;
        return (input: unknown) => logged(prefix + key, input, Effect.suspend(() => value.call(object, input) as Effect.Effect<unknown, any>));
      },
    });
  const logged = (call: string, input: unknown, effect: Effect.Effect<unknown, any, any>) =>
    Effect.suspend(() => {
      const id = ++calls;
      return log({ call, id, input: input ?? null }).pipe(
        Effect.andThen(effect),
        Effect.tap((value) => log({ result: call, id, value: value ?? null })),
        Effect.tapError((error) => log({ failed: call, id, error: failure(error) })),
        Effect.onInterrupt(() => log({ interrupted: call, id })),
      );
    });
  return {
    log,
    host,
    open: (input: any) => log({ call: "openSession", id: 0, input: { ...input, promptSuggestions: input.promptSuggestions !== undefined }, options }),
    opened: (runtime: any) => log({ result: "openSession", id: 0, value: runtime.providerSession }).pipe(Effect.as(wrapOps(runtime, ""))),
    openFailed: (error: any) => log({ failed: "openSession", id: 0, error: failure(error) }),
    client: (client: any): any => ({
      ...client,
      request: request(client.request, false),
      raw: { ...client.raw, request: request(client.raw.request, true) },
      notify: (method: string, params: unknown) => log({ out: "notify", method, params: params ?? null }).pipe(Effect.andThen(client.notify(method, params))),
      handleServerNotification: (method: string, handler: any) =>
        client.handleServerNotification(method, (params: unknown) =>
          log({ in: "notify", method, params }).pipe(Effect.andThen(Effect.suspend(() => handler(params))))),
      handleServerRequest: (method: string, handler: any) =>
        client.handleServerRequest(method, (params: unknown) =>
          Effect.suspend(() => {
            const rid = ++served;
            return log({ in: "request", rid, method, params }).pipe(
              Effect.andThen(Effect.suspend(() => handler(params) as Effect.Effect<unknown, any>)),
              Effect.tap((result) => log({ out: "respond", rid, result })),
              Effect.tapCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.void : log({ out: "respond", rid, error: failure(Cause.squash(cause)) })),
            );
          })),
      awaitTermination: client.awaitTermination.pipe(Effect.tapError((error: any) => log({ in: "exit", error: failure(error) }))),
    }),
    mcp: (sessions: any): any => ({
      ...sessions,
      read: (id: string) => sessions.read(id).pipe(
        Effect.tap((value: any) => log({ host: `mcp_session:${id}`, value: session(value) })),
        Effect.map((value: any) => value === undefined ? value : {
          ...value,
          ...(value.hasPendingWake === undefined ? {} : { hasPendingWake: host("pending_wake", value.hasPendingWake) }),
          ...(value.gatewaySignInRequired === undefined ? {} : { gatewaySignInRequired: (s: string) => host(`gateway_sign_in:${s}`, value.gatewaySignInRequired(s)) }),
        })),
      findApprovalRequest: (id: string, message: string) => host(`approval_request:${message}`, sessions.findApprovalRequest(id, message)),
      answerApprovalRequests: (id: string, message: string, approved: boolean) =>
        log({ out: "answer_approval", threadId: id, message, approved }).pipe(Effect.andThen(sessions.answerApprovalRequests(id, message, approved))),
    }),
    ids: (ids: any): any => ({
      ...ids,
      allocate: {
        ...ids.allocate,
        plan: (input: any) => host("uuid", ids.allocate.plan(input), (id) => String(id).slice(-36)),
        runtimeRequest: (input: any) => host("uuid", ids.allocate.runtimeRequest(input), (id) => String(id).slice(-36)),
      },
    }),
    offers: (requests: any): any => requests === undefined ? undefined : {
      ...requests,
      offer: (value: unknown) => log({ offer: value }).pipe(Effect.andThen(requests.offer(value))),
    },
    usage: (apply: any): any => apply === undefined ? undefined : (update: unknown) => log({ usage: update }).pipe(Effect.andThen(apply(update))),
    stops: (watch: any): any => watch === undefined ? undefined : (input: any) => watch({
      ...input,
      onStop: (id: string) => log({ in: "command_stop", id }).pipe(Effect.andThen(input.onStop(id))),
      onStopAbandoned: (id: string) => log({ in: "command_stop_abandoned", id }).pipe(Effect.andThen(input.onStopAbandoned(id))),
    }),
  };
};
