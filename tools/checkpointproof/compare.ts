// Captures, diffs and restores the same real repositories with the TypeScript server's GitVcsDriver
// and with `checkpointproof`, and compares refs, commit ids, tree ids and the folders left behind.
// In the VM: cp compare.ts ~/t3code/apps/server/src/zz_compare.ts
//            cd ~/t3code/apps/server && node src/zz_compare.ts <checkpointproof binary>
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CheckpointRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { execFileSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import * as CheckpointStore from "./checkpointing/CheckpointStore.ts";
import { parseTurnDiffFilesFromNumstat, isGitImport } from "./checkpointing/Diffs.ts";
import * as ServerConfig from "./config.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

const bin = process.argv[2]!;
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

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (root: string, file: string, data: string | Buffer) => {
  NodeFs.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
  NodeFs.writeFileSync(NodePath.join(root, file), data);
};
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
};
const init = (dir: string) => {
  NodeFs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
};

type Fixture = {
  name: string;
  setup: (root: string, scratch: string) => void;
  /** The turn's edits, made between the first and second capture. */
  turn: (root: string) => void;
  /** The folder captured, below the repository. */
  cwd?: string;
};

const base = (root: string) => {
  init(root);
  write(root, "a.txt", "one\ntwo\nthree\n");
  write(root, "src/b.ts", "export const b = 1;\n");
  write(root, ".gitignore", "ignored/\n*.log\n");
  commit(root, "base");
};

