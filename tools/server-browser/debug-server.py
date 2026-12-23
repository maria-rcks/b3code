# Adds the test route POST /api/debug/browser (no sign-in) to a copy of the repository, so
# e2e.mjs and viewers.mjs can ask the server browser directly. Never commit what it changes:
# run it on a throwaway copy, then `node tools/weave/gen.mjs` and build.
import sys

root = sys.argv[1]
path = f"{root}/pkg/server/registry.blood"
registry = open(path).read()
line = "    html_render.Live,\n"
if line not in registry:
    sys.exit("registry.blood: no html_render.Live line to add the test route after")
registry = registry.replace(line, line + "    DebugBrowser.Http,\n", 1)
open(path, "w").write(registry)
open(f"{root}/pkg/server/debug_browser.blood", "w").write(open(f"{root}/tools/server-browser/debug_route.txt").read())
