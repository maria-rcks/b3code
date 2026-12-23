// Real services for the automation tools of the rig, over a browser host the test scripts: the
// broker is the TypeScript server's own, and a control port queues the host's next answers and
// hands back the requests it got. See automation.mjs.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as NodeHttp from "node:http";
import { PREVIEW_AUTOMATION_SERVER_OPERATIONS } from "@t3tools/contracts";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as DeviceService from "../device/DeviceService.ts";

let answers: any[] = [];
let requests: any[] = [];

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
            { clientId, environmentId: "environment-rig", supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS] } as any,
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
        requests = [];
        if (script.client !== undefined) attach(script.client);
        setTimeout(() => res.end("{}"), 20);
      } else res.end(JSON.stringify(requests));
    }).listen(Number(process.env.RIG_PORT ?? 4999) + 100, "127.0.0.1");
  }),
);

/** Device support switched off, as `DeviceService` answers then. */
const state: any = {
  hostStatus: "disabled", hostStatuses: {}, devices: [], sessions: [],
  hosts: [{ id: "local", label: "This machine", platforms: [], hubInstalled: false, agentDeviceInstalled: false, kind: "local" }],
};
const devices = Layer.succeed(DeviceService.DeviceService, {
  state: Effect.succeed(state),
  list: Effect.succeed(state),
  sessionsForThread: () => Effect.succeed([]),
  locateSession: () => Effect.succeed(Option.none()),
  close: () => Effect.void,
} as any);

export const automation = Layer.merge(Layer.provideMerge(host, PreviewAutomationBroker.layer), devices);
