#!/usr/bin/env bash
# From the authoring machine: relock in the VM and bring package.lock and the generated files back.
#   tools/mcp-gen/relock.sh <vm>
here=$(cd "$(dirname "$0")" && pwd)
root=$here/../..
"$here/vm.sh" "$1" 'blood pkg lock >/dev/null && blood pkg fetch >/dev/null' || exit 1
for f in package.lock pkg/mcp/catalog_gen.blood pkg/mcp/listed_gen_tests.blood; do
  boat ssh "$1" "cat ~/w/$(basename "$(cd "$root" && pwd)")/$f" >"$root/$f"
done
