"""Turns a scratch copy of this repo into the short server with OpenCode 2 instead of Claude, and `/mcp`.

Run it in the copy, never in a checkout: python3 pkg/provider_opencode2/live/turns_server.py &&
blood build server_turns.main --dev -o t3-turns. Then harness/opencode2.ts compares it with ts-src.
"""
import re
p='pkg/server/turns.blood'; s=open(p).read()
s=re.sub(r'(?m)^    provider_(claude|replay)\..*,\n','',s)
s=s.replace('    orch_model.Adapters.None,\n','    orch_model.Adapters.None,\n    provider_opencode2.Live,\n',1)
s=s.replace('    mcp.DeskWork.Live,\n','    mcp.DeskWork.Live,\n    mcp.Clients.Sessions,\n    mcp.Callers.Live,\n    mcp.Handlers.None,\n    mcp.Handlers.Environment,\n    mcp.Sessions.Live,\n    mcp.Elicits.Live,\n    mcp.AskedApprovals.Live,\n    mcp.Exposures.Live,\n    mcp.Mcp.Loops,\n    mcp.Mcp.Http,\n',1)
open(p,'w').write(s)
p='pkg/server/package.blood'; s=open(p).read()
s=s.replace('        Dep { name: "provider_replay"','        Dep { name: "provider_opencode2", caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }\n        Dep { name: "provider_replay"',1); open(p,'w').write(s)
