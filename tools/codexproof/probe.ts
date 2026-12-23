// What the TypeScript server's Codex driver answers for one configuration, to compare with
// `codex_host.live.main`. Run from a T3 Code checkout: node --experimental-import-meta-resolve probe.ts CHECKOUT check|skills|usage|launch CONFIG_JSON [CWD]
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";

const [checkout, what, configJson, cwdArg] = process.argv.slice(2);
const server = NodePath.join(checkout!, "apps/server");
const from = pathToFileURL(NodePath.join(server, "src/bin.ts")).href;
const load = (name: string) => import((import.meta.resolve as (n: string, f: string) => string)(name, from));
const local = (path: string) => import(pathToFileURL(NodePath.join(server, "src", path)).href);

const Effect = await load("effect/Effect");
const Path = await load("effect/Path");
const Schema = await load("effect/Schema");
const NodeServices = await load("@effect/platform-node/NodeServices");
const { CodexSettings } = await load("@t3tools/contracts");
const Host = await load("@t3tools/shared/HostProcess");
const { mergeProviderInstanceEnvironment } = await load("@t3tools/provider-core/server/instanceEnvironment");
const { withInstanceIdentity } = await load("@t3tools/provider-core/server/instanceIdentity");
const { expandHomePath } = await load("@t3tools/provider-core/server/pathExpansion");
const Provider = await local("provider/CodexProvider.ts");
const Launch = await local("provider/codexLaunchArgs.ts");
const Home = await local("provider/Drivers/CodexHomeLayout.ts");
const { applyCodexModelCatalog } = await local("provider/codexModelCatalog.ts");

const program = Effect.gen(function* () {
  const config = Schema.decodeUnknownSync(CodexSettings)(JSON.parse(configJson!));
  const env = yield* mergeProviderInstanceEnvironment([], yield* Host.Environment);
  const homeConfig =
    !config.homePath.trim() && env.CODEX_HOME?.trim() ? { ...config, homePath: env.CODEX_HOME } : config;
  const layout = yield* Home.resolveCodexHomeLayout(homeConfig);
  yield* Home.materializeCodexShadowHome(layout);
  const settings = {
    ...config,
    binaryPath: expandHomePath(config.binaryPath, yield* Host.HomeDirectory),
    homePath: layout.effectiveHomePath ?? "",
    launchArgs: Home.codexHomeLaunchArgs(yield* Path.Path, layout, config.launchArgs),
  };
  const launch = {
    binaryPath: settings.binaryPath,
    homePath: settings.homePath,
    launchArgs: Launch.resolveCodexLaunchArgs(settings.launchArgs, env),
    cwd: cwdArg ?? process.cwd(),
    environment: env,
  };
  if (what === "check") {
    const draft = yield* Provider.checkCodexProviderStatus(settings, undefined, env);
    return withInstanceIdentity({
      instanceId: "codex",
      driverKind: "codex",
      displayName: undefined,
      accentColor: undefined,
      continuationGroupKey: layout.continuationKey,
    })(applyCodexModelCatalog(draft, undefined));
  }
  if (what === "skills") return yield* Provider.probeCodexSkillsForCwd(launch).pipe(Effect.scoped);
  if (what === "usage") {
    const helper = yield* Provider.makeCodexAppServerHelper();
    const r = yield* Provider.probeCodexUsageLimits({ helper, codexSettings: settings, environment: env });
    return r && "usageLimits" in r ? r.usageLimits : r;
  }
  return yield* Provider.resolveCodexAppServerArgs(launch);
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

console.log(JSON.stringify((await Effect.runPromise(program as never)) ?? null));
process.exit(0);
