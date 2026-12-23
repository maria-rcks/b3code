// Every caller the server tells apart when it lists tools.
const bools = [false, true];

export const combos = () => {
  const out = [];
  for (const subagent of bools)
    for (const wait of bools)
      for (const forge of bools)
        for (const linkedEnvironments of bools)
          for (const agentFeedback of ["off", "ask"])
            for (const workflows of bools)
              out.push({
                subagent,
                forge,
                linkedEnvironments,
                agentFeedback,
                workflows,
                capabilities: ["orchestration", "worktree", "pull-requests", "issues", ...(wait ? ["background-wait"] : [])],
              });
  for (const access of ["read-only", "full-access"])
    for (const linked of bools)
      for (const linkedEnvironments of bools)
        for (const agentFeedback of ["off", "ask"])
          for (const workflows of bools)
            {
              // A linked environment is refused outright while the beta is off.
              if (!linked || linkedEnvironments) out.push({ client: { access, linked }, linkedEnvironments, agentFeedback, workflows });
            }
  return out;
};

export const label = (spec) =>
  spec.client
    ? `client ${spec.client.access} linked=${spec.client.linked} links=${spec.linkedEnvironments} feedback=${spec.agentFeedback} workflows=${spec.workflows}`
    : `thread subagent=${spec.subagent} wait=${spec.capabilities.includes("background-wait")} forge=${spec.forge} links=${spec.linkedEnvironments} feedback=${spec.agentFeedback} workflows=${spec.workflows}`;
