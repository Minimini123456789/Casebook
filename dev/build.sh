#!/bin/sh
# Casebook's plugin = the Cases engine from the Mystery repo (renamed hooks, read-only use) + dev/plugin-src/casebook.js.
# Clone the Mystery repo next to this one (../mystery), or set MYSTERY to its folder. Run: sh dev/build.sh
cd "$(dirname "$0")"
C="${MYSTERY:-../../mystery}/dev/cases"
[ -f "$C/body.js" ] || { echo "Mystery's engine not found at $C (set MYSTERY=path/to/mystery)"; exit 1; }
{ echo "// Casebook plugin: built from the Cases plugin (read-only use) + dev/plugin-src/casebook.js. Do not edit; run dev/build.sh."
  cat "$C/head.js" "$C/chatstore.js" "$C/body.js" \
  | sed 's/^export function llmRequest(/function casesLlmRequest(/; s/^export function handleRoute(/function casesHandleRoute(/'
  cat plugin-src/casebook.js; } > ../plugins/casebook/plugin.js
echo "built plugins/casebook/plugin.js"
