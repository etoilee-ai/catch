#!/bin/bash
# Release and CI sign the same adapter bytes with the same runtime permissions.
set -euo pipefail
[[ $# == 2 ]] || { echo 'Usage: sign-macos-agents.sh <agents-directory> <identity>' >&2; exit 1; }
agents=$1
identity=$2
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
set --
if [[ "$identity" != - ]]; then set -- --timestamp; fi
codesign --force --sign "$identity" --options runtime "$@" \
  --entitlements "$root/macos-entitlements/bun.plist" "$agents/claude-agent-acp"
codesign --force --sign "$identity" --options runtime "$@" \
  --entitlements "$root/macos-entitlements/node.plist" "$agents/codex-node"
