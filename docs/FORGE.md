# forge

`pkg/forge` is what every git host and issue tracker shares. A host package implements the
services below for its own kind; `pull_requests`, `issues`, `git_actions` and the projects code call
them without knowing which host answers.

## The chains

| Service | TypeScript | Dispatch on | Implemented by |
|---|---|---|---|
| `forge.PullRequests` | `PullRequestProviderApi` | `repo.kind` | every host whose pull requests are readable |
| `forge.Sources` | `SourceControlProvider` | `repo.kind` | every host |
| `forge.Drivers` | discovery spec, `fetchMedia`, sign-in, star | `kind` | every host |
| `forge.Trackers` | `IssueTrackerApi` | `at.kind` | hosts with issues, Linear, Jira |

Each is a service chain, like `rpc.Methods`. Override only the methods your host has; a trailing
`..` forwards the rest to the layer below, and `.None` at the bottom answers "unsupported":

```blood
pub layer GitLab.PullRequests: forge.PullRequests needs { forge.PullRequests, forge.Net, forge.Settings } {
    fn hosts(mut out: Vec<forge.PullRequestHost>) {
        out.push(gitlab_host())
        forge.PullRequests.hosts(mut out)
    }
    fn viewer(repo: forge.Repo) -> str fails { forge.HostError } {
        if repo.kind == "gitlab" { read_viewer(repo)? } else { forge.PullRequests.viewer(repo)? }
    }
    ..
}
```

Rules:

- **Every method starts with the kind check** and forwards other kinds. `..` covers the methods you
  leave out, not the other hosts of a method you write.
- **Optional methods** (`?` in TypeScript): list the TypeScript name in `PullRequestHost.optional`,
  `SourceHost.optional` or `Tracker.optional` for each one you implement. Consumers ask
  `host.has("listChangeRequestsAcross")` before calling.
- **Export** `pub bundle Live = { X.PullRequests, X.Sources, X.Drivers, X.Trackers }`. The server
  provides the `.None` layers and then each host's bundle.
- **Capabilities** are `contracts.PullRequestCapabilities` / `IssueCapabilities`, copied exactly from
  the TypeScript provider.
- **Errors.** `forge.HostError` for pull requests and trackers (`reason` is the TypeScript literal),
  `contracts.SourceControlProviderError` for sources (`forge.source_error` builds one),
  `forge.SignInFailed` for sign-in. `detail` is the TypeScript text.
- **Changed from TypeScript:** `withVerifiedCredential` is `verified_credential`, which returns the
  identity; put its `credential_fingerprint` in `repo.ctx.credential_scope` for the calls made under
  it. `Interactive` is `repo.ctx.interactive`. `changeRequestEvents` is `follow_events`, which blocks and
  pushes to a feed. `optional` also names `repositoryKey` and `servesHost` when the host has them.
- **Null or absent.** A row, summary or detail lists in `nulls` the `.None` fields the host reported as
  null (`reviewDecision`, `checksState`, `author`, `stack`, `closedAt`, `mergedAt`), because clients and
  row filters treat "there is none" and "this host does not say" differently.

## What the server gives a host

| Service | For |
|---|---|
| `forge.Net` | HTTP(S) requests. Honors `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`. Use it, not `pkg/http`'s client, or the parity fake cannot reach you |
| `forge.Settings` | `server()`, `host(kind)` (`sourceControlHosts[kind]`), `write_host`, `secret` |
| `forge.RateLimit` | `SourceControlRateLimit`: `check`, `record_rate_limit`, `record_success` |
| `core.run` | CLIs (`glab`, `az`, ...), with `Cmd.cancel = repo.ctx.cancel` |

Git goes through `forge.Git` (`SourceControlHost.git`), which works in `repo.cwd` and stops with
`repo.ctx.cancel`; provide `forge.Git.Live`. Its failures are `forge.GitFailed`, whose `detail` never
quotes git.

JSON answers: `forge.parse_json` and the `jget`/`jtext`/`jint_at`/`jflag`/`jitems` readers;
`jobj()`, `js`, `jn`, `jarr` to build bodies. URLs: `forge.parse_url`, `forge.encode_component`.

`Net.Live`, `Settings.Live` and `RateLimit.Live` are in `forge`. In a test, replace `forge.Net` with a
layer that answers from a table.

## Services over the hosts

`forge.Services`, provided after the hosts' bundles. `source_control` serves them as RPC.

