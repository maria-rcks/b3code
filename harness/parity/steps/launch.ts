// orchestration.launchThread: each workspace strategy, replays and refusals. The rows a launch writes
// are compared by parity/launch-rows.ts.
import * as fs from "node:fs";

import { git, makeRepo } from "../../lib/server.ts";
import { sleep } from "../../lib/clock.ts";
import type { Side } from "../core.ts";
import type { Group } from "./index.ts";

const answerShape = { shape: true, as: "orchestration.launchThread" };

export const launchGroups: Group[] = [
  {
    name: "launch-refusals",
    async run(t: Side) {
      const rpc = await t.rpc();
      const projectId = await t.projectId();
      const plain = t.path("launch-plain");
      fs.mkdirSync(plain, { recursive: true });
      const repo = makeRepo(t.path("launch-repo"));
      git(repo, "branch", "taken");
      git(repo, "branch", "nest/child");
      for (const [id, workspaceRoot] of [["launch-plain", plain], ["launch-repo", repo]])
        await rpc.call("projects.mutate", { type: "project.create", commandId: `create-${id}`, projectId: id, title: id, workspaceRoot });

      const input = (id: string, extra: object = {}) => ({
        commandId: `launch-step-${id}`,
        creationSource: "web",
        threadId: `launch-step-${id}`,
        projectId,
        title: id,
        modelSelection: { instanceId: "devReplay", model: "todo-list" },
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        ...extra,
      });
      const message = (id: string) => ({ initialMessage: { messageId: `launch-message-${id}`, text: "Make a todo list", attachments: [] } });
      const launch = (label: string, payload: object, ok = false) =>
        t.call("orchestration.launchThread", payload, { label, ...(ok ? answerShape : {}) });

      await launch("empty thread", input("empty"), true);
      await launch("replayed", input("empty"), true);
      await launch("reuses the empty thread", input("reuse", { threadId: "launch-step-empty", reuseExistingThread: true, ...message("reuse") }), true);
      await launch("reuse of a used thread", input("reuse-again", { threadId: "launch-step-empty", reuseExistingThread: true, ...message("again") }));
      await launch("reuse without an id", { ...input("no-id"), threadId: undefined, reuseExistingThread: true });
      await launch("with a message", input("message", message("message")), true);
      // A replay answers with the thread as it stands, which the run of the first launch is still changing.
      await t.checkpointed("launch-step-message");
      await launch("message replayed", input("message", message("message")), true);
      await launch("thread id taken", input("taken", { threadId: "launch-step-message" }));
      await launch("existing folder", input("existing", { workspaceStrategy: { type: "existing_worktree", worktreePath: repo, branch: "main" }, projectId: "launch-repo" }), true);
      await launch("missing project", input("missing", { projectId: "nope" }));
      await launch("disabled provider", input("disabled", { modelSelection: { instanceId: "nope", model: "x" } }));

      const tree = (baseRef: string, more: object = {}) => ({ projectId: "launch-repo", workspaceStrategy: { type: "worktree", baseRef, ...more } });
      await launch("unknown base ref", input("base", tree("no-such-ref")));
      await launch("branch exists", input("exists", tree("main", { branch: "taken" })));
      await launch("branch conflicts", input("conflict", tree("main", { branch: "nest" })));
      await launch("not a repository", input("plain", { ...tree("main"), projectId: "launch-plain", creationSource: "web" }), true);
      await launch("new worktree", input("tree", { ...tree("main", { branch: "from-main" }), ...message("tree") }), true);
      await sleep(1500);
      // Stages and their statuses by value; times and ids by shape.
      await t.stream("subscribeWorktreeSetup", { threadId: "launch-step-tree" }, { label: "after a launch", ignore: ["startedAt", "endedAt", "attemptId", "sequence", "worktreePath"] });
      await t.call("worktreeSetup.cancel", { threadId: "launch-step-tree" }, { label: "finished setup" });
      await t.call(
        "orchestration.dispatchCommand",
        { type: "prepared-run.retry", commandId: "launch-step-retry", threadId: "launch-step-tree", runId: "run:thread:launch-step-tree:ordinal:1" },
        { label: "retry of a run that started" },
      );
    },
  },
];
