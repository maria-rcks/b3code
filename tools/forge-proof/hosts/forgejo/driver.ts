// The TypeScript side of the Forgejo proof: the package's own driver over the server's process runner.
import { FetchHttpClient } from "effect/http";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import { type Case, NodeServices, plain, serve, TestHost } from "./forge-proof-kit.ts";
import { driver } from "./src/server/driver.ts";

const host = Layer.unwrap(
  Effect.gen(function* () {
    const vcs = yield* VcsProcess.VcsProcess;
    return TestHost.layerWithRealGit({ process: { run: vcs.run } });
  }),
).pipe(Layer.provide(VcsProcess.layer), Layer.provide(NodeServices.layer));
const services = () => Layer.mergeAll(host, FetchHttpClient.layer, SourceControlRateLimit.layer, NodeServices.layer) as Layer.Layer<any>;

const pick = (value: any, names: ReadonlyArray<string>) =>
  value === undefined || value === null ? null : Object.fromEntries(names.filter((n) => value[n] !== undefined).map((n) => [n, value[n]]));
// Members of `ProviderChangeRequestSummary`, `PullRequestPreview` and `PullRequestThreadComment`: this host
// also hands over members its callers are not typed to see and the wire schemas drop.
const SUMMARY = ["number", "title", "url", "headBranch", "baseBranch", "state", "isDraft", "closedAt", "mergedAt", "updatedAt", "author", "additions", "deletions", "mergeability", "headSha"];
const PREVIEW = ["number", "title", "url", "author", "state", "isDraft", "createdAt", "updatedAt"];
const THREAD_COMMENT = ["id", "author", "body", "createdAt", "editedAt", "url", "reactions"];

const present = (api: any, names: ReadonlyArray<string>) => names.filter((name) => api[name] !== undefined).sort();
const describe = ({ pullRequests, sourceControl, discovery, issues }: any, service: string) => {
  if (service === "sources")
    return {
      kind: sourceControl.kind, createsDraftChangeRequests: sourceControl.createsDraftChangeRequests === true,
      optional: present(sourceControl, ["headBranchProbe", "readChangeRequestTemplate", "repositoryNameFromRemoteUrl", "refineRepositoryIdentity", "resolveRemoteWebHost", "resolveLink", "createsChangeRequestsIn", "recordBranchBase", "privateChangeRequestRemote"]),
    };
  if (service === "drivers") return { kind: discovery.kind, label: discovery.label, installHint: discovery.installHint, type: discovery.type };
  if (service === "issues")
    return { kind: issues.kind, capabilities: issues.capabilities, optional: ["getIssueLink", "create", "comment", "update", "setState", "setReaction", "listTemplates", "listCandidates"].filter((n) => n in issues) };
  const required = ["kind", "capabilities", "unavailableRequirement", "readsPublicHostWithoutCheckout", "getViewer", "listChangeRequests", "getChangeRequest", "getChangeRequestActivity", "getViewerPermissions", "getDiff", "runAction", "comment", "submitReview", "listReviewerCandidates", "setReviewerRequest", "replyToThread", "setReaction", "setThreadResolution"];
  return {
    kind: pullRequests.kind, capabilities: pullRequests.capabilities, ...pullRequests.unavailableRequirement,
    readsPublicHostWithoutCheckout: pullRequests.readsPublicHostWithoutCheckout === true, batchesReads: pullRequests.batchesReads === true,
    optional: Object.keys(pullRequests).filter((name) => !required.includes(name)).sort(),
  };
};

const operation = (instance: any, input: Case): Effect.Effect<unknown, unknown, any> =>
  Effect.gen(function* () {
    const { op, args, cwd } = input;
    if (op === "seq") {
      const out: unknown[] = [];
      for (const step of args.steps)
        out.push(
          yield* operation(instance, { ...input, op: step.op, args: step.args ?? {} }).pipe(
            Effect.match({ onSuccess: (ok) => ({ ok: plain(ok) }), onFailure: (error) => ({ err: plain(error) }) }),
          ),
        );
      return out;
    }
    const [service, name] = (op.includes(".") ? op.split(".") : ["pulls", op]) as [string, string];
    if (name === "describe") return describe(instance, service);
    // What the server's registry does with a remote no definition recognizes.
    const resolveContext = ({ cwd, context }: any) =>
      instance.discovery.refineUnknownRemote({ cwd, context }).pipe(
        Effect.map((provider) => (provider ? { ...context, provider } : context)),
        Effect.orElseSucceed(() => context),
      );
    if (service === "drivers")
      return name === "probe"
        ? yield* instance.discovery.probe(cwd)
        : yield* instance.discovery.refineUnknownRemote({ cwd, context: args.context }).pipe(Effect.orElseSucceed(() => "unanswered"));
    const api = service === "sources" ? instance.sourceControl : service === "issues" ? instance.issues : instance.pullRequests;
    if (name === "repositoryNameFromRemoteUrl") return args.urls.map((url: string) => api.repositoryNameFromRemoteUrl(url));
    const value: any = yield* api[name]({ cwd, ...args, resolveContext }).pipe(
      Effect.mapError((error: any) => (error.cause?.userFacingDetail ? { ...plain(error), userFacingDetail: error.cause.userFacingDetail } : error)),
    );
    if (name === "runAction" || (service === "pulls" && name === "getChangeRequestSummary")) return pick(value, SUMMARY);
    // `continues: false` and an absent one are the same answer; the kit writes the second.
    if (service === "pulls" && name === "listChangeRequests" && value.continues === false) return { ...value, continues: undefined };
    if (name === "getChangeRequestPreview") return { projectId: "", repository: "", ...pick(value, PREVIEW) };
    if (name === "getChangeRequestActivity")
      return { ...value, reviewThreads: value.reviewThreads.map((t: any) => ({ ...t, comments: t.comments.map((c: any) => pick(c, THREAD_COMMENT)) })) };
    return value;
  });

await serve((input) =>
  Effect.runPromise(
    driver.make.pipe(
      Effect.flatMap((instance) => operation(instance, input)),
      Effect.scoped,
      Effect.provide(services()),
    ) as Effect.Effect<unknown, unknown>,
  ),
);
