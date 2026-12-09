#!/usr/bin/env bash
set -u
E=C:/Hackathon/tkitchen/.scratch/waiter-board/evidence/slice-5-formal
cli=C:/Hackathon/hackathon-grill-me/dist/formal/cli.js
m=.scratch/waiter-board/model
unset DST_SEED DST_SEEDS DST_TRACE_OUT
export NO_COLOR=1 CI=1
run() {
  local label=$1; shift
  local start=$SECONDS ec
  { printf '$'; printf ' %q' "$@"; printf '\n'; "$@"; ec=$?; printf '\nEXIT=%s WALL_SECONDS=%s\n' "$ec" "$((SECONDS-start))"; } > "$E/$label.log" 2>&1
  printf '%s: exit=%s wall=%ss\n' "$label" "$ec" "$((SECONDS-start))"
  return "$ec"
}
form() { local label=$1 model=$2; shift 2; run "$label" node "$cli" "$m/$model.mjs" "$@" --cache "$E/cache-$label"; }
sim=(pnpm exec vitest run --config vitest.sim.config.ts --configLoader runner --no-cache --no-fsModuleCache)
case $1 in
  model) form model plans-move; form model-mutants plans-move --mutants "$m/plans-move-mutants.mjs";;
  combined) form combined waiter-board; form combined-mutants waiter-board --mutants "$m/waiter-board-mutants.mjs";;
  *)
    export TMP TEMP
    TMP=$(mktemp -d "$E/tmp-$1-XXXXXX") || exit 1
    TEMP=$TMP
    printf 'TMP=%s\nTEMP=%s\n' "$TMP" "$TEMP" > "$E/$1-temp.log"
    case $1 in
      broad) run broad-2000 env DST_SEEDS=2000 "${sim[@]}" sim/plans-move.sim.ts;;
      plans|judge) run "regression-$1" env DST_SEEDS=300 "${sim[@]}" "sim/$1.sim.ts";;
      replay)
        for n in 1 2; do run "replay-$n" env DST_SEED=42 "${sim[@]}" sim/plans-move.sim.ts; done
        for n in 1 2; do grep '^plans-move .*DST: seeds=' "$E/replay-$n.log" > "$E/replay-$n.summary"; done
        run replay-compare diff -u "$E/replay-1.summary" "$E/replay-2.summary"
        ;;
      traces)
        for n in 1 7 11 42 1234; do
          run "trace-$n-dst" env DST_SEED="$n" DST_TRACE_OUT="$E/trace-$n.jsonl" "${sim[@]}" sim/plans-move.sim.ts -t end-to-end
          form "trace-$n-formal" plans-move --trace "$E/trace-$n.jsonl"
        done
        ;;
      replay-trace)
        for n in 1 2; do run "replay-trace-$n" env DST_SEED=42 DST_TRACE_OUT="$E/replay-trace-$n.jsonl" "${sim[@]}" sim/plans-move.sim.ts -t end-to-end; done
        run replay-trace-compare cmp "$E/replay-trace-1.jsonl" "$E/replay-trace-2.jsonl"
        ;;
    esac
    leftovers=$(find "$TMP" -type d -name 'tkitchen-*-sim-*')
    if [[ -z $leftovers ]]; then printf 'No tkitchen-*-sim-* directories remain\n' | tee -a "$E/$1-temp.log"; else printf 'LEFTOVERS:\n%s\n' "$leftovers" | tee -a "$E/$1-temp.log"; fi
    ;;
esac
