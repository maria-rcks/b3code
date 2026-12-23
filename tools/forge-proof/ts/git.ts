// `SourceControlHost` with the server's own git driver, for checkouts: `serverGit(settings)` in place of
// `TestHost.layerWithRealGit`. Kept apart from kit.ts because it loads most of apps/server.
import * as NodeCrypto from "../../apps/server/node_modules/@effect/platform-node/dist/NodeCrypto.js";
import * as NodeServices from "../../apps/server/node_modules/@effect/platform-node/dist/NodeServices.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as GitVcsDriver from "../../apps/server/src/vcs/GitVcsDriver.ts";
import * as VcsDriver from "../../apps/server/src/vcs/VcsDriver.ts";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import * as TestHost from "../source-control-testing/src/TestSourceControlHost.ts";

const drivers = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "forge-proof-git-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

export const serverGit = (settings?: any) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      const vcs = yield* VcsDriver.VcsDriver;
      return TestHost.layerWithRealGit({
        ...(settings === undefined ? {} : { settings }),
        git: {
          execute: git.execute,
          resolveCommit: git.resolveCommit,
          remotes: (cwd) => Effect.succeed(vcs.listRemotes(cwd)),
          readConfigValue: git.readConfigValue,
          resolvePrimaryRemoteName: git.resolvePrimaryRemoteName,
          ensureRemote: git.ensureRemote,
          listLocalBranchNames: git.listLocalBranchNames,
          fetchRemoteBranch: git.fetchRemoteBranch,
          fetchRemoteTrackingBranch: git.fetchRemoteTrackingBranch,
          setBranchUpstream: git.setBranchUpstream,
          createBranch: git.createBranch,
          writeConfigValue: git.writeConfigValue,
          switchRef: git.switchRef,
        },
      });
    }),
  ).pipe(Layer.provide(drivers));
