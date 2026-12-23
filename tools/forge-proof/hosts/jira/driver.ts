// The TypeScript side of the Jira proof: the package's own driver over fetch and one saved
// credential, and the ADF conversion by itself.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { serve } from "./forge-proof-serve.ts";
import { adfToMarkdown, hasUnwritableContent, markdownToAdf } from "./src/server/adf.ts";
import * as Driver from "./src/server/driver.ts";

const target = { cwd: "/w/web", host: "atlassian.net", scope: "ENG" };
const STORED = { token: "tok_stored", fields: { site: "acme", email: "julius@acme.test" } };
const OPTIONAL = ["getIssueLink", "create", "comment", "update", "setState", "setReaction", "listTemplates", "listCandidates"];

await serve(async ({ op, args }) => {
  if (op === "markdownToAdf") return args.documents.map((text: string) => JSON.stringify(markdownToAdf(text)));
  if (op === "adfToMarkdown") return args.documents.map((d: unknown) => [adfToMarkdown(d), hasUnwritableContent(d)]);
  const { stored, ...input } = args;
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored === undefined ? STORED : stored)) },
    }),
  );
  const run = async <A, E>(effect: Effect.Effect<A, E>) => {
    try {
      return await Effect.runPromise(effect);
    } catch (error: any) {
      // Jira's pause is relative to now; whole seconds from now compare.
      if (error?.retryAt === undefined) throw error;
      throw { ...error, _tag: error._tag, retryAt: Math.round((error.retryAt - Date.now()) / 1000) };
    }
  };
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
