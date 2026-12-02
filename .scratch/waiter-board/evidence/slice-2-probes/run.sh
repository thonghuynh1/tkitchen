#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../../../.."
probes=.scratch/waiter-board/evidence/slice-2-probes
logs=.verification-evidence/verify-tkitchen/20261202-indicate-slice-2/probes
mkdir -p "$logs"
private=$(mktemp -d "${TMPDIR:-/tmp}/tkitchen-slice2.XXXXXXXX")
trap 'rm -rf -- "$private"' EXIT
if command -v cygpath >/dev/null; then
  export TMP=$(cygpath -am "$private")
else
  export TMP="$private"
fi
export TEMP="$TMP" TMPDIR="$TMP"
status=0
for test in "$probes"/p[1-5]-*.probe.test.ts; do
  name=${test##*/}
  if [[ $# -ne 0 && "$name" != "$1"-* ]]; then continue; fi
  log="$logs/${name%%.*}.log"
  printf '$ node node_modules/vitest/vitest.mjs run --config %s/vitest.probes.config.ts %s\n' "$probes" "$test" > "$log"
  if node node_modules/vitest/vitest.mjs run --config "$probes/vitest.probes.config.ts" "$test" >> "$log" 2>&1; then
    printf 'PASS %s\n' "$log"
  else
    rc=$?
    if grep -q 'AssertionError' "$log"; then
      printf 'FAIL %s (exit %s)\n' "$log" "$rc"
    else
      printf 'ERROR %s (exit %s, no assertion reached: not proof)\n' "$log" "$rc"
    fi
    status=1
  fi
done
exit "$status"
