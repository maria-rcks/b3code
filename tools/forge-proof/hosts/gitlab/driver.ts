// The TypeScript side of the GitLab proof: the real driver over the server's own process runner.
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { refineUnknownRemoteProvider } from "@t3tools/source-control-core/server/discovery";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import { driver } from "./src/server/driver.ts";
import { NodeServices, TestHost, serve } from "./forge-proof-kit.ts";

const host = Layer.unwrap(
  Effect.gen(function* () {
    const vcs = yield* VcsProcess.VcsProcess;
    return TestHost.layerWithRealGit({ process: { run: vcs.run } });
  }),
).pipe(Layer.provide(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));

const pick = (value: any, keys: string) =>
  value == null ? value : Object.fromEntries(keys.split(" ").flatMap((k) => (value[k] === undefined ? [] : [[k, value[k]]])));
// The comparison treats null as absent, so nulls that clients tell from absent are listed.
const nulls = (value: any, keys: string) => (value == null ? value : { ...value, nulls: keys.split(" ").filter((k) => value[k] === null).sort() });

const SUMMARY = "number title url headBranch baseBranch state isDraft closedAt mergedAt updatedAt author additions deletions changedFiles reviewDecision checksState mergeability rebaseRequired headSha autoMergeEnabled autoMergeMethod";
const ROW = "number title url author headBranch baseBranch state isDraft mergeability rebaseRequired additions deletions createdAt closedAt mergedAt updatedAt reviewRequestLogins labels reviewDecision checksState";
const DETAIL = `${ROW} maintainerCanModify headSha body changedFiles reviewers checks mergeCapabilities viewerPermissions baseComparison behindBy autoMergeEnabled autoMergeMethod`;
const ROW_NULLS = "reviewDecision checksState closedAt mergedAt";
const summary = (v: any) => nulls(pick(v, SUMMARY), `author ${ROW_NULLS}`);

const OPTIONAL_PULLS = "withVerifiedCredential getRoutingIdentity mergeMessageRewrite repositoryKey servesHost listChangeRequestsAcross listChangeRequestStats getChangeRequestChecks forgetChangeRequestReads getChangeRequestPreview getChangeRequestSummary getChangeRequestWatchFingerprint changeRequestEvents getChangeRequestStack getReviewThreadComments getDiffFilePaths getDiffFileContents getFilesViewed getFileStats setFilesViewed getFileRevisions getCheckLogs rerunChecks updateChangeRequest updateComment listLabelCandidates listRepositoryLabels searchRepositoryAuthors searchRepositoryReferences setLabels";
const OPTIONAL_SOURCES = "headBranchProbe readChangeRequestTemplate repositoryNameFromRemoteUrl refineRepositoryIdentity resolveRemoteWebHost resolveLink createsChangeRequestsIn recordBranchBase privateChangeRequestRemote";
const OPTIONAL_ISSUES = "getIssueLink create comment update setState setReaction listTemplates listCandidates";
const has = (value: any, names: string) => names.split(" ").filter((n) => value[n] !== undefined).sort();

const PULLS = new Set("getViewer listChangeRequests listChangeRequestStats getChangeRequestChecks getChangeRequest getChangeRequestPreview getChangeRequestSummary getChangeRequestWatchFingerprint getChangeRequestActivity getViewerPermissions getDiff getDiffFileContents getFileStats getFileRevisions runAction getCheckLogs rerunChecks updateChangeRequest comment updateComment submitReview listReviewerCandidates setReviewerRequest listLabelCandidates listRepositoryLabels searchRepositoryAuthors searchRepositoryReferences setLabels replyToThread setReaction setThreadResolution forgetChangeRequestReads".split(" "));