const fixtures: Fixture[] = [
  {
    name: "clean",
    setup: base,
    turn: () => {},
  },
  {
    name: "untracked, modified, deleted and ignored",
    setup: (root) => {
      base(root);
      write(root, "new.txt", "new\n");
      write(root, "ignored/secret", "no\n");
      write(root, "run.log", "no\n");
      write(root, "a.txt", "one\nchanged\n");
      write(root, "weird name [1] é.txt", "x\n");
    },
    turn: (root) => {
      NodeFs.rmSync(NodePath.join(root, "src/b.ts"));
      write(root, "src/c.ts", "c\n");
      write(root, "new.txt", "newer\n");
      write(root, "ignored/more", "no\n");
    },
  },
  {
    name: "binary, executable and empty files",
    setup: (root) => {
      base(root);
      write(root, "bin.dat", Buffer.from([0, 1, 2, 255, 254, 0, 10]));
      write(root, "run.sh", "#!/bin/sh\n");
      NodeFs.chmodSync(NodePath.join(root, "run.sh"), 0o755);
      write(root, "empty", "");
      write(root, "latin1.txt", Buffer.from([0xe9, 0x0a]));
    },
    turn: (root) => {
      write(root, "bin.dat", Buffer.from([9, 0, 9]));
      write(root, "latin1.txt", Buffer.from([0xe8, 0x0a]));
    },
  },
  {
    name: "symlinks, dangling included",
    setup: (root) => {
      base(root);
      NodeFs.symlinkSync("a.txt", NodePath.join(root, "link"));
      NodeFs.symlinkSync("nowhere", NodePath.join(root, "dangling"));
      NodeFs.symlinkSync("src", NodePath.join(root, "dirlink"));
    },
    turn: (root) => {
      NodeFs.rmSync(NodePath.join(root, "link"));
      NodeFs.symlinkSync("src/b.ts", NodePath.join(root, "link"));
    },
  },
  {
    name: "submodule with its own edits",
    setup: (root, scratch) => {
      const lib = NodePath.join(scratch, "lib");
      init(lib);
      write(lib, "lib.txt", "lib\n");
      commit(lib, "lib");
      base(root);
      git(root, "submodule", "add", "-q", lib, "vendor/lib");
      commit(root, "add lib");
      write(root, "vendor/lib/lib.txt", "edited in submodule\n");
      write(root, "vendor/lib/untracked", "u\n");
    },
    turn: (root) => {
      write(root, "vendor/lib/lib.txt", "edited again\n");
      write(root, "a.txt", "parent\n");
    },
  },
  {
    name: "embedded repositories, with and without commits",
    setup: (root) => {
      base(root);
      const nested = NodePath.join(root, "nested");
      init(nested);
      write(nested, "n.txt", "n\n");
      commit(nested, "n");
      const unborn = NodePath.join(root, "unborn");
      init(unborn);
      write(unborn, "u.txt", "u\n");
    },
    turn: (root) => write(root, "after.txt", "after\n"),
  },
  {
    name: "branch switch during the turn",
    setup: (root) => {
      base(root);
      git(root, "checkout", "-qb", "other");
      write(root, "other.txt", "other\n");
      write(root, "a.txt", "one\ntwo\nthree\nother\n");
      commit(root, "other");
      git(root, "checkout", "-q", "main");
    },
    turn: (root) => {
      git(root, "checkout", "-q", "other");
      write(root, "mine.txt", "mine\n");
    },
  },
  {
    name: "commit and merge during the turn",
    setup: (root) => {
      base(root);
      git(root, "checkout", "-qb", "side");
      write(root, "side.txt", "side\n");
      commit(root, "side");
      git(root, "checkout", "-q", "main");
    },
    turn: (root) => {
      write(root, "work.txt", "work\n");
      commit(root, "work");
      git(root, "merge", "-q", "--no-ff", "side", "-m", "merge side");
      write(root, "uncommitted.txt", "u\n");
    },
  },
  {
    name: "assume-unchanged and skip-worktree edits",
    setup: (root) => {
      base(root);
      git(root, "update-index", "--assume-unchanged", "a.txt");
      git(root, "update-index", "--skip-worktree", "src/b.ts");
      write(root, "a.txt", "hidden edit\n");
      write(root, "src/b.ts", "hidden too\n");
    },
    turn: (root) => write(root, "a.txt", "hidden again\n"),
  },
  {
    name: "sparse checkout",
    setup: (root) => {
      base(root);
      write(root, "out/x.txt", "x\n");
      write(root, "in/y.txt", "y\n");
      commit(root, "dirs");
      git(root, "sparse-checkout", "set", "in", "src");
    },
    turn: (root) => write(root, "in/y.txt", "changed\n"),
  },
  {
    name: "autocrlf and safecrlf",
    setup: (root) => {
      base(root);
      git(root, "config", "core.autocrlf", "true");
      git(root, "config", "core.safecrlf", "true");
      write(root, "lf.txt", "a\nb\n");
      write(root, "crlf.txt", "a\r\nb\r\n");
    },
    turn: (root) => write(root, "lf.txt", "a\nb\nc\n"),
  },
  {
    name: "unborn HEAD",
    setup: (root) => {
      init(root);
      write(root, "first.txt", "first\n");
    },
    turn: (root) => write(root, "second.txt", "second\n"),
  },
  {
    name: "a folder below the root",
    cwd: "src",
    setup: (root) => {
      base(root);
      write(root, "outside.txt", "outside\n");
      write(root, "src/inside.txt", "inside\n");
    },
    turn: (root) => {
      write(root, "outside.txt", "outside changed\n");
      write(root, "src/inside.txt", "inside changed\n");
    },
  },
  {
    name: "an ignored folder with tracked files",
    cwd: "ignored/ws",
    setup: (root) => {
      base(root);
      write(root, "ignored/ws/kept.txt", "kept\n");
      git(root, "add", "-f", "ignored/ws/kept.txt");
      git(root, "commit", "-qm", "kept");
      write(root, "ignored/ws/loose.txt", "loose\n");
    },
    turn: (root) => write(root, "ignored/ws/kept.txt", "kept changed\n"),
  },
];

