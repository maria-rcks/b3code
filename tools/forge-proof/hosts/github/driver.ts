// Runs one case through packages/source-control-github as the server wires it: the real driver over
// `fetch` and the rate-limit pause. "sequence" runs several calls on one instance, "together" at once.
import { NodeServices, serve, TestHost } from "./forge-proof-kit.ts";
import { ServerSettings } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";
import { driver } from "./src/server/driver.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const OPTIONAL = ["withVerifiedCredential", "getRoutingIdentity", "mergeMessageRewrite", "listChangeRequestsAcross", "listChangeRequestStats",
  "getChangeRequestChecks", "forgetChangeRequestReads", "getChangeRequestPreview", "getChangeRequestSummary", "getChangeRequestWatchFingerprint",
  "getChangeRequestStack", "getReviewThreadComments", "getDiffFilePaths", "getDiffFileContents", "getFilesViewed", "getFileStats", "setFilesViewed",
  "getFileRevisions", "getCheckLogs", "rerunChecks", "updateChangeRequest", "updateComment", "listLabelCandidates", "listRepositoryLabels",
  "searchRepositoryAuthors", "searchRepositoryReferences", "setLabels"];

// Fields the TypeScript spreads along that `PullRequestProvider.ts` does not declare; nothing reads them.
const undeclared = (value: any): any => {
  if (Array.isArray(value)) return value.map(undeclared);
  if (value === null || typeof value !== "object" || value instanceof Map) return value;
  const { hasTeamReviewRequest: _a, ...rest } = value;
  return rest;
};
const DETAIL_EXTRAS = ["headRepositoryOwner", "isCrossRepository", "canEditMaintainerEdits", "reviewRequestTeams", "viewerAccess", "comparison", "checksTruncated"];
const declared = (name: string, value: any) => {
  if (name === "listChangeRequests" || name === "listChangeRequestsAcross") return { ...value, items: undeclared(value.items) };
  if (name !== "getChangeRequest") return value;
  return Object.fromEntries(Object.entries(undeclared(value)).filter(([key]) => !DETAIL_EXTRAS.includes(key)));
};

const call = (pulls: any, one: any, cwd: string): Effect.Effect<unknown, unknown> => {
  const name = one.op.slice("pull.".length);
  if (name === "host") {
    return Effect.succeed({
      capabilities: pulls.capabilities,
      unavailableRequirement: pulls.unavailableRequirement,
      readsPublicHostWithoutCheckout: pulls.readsPublicHostWithoutCheckout,
      batchesReads: pulls.batchesReads,
      optional: OPTIONAL.filter((key) => pulls[key] !== undefined).sort(),
    });
  }
  const input = { cwd, repository: "acme/web", host: "github.com", ...one.args };
  if (name === "withVerifiedCredential") return pulls.withVerifiedCredential(input, (who: any) => Effect.succeed(who));
  const run = Effect.map(pulls[name](input), (value) => declared(name, value));
  const { repository, host } = input;
  return one.verified ? pulls.withVerifiedCredential({ cwd, repository, host }, () => run) : run;
};

const step = (pulls: any, one: any, cwd: string) =>
  call(pulls, { ...one, args: one.args ?? {} }, cwd).pipe(Effect.provideService(SourceControlRateLimit.Interactive, one.interactive === true));

await serve((input) => {
  const layers = Layer.mergeAll(TestHost.layerWithRealGit({ settings: decodeSettings(input.settings) }), FetchHttpClient.layer, SourceControlRateLimit.layer, FeatureFlags.layer.pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))));
  const settle = (effect: Effect.Effect<unknown, unknown>) => effect.pipe(Effect.match({ onSuccess: (ok) => ({ ok }), onFailure: (err) => ({ err }) }));
  return Effect.runPromise(
    Effect.gen(function* () {
      const { pullRequests } = yield* driver.make as Effect.Effect<any, any, any>;
      if (input.op === "sequence" || input.op === "together") {
        return yield* Effect.forEach(input.args.steps as ReadonlyArray<any>, (one) => settle(step(pullRequests, one, input.cwd)), {
          concurrency: input.op === "together" ? "unbounded" : 1,
        });
      }
      return yield* step(pullRequests, input, input.cwd);
    }).pipe(Effect.scoped, Effect.provide(layers)) as Effect.Effect<unknown, unknown>,
  );
});
