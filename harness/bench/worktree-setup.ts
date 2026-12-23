// `subscribeWorktreeSetup` while `orchestration.launchThread` prepares a worktree, TypeScript against
// Blood: what each stage ends as, the script's tail, failures and cancel.
//   harness/run.sh <vm> 'T3_BLOOD=/tmp/t3-blood node bench/worktree-setup.ts ts-bundle blood'
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { modelSelection, session } from "../lib/client.ts";
import { git, makeRepo, removeRoot, start, target } from "../lib/server.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Case {
  script?: { command: string; async?: boolean };
  baseRef?: string;
  cancelAfter?: (snapshot: any) => boolean;
}

const cases: Record<string, Case> = {
  "script succeeds": { script: { command: "echo one; echo two; echo three; echo four; echo five", async: false } },
  "blocking script fails": { script: { command: "echo broken; exit 3", async: false } },
  "async script fails": { script: { command: "echo later; exit 4", async: true } },
  "no script": {},
  "base ref missing": { baseRef: "nope" },
  "cancelled while the script runs": {
    script: { command: "echo started; sleep 30", async: false },
    cancelAfter: (s) => s.stages.some((x: any) => x.id === "setup-script" && x.tail.includes("started")),
  },
};

/** A snapshot without what differs between runs. */
const shape = (s: any, root: string) =>
  s === null
    ? null
    : {
        phase: s.phase,
        branch: s.branch,
        baseRef: s.baseRef,
        worktree: s.worktreePath !== null,
        script: s.setupScript && { name: s.setupScript.name, command: s.setupScript.command, terminal: s.setupScript.terminalId },
        error: s.error === null ? null : s.error.replaceAll(root, "<root>").replace(/[0-9a-f]{40}/g, "<sha>"),
        stages: s.stages.map((x: any) =>
          [x.id, x.status, x.percent === null ? "" : "percent", x.detail ?? "", x.tail.join("|"), x.startedAt === null ? "" : "started", x.endedAt === null ? "" : "ended"].join(" ; "),
        ),
      };

const results: Record<string, Record<string, unknown>> = {};
for (const name of process.argv.slice(2)) {
  const server = await start(target(name), 1);
  const { rpc } = await session(server);
  const out: Record<string, unknown> = (results[name] = {});
  for (const [label, one] of Object.entries(cases)) {
    const repo = makeRepo(path.join(server.root, `repo-${Object.keys(out).length}`));
    const projectId = randomUUID();
    await rpc.call("projects.mutate", {
      type: "project.create",
      commandId: randomUUID(),
      projectId,
      title: label,
      workspaceRoot: repo,
      defaultModelSelection: modelSelection,
    });
    if (one.script) {
      await rpc.call("projects.mutate", {
        type: "project.update",
        commandId: randomUUID(),
        projectId,
        scripts: [{ id: "setup", name: "Setup", icon: "configure", runOnWorktreeCreate: true, ...one.script }],
      });
    }
    const threadId = randomUUID();
    let last: any = null;
    let cancelled: unknown = "not asked";
    const watching = rpc.request("subscribeWorktreeSetup", { threadId }, (value: any) => {
      if (value === null) return;
      last = value;
      if (one.cancelAfter && cancelled === "not asked" && one.cancelAfter(value)) {
        cancelled = "asked";
        void rpc.call("worktreeSetup.cancel", { threadId }).then((r) => (cancelled = r), (e) => (cancelled = String(e)));
      }
    });
    let launched = "ok";
    try {
      await rpc.call("orchestration.launchThread", {
        commandId: randomUUID(),
        creationSource: "web",
        threadId,
        projectId,
        title: label,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "worktree", baseRef: one.baseRef ?? "main", branch: "feature/x" },
        initialMessage: { messageId: randomUUID(), text: "hi", attachments: [] },
      }, 60_000);
    } catch (error: any) {
      launched = String(error.message ?? error).replaceAll(server.root, "<root>").replace(/.*"error":/, "").replace(/"(commandId|projectId|threadId)":"[^"]*",/g, "").slice(0, 700);
    }
    for (let i = 0; i < 100 && (last === null || last.phase === "running"); i++) await sleep(100);
    await sleep(300);
    watching.interrupt();
    const branches = git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n").join(",");
    const worktrees = git(repo, "worktree", "list").trim().split("\n").length;
    out[label] = { launched, cancelled, branches, worktrees, snapshot: shape(last, server.root) };
  }
  await server.stop();
  removeRoot(server);
}

const [reference, candidate] = Object.keys(results);
let differ = 0;
for (const label of Object.keys(cases)) {
  const a = JSON.stringify(results[reference!]![label]);
  const b = candidate ? JSON.stringify(results[candidate]![label]) : a;
  if (a === b) console.log(`same    ${label}`);
  else {
    differ++;
    console.log(`DIFFER  ${label}\n  ${reference}: ${a}\n  ${candidate}: ${b}`);
  }
}
console.log(`${Object.keys(cases).length} cases, ${differ} differ`);
if (!candidate) console.log(JSON.stringify(results[reference!]));
process.exit(0);
