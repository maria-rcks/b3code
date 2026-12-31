#!/bin/sh
# Builds the native window: app/build.sh <Blood 0.0.28 sources> [blood arguments]
#
# The window has a workspace of its own, made here from links, for two reasons: the server's
# workspace needs no user interface, and Blood compiles a fetched package without inline assembly,
# which the Linux half of pkg/ui uses, so pkg/ui has to be a member and lie at pkg/ui.
#
# Needs clang 19, wgpu-native v29 (see pkg/ui/README.md; set BLOOD_CC to a wrapper when it is not in
# a system folder) and the development packages of Wayland, XCB, xkbcommon, FreeType, HarfBuzz and
# Fontconfig. Without arguments it builds app/out/b3-window; `test`, `check` and the like pass on.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(dirname "$here")
blood_src=$(cd "$1" && pwd)
shift
work="$here/out/workspace"
mkdir -p "$work/pkg" "$work/vendor"
# Blood reads files, not links to folders.
for d in app/link app/state app/wire app/look app/desktop pkg/contracts pkg/chat_md pkg/hast pkg/jstext pkg/file_links pkg/within vendor/http vendor/deflate; do
    mkdir -p "$work/$d"
    rsync -a --delete "$repo/$d/" "$work/$d/"
done
# The folder can still hold those of another version.
for d in ui abi verify gpu motion color svg syntax xml; do rsync -a --delete "$blood_src/pkg/$d/" "$work/pkg/$d/"; done
# `ui` takes `color` from this workspace, so whatever else needs it has to come from here, too.
for f in $(cd "$work" && grep -lE 'name: "(svg|syntax)", source: \.Blood' app/*/package.blood pkg/chat_md/package.blood); do
    sed -i -E 's/(name: "(svg|syntax)"), source: \.Blood/\1/' "$work/$f"
    touch -r "$repo/$f" "$work/$f"
done
cat > "$work/workspace.blood" <<'W'
Workspace {
    toolchain: "0.0.28"
    members: [
        "app/*", "pkg/contracts", "pkg/chat_md", "pkg/hast", "pkg/jstext", "pkg/file_links", "pkg/within", "vendor/http", "vendor/deflate"
        "pkg/abi", "pkg/verify", "pkg/gpu", "pkg/motion", "pkg/color", "pkg/svg", "pkg/syntax", "pkg/xml", "pkg/ui", "pkg/ui/app", "pkg/ui/authority", "pkg/ui/doc", "pkg/ui/handoff", "pkg/ui/render_plan", "pkg/ui/tokens"
    ]
}
W
cd "$work"
[ -f package.lock ] && [ -z "$(find app -name package.blood -newer package.lock)" ] || blood pkg lock > /dev/null
if [ $# -eq 0 ]; then set -- build desktop.main -o "$here/out/b3-window"; fi
# The window loads its fonts from beside itself.
mkdir -p "$here/out/fonts" && cp "$here"/desktop/fonts/*.ttf "$here/out/fonts/"
exec blood "$@"