const layerProcess = VcsProcess.layer.pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layer = CheckpointStore.layer.pipe(
  Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(layerProcess))),
  Layer.provide(layerProcess),
  Layer.provide(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "compare-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** Every file, link and mode under a folder, plus what git reports about the index. */
const folder = (root: string): string => {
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

const refs = (root: string): string => {
  const repos = [root];
  const sub = NodePath.join(root, "vendor/lib");
  if (NodeFs.existsSync(sub)) repos.push(sub);
  return repos
    .map((repo) =>
      git(repo, "for-each-ref", "--format=%(refname) %(objectname) %(tree)", "refs/t3"),
    )
    .join("--\n");
};

const blood = (...args: string[]) =>
  execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** `checkpointproof` prints its answers on standard error. */
const bloodOutput = (...args: string[]) =>
  execFileSync("sh", ["-c", `"$0" "$@" 2>&1`, bin, ...args], { encoding: "utf8" }).replace(/\n$/, "");

const first = CheckpointRef.make("refs/t3/orchestration-v2/checkpoints/proof/ordinal/0");
const second = CheckpointRef.make("refs/t3/orchestration-v2/checkpoints/proof/ordinal/1");

let failures = 0;
const check = (name: string, what: string, ts: string, ours: string) => {
  if (ts === ours) return;
  failures++;
  console.log(`DIFFER ${name}: ${what}\n  ts:    ${JSON.stringify(ts)}\n  blood: ${JSON.stringify(ours)}`);
};

const program = Effect.gen(function* () {
  const store = yield* CheckpointStore.CheckpointStore;
  for (const fixture of fixtures) {
    const before = failures;
    const scratch = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "proof-"));
    // One path for both sides, so configs and submodule URLs are identical.
    const root = NodePath.join(scratch, "repo");
    fixture.setup(root, scratch);
    const saved = NodePath.join(scratch, "saved");
    const snapshot = () => {
      NodeFs.rmSync(saved, { recursive: true, force: true });
      execFileSync("cp", ["-a", root, saved]);
    };
    const reset = () => {
      NodeFs.rmSync(root, { recursive: true, force: true });
      execFileSync("cp", ["-a", saved, root]);
    };
    const cwd = fixture.cwd ? NodePath.join(root, fixture.cwd) : root;

    // Each side runs the whole turn on its own copy.
    snapshot();
    yield* store.captureCheckpoint({ cwd, checkpointRef: first });
    const tsFirst = refs(root);
    fixture.turn(root);
    yield* store.captureCheckpoint({ cwd, checkpointRef: second, previousCheckpointRef: first });
    const tsSecond = refs(root);
    const numstat = yield* store.diffCheckpoints({
      cwd,
      fromCheckpointRef: first,
      toCheckpointRef: second,
      ignoreWhitespace: false,
      format: "numstat",
    });
    const authored = yield* store.listAuthoredPaths({
      cwd,
      fromCheckpointRef: first,
      toCheckpointRef: second,
    });
    const tsFiles = parseTurnDiffFilesFromNumstat(numstat)
      .filter((file) => !isGitImport(file, authored))
      .map((file) => `${file.path}\t${file.additions}\t${file.deletions}\n`)
      .join("");
    write(root, "stray.txt", "removed by the restore\n");
    const restored = yield* store.restoreCheckpoint({ cwd, checkpointRef: first });
    const tsFolder = folder(root);
    yield* store.deleteCheckpointRefs({ cwd, checkpointRefs: [first, second] });
    const tsDeleted = refs(root);

    reset();
    blood("capture", cwd, first);
    check(fixture.name, "first capture", tsFirst, refs(root));
    fixture.turn(root);
    blood("capture", cwd, second, first);
    check(fixture.name, "second capture", tsSecond, refs(root));
    check(fixture.name, "changed files", tsFiles, bloodOutput("diff", cwd, first, second));
    write(root, "stray.txt", "removed by the restore\n");
    check(fixture.name, "restore result", `restored=${restored}`, bloodOutput("restore", cwd, first));
    check(fixture.name, "folder after restore", tsFolder, folder(root));
    blood("delete", cwd, first);
    blood("delete", cwd, second);
    check(fixture.name, "refs after delete", tsDeleted, refs(root));

    console.log(
      `${failures === before ? "same  " : "DIFFER"} ${fixture.name} (${tsSecond.trim().split("\n").length} ref lines, ${tsFiles.split("\n").length - 1} changed files)`,
    );
    NodeFs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`${fixtures.length} fixtures, ${failures} differences`);
});

await Effect.runPromise(program.pipe(Effect.provide(layer)));
process.exitCode = failures === 0 ? 0 : 1;
