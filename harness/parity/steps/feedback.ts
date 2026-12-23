// Agent feedback. The thread never runs, so these need no provider in the candidate.
import type { Group } from "./index.ts";

export const feedbackGroups: Group[] = [
  {
    name: "feedback",
    async run(t) {
      const threadId = "feedback-thread";
      const rpc = await t.rpc();
      await rpc.call("orchestration.dispatchCommand", {
        type: "thread.create", commandId: "feedback-thread-create", threadId, projectId: await t.projectId(), title: "Feedback", createdBy: "user", creationSource: "web",
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
      });
      for (const answer of ["send", "decline"])
        await t.call("agentFeedback.answerRequest", { threadId, turnItemId: "nope", answer }, { label: `no such card, ${answer}` });
      await t.call("agentFeedback.answerRequest", { threadId: "nope", turnItemId: "nope", answer: "send" }, { label: "no such thread" });
      await t.call("agentFeedback.answerRequest", { threadId, turnItemId: "nope", answer: "send", includeConversation: true }, { label: "with the conversation" });
      await t.denied("agentFeedback.answerRequest", { threadId, turnItemId: "nope", answer: "send" });
      await t.call("provider.uploadFeedback", { threadId }, { label: "thread that never ran" });
      await t.call("provider.uploadFeedback", { threadId, reason: "slow" }, { label: "with a reason" });
      await t.denied("provider.uploadFeedback", { threadId });
    },
  },
];
