// Runs one case through packages/source-control-bitbucket as the server wires it: the real driver over
// `fetch`, the server's git and the rate-limit pause. "sequence" runs several calls on one instance.
import { serve } from "./forge-proof-kit.ts";
import { serverGit } from "./forge-proof-git.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerSettings } from "@t3tools/contracts";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";
import { driver } from "./src/server/driver.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

// `headSha` is spread into listed rows, but `ProviderChangeRequest` has no such field and nothing reads it.
const listed = (page: any) => ({ ...page, items: page.items.map(({ headSha: _, ...item }: any) => item) });

const call = (instance: any, op: string, args: any, cwd: string): Effect.Effect<unknown, unknown> => {
  const [group, name] = op.split(".") as [string, string];
  if (group === "pull") {
    const pulls = instance.pullRequests;
    if (name === "servesHost") return Effect.succeed(args.hosts.map(pulls.servesHost));
    if (name === "host") {
      const optional = ["listChangeRequestsAcross", "listChangeRequestStats", "getChangeRequestChecks", "forgetChangeRequestReads",
        "getChangeRequestPreview", "getChangeRequestSummary", "getChangeRequestWatchFingerprint", "getChangeRequestStack",
        "getReviewThreadComments", "getDiffFilePaths", "getDiffFileContents", "getFilesViewed", "getFileStats", "setFilesViewed",
        "getFileRevisions", "getCheckLogs", "rerunChecks", "updateChangeRequest", "updateComment", "listLabelCandidates",
        "listRepositoryLabels", "searchRepositoryAuthors", "searchRepositoryReferences", "setLabels"];
      return Effect.succeed({
        capabilities: pulls.capabilities,
        unavailableRequirement: pulls.unavailableRequirement,
        readsPublicHostWithoutCheckout: pulls.readsPublicHostWithoutCheckout,
        optional: optional.filter((key) => pulls[key] !== undefined).sort(),
      });
    }
    const input = { cwd, repository: "acme/web", ...args };
    const run = name === "getViewer" ? pulls.getViewer(input) : pulls[name](input);
    return name === "listChangeRequests" ? Effect.map(run, listed) : run;
  }
  if (group === "source") {
    return instance.sourceControl[name]({ cwd, ...args }).pipe(
      Effect.mapError((error: any) => {
        const { cause, ...fields } = error;
        return { ...fields, _tag: error._tag, userFacingDetail: SourceControlProvider.userFacingSourceControlDetail(cause) };
      }),
    );
  }
  const { probeAuth, ...spec } = instance.discovery;
  return name === "probeAuth" ? probeAuth : Effect.succeed(spec);
};

const step = (instance: any, one: any, cwd: string) =>
  call(instance, one.op, one.args ?? {}, cwd).pipe(
    Effect.provideService(SourceControlRateLimit.Interactive, one.interactive === true),
  );

await serve((input) => {
  const layers = Layer.mergeAll(serverGit(decodeSettings(input.settings)), FetchHttpClient.layer, SourceControlRateLimit.layer, NodeServices.layer);
  return Effect.runPromise(
    Effect.gen(function* () {
      const instance = yield* driver.make as Effect.Effect<any, any, any>;
      if (input.op !== "sequence") return yield* step(instance, { op: input.op, args: input.args }, input.cwd);
      return yield* Effect.forEach(input.args.steps as ReadonlyArray<any>, (one) =>
        step(instance, one, input.cwd).pipe(Effect.match({ onSuccess: (ok) => ({ ok }), onFailure: (err) => ({ err }) })),
      );
    }).pipe(Effect.scoped, Effect.provide(layers)) as Effect.Effect<unknown, unknown>,
  );
});
