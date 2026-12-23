// The steps of `main.blood` on the TypeScript host. `run.sh` copies this beside `EasDeviceHost.ts`,
// where its imports resolve.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DeviceError, DeviceHostSummary } from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as NodeFs from "node:fs";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as EasDeviceHost from "./EasDeviceHost.ts";
import { makeExpoApi, resolveExpoCredential } from "./ExpoApi.ts";

const [, , stateRoot, port] = process.argv as [string, string, string, string];
const say = (what: string, line: string) => console.log(`= ${what}: ${line}`);
const tell = (change: string) => Effect.promise(() => fetch(`http://127.0.0.1:${port}/__set`, { method: "POST", body: change }));
const failed = Schema.encodeSync(Schema.fromJsonString(DeviceError as never) as never) as (error: unknown) => string;

const program = Effect.gen(function* () {
  const credential = yield* resolveExpoCredential("");
  const viewer = yield* makeExpoApi(yield* HttpClient.HttpClient, credential).viewer;
  say("account", JSON.stringify({ signedInAs: viewer.name, credentialSource: credential.source, apps: viewer.apps }));
  const config = { kind: "eas", id: "eas", label: "Expo Simulators", appId: "d763fcb8-d37c-41ea-a773-b54a0ab4a454", accessToken: "", maxSessionMinutes: 25, idleMinutes: 5, maxConcurrentSessions: 2 } as const;
  const scope = yield* Scope.make();
  const host = yield* EasDeviceHost.make(config as never).pipe(Effect.provideService(Scope.Scope, scope));
  const ready = yield* host.ensureReady(() => Effect.void);
  say("summary", JSON.stringify(Schema.encodeSync(DeviceHostSummary)(yield* host.summary)));
  const listing = ready.devices.list.pipe(Effect.map(({ devices }) => JSON.stringify(devices.map((device) => ({ hostId: "eas", ...device })))));
  const boot = (id: string, platform: "ios" | "android") => ready.devices.boot({ id, platform } as never).pipe(Effect.catch((error) => Effect.succeed(failed(error))));
  say("listing", yield* listing);
  say("boot ios", yield* boot("eas-ios", "ios"));
  say("boot android", yield* boot("eas-android", "android"));
  say("past the limit", yield* boot("eas-ios", "ios"));
  say("listing", yield* listing);
  const agent = yield* ready.devices.agentEndpoint!("session-2");
  say("agent", `${agent.baseUrl} ${agent.token} ${agent.agentDeviceId}`);
  const route = (path: string, query: string) => ready.upstream!(path, new URLSearchParams(query)).pipe(
    Effect.map((routed) => routed === null ? "null" : `${routed.url} ${routed.headers.authorization} ${routed.protocols![0]}`),
  );
  say("route", yield* route("/vendor/serve-sim/helper/session-1/webrtc/offer", "hostId=eas&note=a b%2Fc"));
  say("route", yield* route("/vendor/serve-emu/ws", "device=session-2&device=x"));
  say("route", yield* route("/vendor/serve-emu/ws", "device=session-1"));
  say("screenshot", `${(yield* ready.devices.screenshot({ id: "session-2", platform: "android" })).length} bytes`);
  say("release", `${Exit.isSuccess(yield* Effect.exit(ready.releaseAgentSession!("t3-abc", "session-1")))}`);
  yield* tell(`{"stopStatus":502}`);
  say("shutdown refused", yield* ready.devices.shutdown({ id: "session-1", platform: "ios" }).pipe(Effect.as("stopped"), Effect.catch((error) => Effect.succeed(failed(error)))));
  yield* tell(`{"stopStatus":200}`);
  say("listing", yield* listing);
  yield* tell(`{"refuseCreate":true}`);
  say("create refused", yield* boot("eas-ios", "ios"));
  yield* tell(`{"refuseCreate":false,"createStatus":502}`);
  say("create lost", yield* boot("eas-ios", "ios"));
  yield* tell(`{"createStatus":200}`);
  say("still counted", yield* boot("eas-ios", "ios"));
  yield* Scope.close(scope, Exit.void);
  const { stateDir } = yield* ServerConfig.ServerConfig;
  say("record after the server", NodeFs.readFileSync(`${stateDir}/device/eas/eas.json`, "utf8"));
});

const secrets = Layer.succeed(SecretResolver.SecretResolver, {
  label: (provider) => Effect.succeed(provider),
  read: (references) => Effect.succeed(references.map(() => undefined)),
  invalidate: () => Effect.void,
} as never);
const layer = Layer.mergeAll(ProcessRunner.layer, ServerConfig.layerTest(process.cwd(), stateRoot as never), secrets, FetchHttpClient.layer).pipe(Layer.provideMerge(NodeServices.layer));
await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(layer)) as never);
