#!/usr/bin/env bash
# Slice 1 re-verify runner (indicate). Runs every fixed item's listed probes and Must-not-break checks at HEAD, sequentially.
set -u
REPO=C:/Hackathon/tkitchen
EV=$REPO/.verification-evidence/verify-tkitchen/reverify-slice-1-$(git -C $REPO rev-parse --short HEAD)
PROBES=$REPO/.scratch/waiter-board/evidence/slice-1-probes
CLI="node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js"
mkdir -p "$EV"; cd $REPO
res() { echo "$1 => $2" | tee -a "$EV/summary.log"; }
step() { local name=$1; shift; if "$@" > "$EV/$name.log" 2>&1; then res "$name" PASS; else res "$name" "FAIL (exit $?)"; fi; }

echo "HEAD $(git rev-parse HEAD) $(date -Iseconds)" > "$EV/summary.log"
step build-web npm run build:web

# FB-6
if grep -nE "timingSafeEqual|Buffer\." modules/*/lib/*.ts > "$EV/fb6-grep.log"; then res fb6-grep "FAIL (matches)"; else res fb6-grep "PASS (no match)"; fi
step fb6-mnb npx vitest run modules/identities modules/board-http/tests/auth.test.ts

# FB-1
step fb1-probe npx vitest run --config $PROBES/vitest.probe.config.ts

# FB-2
W=$(mktemp -d); mkdir -p "$W/home"
TKITCHEN_HOME="$W/home" TKITCHEN_GITHUB_CLIENT_ID=verify-client TKITCHEN_GITHUB_CLIENT_SECRET=verify-secret TKITCHEN_BOARD_OWNER_GITHUB_ID=42 \
  FAKE_GITHUB_USERS='{"owner":[42,"owner"],"alice":[2,"alice"]}' \
  node --import file:///C:/Hackathon/tkitchen/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs modules/cli/lib/adapters/main.ts board --port 47831 > "$EV/fb2-board.log" 2>&1 &
BPID=$!
for i in $(seq 1 60); do node -e "fetch('http://127.0.0.1:47831/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && break; sleep 1; done
read A O C < <(node $PROBES/logout-probe-setup.mjs http://127.0.0.1:47831)
step fb2-probe node $PROBES/logout-closes-stream.probe.mjs http://127.0.0.1:47831 "$A" "$O" "$C"
kill $BPID 2>/dev/null; taskkill //F //T //PID $BPID >/dev/null 2>&1; rm -rf "$W"
step fb2-mnb npx vitest run modules/board-http/tests/live-chat.test.ts modules/live

# FB-4 (also covers FB-1 Must-not-break web-e2e)
step fb4-10x bash $PROBES/web-e2e-10x.sh

# FB-3
step fb3-gate bash $PROBES/gate-catches-guard-breaks.sh

# Journey (FB-1, FB-2, FB-5 Must-not-break)
step journey node .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs
grep -c "PASS" "$EV/journey.log" | sed 's/^/journey PASS lines: /' | tee -a "$EV/summary.log"

# Formal (FB-3 Must-not-break)
step dst-2000 env DST_SEEDS=2000 npx vitest run --config vitest.sim.config.ts sim/board.sim.ts
step model $CLI .scratch/waiter-board/model/model.mjs
for s in 1 7 42 1234 99999; do
  DST_SEED=$s DST_TRACE_OUT="$EV/trace-$s.jsonl" npx vitest run --config vitest.sim.config.ts sim/board.sim.ts > "$EV/trace-run-$s.log" 2>&1
  step trace-$s $CLI .scratch/waiter-board/model/model.mjs --trace "$EV/trace-$s.jsonl"
done

# Standard checks in an LF worktree (checkout is core.autocrlf=true)
WT=C:/Hackathon/tkitchen-wt-reverify; WTW='C:\Hackathon\tkitchen-wt-reverify'
git -c core.autocrlf=false worktree add --detach $WT HEAD > /dev/null 2>&1
cmd //c "mklink /J $WTW\node_modules C:\Hackathon\tkitchen\node_modules" > /dev/null
step npm-verify-lf bash -c "cd $WT && npm run verify"
cmd //c "rmdir $WTW\node_modules"; git worktree remove --force $WT
echo "done $(date -Iseconds)" >> "$EV/summary.log"
echo "EVIDENCE $EV"
