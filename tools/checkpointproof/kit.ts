// What the comparisons share: fixtures made with git, the TypeScript server's checkpoint store, and
// `checkpointproof`, each behind the same interface. `run.sh` runs all of them.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { execFileSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import * as CheckpointStore from "./src/checkpointing/CheckpointStore.ts";
import * as ServerConfig from "./src/config.ts";
import * as VcsDriverRegistry from "./src/vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "./src/vcs/VcsProcess.ts";

export const bin = process.argv[2]!;
// Both sides inherit these, so equal trees and parents give equal commit ids.
process.env.GIT_AUTHOR_DATE = "1700000000 +0000";
process.env.GIT_COMMITTER_DATE = "1700000000 +0000";
process.env.GIT_CONFIG_COUNT = "3";
process.env.GIT_CONFIG_KEY_0 = "protocol.file.allow";
process.env.GIT_CONFIG_VALUE_0 = "always";
process.env.GIT_CONFIG_KEY_1 = "user.name";
process.env.GIT_CONFIG_VALUE_1 = "fixture";
process.env.GIT_CONFIG_KEY_2 = "user.email";
process.env.GIT_CONFIG_VALUE_2 = "fixture@example.invalid";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
export const write = (root: string, file: string, data: string | Buffer) => {
  NodeFs.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
  NodeFs.writeFileSync(NodePath.join(root, file), data);
};
export const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
};
export const init = (dir: string) => {
  NodeFs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
};

export const layerProcess = VcsProcess.layer.pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
export const layer = CheckpointStore.layer.pipe(
  Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(layerProcess))),
  Layer.provide(layerProcess),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "compare-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** Every file, link and mode under a folder, plus what git reports about the index. */
export const folder = (root: string): string => {
  const lines: string[] = [];
  const walk = (dir: string) => {
    for (const name of NodeFs.readdirSync(dir).sort()) {
      if (name === ".git") continue;
      const full = NodePath.join(dir, name);
      const stat = NodeFs.lstatSync(full);
      const relative = NodePath.relative(root, full);
      if (stat.isSymbolicLink()) lines.push(`${relative} -> ${NodeFs.readlinkSync(full)}`);
      else if (stat.isDirectory()) walk(full);
      else
        lines.push(
          `${relative} ${(stat.mode & 0o777).toString(8)} ${NodeFs.readFileSync(full).toString("base64")}`,
        );
    }
  };
  walk(root);
  return `${lines.join("\n")}\n${git(root, "status", "--porcelain")}`;
};

export const refs = (root: string): string => {
  const repos = [root];
  const sub = NodePath.join(root, "vendor/lib");
  if (NodeFs.existsSync(sub)) repos.push(sub);
  return repos
    .map((repo) =>
      git(repo, "for-each-ref", "--format=%(refname) %(objectname) %(tree)", "refs/t3"),
    )
    .join("--\n");
};

export const blood = (...args: string[]) =>
  execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** `checkpointproof` prints its answers on standard error. */
export const bloodOutput = (...args: string[]) =>
  execFileSync("sh", ["-c", `"$0" "$@" 2>&1`, bin, ...args], { encoding: "utf8" }).replace(/\n$/, "");

