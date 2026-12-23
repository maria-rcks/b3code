#!/usr/bin/env python3
"""short-server.py <checkout> threads|loops: rewrites that copy's pkg/server/turns.blood and package.blood so that
`blood build server_turns.main` gives a server with the packages one kind of bench needs and no provider but
Replay. For a copy on a VM only, while `server.main` does not fit in the compiler's memory:
build the two commits you compare from the same list."""
import re, sys

root = sys.argv[1]
LISTS = {
    # Threads, turns with Replay, subscriptions, version control and file search.
    "threads": """
auth.Live settings.Live secrets.Live forge.Net.Live provider_replay.Live providers.Live
orch_run.Sessions orch_model.Adapters.None provider_replay.Sessions Decisions orch_core.Live
orch_threads.Live assets.Live processes.Live terminal.Live lifecycle.Live orch_shell.Live
orch_read.Transcripts.Migrated storage.History.Keep orch_output.Live orch_thread_view.Live
orch_model.Effects.None orch_threads.ImportPurge.Maintained orch_threads.Writes workspace.Live forge.Live
scheduled.BackgroundPolicy.Live scheduled.Background.Rpc git_actions.Host vcs.Live folders.Live
projects.Live orch_threads.Launching Running environment.Live
""",
    # Every other package with background work, without the run engine.
    "loops": """
auth.Live settings.Live secrets.Live forge.Net.Live provider_acp_registry.Live provider_replay.Live codex_host.Live
providers.Live usage_sources.Live orch_run.Sessions orch_model.Adapters.None Decisions orch_core.Live
assets.Live preview.Live processes.Live terminal.Live telemetry_host.Live lifecycle.Live storage.Live orch_shell.Live
orch_model.Effects.None workspace.Live forge.Live git_actions.Host vcs.Live git_actions.Live scheduled.Clockwork.Live scheduled.BackgroundPolicy.Live
scheduled.Background.Rpc usage.Live projects.Live orch_core.EffectLoops environment.Live
""",
}
packages = LISTS[sys.argv[2]].split()
path = f"{root}/pkg/server/turns.blood"
text = open(path).read()
text, n = re.subn(r"pub bundle TurnPackages = \{.*?\n\}", "pub bundle TurnPackages = {\n" + "".join(f"    {p},\n" for p in packages) + "}", text, count=1, flags=re.S)
assert n == 1
open(path, "w").write(text)
path = f"{root}/pkg/server/package.blood"
text = open(path).read()
if '"orch_thread_view"' not in text:
    dep = '        Dep { name: "orch_thread_view", caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }\n'
    text = text.replace("    deps: [\n", "    deps: [\n" + dep, 1)
open(path, "w").write(text)