| Call | TypeScript |
|---|---|
| `forge.Registry.resolve_context(cwd)` | `resolveHandle({ cwd })`: the checkout's host, cached for 5 s. Use its `provider.kind` as `repo.kind` |
| `forge.Registry.resolve_remote(cwd, context)` | `resolveHandle({ cwd, context })`: a remote no definition knows is asked about with the hosts' tools, once per server and hour |
| `forge.Registry.remote_web_host`, `resolve_link`, `discover` | the same names |
| `forge.Identity.resolve(cwd, refresh)` | `RepositoryIdentityResolver`; pass `true` after a clone, a publish or a change of remotes |
| `forge.lookup_repository`, `clone_repository`, `publish_repository` | `SourceControlRepositoryService` |
| `forge.feature_on("tanstack_source")` | `FeatureFlags` |

For a host package:

- `Registry` and `Identity` answer `refineRepositoryIdentity` and `resolveRemoteWebHost` for every host from
  `refine_unknown_remote`, so a new host does not need those two `Sources` methods for them. `projects.Identities` still
  asks `Sources.refine_repository_identity`.
- A failure whose `detail` may be shown to the user (`userFacingDetail`) goes through `forge.with_user_detail(error, detail)`.
  Any other detail becomes "The source control operation could not be completed." in lookup and publish.
- A CLI driver that cannot say anything about unknown remotes sets `Driver.refines_remotes: false` (Azure DevOps).
- A host behind a feature flag forwards every call while its flag is off, so the empty layers answer.
- `forge.Settings.host(kind)` holds a secret provider reference as JSON text. Always read a token through
  `forge.Settings.secret`.
- `core.Config.env("PATH")` can be newer than the process's `PATH`. Start tools through `forge.run_cli` with a path from
  `forge.executable_on_path`.

## URL and remote rules

The definitions of all eight hosts live in `pkg/forge`; a host is its kind (`"github"`), and an unknown
kind behaves as the TypeScript generic definition. Pure functions, no services. Do not repeat them.

| File | TypeScript | Functions |
|---|---|---|
| remote.blood | `packages/shared` `git.ts`, `sourceControl.ts`, `cloneUrl.ts` | `normalize_git_remote_url`, `parse_git_remote_repository`, `parse_git_remote_host`, `canonical_repository_path`, `repository_path_from_remote_url`, `is_ssh_remote`, `userless_scp_remote_host`, `clone_url_protocol`, `clone_url_for_protocol`, `without_remote_url_credentials` |
| definition.blood | `sourceControlDefinitions` | `definition(kind)` (label, terminology, public host, actions), `recognize_remote`, `repository_key_from_remote`, `canonical_repository_key`, `repository_key_owner`, `public_host_kind`, `parse_change_request_url`, `parse_issue_url`, `parse_commit_url`, `change_request_url`, `commit_url`, `change_request_host`, `change_request_head_ref`, `repository_selector`, `issue_scope`, `issue_bindings`, `is_change_request_in_repository`, `can_read_change_request_on_host`, `repository_url_from_page` |
| hosts.blood | each `definition.ts` | `is_change_request_reference`, `checkout_command`, `checkout_command_argument`, `canonicalize_gitcafe_url` |
| commands.blood | `changeRequestsClosedBy` | `is_change_request_close_command`, `is_change_request_create_command`, `change_requests_closed_by` |
| media.blood | `mediaUrl`, `rawFileUrl` | `media_url`, `raw_file_url`, `github_lfs_media_url` |
| thread_links.blood | `threadPullRequests` | `normalize_thread_key`, `thread_link_key`, `legacy_thread_key`, `thread_chains`, `thread_pull_requests_of`, `apply_thread_link_update` |

Projects and git code persist `repository_key_from_remote`, never `normalize_git_remote_url`.

## Workspace

A package that depends on `tls` directly needs the `http` -> `tls` grants removed from
`workspace.blood` (done), and dependencies resolve to the `v0.0.19` release, which is older than
`~/blood-src`: it has no `tls.Client`.

## GitHub transport

`GitHubApi.rest` and `GitHubApi.graphql` (`pkg/forge_github/api.blood`) carry the credential, the quota reserve,
the pause and the eight slots. Below them sit `GitHubCli` (every `gh` run, four at once) and `AppSession` (the
GitHub App's token, `.None` without the app); `AppAccess` says which repositories the app reaches.

- `ctx.credential_scope` is a fingerprint that must have been handed to `GitHubApi.pin` (or a call's own `pin`).
  An unknown one fails as an authentication error rather than falling back to another account.
- Documents come from `op_<name>()` in the generated `queries.blood`: `tools/gql-gen/run.sh ~/t3code` rewrites it.
  Check `data` with `has_shape(data, op.shape)`; a mismatch is `unreadable(host, operation)`.
- Several lookups in one document: `sliced_document`, `sliced_variables`, a `partial` call, `split_slices`.
