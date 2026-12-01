#!/usr/bin/env bash
# FB-3 probe: the repo's own checks (unit + sim; web-e2e excluded as flaky, see FB-4) must fail when any board guard is broken.
# Each *.patch here breaks one product guard. Exit 0 = baseline green AND every break caught; 1 otherwise.
set -u
REPO=C:/Hackathon/tkitchen; HERE=$(cd "$(dirname "$0")" && pwd); WT=C:/Hackathon/tkitchen-wt-probe; WTW='C:\Hackathon\tkitchen-wt-probe'
git -C $REPO -c core.autocrlf=false worktree add --detach $WT HEAD >/dev/null 2>&1 || { echo "worktree add failed"; exit 2; }
cmd //c "mklink /J $WTW\node_modules C:\Hackathon\tkitchen\node_modules" >/dev/null
run() { (cd $WT && npx vitest run modules --exclude '**/web-e2e.test.ts' > /tmp/probe-unit.log 2>&1 && npm run test:sim > /tmp/probe-sim.log 2>&1); }
failed_tests() { grep -ahE "^ FAIL | × " /tmp/probe-unit.log /tmp/probe-sim.log 2>/dev/null | head -3 | sed 's/^/    /'; }
missed=0
if run; then echo "BASELINE unbroken code passes"; else echo "BASELINE unbroken code FAILS (probe cannot discriminate):"; failed_tests; missed=1; fi
for p in "$HERE"/*.patch; do
  git -C $WT checkout -- . >/dev/null 2>&1
  git -C $WT apply "$p" || { echo "APPLY-FAILED $(basename $p)"; missed=1; continue; }
  if run; then echo "MISSED $(basename $p)"; missed=1; else echo "CAUGHT $(basename $p) by:"; failed_tests; fi
done
git -C $WT checkout -- . >/dev/null 2>&1
(cd $WT && DST_SEEDS=50 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts >/dev/null 2>&1) && echo "BASELINE DST_SEEDS=50 passes" || { echo "BASELINE DST_SEEDS=50 fails on unbroken code"; missed=1; }
cmd //c "rmdir $WTW\node_modules"
git -C $REPO worktree remove --force $WT
exit $missed
