# Makes a copy of the repository build a server with only what the server browser needs, plus a
# test route, for proofs while the full server does not build (docs/STATUS.md). Never commit its
# changes: run it on a throwaway copy.
import re
import sys

root = sys.argv[1]
registry = open(f"{root}/pkg/server/registry.blood").read()
start = registry.index("pub bundle Packages = {")
end = registry.index("/// The packages with commands")
packages = """pub bundle Packages = {
    auth.Live,
    settings.Live,
    secrets.Live,
    forge.Net.Live,
    providers.Live,
    assets.Live,
    preview.Live,
    mcp.Broker.Live,
    telemetry.Wire.None,
    rpc.Observer.None,
    KnownProviders,
    server_browser.Live,
    DebugBrowser.Http,
    lifecycle.Live,
    environment.Live,
}

"""
open(f"{root}/pkg/server/registry.blood", "w").write(registry[:start] + packages + registry[end:])
manifest = open(f"{root}/pkg/server/package.blood").read()
manifest = manifest.replace('        Dep { name: "core",', '        Dep { name: "server_browser", allow_ffi: true, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }\n        Dep { name: "core",', 1)
open(f"{root}/pkg/server/package.blood", "w").write(manifest)
open(f"{root}/pkg/server/debug_browser.blood", "w").write(open(f"{root}/tools/server-browser/debug_route.txt").read())
# Blood 0.0.19 refuses this conditional fork when the loop chain is this short (BIR UseUninit).
path = f"{root}/pkg/telemetry/server.blood"
source = open(path).read()
open(path, "w").write(source.replace("if Analytics.on() { tasks.push_linear(fork { keep_reporting() }) }", ""))
