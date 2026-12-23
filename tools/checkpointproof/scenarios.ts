// Sequences of checkpoint operations, each run once with the TypeScript server's store and once with
// `checkpointproof` in a fresh repository at the same path. Every step's answer, the refs and what
// is left in `.git` have to be the same. The kept index is also handed from one side to the other,
// since both servers use one repository's.
import { CheckpointRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { execFileSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { bin, commit, folder, git, init, layer, write } from "./kit.ts";
import * as CheckpointStore from "./src/checkpointing/CheckpointStore.ts";

type Side = {
  name: string;
  /** Each answers what happened as text; a failure is "failed". */
  capture: (cwd: string, ref: string, previous?: string, exclude?: string[]) => Promise<string>;
  copy: (cwd: string, from: string, to: string) => Promise<string>;
  copyUnchanged: (cwd: string, from: string, to: string, exclude?: string[]) => Promise<string>;
  restore: (cwd: string, ref: string, exclude?: string[]) => Promise<string>;
  clean: (cwd: string) => Promise<string>;
  head: (cwd: string, ref: string, commit: string, seenAt?: number) => Promise<string>;
};

const ref = (ordinal: number | string, scope = "proof") =>
  CheckpointRef.make(`refs/t3/orchestration-v2/checkpoints/${scope}/ordinal/${ordinal}`);

const typescript = (store: CheckpointStore.CheckpointStore["Service"]): Side => {
  const run = async <A>(effect: Effect.Effect<A, unknown>, show: (value: A) => string) => {
    const exit = await Effect.runPromiseExit(effect);
    return Exit.isSuccess(exit) ? show(exit.value) : "failed";
  };
  const refs = (from: string, to: string) => ({
    fromCheckpointRef: CheckpointRef.make(from),
    toCheckpointRef: CheckpointRef.make(to),
  });
  return {
    name: "ts",
    capture: (cwd, checkpointRef, previous, excludePaths) =>
      run(
        store.captureCheckpoint({
          cwd,
          checkpointRef: CheckpointRef.make(checkpointRef),
          ...(previous === undefined ? {} : { previousCheckpointRef: CheckpointRef.make(previous) }),
          ...(excludePaths === undefined ? {} : { excludePaths }),
        }),
        (range) => (range === null ? "captured" : `captured unchanged=${range.unchanged}`),
      ),
    copy: (cwd, from, to) =>
      run(store.copyCheckpointRef({ cwd, ...refs(from, to) }), (copied) => `copied=${copied}`),
    copyUnchanged: (cwd, from, to, excludePaths) =>
      run(
        store.copyCheckpointRefIfUnchanged({
          cwd,
          ...refs(from, to),
          ...(excludePaths === undefined ? {} : { excludePaths }),
        }),
        (copied) => `copied=${copied}`,
      ),
    restore: (cwd, checkpointRef, excludePaths) =>
      run(
        store.restoreCheckpoint({
          cwd,
          checkpointRef: CheckpointRef.make(checkpointRef),
          ...(excludePaths === undefined ? {} : { excludePaths }),
        }),
        (restored) => `restored=${restored}`,
      ),
    clean: (cwd) => run(store.resolveCleanHead(cwd), (head) => head ?? "none"),
    head: (cwd, checkpointRef, head, seenAt) =>
      run(
        store.captureHeadCheckpoint({
          cwd,
          checkpointRef: CheckpointRef.make(checkpointRef),
          head,
          ...(seenAt === undefined ? {} : { seenAt }),
        }),
        () => "captured",
      ),
  };
};

const ours = async (...args: string[]) => {
  try {
    return execFileSync("sh", ["-c", `"$0" "$@" 2>&1`, bin, ...args], { encoding: "utf8" }).trim();
  } catch (error) {
    if (process.env.PROOF_VERBOSE) console.log(String((error as { stdout?: string }).stdout));
    return "failed";
  }
};
const blood: Side = {
  name: "blood",
  capture: (cwd, checkpointRef, previous = "-", exclude = []) =>
    ours("capture", cwd, checkpointRef, previous, ...exclude),
  copy: (cwd, from, to) => ours("copy", cwd, from, to),
  copyUnchanged: (cwd, from, to, exclude = []) => ours("copy-unchanged", cwd, from, to, ...exclude),
  restore: (cwd, checkpointRef, exclude = []) => ours("restore", cwd, checkpointRef, ...exclude),
  clean: (cwd) => ours("clean", cwd),
  head: (cwd, checkpointRef, head, seenAt) =>
    ours("head", cwd, checkpointRef, head, ...(seenAt === undefined ? [] : [String(seenAt)])),
};

const allRefs = (root: string) =>
  git(root, "for-each-ref", "--format=%(refname) %(objectname) %(tree)", "refs/t3");

/** How often git ran `command` during `work`: whether an index was rebuilt shows as a read-tree. */
const counting = async <A>(scratch: string, command: string, work: () => Promise<A>) => {
  const trace = NodePath.join(scratch, "trace");
  NodeFs.rmSync(trace, { force: true });
  process.env.GIT_TRACE = trace;
  const result = await work();
  delete process.env.GIT_TRACE;
  const lines = NodeFs.readFileSync(trace, "utf8").split("\n");
  return {
    result,
    count: lines.filter((line) => new RegExp(`built-in: git ${command}( |$)`).test(line)).length,
  };
};

const base = (root: string) => {
  init(root);
  write(root, "file.txt", "initial\n");
  commit(root, "initial");
  write(root, "file.txt", "staged\n");
  git(root, "add", ".");
  write(root, "file.txt", "unstaged\n");
};

// ---- the kept capture index ---------------------------------------------------------------------

const EOL = "*.txt text eol=lf\n";
const nestedRepository = (root: string) => {
  git(root, "init", "-q", "nested");
  git(NodePath.join(root, "nested"), "commit", "-q", "--allow-empty", "-m", "nested");
};
const trackIgnored = (root: string) => {
  git(root, "switch", "-q", "-c", "other");
  write(root, ".gitignore", "tracked-but-ignored.txt\n");
  write(root, "tracked-but-ignored.txt", "tracked by HEAD\n");
  git(root, "add", "--force", ".gitignore", "tracked-but-ignored.txt");
  git(root, "commit", "-q", "-m", "other");
};
const backdate = (root: string) =>
  NodeFs.utimesSync(NodePath.join(root, "nested/large.txt"), 946_684_800, 946_684_800);
const racy = (root: string) =>
  NodeFs.utimesSync(NodePath.join(root, "nested/large.txt"), 4_102_444_800, 4_102_444_800);
const keptIndexes = (root: string) => {
  const store = NodePath.join(root, ".git/t3-checkpoint-indexes");
  return NodeFs.readdirSync(store).flatMap((scope) =>
    NodeFs.readdirSync(NodePath.join(store, scope))
      .filter((entry) => entry.startsWith("index."))
      .map((entry) => NodePath.join(store, scope, entry)),
  );
};
const same = "LINE\r\n".repeat(64 * 1024);

type IndexCase = {
  name: string;
  /** Whether the kept index is used, so nothing is read from HEAD again. */
  reuses: boolean;
  setup?: (root: string) => void;
  change: (root: string) => void;
  file?: string;
  workspace?: string;
};

const indexCases: IndexCase[] = [
  { name: "nothing changed", reuses: true, change: () => {} },
  {
    name: "an untracked file was rewritten at the same size",
    reuses: true,
    change: (root) => write(root, "nested/large.txt", same),
  },
  {
    name: "a racy untracked file was rewritten at the same size and mtime",
    reuses: true,
    setup: (root) => {
      git(root, "config", "core.checkStat", "minimal");
      git(root, "config", "core.trustctime", "false");
      racy(root);
    },
    change: (root) => {
      write(root, "nested/large.txt", same);
      racy(root);
    },
  },
  {
    name: "files were added, edited and deleted",
    reuses: true,
    change: (root) => {
      write(root, "nested/new.txt", "new\n");
      write(root, "file.txt", "edited again\n");
      NodeFs.rmSync(NodePath.join(root, "nested/small.txt"));
    },
  },
  {
    name: "a tracked file was deleted",
    reuses: true,
    change: (root) => NodeFs.rmSync(NodePath.join(root, "file.txt")),
  },
  {
    name: "an untracked file became ignored",
    reuses: true,
    change: (root) => write(root, ".gitignore", "nested/\n"),
  },
  {
    name: "an ignored file stopped being ignored",
    reuses: true,
    setup: (root) => {
      write(root, ".gitignore", "*.log\n");
      write(root, "nested/build.log", "log\n");
    },
    change: (root) => write(root, ".gitignore", "other\n"),
  },
  {
    name: "HEAD now tracks an untracked file",
    reuses: true,
    change: (root) => {
      git(root, "add", "nested/large.txt");
      git(root, "commit", "-qm", "track");
    },
  },
  { name: "HEAD moved to a branch tracking an ignored file", reuses: true, change: trackIgnored },
  {
    name: "HEAD was reset past the commit tracking an ignored file",
    reuses: true,
    setup: trackIgnored,
    change: (root) => git(root, "reset", "-q", "--soft", "HEAD~1"),
  },
  {
    name: "HEAD no longer tracks a captured file",
    reuses: true,
    change: (root) => {
      git(root, "rm", "-q", "--cached", "-f", "file.txt");
      git(root, "commit", "-qm", "drop");
    },
  },
  {
    name: "flagged files and an intent-to-add entry",
    reuses: true,
    change: (root) => {
      git(root, "update-index", "--assume-unchanged", "file.txt");
      write(root, "file.txt", "hidden from status\n");
      write(root, "nested/intent.txt", "intent\n");
      git(root, "add", "--intent-to-add", "nested/intent.txt");
    },
  },
  { name: "an untracked directory became a repository", reuses: true, change: nestedRepository },
  {
    name: "an untracked repository lost its .git",
    reuses: true,
    setup: nestedRepository,
    change: (root) => NodeFs.rmSync(NodePath.join(root, "nested/.git"), { recursive: true }),
  },
  {
    name: "an untracked repository switched to an unborn branch",
    reuses: false,
    setup: nestedRepository,
    change: (root) =>
      git(NodePath.join(root, "nested"), "symbolic-ref", "HEAD", "refs/heads/unborn"),
  },
  {
    name: "an untracked file was edited under core.ignorestat",
    reuses: true,
    setup: (root) => git(root, "config", "core.ignorestat", "true"),
    change: (root) => write(root, "nested/small.txt", "edited\n"),
  },
  {
    name: "HEAD tracks a file that differs from it, under core.ignorestat",
    reuses: true,
    setup: (root) => git(root, "config", "core.ignorestat", "true"),
    change: (root) => {
      write(root, "committed.txt", "committed\n");
      git(root, "add", "committed.txt");
      git(root, "commit", "-qm", "commit");
      write(root, "committed.txt", "edited after the commit\n");
    },
  },
  {
    name: "core.ignorestat was turned on",
    reuses: false,
    change: (root) => git(root, "config", "core.ignorestat", "true"),
  },
  {
    name: "the last core.attributesFile changed its rules",
    reuses: false,
    setup: (root) => {
      for (const name of ["attributes-first", "attributes-last"]) {
        write(root, `.git/${name}`, "");
        git(root, "config", "--add", "core.attributesFile", NodePath.join(root, ".git", name));
      }
    },
    change: (root) => write(root, ".git/attributes-last", EOL),
  },
  {
    name: "a relative core.attributesFile changed, from a subfolder",
    workspace: "nested",
    reuses: false,
    setup: (root) => {
      write(root, ".git/capture-attributes", "");
      git(root, "config", "core.attributesFile", ".git/capture-attributes");
      backdate(root);
    },
    change: (root) => write(root, ".git/capture-attributes", EOL),
  },
  {
    name: "an ignored root .gitattributes changed",
    reuses: false,
    setup: (root) => {
      write(root, ".gitignore", ".gitattributes\n");
      write(root, ".gitattributes", "");
    },
    change: (root) => write(root, ".gitattributes", EOL),
  },
  {
    name: "an ignored root .gitattributes changed, from a subfolder",
    workspace: "nested",
    reuses: false,
    setup: (root) => {
      write(root, ".gitignore", ".gitattributes\n");
      write(root, ".gitattributes", "");
      backdate(root);
    },
    change: (root) => write(root, ".gitattributes", EOL),
  },
  {
    name: "its conversion attributes changed",
    reuses: false,
    change: (root) => write(root, ".gitattributes", EOL),
  },
  {
    name: "a clean filter applies through info/attributes",
    reuses: false,
    change: (root) => {
      write(root, ".git/info/attributes", "*.txt filter=upper\n");
      git(root, "config", "filter.upper.clean", "tr a-z A-Z");
    },
  },
  {
    name: "its conversion config changed",
    reuses: false,
    change: (root) => git(root, "config", "core.autocrlf", "true"),
  },
  {
    name: "its blobs were pruned",
    reuses: false,
    change: (root) => {
      git(root, "update-ref", "-d", ref(0));
      git(root, "update-ref", "-d", ref(1));
      git(root, "prune", "--expire=now");
    },
  },
  {
    name: "git gc repacked the repository",
    reuses: true,
    change: (root) => git(root, "gc", "--quiet", "--prune=now"),
  },
  {
    name: "the kept index is corrupt",
    reuses: false,
    change: (root) => keptIndexes(root).forEach((file) => NodeFs.writeFileSync(file, "DIRC junk")),
  },
  {
    name: "the kept index is missing",
    reuses: false,
    change: (root) =>
      NodeFs.rmSync(NodePath.join(root, ".git/t3-checkpoint-indexes"), { recursive: true }),
  },
  {
    name: "a name that looks like a pathspec became ignored",
    file: ":large.txt",
    reuses: true,
    change: (root) => write(root, ".gitignore", ":large.txt\n"),
  },
  {
    name: "a name that looks like pathspec magic",
    file: ":(magic)",
    reuses: true,
    change: (root) => write(root, ":(magic)", "edited\n"),
  },
];

// ---- everything else ----------------------------------------------------------------------------

/** Object folders and files with their modes, whether a hard link was used aside. */
const objectModes = (root: string) =>
  execFileSync("find", [".git/objects", "-printf", "%p %m\n"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .toSorted()
    .join("\n");

const tree = (dir: string) =>
  NodeFs.existsSync(dir)
    ? NodeFs.readdirSync(dir, { recursive: true }).map(String).toSorted().join("\n")
    : "absent";

const submodules = (root: string, scratch: string) => {
  const nested = NodePath.join(scratch, "nested-lib");
  const library = NodePath.join(scratch, "library");
  for (const dir of [nested, library, root]) {
    init(dir);
    write(dir, "file.txt", "original\n");
    commit(dir, "initial");
  }
  git(library, "submodule", "add", "-q", nested, "nested");
  commit(library, "add nested");
  git(root, "submodule", "add", "-q", library, "library");
  commit(root, "add library");
  git(root, "submodule", "update", "-q", "--init", "--recursive");
};

type Scenario = {
  name: string;
  run: (side: Side, root: string, scratch: string) => Promise<string[]>;
};

const scenarios: Scenario[] = [
  {
    name: "a checkpoint is copied only while a capture would record the same files",
    run: async (side, root) => {
      base(root);
      write(root, ".git/info/exclude", "*.log\n");
      write(root, "tracked.log", "tracked\n");
      git(root, "add", "--force", "tracked.log");
      git(root, "commit", "-qm", "track a log");
      write(root, "untracked.txt", "new\n");
      write(root, "nested/file.txt", "nested\n");
      const log: string[] = [];
      const exclude = ["nested"];
      let at = 1;
      const copy = async (label: string, from: number, without?: string[]) =>
        log.push(`${label}: ${await side.copyUnchanged(root, ref(from), ref(from + 1), without)}`);
      log.push(await side.capture(root, ref(at), undefined, exclude));
      const after = async (label: string, change: () => void) => {
        await copy(`before ${label}`, at, exclude);
        change();
        await copy(label, at + 1, exclude);
        log.push(await side.capture(root, ref(at + 2), ref(at + 1), exclude), allRefs(root));
        at += 2;
      };
      await after("an edit", () => write(root, "file.txt", "unstageD\n"));
      await after("a new file", () => write(root, "added.txt", "added\n"));
      await after("a deleted file", () => NodeFs.rmSync(NodePath.join(root, "tracked.log")));
      await after("an ignored file HEAD tracks came back", () => write(root, "tracked.log", "back\n"));
      await after("a captured file became ignored", () =>
        write(root, ".git/info/exclude", "*.log\nuntracked.txt\n"),
      );
      git(root, "config", "core.autocrlf", "input");
      await copy("conversion config", at, exclude);
      log.push(await side.capture(root, ref(at), undefined, exclude));
      write(root, "nested/file.txt", "edited\n");
      await copy("another scope's folder", at, exclude);
      await copy("that folder, not excluded", at);
      git(root, "add", "--all", "--", ".", ":(exclude)nested");
      git(root, "commit", "-qm", "commit the work");
      await copy("a commit", at, exclude);
      await copy("an absent checkpoint", at + 10, exclude);
      log.push(await side.capture(root, ref(at), undefined, exclude));
      NodeFs.rmSync(NodePath.join(root, ".git/t3-checkpoint-indexes"), { recursive: true });
      await copy("no kept index", at, exclude);
      log.push(allRefs(root));
      return log;
    },
  },
  {
    name: "submodules: capture, copies and restore",
    run: async (side, root, scratch) => {
      submodules(root, scratch);
      const folders = [root, NodePath.join(root, "library"), NodePath.join(root, "library/nested")];
      const log: string[] = [];
      const note = (what: string) => log.push(what, ...folders.map(allRefs));
      write(root, "library/file.txt", "captured\n");
      note(await side.capture(root, ref(0)));
      note(await side.copy(root, ref(0), ref(1)));
      note(await side.copyUnchanged(root, ref(0), ref(1)));
      write(root, "library/nested/file.txt", "edited\n");
      note(await side.copyUnchanged(root, ref(0), ref(2)));
      for (const dir of folders) write(dir, "added", "new\n");
      note(await side.restore(root, ref(0)));
      log.push(folder(root));
      return log;
    },
  },
  {
    name: "a copy under another name never replaces a checkpoint",
    run: async (side, root) => {
      base(root);
      const log = [await side.capture(root, ref(2))];
      write(root, "later.txt", "later\n");
      log.push(await side.capture(root, ref(5)));
      for (const [from, to] of [[2, 4], [2, 5], [1, 6]] as const)
        log.push(await side.copy(root, ref(from), ref(to)), allRefs(root));
      return log;
    },
  },
  {
    name: "nested checkouts with checkpoints of their own, ignored ones too",
    run: async (side, root) => {
      base(root);
      write(root, ".gitignore", "ignored-clone/\n");
      commit(root, "ignore a clone");
      for (const clone of ["plain-clone", "ignored-clone"]) {
        init(NodePath.join(root, clone));
        write(root, `${clone}/README.md`, "clone\n");
        commit(NodePath.join(root, clone), "clone");
      }
      const exclude = ["plain-clone", "ignored-clone"];
      const log = [await side.capture(root, ref(0), undefined, exclude)];
      write(root, "mine.txt", "mine\n");
      write(root, "plain-clone/README.md", "changed\n");
      commit(NodePath.join(root, "plain-clone"), "clone commit");
      log.push(await side.capture(root, ref(1), ref(0), exclude), allRefs(root));
      log.push(git(root, "ls-tree", "-r", "--name-only", ref(1)));
      log.push(await side.restore(root, ref(0), exclude), folder(root));
      return log;
    },
  },
  {
    name: "a clean folder, seen now and earlier",
    run: async (side, root) => {
      init(root);
      write(root, "pinned.txt", "pinned\n");
      commit(root, "pinned");
      const head = git(root, "rev-parse", "HEAD").trim();
      const log = [await side.clean(root)];
      log.push(await side.head(root, ref(0), head), await side.head(root, ref(1), head, 1));
      log.push(await side.head(root, ref(2), head, 1_800_000_000), allRefs(root));
      log.push(git(root, "log", "-1", "--format=%P %ct %B", ref(1)));
      log.push(git(root, "log", "-1", "--format=%P %ct %B", ref(2)));
      write(root, "stray.txt", "stray\n");
      log.push(await side.clean(root));
      NodeFs.rmSync(NodePath.join(root, "stray.txt"));
      git(root, "update-index", "--assume-unchanged", "pinned.txt");
      write(root, "pinned.txt", "hidden\n");
      log.push(await side.clean(root));
      git(root, "update-index", "--no-assume-unchanged", "pinned.txt");
      log.push(await side.clean(root));
      return log;
    },
  },
  ...(["group", "world", "0660", "umask"] as const).map(
    (shared): Scenario => ({
      name: `object modes with core.sharedRepository=${shared} under umask 077`,
      run: async (side, root) => {
        const mask = process.umask(0o077);
        try {
          init(root);
          git(root, "config", "core.sharedRepository", shared);
          git(root, "config", "core.bigFileThreshold", "64k");
          write(root, "file.txt", "initial\n");
          commit(root, "initial");
          // A fanout folder that exists keeps its mode, whatever the setting says now.
          for (const name of ["00", "01", "02", "7f", "ab", "ff"]) {
            NodeFs.mkdirSync(NodePath.join(root, ".git/objects", name), { recursive: true });
            NodeFs.chmodSync(NodePath.join(root, ".git/objects", name), 0o711);
          }
          for (let i = 0; i < 300; i++) write(root, `many/${i}`, `${i}\n`);
          write(root, "big.bin", Buffer.alloc(200_000, 7));
          const log = [await side.capture(root, ref(0)), objectModes(root)];
          write(root, "many/again", "again\n");
          log.push(await side.capture(root, ref(1), ref(0)), objectModes(root), allRefs(root));
          return log;
        } finally {
          process.umask(mask);
        }
      },
    }),
  ),
  ...[undefined, "lfs objects\u00a0", "/ABSOLUTE"].map(
    (storage): Scenario => ({
      name: `git-lfs objects go to ${storage === undefined ? "the default" : "the configured"} storage (${storage})`,
      run: async (side, root, scratch) => {
        base(root);
        const filter = NodePath.join(scratch, "lfs-clean.cjs");
        NodeFs.writeFileSync(
          filter,
          `const fs = require("node:fs");
const storage = require("node:child_process").execSync("git config --default .git/lfs lfs.storage").toString().replace(/\\n$/, "");
const content = fs.readFileSync(0);
const oid = require("node:crypto").createHash("sha256").update(content).digest("hex");
fs.mkdirSync(storage + "/tmp", { recursive: true });
const dir = storage + "/objects/" + oid.slice(0, 2) + "/" + oid.slice(2, 4);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(storage + "/tmp/" + process.pid, content);
fs.renameSync(storage + "/tmp/" + process.pid, dir + "/" + oid);
process.stdout.write("oid sha256:" + oid + "\\n");
`,
        );
        git(root, "config", "filter.standin.clean", `"${process.execPath}" "${filter}"`);
        git(root, "config", "filter.standin.required", "true");
        const configured = storage === "/ABSOLUTE" ? NodePath.join(scratch, "elsewhere") : storage;
        if (configured !== undefined) git(root, "config", "lfs.storage", configured);
        write(root, ".gitattributes", "*.npz filter=standin\n");
        for (let i = 0; i < 5; i++) write(root, `weights-${i}.npz`, `large untracked data ${i}\n`);
        const log = [await side.capture(root, ref(0)), allRefs(root)];
        const place = NodePath.resolve(NodePath.join(root, ".git"), configured ?? "lfs");
        log.push(tree(place));
        write(root, "weights-0.npz", "changed\n");
        log.push(await side.capture(root, ref(1), ref(0)), allRefs(root), tree(place));
        if (configured?.startsWith("/")) NodeFs.rmSync(configured, { recursive: true });
        return log;
      },
    }),
  ),
  {
    name: "files that cannot be read keep HEAD's version",
    run: async (side, root) => {
      base(root);
      write(root, "locked.txt", "committed\n");
      git(root, "add", "locked.txt");
      git(root, "commit", "-qm", "locked");
      write(root, "locked.txt", "changed\n");
      write(root, "secret.txt", "untracked\n");
      const log = [await side.capture(root, ref(0))];
      for (const name of ["locked.txt", "secret.txt"]) {
        write(root, name, "changed again\n");
        NodeFs.chmodSync(NodePath.join(root, name), 0);
      }
      log.push(await side.capture(root, ref(1), ref(0)), allRefs(root));
      log.push(git(root, "ls-tree", "-r", ref(1)));
      return log;
    },
  },
  {
    name: "a clean filter that rejects a file fails the capture",
    run: async (side, root) => {
      base(root);
      const log = [await side.capture(root, ref(0))];
      write(root, ".gitattributes", "file.txt filter=reject\n");
      git(root, "config", "filter.reject.clean", "false");
      git(root, "config", "filter.reject.required", "true");
      log.push(await side.capture(root, ref(1), ref(0)), allRefs(root));
      git(root, "config", "--unset", "filter.reject.required");
      log.push(await side.capture(root, ref(1), ref(0)), allRefs(root));
      return log;
    },
  },
  {
    name: "a split index keeps the shared index it uses",
    run: async (side, root) => {
      base(root);
      git(root, "config", "core.splitIndex", "true");
      git(root, "config", "splitIndex.sharedIndexExpire", "now");
      git(root, "update-index", "--split-index");
      write(root, "untracked.txt", "new\n");
      const log = [await side.capture(root, ref(0)), await side.capture(root, ref(1), ref(0))];
      log.push(allRefs(root), git(root, "diff", "--cached", "--name-only"));
      return log;
    },
  },
  {
    name: "a folder whose path has a newline, below the root and at it",
    run: async (side, root, scratch) => {
      const odd = NodePath.join(scratch, "two\nlines");
      base(odd);
      write(odd, "sub/inside.txt", "inside\n");
      const log: string[] = [];
      for (const cwd of [odd, NodePath.join(odd, "sub")]) {
        const scope = cwd === odd ? "top" : "sub";
        log.push(await side.capture(cwd, ref(0, scope)));
        write(odd, "sub/inside.txt", `edited for ${scope}\n`);
        log.push(await side.capture(cwd, ref(1, scope), ref(0, scope)));
        log.push(await side.copyUnchanged(cwd, ref(1, scope), ref(2, scope)));
        write(odd, "sub/stray.txt", "stray\n");
        log.push(await side.restore(cwd, ref(0, scope)), allRefs(odd), folder(odd));
      }
      log.push(tree(NodePath.join(odd, ".git/t3-checkpoint-indexes")));
      void root;
      return log;
    },
  },
  {
    name: "a linked worktree under a path with a list separator and quotes",
    run: async (side, root, scratch) => {
      const main = NodePath.join(scratch, 'main:space"\u0001é');
      base(main);
      git(main, "worktree", "add", "-q", "-b", "linked", root);
      write(root, "untracked.txt", "linked\n");
      const log = [await side.capture(root, ref(0))];
      write(root, "untracked.txt", "edited\n");
      log.push(await side.capture(root, ref(1), ref(0)), allRefs(root), git(root, "fsck", "--full"));
      log.push(tree(NodePath.join(main, ".git/t3-checkpoint-indexes")));
      return log;
    },
  },
  {
    name: "recovery from an embedded repository gives up after five seconds",
    run: async (side, root) => {
      base(root);
      git(root, "init", "-q", "unborn");
      write(root, "unborn/u.txt", "u\n");
      write(root, "slow.txt", "slow\n");
      write(root, ".gitattributes", "slow.txt filter=slow\n");
      git(root, "config", "filter.slow.clean", "sleep 9; cat");
      // The first staging hashes nothing before it meets the repository without a commit.
      const started = Date.now();
      const result = await side.capture(root, ref(0));
      const seconds = (Date.now() - started) / 1000;
      return [result, allRefs(root), `within budget: ${seconds > 4.5 && seconds < 8.5}`];
    },
  },
];

let failures = 0;
const program = Effect.gen(function* () {
  const ts = typescript(yield* CheckpointStore.CheckpointStore);
  const inFresh = async <A>(work: (root: string, scratch: string) => Promise<A>) => {
    const scratch = NodePath.join(NodeOs.tmpdir(), "scenario");
    NodeFs.rmSync(scratch, { recursive: true, force: true });
    NodeFs.mkdirSync(scratch);
    return work(NodePath.join(scratch, "repo"), scratch);
  };
  const report = (name: string, results: string[][]) => {
    const expected = JSON.stringify(results[0]);
    const equal = results.every((result) => JSON.stringify(result) === expected);
    if (!equal) {
      failures++;
      const at = results[0]!.findIndex((line, i) => results.some((result) => result[i] !== line));
      results.forEach((result) => console.log(`  step ${at}: ${JSON.stringify(result[at])}`));
    }
    console.log(`${equal ? "same  " : "DIFFER"} ${name}`);
  };

  const only = process.env.PROOF_ONLY ?? "";
  for (const one of indexCases.filter((c) => c.name.includes(only))) {
    const turn = (before: Side, last: Side) =>
      inFresh(async (root, scratch) => {
        base(root);
        write(root, one.file ?? "nested/large.txt", "line\r\n".repeat(64 * 1024));
        write(root, "nested/small.txt", "small\n");
        one.setup?.(root);
        const cwd = NodePath.join(root, one.workspace ?? "");
        const log = [await before.capture(cwd, ref(0)), await before.capture(cwd, ref(1))];
        one.change(root);
        const third = await counting(scratch, "read-tree", () => last.capture(cwd, ref(2)));
        log.push(third.result, `rebuilt: ${third.count > 0}`, `expected: ${!one.reuses}`);
        const trees = git(root, "rev-parse", `${ref(2)}^{tree}`);
        // Another scope has no kept index, so its capture stages everything afresh.
        await ts.capture(cwd, ref(0, "fresh"));
        const fresh = git(root, "rev-parse", `${ref(0, "fresh")}^{tree}`);
        log.push(allRefs(root), `as rebuilt: ${trees === fresh}`);
        git(root, "fsck", "--connectivity-only");
        if (trees !== fresh || third.count > 0 === one.reuses) {
          failures++;
          console.log(`  ${before.name} then ${last.name}: rebuilt ${third.count > 0}, trees ${trees === fresh}`);
        }
        return log;
      });
    const results: string[][] = [];
    for (const [before, last] of [[ts, ts], [blood, blood], [ts, blood], [blood, ts]] as const)
      results.push(yield* Effect.promise(() => turn(before, last)));
    report(`kept index: ${one.name}`, results);
  }
  for (const one of scenarios.filter((s) => s.name.includes(only))) {
    const results: string[][] = [];
    for (const side of [ts, blood])
      results.push(yield* Effect.promise(() => inFresh((root, scratch) => one.run(side, root, scratch))));
    if (process.env.PROOF_VERBOSE) console.log(results[0]!.join("\n"));
    report(one.name, results);
  }
  console.log(`${indexCases.length} kept index cases, ${scenarios.length} scenarios, ${failures} differences`);
});

await Effect.runPromise(program.pipe(Effect.provide(layer)));
process.exitCode = failures === 0 ? 0 : 1;
