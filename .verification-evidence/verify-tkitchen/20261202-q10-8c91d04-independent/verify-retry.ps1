$ErrorActionPreference = 'Stop'
$e = $PSScriptRoot.Replace('\', '/')
$worker = @('--experimental-strip-types','C:/Hackathon/tstack/app/worker.ts','--journal','C:/Users/920287/.pi/agent/tstack/tstack.db')
if ((git rev-parse HEAD) -ne '8c91d0496a52142db232e938454834fddd85e9f9' -or (git status --porcelain)) { throw 'Wrong or dirty checkout' }
function Run([string]$name,[string]$command,[switch]$Fresh) {
  Write-Host "Running $name"
  $argsForCheck = $worker + @('run-check')
  if ($Fresh) { $argsForCheck += '--fresh' }
  $argsForCheck += @('--timeout', '140', '--', $command)
  & node @argsForCheck *> "$e/$name.log"
  $code = $LASTEXITCODE
  $summary = "$name exit=$code command=$command"
  Add-Content -LiteralPath "$e/exits.txt" -Value $summary
  Write-Host $summary
  $delivery = & node @worker check 2> "$e/mailbox.stderr.log"
  if ($LASTEXITCODE -ne 0) { throw 'Mailbox check failed' }
  Add-Content -LiteralPath "$e/mailbox.jsonl" -Value $delivery
  if (($delivery | ConvertFrom-Json).message -ne $null) { throw 'Control delivery requires foreground handling' }
  if (($code -ne 0) -and ($name -ne 'live-lock-retry-r2')) { throw $summary }
}
$vt = '.verification-skills/verify-tkitchen/scripts/vt.mjs'
if (!(Test-Path "$e/live-r2/home/config.json")) { Run world-new-r2 "node $vt new $e/live-r2" }
Run doctor-r2 "node $vt doctor $e/live-r2"
$env:TEMP = "$e/temp"
$env:TMP = "$e/temp"
Remove-Item Env:DST_SEEDS,Env:DST_SEED,Env:DST_TRACE_OUT -ErrorAction SilentlyContinue
Run issue10-tests-fresh 'npx vitest run modules/waiter/tests/ modules/board-http/tests/waiter-ping.test.ts' -Fresh
$env:DST_SEEDS = '300'
Run waiter-sweep-fresh 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts' -Fresh
Remove-Item Env:DST_SEEDS
Get-ChildItem -Path "$e/temp/tkitchen-waiter-sim" -Force | Select-Object Name | Out-File "$e/temp-after.txt"
Run live-lock-retry-r2 "node $e/probe.mjs $e/live-r2"
if ((git rev-parse HEAD) -ne '8c91d0496a52142db232e938454834fddd85e9f9' -or (git status --porcelain)) { throw 'Checkout changed while verifying' }
