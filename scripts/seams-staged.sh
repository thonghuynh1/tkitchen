#!/usr/bin/env bash
# Seam rules judge each import from the importing file, so the staged sources and what they import are enough,
# unless a code file under a cruised root was deleted or renamed, or the config a rule reads changed: then everything is cruised.
set -euo pipefail
roots=(modules index.ts src sim scripts deploy fixtures)
config=(--config .dependency-cruiser.mjs)
pattern="^($(IFS='|'; echo "${roots[*]}"))(/|$)"
code_ext='\.(ts|tsx|mts|cts|js|mjs|cjs)$'
if git diff --cached --name-only --diff-filter=DR | grep -E "$code_ext" | grep -qE "$pattern" ||
  git diff --cached --name-only | grep -qE '(^|/)(package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json|\.dependency-cruiser[^/]*)$'; then
  exec node_modules/.bin/depcruise "${roots[@]}" "${config[@]}" --cache
fi
mapfile -t sources < <(git diff --cached --name-only --diff-filter=AM | grep -E "$code_ext" | grep -E "$pattern" || true)
[ "${#sources[@]}" -eq 0 ] && exit 0
exec node_modules/.bin/depcruise "${sources[@]}" "${config[@]}" --cache