const shape: Record<string, (v: any) => any> = {
  listChangeRequests: (v) => ({ ...v, items: v.items.map((i: any) => nulls(pick(i, ROW), ROW_NULLS)) }),
  getChangeRequest: (v) => nulls(pick(v, DETAIL), ROW_NULLS),
  getChangeRequestSummary: summary,
  getChangeRequestPreview: (v) => pick(v, "number title url author state isDraft createdAt updatedAt"),
  runAction: summary,
};

const perform = (instance: any, services: any, input: any, op: string, args: any): Effect.Effect<any, any> => {
  const at = { cwd: input.cwd, host: args.host ?? "gitlab.com", repository: "group/project", scope: "group/project", ...args };
  const { pullRequests, sourceControl, issues, discovery } = instance;
  if (op.startsWith("issue.")) {
    const row = (i: any) => ({ ...i, tracker: "gitlab", host: at.host, scope: at.scope });
    return issues[op.slice(6)](at).pipe(
      Effect.map((v: any) => (op === "issue.getIssue" ? row(v) : op === "issue.listIssues" ? { ...v, items: v.items.map(row) } : v)),
    );
  }
  if (PULLS.has(op)) return pullRequests[op](at).pipe(Effect.map(shape[op] ?? ((v: any) => v)));
  const env = process.env;
  const context = { remoteName: "origin", remoteUrl: args.remoteUrl, provider: { kind: "unknown", name: args.name, baseUrl: `https://${args.name}` } } as any;
  switch (op) {
    case "describe":
      return Effect.succeed({
        capabilities: pullRequests.capabilities, requirement: pullRequests.unavailableRequirement, pulls: has(pullRequests, OPTIONAL_PULLS),
        drafts: sourceControl.createsDraftChangeRequests, sources: has(sourceControl, OPTIONAL_SOURCES),
        issues: issues.capabilities, trackers: has(issues, OPTIONAL_ISSUES),
        discovery: pick(discovery, "kind label executable versionArgs authArgs installHint"),
      });
    case "mergeMessageRewrite": return Effect.succeed(pullRequests.mergeMessageRewrite(args.message));
    case "parseAuth": return Effect.succeed(discovery.parseAuth(args));
    case "authRetryArgs": return Effect.succeed(discovery.authRetryArgs(env));
    case "probeEnv": return Effect.succeed(discovery.probeEnv(args.args, env));
    case "remoteRefinementArgs": return Effect.succeed(discovery.remoteRefinementArgs(context));
    case "refineUnknownRemote": {
      const found = discovery.refineUnknownRemote({ cwd: input.cwd, context, auth: args });
      return Effect.succeed(found === null ? "nothing" : found === undefined ? "unanswered" : found);
    }
    case "refineRepositoryIdentity":
      return sourceControl.refineRepositoryIdentity({
        identity: args.identity,
        resolveContext: ({ cwd, context }: any) =>
          refineUnknownRemoteProvider({ specs: [discovery], process: services.process, cwd, context }).pipe(Effect.map(({ provider }) => (provider === null ? null : { ...context, provider }))),
      });
    case "headBranchProbe": return Effect.succeed(sourceControl.headBranchProbe({ state: "open", ...args }));
    case "resolveLink": return sourceControl.resolveLink({ cwd: input.cwd, url: new URL(args.url) }) ?? Effect.succeed("unsupported");
    default:
      return sourceControl[op.replace("source.", "")](at);
  }
};

serve((input) =>
  Effect.gen(function* () {
    const instance = yield* driver.make;
    const services = yield* SourceControlHost.SourceControlHost;
    if (input.op !== "sequence") return yield* perform(instance, services, input, input.op, input.args);
    const out: any[] = [];
    for (const step of input.args.steps) out.push(yield* perform(instance, services, input, step.op, step.args));
    return out;
  }).pipe(
    Effect.catch((error: any) => {
      const userFacing = error.cause?.userFacingDetail;
      return Effect.fail(userFacing === undefined ? error : { ...error, userFacing });
    }),
    Effect.scoped,
    Effect.provide(host),
    Effect.runPromise as any,
  ) as Promise<unknown>,
);
