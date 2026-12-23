# Gaps

## agentproc

- Linux only: exit readiness uses `pidfd_open` and the fcntl constants are Linux's. macOS needs `EVFILT_PROC` and its own values.
- Only the child's process group is stopped. Descendants that call `setsid` survive; the TS server also tracks them by process table and records the pid so a restarted server can reap it.

## provider_claude

The adapter reproduces the TypeScript event stream for the 37 recorded Claude transcripts. Not ported:

- Typed entities: events are `std.json.Value` records with the wire field names, not the `contracts` types (that package had not landed). Needs a pass once it does.
- Orchestrator-facing adapter operations (`ensureThread`, `resumeThread`, `forkThread`, `rollbackThread`, model selection changes) and reading Claude's history files to find fork/rollback cursors. The launch flags for resume, resume-at and fork exist; fork and resume-at were not run live.
- Live command output (`command_output.delta`): the host must tail Claude's task output file.
- Continuation turns do not republish the provider thread when the turn starts (the TS adapter does, at a point unordered against the CLI's frames).
- Workflow sub-agents, forked-skill transcripts, recovering sub-agents after a restart, sub-agent model/effort from transcripts.
- Goals, monitor and scheduled-wakeup notices, wake report notifications, `background_work.updated`/`lost`.
- Stopping background tasks (`stop_task`) when a turn is interrupted or fails; backgrounding foreground sub-agents on steer; holding a result until a queued steer is read.
- The unanswered-request and provider-retry watchdogs, and the "conversation not found" recovery.
- MCP Apps, MCP sign-in notices; elicitations and user dialogs are declined.
- Attachments other than images (PDF budget, file paths), skills, app context, session titles, prompt suggestions, usage-limit publishing.
- Task-list tools (`TaskCreate`/`TaskUpdate`) do not feed the todo list; `TodoWrite` does.
- Most of `ClaudeAdapterV2.test.ts` (116 cases): ported are the runtime query policy, approval presentation and permission-decision cases; behavior is otherwise pinned by the replay fixtures.
