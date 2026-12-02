$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$r = $PSScriptRoot
$w = 'C:/Hackathon/tstack/app/worker.ts'
$j = 'C:/Users/920287/.pi/agent/tstack/tstack.db'
$registered = 'C:/Hackathon/tkitchen'
$verify = "$registered/.verification-skills/verify-tkitchen/scripts"
$cli = 'C:/Hackathon/hackathon-grill-me/dist/formal/cli.js'
$base = 'a6841287530ccad8a2a554e0d5552e17cfcd71c3'
$expected = 'c2aec769cb0e41d766fe4be1fbda62cbac2c7f9a'
if ((git rev-parse HEAD) -ne $expected -or (git status --porcelain)) { throw 'Expected a clean pinned worktree' }
if (!(Test-Path dist/web/index.html)) { throw 'Missing built web artifact at gate-pinned checkout' }
$failures = @()

function CheckInbox {
  $result = node --experimental-strip-types $w --journal $j check
  if ($LASTEXITCODE -ne 0) { throw 'Tstack inbox failed' }
  if (($result | ConvertFrom-Json).message -ne $null) { throw 'Coordinator delivery is pending; check it before proceeding' }
}

function RunCheck($name, $cmd, [int]$expectedExit = 0) {
  Write-Host ("=== $name | $cmd ===")
  node --experimental-strip-types $w --journal $j run-check --timeout 360 -- $cmd 2>&1 | Tee-Object -FilePath "$r/$name.log" | Out-Host
  $rc = $LASTEXITCODE
  Add-Content "$r/exit-codes.log" "$name exit=$rc expected=$expectedExit"
  CheckInbox
  if ($rc -ne $expectedExit) { $script:failures += "$name exit=$rc" }
}

# npm run verify expanded into the exact nine frozen gate commands so they replay at the pin.
$checks = (Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required
foreach ($check in $checks) { RunCheck "gate-$($check.name)" $check.run }

RunCheck 'focused-live-chat-upgrade-composer-waiter' 'npx vitest run modules/board-http/tests/live-chat.test.ts modules/board-http/tests/web-e2e.test.ts modules/board-http/tests/waiter-ping.test.ts modules/chat/tests/ --reporter=verbose'
$env:DST_SEEDS = '300'
RunCheck 'waiter-dst-300-and-mutants' 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts --reporter=verbose'
Remove-Item Env:DST_SEEDS

RunCheck 'board-model' "node $cli .scratch/waiter-board/model/model.mjs"
RunCheck 'mailbox-model' "node $cli .scratch/waiter-board/model/mailbox.mjs"
$env:DST_TRACE_OUT = "$r/mailbox-trace.jsonl"
RunCheck 'mailbox-trace' 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts -t "waiter DST holds"'
Remove-Item Env:DST_TRACE_OUT
RunCheck 'mailbox-conformance' "node $cli .scratch/waiter-board/model/mailbox.mjs --trace $r/mailbox-trace.jsonl"
$env:DST_SEEDS = '2000'
RunCheck 'board-dst-2000' 'npx vitest run --config vitest.sim.config.ts sim/board.sim.ts --reporter=verbose'
Remove-Item Env:DST_SEEDS
foreach ($seed in @(1, 7, 42, 1234, 99999, 42)) {
  $suffix = if ($seed -eq 42 -and (Test-Path "$r/board-trace-42.jsonl")) { '42-replay' } else { "$seed" }
  $env:DST_SEED = "$seed"
  $env:DST_TRACE_OUT = "$r/board-trace-$suffix.jsonl"
  RunCheck "board-trace-$suffix" "npx vitest run --config vitest.sim.config.ts sim/board.sim.ts --reporter=verbose && rem q09-trace-$suffix"
  RunCheck "board-conformance-$suffix" "node $cli .scratch/waiter-board/model/model.mjs --trace $r/board-trace-$suffix.jsonl"
}
Remove-Item Env:DST_SEED,Env:DST_TRACE_OUT
if ((Test-Path "$r/board-trace-42.jsonl") -and (Test-Path "$r/board-trace-42-replay.jsonl")) {
  $hashes = Get-FileHash "$r/board-trace-42.jsonl", "$r/board-trace-42-replay.jsonl"
  $hashes | Format-List | Out-File "$r/board-trace-replay-hashes.log"
  if ($hashes[0].Hash -ne $hashes[1].Hash) { $failures += 'board seed 42 trace not deterministic' }
}

RunCheck 'world-new' "node $verify/vt.mjs new $r/probe-current"
RunCheck 'world-doctor' "node $verify/vt.mjs doctor $r/probe-current"
RunCheck 'live-cli-treatment' "node $r/order-slip-probe.mjs $($root.Replace('\','/')) $r/probe-current"

# Read-only copy of the parent commit for the baseline. Reuse only the web files (not driven in this CLI API probe).
$copy = "$r/parent-source"
New-Item -ItemType Directory $copy | Out-Null
$tar = "$r/parent-source.tar"
git archive --format=tar -o $tar $base
if ($LASTEXITCODE -ne 0) { throw 'Cannot archive parent' }
tar.exe -xf $tar -C $copy
if ($LASTEXITCODE -ne 0) { throw 'Cannot extract parent' }
New-Item -ItemType Junction -Path "$copy/dist" -Target "$root/dist" | Out-Null
RunCheck 'live-cli-baseline-red' "node $r/order-slip-probe.mjs $copy $r/probe-parent" 1
$baseline = Get-Content "$r/live-cli-baseline-red.log" -Raw
if ($baseline -notmatch 'same process must return 200' -or $baseline -notmatch '201 !== 200') { $failures += 'baseline failed for an unexpected reason' }

if ($failures.Count -gt 0) { throw ($failures -join '; ') }
Write-Host 'PASS: all verification commands returned expected results'
