// The TypeScript side of GitCafe's proof: the package's real driver over real fetch, processes and git.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import { NodeServices, serve, TestHost } from "./forge-proof-kit.ts";
import * as Api from "./src/server/GitCafeApi.ts";
import * as Credentials from "./src/server/GitCafeCredentials.ts";
import * as Issues from "./src/server/GitCafeIssueTracker.ts";
import * as Pulls from "./src/server/GitCafePullRequestProvider.ts";
import * as Sources from "./src/server/GitCafeSourceControlProvider.ts";
import { definition } from "./src/shared/definition.ts";

const pick = (value: any, keys: string) => (value == null ? value : Object.fromEntries(keys.split(" ").map((key) => [key, value[key]])));
// What `forge` keeps of a preview and a summary; the provider's rows carry more than their readers use.
// The comparison treats null as absent, so the fields clients tell apart are listed when null.
const withNulls = (value: any, shown: any, keys: string) => (value == null ? value : { ...shown, nulls: keys.split(" ").filter((key) => value[key] === null).sort() });
const PREVIEW = "number title url author state isDraft createdAt updatedAt";
const SUMMARY = "number title url headBranch baseBranch state isDraft closedAt mergedAt updatedAt author additions deletions changedFiles reviewDecision checksState mergeability rebaseRequired stack headSha autoMergeEnabled autoMergeMethod";
const REQUIRED = /^(kind|capabilities|getViewer|listChangeRequests|getChangeRequest|getChangeRequestActivity|getViewerPermissions|getDiff|runAction|comment|submitReview|listReviewerCandidates|setReviewerRequest|replyToThread|setThreadResolution)$/;

const operation = (op: string, args: any, cwd: string): Effect.Effect<any, any, any> =>
  Effect.gen(function* () {
    if (op === "parseAuth") return Sources.parseAuth(args);
    if (op === "probe") return yield* (yield* Sources.makeDiscovery).probe(cwd);
    if (op.startsWith("source.")) {
      const provider: any = yield* Sources.make;
      const name = op.slice(7);
      if (name === "repositoryNameFromRemoteUrl") return provider[name](args.url);
      return yield* provider[name]({ cwd, ...args }).pipe(
        Effect.mapError((error: any) => (error.cause?.userFacingDetail ? { ...error, userFacingDetail: error.cause.userFacingDetail } : error)),
      );
    }
    if (op.startsWith("issues.")) {
      const tracker: any = yield* Issues.make;
      const result = yield* tracker[op.slice(7)]({ cwd, ...args }).pipe(Effect.mapError((error: any) => ({ ...error, provider: error.tracker, tracker: undefined })));
      const placed = (row: any) => ({ ...row, tracker: "gitcafe", host: args.host, scope: args.scope });
      return op === "issues.listIssues" ? { ...result, items: result.items.map(placed) } : op === "issues.getIssue" ? placed(result) : result;
    }
    return undefined;
  });

// The server's own process runner, for its timeouts and failure texts.
const processes = Layer.unwrap(
  Effect.gen(function* () {
    const { run } = yield* VcsProcess.VcsProcess;
    return TestHost.layerWithRealGit({ process: { run } });
  }),
).pipe(Layer.provide(VcsProcess.layer), Layer.provide(NodeServices.layer));

serve(async ({ op, args, settings, cwd }) => {
  // Only the source control provider runs git, and the server's driver takes a while to load.
  const host = op.startsWith("source.") ? (await import("./forge-proof-git.ts")).serverGit() : processes;
  const layer = Api.layer.pipe(
    Layer.provideMerge(Credentials.layer),
    Layer.provideMerge(host),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.WorkingDirectory, cwd)),
  );
  const program = Effect.gen(function* () {
    if (Object.keys(settings).length > 0) yield* (yield* TestHost.TestSourceControlHostSettings).update(settings);
    const provider: any = yield* Pulls.make;
    const run = (name: string, input: any): Effect.Effect<any, any, any> => {
      if (name === "definition")
        return Effect.gen(function* () {
          const discovery = yield* Sources.makeDiscovery;
          return {
            kind: provider.kind,
            capabilities: provider.capabilities,
            optional: Object.keys(provider).filter((key) => !REQUIRED.test(key)).sort(),
            label: definition.label,
            installHint: discovery.installHint,
            issues: (yield* Issues.make).capabilities,
          };
        });
      if (name === "parseAuth" || name === "probe" || name.includes(".")) return operation(name, input, cwd);
      return provider[name]({ cwd, ...input }).pipe(
        Effect.map((value: any) => (name === "getChangeRequestPreview" ? pick(value, PREVIEW) : name === "listChangeRequests" ? { ...value, continues: value.continues || undefined } : name === "getChangeRequestSummary" || name === "runAction" ? withNulls(value, pick(value, SUMMARY), "author reviewDecision checksState stack closedAt mergedAt") : name === "getChangeRequest" ? withNulls(value, value, "reviewDecision checksState closedAt mergedAt") : value)),
      );
    };
    if (op !== "steps") return yield* run(op, args);
    const out: Array<unknown> = [];
    for (const step of args.steps) {
      out.push(yield* run(step.op, step.args ?? {}).pipe(Effect.match({ onSuccess: (ok) => ({ ok }), onFailure: (err) => ({ err }) })));
    }
    return out;
  });
  return Effect.runPromise(program.pipe(Effect.provide(layer)) as Effect.Effect<unknown>);
});
