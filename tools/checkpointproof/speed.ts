// How long captures of a large dirty workspace take: 50,000 untracked and modified files in one
// repository, captured by the TypeScript server's store and by `checkpointproof`, each in its own copy.
// `run.sh <binary> speed`. FILES and ROUNDS change the size and the repeats.
//
// The TypeScript store runs in this process, as in its server. `checkpointproof` is a new process per
// capture, which adds its start to every one of its times.
import { CheckpointRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { execFileSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { bin, git, init, layer, write } from "./kit.ts";
import * as CheckpointStore from "./src/checkpointing/CheckpointStore.ts";

const FILES = Number(process.env.FILES ?? 50_000);
const ROUNDS = Number(process.env.ROUNDS ?? 5);
const ref = (ordinal: number, scope = "speed") =>
  CheckpointRef.make(`refs/t3/orchestration-v2/checkpoints/${scope}/ordinal/${ordinal}`);

/** A fifth of the files are tracked and modified, the rest untracked; four kilobytes each. */
const build = (root: string) => {
  init(root);
  const text = (i: number, version: number) => `${version} ${i} ${"lorem ipsum ".repeat(340)}\n`;
  const name = (i: number) => `src/${i % 250}/${Math.floor(i / 250)}.txt`;
  for (let i = 0; i < FILES / 5; i++) write(root, name(i), text(i, 0));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "tracked");
  return (version: number) => {
    for (let i = 0; i < FILES; i++) write(root, name(i), text(i, version));
  };
};

const spread = (times: number[]) => {
  const sorted = times.toSorted((a, b) => a - b);
  const show = (value: number) => (value / 1000).toFixed(2);
  return `${show(sorted[Math.floor(sorted.length / 2)]!)} s (${sorted.map(show).join(" ")})`;
};

const program = Effect.gen(function* () {
  const store = yield* CheckpointStore.CheckpointStore;
  const ours = (...args: string[]) =>
    Effect.try({ try: () => void execFileSync(bin, args, { stdio: "ignore" }), catch: String });
  const sides = [
    {
      name: "TypeScript",
      capture: (cwd: string, checkpointRef: CheckpointRef, previousCheckpointRef?: CheckpointRef) =>
        store.captureCheckpoint({
          cwd,
          checkpointRef,
          ...(previousCheckpointRef === undefined ? {} : { previousCheckpointRef }),
        }),
      copy: (cwd: string, fromCheckpointRef: CheckpointRef, toCheckpointRef: CheckpointRef) =>
        store.copyCheckpointRefIfUnchanged({ cwd, fromCheckpointRef, toCheckpointRef }),
    },
    {
      name: "Blood",
      capture: (cwd: string, to: CheckpointRef, previous?: CheckpointRef) =>
        ours("capture", cwd, to, previous ?? "-"),
      copy: (cwd: string, from: CheckpointRef, to: CheckpointRef) =>
        ours("copy-unchanged", cwd, from, to),
    },
  ];
  const root = NodePath.join(NodeOs.tmpdir(), "speed");
  const edit = build(root);
  console.log(`${FILES} files, ${FILES / 5} tracked and modified, the rest untracked; ${NodeOs.cpus().length} cores`);
  const times = new Map<string, number[]>();
  const timed = <A>(what: string, effect: Effect.Effect<A, unknown>) =>
    Effect.gen(function* () {
      const started = performance.now();
      yield* effect;
      times.set(what, [...(times.get(what) ?? []), performance.now() - started]);
    });
  const forget = () => {
    NodeFs.rmSync(NodePath.join(root, ".git/t3-checkpoint-indexes"), { recursive: true, force: true });
  };
  // The very first capture also writes and flushes an object per file, which git may take up to 30
  // seconds for before either server gives up. Each side gets contents no one has stored yet.
  for (const [i, side] of sides.entries()) {
    edit(2 + i);
    const started = performance.now();
    const exit = yield* Effect.exit(Effect.suspend(() => side.capture(root, ref(0, `cold-${i}`)) as Effect.Effect<unknown, unknown>));
    console.log(`0 nothing stored yet, ${side.name}: ${exit._tag === "Success" ? "captured" : "gave up"} after ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
  edit(1);
  // Stored beforehand and unflushed, so the times below are the servers' and git's work, not the disk's.
  execFileSync("git", ["-c", "core.fsync=none", "add", "-A"], { cwd: root, env: { ...process.env, GIT_INDEX_FILE: NodePath.join(root, ".git/warm") } });
  for (let round = 0; round < ROUNDS; round++) {
    for (const side of round % 2 === 0 ? sides : sides.toReversed()) {
      forget();
      let at = 0;
      const capture = (what: string) =>
        timed(`${what}, ${side.name}`, side.capture(root, ref(at), at === 0 ? undefined : ref(at - 1)) as Effect.Effect<unknown, unknown>);
      yield* capture("1 no kept index: every dirty file is hashed");
      at = 1;
      yield* capture("2 kept index, nothing changed");
      for (let i = 0; i < 10; i++) write(root, `src/${i}/3.txt`, `round ${round} ${side.name} ${i}\n`);
      at = 2;
      yield* capture("3 kept index, ten files changed");
      yield* timed(`4 checkpoint copied when unchanged, ${side.name}`, side.copy(root, ref(2), ref(3)) as Effect.Effect<unknown, unknown>);
    }
  }
  const start = performance.now();
  for (let i = 0; i < 20; i++) execFileSync(bin, ["ref", "scope", "0"], { stdio: "ignore" });
  for (const [what, list] of [...times].toSorted(([a], [b]) => (a < b ? -1 : 1))) console.log(`${what}: ${spread(list)}`);
  console.log(`starting checkpointproof, part of each of its times: ${((performance.now() - start) / 20).toFixed(1)} ms`);
});

await Effect.runPromise(program.pipe(Effect.provide(layer)) as Effect.Effect<void, unknown, never>);
