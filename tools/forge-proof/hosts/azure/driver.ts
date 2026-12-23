// The TypeScript side of the Azure DevOps cases: the real layers over a host that spawns the fake `az`.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AzureDevOpsCli from "./src/server/AzureDevOpsCli.ts";
import * as AzureDevOpsIssueTracker from "./src/server/AzureDevOpsIssueTracker.ts";
import * as AzureDevOpsPullRequestCli from "./src/server/AzureDevOpsPullRequestCli.ts";
import * as AzureDevOpsPullRequestProvider from "./src/server/AzureDevOpsPullRequestProvider.ts";
import * as AzureDevOpsSourceControlProvider from "./src/server/AzureDevOpsSourceControlProvider.ts";
import { type Case, NodeServices, plain, serve } from "./forge-proof-kit.ts";
import { serverGit } from "./forge-proof-git.ts";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import * as SourceControlHost from "../source-control-core/src/server/SourceControlHost.ts";

// The server's own process service too, which sorts failures and cuts output. It leaves a stdin nobody
// writes to open, which the fake CLI would wait on for two seconds, so an empty one is written.
const host = Layer.effect(
  SourceControlHost.SourceControlHost,
  Effect.gen(function* () {
    const base = yield* SourceControlHost.SourceControlHost;
    const { run } = yield* VcsProcess.VcsProcess;
    return SourceControlHost.SourceControlHost.of({ ...base, process: { run: (input) => run({ stdin: "", ...input }) } });
  }),
).pipe(Layer.provide(serverGit()), Layer.provide(VcsProcess.layer));

const layer = AzureDevOpsPullRequestCli.layer.pipe(
  Layer.provideMerge(AzureDevOpsCli.layer),
  Layer.provideMerge(host),
  Layer.provideMerge(NodeServices.layer),
);

const has = (api: any, names: ReadonlyArray<string>) => names.filter((name) => api[name] !== undefined).toSorted();

const PULL_REQUEST_OPTIONAL = [
  "withVerifiedCredential", "getRoutingIdentity", "mergeMessageRewrite", "repositoryKey", "servesHost",
  "listChangeRequestsAcross", "listChangeRequestStats", "getChangeRequestChecks", "forgetChangeRequestReads",
  "getChangeRequestPreview", "getChangeRequestSummary", "getChangeRequestWatchFingerprint", "changeRequestEvents",
  "getChangeRequestStack", "getReviewThreadComments", "getDiffFilePaths", "getDiffFileContents", "getFilesViewed",
  "getFileStats", "setFilesViewed", "getFileRevisions", "getCheckLogs", "rerunChecks", "updateChangeRequest",
  "updateComment", "listLabelCandidates", "listRepositoryLabels", "searchRepositoryAuthors",
  "searchRepositoryReferences", "setLabels",
];
const SOURCE_OPTIONAL = [
  "headBranchProbe", "resolveLink", "readChangeRequestTemplate", "repositoryNameFromRemoteUrl",
  "refineRepositoryIdentity", "resolveRemoteWebHost", "createsChangeRequestsIn", "recordBranchBase",
  "privateChangeRequestRemote",
];
const TRACKER_OPTIONAL = [
  "getIssueLink", "create", "comment", "update", "setState", "setReaction", "listTemplates", "listCandidates",
];

// The tracker's rows carry its own working fields beside the ones `IssueTrackerApi` declares.
const issue = ({ bodyField: _f, project: _p, workItemType: _t, relations: _r, ...rest }: any) => rest;
const row = (item: any) => {
  const { body: _body, ...rest } = issue(item);
  return rest;
};

const call = (host: any, input: Case, op: string, args: any): Effect.Effect<any, any> => {
  const { pulls, sources, issues } = host;
  const repo = {
    cwd: input.cwd, repository: "web", host: "dev.azure.com", state: "open", involvement: "all", viewer: "bilal@acme.dev", ...args,
  };
  const at = {
    cwd: input.cwd, host: "dev.azure.com", scope: "acme/Web App",
    ...(op === "listIssues" ? { state: "open", involvement: "all", sort: "updated", limit: 20 } : {}), ...args,
  };
  switch (op) {
    case "describe": {
      const { parseAuth: _parseAuth, type: _type, kind, label, installHint, ...cli } =
        AzureDevOpsSourceControlProvider.discovery;
      return Effect.succeed({
        pulls: {
          kind: pulls.kind, capabilities: pulls.capabilities, ...pulls.unavailableRequirement,
          optional: has(pulls, PULL_REQUEST_OPTIONAL),
        },
        sources: {
          kind: sources.kind, createsDraftChangeRequests: sources.createsDraftChangeRequests,
          optional: has(sources, SOURCE_OPTIONAL),
        },
        issues: { kind: issues.kind, capabilities: issues.capabilities, optional: has(issues, TRACKER_OPTIONAL) },
        driver: { kind, label, installHint, ...cli },
      });
    }
    case "parseAuth":
      return Effect.succeed(AzureDevOpsSourceControlProvider.discovery.parseAuth(args));
    case "headBranchProbe":
      return Effect.succeed(sources.headBranchProbe(args));
    case "readChangeRequestTemplate":
      return sources.readChangeRequestTemplate(repo).pipe(Effect.map(Option.getOrNull));
    case "sources.listChangeRequests":
      return sources.listChangeRequests(repo);
    case "sources.getChangeRequest":
      return sources.getChangeRequest(repo);
    case "createChangeRequest":
    case "getRepositoryCloneUrls":
    case "createRepository":
    case "checkoutChangeRequest":
    case "getDefaultBranch":
      return sources[op](repo);
    case "listIssues":
      return issues.listIssues(at).pipe(Effect.map((page: any) => ({ ...page, items: page.items.map(row) })));
    case "getIssue":
      return issues.getIssue(at).pipe(Effect.map(issue));
    case "issues.getViewer":
      return issues.getViewer(at);
    case "issues.comment":
      return issues.comment(at);
    case "getComments":
    case "create":
    case "update":
    case "setState":
    case "listCandidates":
      return issues[op](at);
    // The value also carries whether it is binary, which `ProviderDiffFileContents` does not declare.
    case "getDiffFileContents":
      return pulls.getDiffFileContents(repo).pipe(Effect.map(({ binary: _binary, ...texts }: any) => texts));
    case "issues.setReaction":
      return issues.setReaction(at);
    default:
      return pulls[op](repo);
  }
};

await serve((input) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = {
        pulls: yield* AzureDevOpsPullRequestProvider.make,
        sources: yield* AzureDevOpsSourceControlProvider.make,
        issues: yield* AzureDevOpsIssueTracker.make,
      };
      if (input.op !== "seq") return yield* call(host, input, input.op, input.args);
      // Several calls on one instance, for what it remembers between them.
      const out: unknown[] = [];
      for (const step of input.args.steps) {
        out.push(
          yield* call(host, input, step.op, step.args ?? {}).pipe(
            Effect.match({
              onSuccess: (value) => ({ ok: plain(value) ?? null }),
              onFailure: (error) => ({ err: plain(error) }),
            }),
          ),
        );
      }
      return out;
    }).pipe(Effect.scoped, Effect.provide(layer)) as Effect.Effect<unknown, unknown>,
  ),
);
