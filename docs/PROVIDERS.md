# Providers

A driver package plugs into two chains:

| Chain | Where | For |
|---|---|---|
| `orch_model.Adapters` | [ORCHESTRATION.md](ORCHESTRATION.md) | running sessions |
| `providers.Drivers` | [`pkg/providers/driver.blood`](../pkg/providers/driver.blood) | status, continuation identity, `provider.*` methods |

`providers` owns the instances themselves: it derives them from the settings, implements
`orch_model.Instances`, caches snapshots in `<base>/caches/<instanceId>.json`, publishes
`providerStatuses` and fills `ServerConfig.providers`.

## A driver

```blood
pub layer Claude.Drivers: providers.Drivers needs { providers.Drivers, core.Bus, std.sys.Process, std.sys.Clock } {
    fn probe(ask: providers.Ask) -> Option<contracts.ServerProvider> {
        if ask.instance.driver != "claudeAgent" { return providers.Drivers.probe(ask) }
        .Some(check(ask))
    }
    fn continuation_key(instance: orch_model.Instance) -> Option<str> {
        if instance.driver != "claudeAgent" { return providers.Drivers.continuation_key(instance) }
        .Some("claude:home:...")
    }
    fn handle(ask: providers.Ask, c: rpc.Call) -> rpc.Exit { providers.Drivers.handle(ask, c) }
}
```

Add the layer to your bundle and list your package **before `providers.Live`** in
`pkg/server/registry.blood`. A layer listed after it is never asked.

- `probe` runs on its own task and may block for seconds. Start from
  `providers.snapshot(ask, providers.Status { .. })` and set `models`, `slash_commands`, `skills`,
  `usage_limits` and `setup` on the result. Append `providers.custom_models(ask.instance)`.
- A disabled instance is probed too: answer without spawning anything.
- `ask.instance.config_json` and `ask.instance.environment` have secrets filled in. Never log them.
- `continuation_key` runs inside command decisions, so it does no I/O. Without an answer the key is
  `<driver>:instance:<instanceId>`.
- `handle` receives `provider.auth.*`, `provider.install.*`, `provider.chatgpt.*` and
  `provider.consumeResetCredit` for your instances. Return `.Unknown` (by passing on) for what you do
  not implement; the client then gets `ProviderSetupError`.
- A directory scan arrives at `handle` as `server.refreshProviders` with `ask.current` set. Answer
  `providers.scanned(skills, slash_commands, pending)` for `providers.scan_directory(c)`, or pass on.
- An instance nobody probes is listed as unavailable: "Driver 'x' is not registered in this build."

## Settings

`settings.Settings.current()` is the effective settings as JSON with secrets filled in;
`settings.Settings.version()` moves on every change, including edits to the file. Merge and read
with the helpers in [`pkg/settings/json.blood`](../pkg/settings/json.blood).

## Sign-in

`providers.AuthFlows` is `providerAuthFlow.ts`: `describe` the instance's methods, `start` a flow, run the sign-in on
your own loop, show it with `interaction`, read the reply with `answer`, end with `finish`. Pass `provider.auth.respond`,
`complete`, `cancel` and `subscribe` to `providers.auth_call`. `providers.credential_name(driver, binding)` is the
`core.Secrets` name the TypeScript server uses.

## Catalog

`ask.catalog` is `providers.<driver>` of the current model manifest.
