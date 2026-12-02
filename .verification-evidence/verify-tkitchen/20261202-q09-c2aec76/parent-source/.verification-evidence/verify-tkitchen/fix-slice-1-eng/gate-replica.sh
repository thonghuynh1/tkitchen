#!/usr/bin/env bash
# Replica of gate-catches-guard-breaks.sh pointed at the engineer worktree (probe original untouched).
# The worktree's uncommitted fix diff is applied on top of HEAD in the scratch worktree.
set -u
REPO=C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0
HERE=$REPO/.scratch/waiter-board/evidence/slice-1-probes
WT=C:/GitRepos/worktrees/tkitchen/fb3-probe-wt
WTW='C:\GitRepos\worktrees\tkitchen\fb3-probe-wt'
EV=C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/fix-slice-1-eng
git -C $REPO diff > $EV/fix.diff
git -C $REPO -c core.autocrlf=false worktree add --detach $WT HEAD >/dev/null 2>&1 || { echo "worktree add failed"; exit 2; }
powershell -NoProfile -Command "New-Item -ItemType Junction -Path '$WTW\node_modules' -Target 'C:\GitRepos\worktrees\tkitchen\tstack-3e70c8f0\node_modules'" >/dev/null
git -C $WT apply $EV/fix.diff || { echo "fix diff apply failed"; exit 2; }
run() { (cd $WT && npx vitest run modules --exclude '**/web-e2e.test.ts' > /tmp/probe-unit.log 2>&1 && npm run test:sim > /tmp/probe-sim.log 2>&1); }
failed_tests() { grep -ahE "^ FAIL | × " /tmp/probe-unit.log /tmp/probe-sim.log 2>/dev/null | head -3 | sed 's/^/    /'; }
missed=0
if run; then echo "BASELINE unbroken code passes"; else echo "BASELINE unbroken code FAILS (probe cannot discriminate):"; failed_tests; missed=1; fi
for p in "$HERE"/inv*.patch; do
  git -C $WT checkout -- . >/dev/null 2>&1
  git -C $WT apply $EV/fix.diff
  git -C $WT apply "$p" || { echo "APPLY-FAILED $(basename $p)"; missed=1; continue; }
  if run; then echo "MISSED $(basename $p)"; missed=1; else echo "CAUGHT $(basename $p) by:"; failed_tests; fi
done
git -C $WT checkout -- . >/dev/null 2>&1
git -C $WT apply $EV/fix.diff
(cd $WT && DST_SEEDS=50 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts >/dev/null 2>&1) && echo "BASELINE DST_SEEDS=50 passes" || { echo "BASELINE DST_SEEDS=50 fails on unbroken code"; missed=1; }
powershell -NoProfile -Command "Remove-Item '$WTW\node_modules'"
git -C $REPO worktree remove --force $WT
exit $missed
