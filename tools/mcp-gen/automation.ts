// Real services for the automation tools of the rig, over a browser host the test scripts: the
// broker is the TypeScript server's own, and a control port queues the host's next answers and
// hands back the requests it got. See automation.mjs.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as NodeHttp from "node:http";
import * as Contracts from "@t3tools/contracts";

import * as ProjectService from "../project/ProjectService.ts";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as DeviceService from "../device/DeviceService.ts";

let answers: any[] = [];
let requests: any[] = [];

/** Device support switched off. */
const off: any = {
  hostStatus: "disabled", hostStatuses: {}, devices: [], sessions: [],
  hosts: [{ id: "local", label: "This machine", platforms: [], hubInstalled: false, agentDeviceInstalled: false, kind: "local" }],
};

const host = Layer.effectDiscard(
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const run = Effect.runForkWith(yield* Effect.context<never>());
    let stop = () => {};
    const attach = (clientId: string) => {
      stop();
      const fiber = run(
        broker
          .connect(
            { clientId, environmentId: "environment-rig", supportedOperations: [...Contracts.PREVIEW_AUTOMATION_SERVER_OPERATIONS] } as any,
            { preferred: clientId === "server-browser" },
          )
          .pipe(
            Effect.flatMap(
              Stream.runForEach((event: any) => {
                if (event.type === "connected") return Effect.void;
                const { requestId, agentSessionId, ...request } = event.request;
                requests.push(request);
                const answer = answers.shift() ?? { ok: false, error: { _tag: "PreviewAutomationExecutionError", message: "nothing scripted" } };
                if (answer.silent) return Effect.void;
                return broker.respond({ clientId, connectionId: event.connectionId, requestId, ...answer }).pipe(Effect.ignore);
              }),
            ),
          ),
      );
      stop = () => fiber.interruptUnsafe();
    };
    NodeHttp.createServer(async (req, res) => {
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const script = JSON.parse(body);
        answers = script.answers;
        devicesScript = script.devices ?? { state: off };
        requests = [];
        if (script.client !== undefined) attach(script.client);
        setTimeout(() => res.end("{}"), 20);
      } else res.end(JSON.stringify(requests));
    }).listen(Number(process.env.RIG_PORT ?? 4999) + 100, "127.0.0.1");
  }),
);

/** A device service that answers from the script and remembers what it was told to do. */
let devicesScript: any = {};
const did = (what: string, value?: unknown) => Effect.sync(() => void requests.push(value === undefined ? { did: what } : { did: what, value }));
const failing = (operation: string) => {
  const error = devicesScript.faults?.[operation];
  return error === undefined ? Effect.void : Effect.fail(new (Contracts as any)[error._tag](error));
};
const hostOf = (id: string) => {
  const host = devicesScript.state.hosts.find((h: any) => h.id === id);
  return { id, ...(host === undefined ? {} : { label: host.label }) };
};
const locate = (all: any[], idOf: (x: any) => string, deviceId: string, hostId: string | undefined) => {
  const named = all.filter((x) => idOf(x) === deviceId);
  const here = hostId === undefined ? named : named.filter((x) => x.hostId === hostId);
  if (here.length === 1) return Effect.succeed(Option.some(here[0]));
  if (here.length > 1) return Effect.fail(new DeviceService.DeviceHostAmbiguousError({ deviceId, hosts: here.map((x) => hostOf(x.hostId)) } as any));
  if (named.length > 0) return Effect.fail(new DeviceService.DeviceOnOtherHostError({ deviceId, host: hostOf(hostId!), hosts: named.map((x) => hostOf(x.hostId)) } as any));
  return Effect.succeed(Option.none());
};
const devices = Layer.succeed(DeviceService.DeviceService, {
  state: Effect.sync(() => devicesScript.state),
  list: Effect.suspend(() => failing("list").pipe(Effect.map(() => devicesScript.state))),
  sessionsForThread: (id: string) => Effect.sync(() => devicesScript.state.sessions.filter((s: any) => s.threadId === id)),
  locateDevice: (i: any) => locate(devicesScript.state.devices, (d) => d.id, i.deviceId, i.hostId),
  locateSession: (i: any) => locate(devicesScript.state.sessions.filter((s: any) => s.threadId === i.threadId), (s) => s.deviceId, i.deviceId, i.hostId),
  agentReadinessIfSupported: () => Effect.suspend(() => failing("readiness").pipe(Effect.map(() => (devicesScript.ready === false ? undefined : {})))),
  open: (i: any, o: any) =>
    failing("open").pipe(
      Effect.andThen(did("open", { ...i, workspaceRoot: o?.workspaceRoot ?? "" })),
      Effect.map(() => ({ threadId: i.threadId, hostId: i.hostId, deviceId: devicesScript.booted ?? i.deviceId, platform: i.platform, openedAt: "2026-09-08T00:00:00.000Z" })),
    ),
  agentClaims: () => Effect.sync(() => devicesScript.claims ?? []),
  releaseIdleClaim: (claim: any, idle: Effect.Effect<boolean>) => idle.pipe(Effect.tap((yes) => (yes ? did("release", claim.threadId) : Effect.void))),
  agentTarget: (i: any) => failing("target").pipe(Effect.map(() => devicesScript.target ?? { agentDeviceId: i.deviceId, session: "thread-device", args: ["--session", "thread-device"] })),
  agentLauncher: (i: any) => did("launcher", { deviceId: i.deviceId, targetArgs: i.targetArgs }).pipe(Effect.map(() => (devicesScript.closed ? Option.none() : Option.some(devicesScript.launcher ?? "/state/agent-device")))),
  screenshot: (i: any) =>
    failing("screenshot").pipe(
      Effect.map(() => ({
        device: devicesScript.state.devices.find((d: any) => d.hostId === i.hostId && d.id === i.deviceId),
        png: new Uint8Array(Buffer.from(devicesScript.png ?? "", "base64")),
      })),
    ),
  close: (i: any) => failing("close").pipe(Effect.andThen(did("close", i))),
} as any);

const projects = Layer.succeed(ProjectService.ProjectService, { getById: () => Effect.succeed(Option.some({ workspaceRoot: "/project" })) } as any);

export const automation = Layer.mergeAll(Layer.provideMerge(host, PreviewAutomationBroker.layer), devices, projects);
