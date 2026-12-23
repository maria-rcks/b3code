// The TypeScript side of the Linear proof: the package's own driver over fetch and one saved key.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { serve } from "./forge-proof-serve.ts";
import * as Driver from "./src/server/driver.ts";

const target = { cwd: "/w/web", host: "linear.app", scope: "ENG" };
const OPTIONAL = ["getIssueLink", "create", "comment", "update", "setState", "setReaction", "listTemplates", "listCandidates"];

await serve(async ({ op, args }) => {
  const { stored, ...input } = args;
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: {
        get: () => Effect.succeed(Option.fromNullishOr(stored === undefined ? { token: "lin_api_stored", fields: {} } : stored)),
      },
    }),
  );
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
  const api = await run(Driver.make.pipe(Effect.provide(Layer.merge(FetchHttpClient.layer, host))));
  switch (op) {
    case "describe":
      return { kind: api.kind, capabilities: api.capabilities, standalone: api.standalone, optional: OPTIONAL.filter((name) => name in api) };
    case "parseIssueUrl":
      return input.urls.map((url: string) => api.parseIssueUrl(new URL(url)));
    case "probeCredential":
      return run(api.probeCredential(input.credential));
    case "getViewer":
      return run(api.getViewer(target));
    default:
      return run((api as any)[op]({ ...target, ...input }));
  }
});
