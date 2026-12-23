#!/usr/bin/env bash
# tools/speech-engine/build.sh <folder>: the local transcription engine, transcribe-cli, in <folder>.
# Put the folder on PATH or set T3CODE_TRANSCRIBE_CLI=<folder>/transcribe-cli.
#
# The libraries are the release's, byte for byte what the TypeScript server installs from npm, so both
# servers run the same code. The program is the engine's own example at the same tag, with one line
# added: upstream builds it against a static library, and the released libraries load their CPU and
# GPU backends only when the host asks. Needs curl, tar and a C++17 compiler.
set -euo pipefail
version=0.4.1
out=${1:?folder for the engine}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) platform=linux-x86_64-cpu-vulkan sum=4b58e80c63d7f2b531b4e844b94c0703593f48a5be6afd829389cdda14a13edf ;;
  Linux-aarch64) platform=linux-aarch64-cpu-vulkan sum=3671d8a07e256642d6bb38cc05ad8bbe88c76f814aeb704d1f8b57c61010db02 ;;
  Darwin-arm64) platform=macos-arm64-metal sum=7369e36dc2a5fc5d52eee5766fa03ad22d3f533c8688bf1deccf3ffdc202ea24 ;;
  Darwin-x86_64) platform=macos-x86_64-cpu sum=513a3976a2f0ebc0666c9670551e96c226e39ed14090a51f2efa0874f41258d8 ;;
  *) echo "no transcribe.cpp release for this system" >&2; exit 1 ;;
esac
source_sum=96a3993c075770bf3ca7aeaa86cc55c3673c24d7176643b60cc6a1f46dcab4a5

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
  curl -fsSL "$1" -o "$2"
  echo "$3  $2" | if command -v sha256sum >/dev/null; then sha256sum -c - >/dev/null; else shasum -a 256 -c - >/dev/null; fi
}
repo=https://github.com/handy-computer/transcribe.cpp
fetch "$repo/releases/download/v$version/transcribe-native-$version-$platform.tar.gz" "$work/native.tar.gz" "$sum"
fetch "$repo/archive/refs/tags/v$version.tar.gz" "$work/source.tar.gz" "$source_sum"
mkdir "$work/native" "$work/source"
tar -xzf "$work/native.tar.gz" -C "$work/native" --strip-components=1
tar -xzf "$work/source.tar.gz" -C "$work/source" --strip-components=1

mkdir -p "$out"
find "$work/native" -maxdepth 1 \( -name '*.so*' -o -name '*.dylib' \) -exec cp -P {} "$out/" \;
cp -R "$work/native/licenses" "$out/"
main=$work/source/examples/cli/main.cpp
sed 's/^\(    if (!args\.batch_file\.empty()) {\)$/    if (transcribe_init_backends_default() != TRANSCRIBE_OK) return EXIT_FAILURE;\n\1/' "$main" > "$main.new"
grep -q 'if (transcribe_init_backends_default() != TRANSCRIBE_OK)' "$main.new"
mv "$main.new" "$main"

case $platform in
  macos-*) here='@loader_path' ;;
  *) here='$ORIGIN' ;;
esac
libraries=(-ltranscribe)
# The release splits ggml into its own libraries on some platforms.
for name in ggml ggml-base; do
  if compgen -G "$out/lib$name.*" >/dev/null; then libraries+=("-l$name"); fi
done
${CXX:-c++} -O2 -std=c++17 -I"$work/source/include" -I"$work/source/examples/cli" -I"$work/source/examples/common" \
  "$work"/source/examples/cli/*.cpp "$work/source/examples/common/wav.cpp" \
  -L"$out" "${libraries[@]}" "-Wl,-rpath,$here" -o "$out/transcribe-cli"
"$out/transcribe-cli" --quiet --list-devices
