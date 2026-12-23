// Runs one operation of a git host's driver by name, as hosts/kit/hosts.blood does on the Blood side:
// `getChangeRequest` is the pull request provider's, other services are prefixed (`sources.`,
// `drivers.`, `issues.`), and `seq` runs `args.steps` against one instance.
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { SourceControlDriver, SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as NodeServices from "../../apps/server/node_modules/@effect/platform-node/dist/NodeServices.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { serverGit } from "./forge-proof-git.ts";
import { type Case, plain, serve } from "./forge-proof-serve.ts";

const PULL_METHODS = [
  "mergeMessageRewrite", "repositoryKey", "servesHost", "listChangeRequestsAcross", "listChangeRequestStats", "getChangeRequestChecks",
  "forgetChangeRequestReads", "getChangeRequestPreview", "getChangeRequestSummary", "getChangeRequestWatchFingerprint",
  "getChangeRequestStack", "getReviewThreadComments", "getDiffFilePaths", "getDiffFileContents", "getFilesViewed", "getFileStats",
  "setFilesViewed", "getFileRevisions", "getCheckLogs", "rerunChecks", "updateChangeRequest", "updateComment", "listLabelCandidates",
  "listRepositoryLabels", "searchRepositoryAuthors", "searchRepositoryReferences", "setLabels",
];
const SOURCE_METHODS = [
  "headBranchProbe", "readChangeRequestTemplate", "repositoryNameFromRemoteUrl", "refineRepositoryIdentity", "resolveRemoteWebHost",
  "resolveLink", "createsChangeRequestsIn", "recordBranchBase", "privateChangeRequestRemote",
];
const TRACKER_METHODS = ["getIssueLink", "create", "comment", "update", "setState", "setReaction", "listTemplates", "listCandidates"];
const present = (api: any, names: ReadonlyArray<string>) => names.filter((name) => api[name] !== undefined).sort();

const describe = (instance: SourceControlDriverInstance, service: string) => {
  const { pullRequests, sourceControl, discovery, issues } = instance as any;
  if (service === "sources")
    return { kind: sourceControl.kind, createsDraftChangeRequests: sourceControl.createsDraftChangeRequests === true, optional: present(sourceControl, SOURCE_METHODS) };
  if (service === "drivers") return { kind: discovery.kind, label: discovery.label, installHint: discovery.installHint, type: discovery.type };
  if (service === "issues") return { kind: issues.kind, capabilities: issues.capabilities, optional: TRACKER_METHODS.filter((name) => name in issues) };
  return {
    kind: pullRequests.kind, capabilities: pullRequests.capabilities, ...pullRequests.unavailableRequirement,
    readsPublicHostWithoutCheckout: pullRequests.readsPublicHostWithoutCheckout === true, batchesReads: pullRequests.batchesReads === true,
    optional: present(pullRequests, PULL_METHODS),
  };
};

// Members a list row carries beyond `ProviderChangeRequest`; no reader is typed to see them.
const listRow = ({ headSha: _sha, autoMergeEnabled: _on, autoMergeMethod: _method, ...row }: any) => row;
// The same for a summary, beyond `ProviderChangeRequestSummary`.
const summaryRow = ({ createdAt: _created, labels: _labels, reviewRequestLogins: _logins, visibility: _visibility, ...row }: any) => row;

const hostOp = (instance: SourceControlDriverInstance, input: Case): Effect.Effect<unknown, unknown, any> =>
  Effect.gen(function* () {
    const { op, args, cwd } = input;
    if (op === "seq") {
      const out: unknown[] = [];
      for (const step of args.steps)
        out.push(
          yield* hostOp(instance, { ...input, op: step.op, args: step.args ?? {} }).pipe(
            Effect.match({ onSuccess: (ok) => ({ ok: plain(ok) }), onFailure: (error) => ({ err: plain(error) }) }),
          ),
        );
      return out;
    }
    const [service, name] = op.includes(".") ? op.split(".") : ["pulls", op];
    if (name === "describe") return describe(instance, service!);
    const target = { cwd, ...args };
    if (service === "drivers") {
      if (name === "probe") return yield* (instance.discovery as any).probe(cwd);
      const response: any = yield* instance.fetchMedia!({ url: args.url, headers: args.headers ?? {} }).pipe(Effect.mapError(() => "unreachable"));
      return response === null ? null : { status: response.status, contentType: response.headers["content-type"] ?? "", body: yield* response.text };
    }
    const api: any = service === "sources" ? instance.sourceControl : service === "issues" ? instance.issues : instance.pullRequests;
    if (name === "repositoryNameFromRemoteUrl") return args.urls.map((url: string) => api.repositoryNameFromRemoteUrl(url));
    if (name === "servesHost") return api.servesHost(args.host);
    const value: any = yield* api[name!](target).pipe(
      // Callers show this text of a cause and nothing else of it.
      Effect.mapError((error: any) => {
        const shown = service === "sources" ? error.cause?.userFacingDetail : undefined;
        return shown === undefined ? error : { ...error, _tag: error._tag, userFacingDetail: shown };
      }),
    );
    if (service !== "pulls") return value;
    if (name === "getChangeRequestSummary") return summaryRow(value);
    return name === "listChangeRequests" ? { ...value, items: value.items.map(listRow), continues: value.continues || undefined } : value;
  });

/** Serves cases from a fresh instance of `driver` each. `settle` is how long, in ms, a case waits for work it left behind. */
export const serveHost = (driver: SourceControlDriver, settle: (input: Case) => number = () => 0) =>
  serve((input) => {
    const settings = { ...DEFAULT_SERVER_SETTINGS, ...input.settings };
    const services = Layer.mergeAll(serverGit(settings), FetchHttpClient.layer, SourceControlRateLimit.layer, NodeServices.layer) as Layer.Layer<any>;
    return Effect.runPromise(
      driver.make.pipe(
        Effect.flatMap((instance) => hostOp(instance, input).pipe(Effect.ensuring(Effect.sleep(settle(input))))),
        Effect.scoped,
        Effect.provideService(HostProcess.WorkingDirectory, input.cwd),
        Effect.provide(services),
      ) as Effect.Effect<unknown, unknown>,
    );
  });
