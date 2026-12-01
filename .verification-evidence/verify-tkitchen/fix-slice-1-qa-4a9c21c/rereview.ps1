$ErrorActionPreference = 'Stop'
$E=$PSScriptRoot.Replace('\','/')
$Prev=(Split-Path $E -Parent).Replace('\','/')+'/fix-slice-1-qa'
$Root=(Get-Location).Path.Replace('\','/')
$Pin='4a9c21cba82bdc7242ce085fcfea9f050c4fa5bc'
$W='C:/Hackathon/tstack/app/worker.ts'
$J='C:/Users/920287/.pi/agent/tstack/tstack.db'
$Vitest='node node_modules/vitest/vitest.mjs run'
$Formal='node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/model.mjs'
function Worker { & node --disable-warning=ExperimentalWarning --experimental-strip-types $W --journal $J --token $env:TSTACK_WORKER_ATTEMPT @args }
function Check($tag,$cmd) {
  Worker run-check '--timeout' 300 '--' $cmd *> "$E/$tag.log"
  $code=$LASTEXITCODE
  "$tag exit=$code $cmd" | Tee-Object -FilePath "$E/results.log" -Append
  if (!(Select-String -Quiet -LiteralPath "$E/$tag.log" -SimpleMatch '"exitCode":')) {throw "Unrecorded $tag"}
  $reply=Worker check
  if($LASTEXITCODE -ne 0 -or ($reply | ConvertFrom-Json).message -ne $null){$reply | Set-Content "$E/inbox.json"; throw 'Mailbox pending.'}
}
function RequirePinned {
  if ((git rev-parse HEAD) -ne $Pin -or (git status --porcelain -uno)) { throw 'Pinned HEAD or tracked worktree changed.' }
}
RequirePinned
$i=0
(Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required | ForEach-Object {
  $i++; $tag="gate-$i-$($_.name)"; Check $tag $_.run
  if (!(Select-String -Quiet -LiteralPath "$E/$tag.log" -SimpleMatch 'passed (replayed)')) {throw "Expected a proven check replay: $tag"}
}
if (!(Test-Path "$E/node_modules")) { New-Item -ItemType Junction -Path "$E/node_modules" -Target "$Root/node_modules" | Out-Null }
Copy-Item "$Prev/after-expiry.probe.test.ts" "$E/previous-expiry.probe.test.ts"
$original=Get-Content "$Prev/after-expiry.probe.test.ts" -Raw
$prefix=$original.Substring(0,$original.IndexOf('it("session expiry closes'))
$prefix=$prefix.Replace('let nowMs = 1_700_000_000_000; const fixedClock = { now: (): Date => new Date(nowMs) };','const fixedClock = { now: (): Date => new Date() };')
if(!$prefix.Contains('sessionTtlMs: 1000') -or !$prefix.Contains('new Date()')) { throw 'Unexpected idle expiry fixture' }
($prefix+(Get-Content "$E/idle-expiry.case.txt" -Raw)) | Set-Content "$E/idle-expiry.probe.test.ts"
($prefix.Replace('sessionTtlMs: 1000','sessionTtlMs: 1600')+(Get-Content "$E/session-isolation.case.txt" -Raw)) | Set-Content "$E/session-isolation.probe.test.ts"
"export default {test:{root:'$E',include:['*.probe.test.ts'],testTimeout:60000}};" | Set-Content "$E/vitest.qa.config.mts"
Check 'prior-qa-expiry' "$Vitest --config $E/vitest.qa.config.mts previous-expiry --reporter=verbose --silent=false"
Check 'idle-expiry' "$Vitest --config $E/vitest.qa.config.mts idle-expiry --reporter=verbose --silent=false"
Check 'session-isolation' "$Vitest --config $E/vitest.qa.config.mts session-isolation --reporter=verbose --silent=false"
Check 'focused-http' "$Vitest modules/board-http/tests/live-chat.test.ts modules/board-http/tests/auth.test.ts modules/live modules/identities --reporter=verbose"
Copy-Item "$Prev/fake-github-fetch.mjs","$Prev/waiter-board.mjs" $E
Check 'logout' "pwsh -NoProfile -File $Prev/run-logout.ps1 $Root $E repaired"
Check 'real-board-journey' "node $E/waiter-board.mjs $E/board-journey"
Check 'formal-model' "$Formal --mutants .scratch/waiter-board/model/mutants.mjs"
Check 'formal-sweep' "set DST_SEEDS=2000&& $Vitest --config vitest.sim.config.ts sim/board.sim.ts"
foreach($seed in @(1,7,42,1234,99999,'42-repeat')) {
  $n=([string]$seed).Split('-')[0]
  $trace="$E/trace-$seed.jsonl"
  Check "formal-dst-$seed" "set DST_SEED=$n&& set DST_TRACE_OUT=$trace&& $Vitest --config vitest.sim.config.ts sim/board.sim.ts"
  Check "formal-trace-$seed" "$Formal --trace $trace"
}
Get-FileHash "$E/trace-42.jsonl","$E/trace-42-repeat.jsonl" | Format-List | Out-File "$E/formal-replay-hashes.log"
Check 'guard-focused' "pwsh -NoProfile -File $Prev/guard-focused.ps1 $Root $E after"
RequirePinned
'Batch complete.' | Tee-Object -FilePath "$E/results.log" -Append

