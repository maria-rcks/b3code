// Copy into a t3code checkout as scripts/fd-slice.ts and run: node fd-slice.ts http://127.0.0.1:PORT PAIRING_CODE
// End-to-end slice through the unmodified TypeScript RPC client. Runs inside a t3code checkout's scripts/.
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";
import * as Fiber from "effect/Fiber";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

const [origin, code] = process.argv.slice(2) as [string, string];
const ok = (name: string, value: unknown) => console.log(`ok ${name} ${JSON.stringify(value)?.slice(0, Number(process.env.WIDTH ?? 200))}`);

const env = await fetch(`${origin}/.well-known/t3/environment`);
ok("descriptor", { status: env.status, id: (await env.json()).environmentId });
const unauth = await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST" });
ok("ticket without session", { status: unauth.status, body: await unauth.json() });
const bad = await fetch(`${origin}/oauth/token`, { method: "POST", body: new URLSearchParams({
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: "WRONGWRONG22",
  subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
  requested_token_type: "urn:ietf:params:oauth:token-type:access_token" }) });
ok("wrong code", { status: bad.status, body: await bad.json() });
const tokenRes = await fetch(`${origin}/oauth/token`, { method: "POST", body: new URLSearchParams({
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code,
  subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
  requested_token_type: "urn:ietf:params:oauth:token-type:access_token" }) });
const token = (await tokenRes.json()) as { access_token: string; scope: string };
ok("token", { status: tokenRes.status, cache: tokenRes.headers.get("cache-control"), ...token, access_token: token.access_token?.length });
const auth = { authorization: `Bearer ${token.access_token}` };
const session = await fetch(`${origin}/api/auth/session`, { headers: auth });
ok("session", await session.json());
const ticketRes = await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: auth });
const { ticket } = (await ticketRes.json()) as { ticket: string };
ok("ticket", { status: ticketRes.status, length: ticket?.length });
const reuse = await fetch(`${origin}/ws?orchestrationProtocol=1`);
ok("old protocol", { status: reuse.status, body: await reuse.json() });

const program = Effect.gen(function* () {
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket({ pingTimeout: "5 seconds" } as never).pipe(
      Layer.provide(Socket.layerWebSocket(`${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`)),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  ok("server.probe", yield* client["server.probe"]({}));
  const config = yield* client["server.getConfig"]({});
  ok("server.getConfig", { keys: Object.keys(config).length, cwd: config.cwd, env: config.environment.environmentId });
  const configs: string[] = [];
  const events: string[] = [];
  const a = yield* client["subscribeServerConfig"]({}).pipe(Stream.runForEach((e) => Effect.sync(() => { configs.push(e.type); })), Effect.forkScoped);
  const b = yield* client["subscribeServerLifecycle"]({}).pipe(Stream.runForEach((e) => Effect.sync(() => { events.push(`${e.sequence}:${e.type}`); })), Effect.forkScoped);
  const hold = Number(process.env.HOLD ?? 3);
  yield* Effect.sleep(`${hold} seconds`);
  ok("streams", { configs, events, alive: [a.pollUnsafe() === undefined, b.pollUnsafe() === undefined] });
  yield* Fiber.interrupt(a);
  ok("probe after interrupt", yield* client["server.probe"]({}));
  const many = yield* Effect.all(Array.from({ length: 200 }, () => client["server.probe"]({})), { concurrency: "unbounded" });
  ok("200 concurrent probes", many.length);
}).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor));
const exit = await Effect.runPromiseExit(program as Effect.Effect<void>);
if (Exit.isFailure(exit)) { console.log("FAIL", Cause.pretty(exit.cause).slice(0, 3000)); process.exit(1); }
console.log("PASS");
process.exit(0);
