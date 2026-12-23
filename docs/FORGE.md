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

## URL and remote rules

The definitions of all eight hosts (`recognizeRemote`, URL parsing, terminology,
`packages/source-control-*/src/shared/definition.ts`) live in `pkg/forge`, written by
`forge-github`. Host packages do not repeat them.

## Workspace

A package that depends on `tls` directly needs the `http` -> `tls` grants removed from
`workspace.blood` (done), and dependencies resolve to the `v0.0.19` release, which is older than
`~/blood-src`: it has no `tls.Client`.
