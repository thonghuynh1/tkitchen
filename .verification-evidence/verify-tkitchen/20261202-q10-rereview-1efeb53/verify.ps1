$ErrorActionPreference = 'Stop'
$e = $PSScriptRoot.Replace('\', '/')
$worker = @('--experimental-strip-types','C:/Hackathon/tstack/app/worker.ts','--journal','C:/Users/920287/.pi/agent/tstack/tstack.db')
function AssertCheckout {
  if ((git rev-parse HEAD) -ne '1efeb53794dba1135ac3a64370d50b5cf5dcadca' -or (git status --porcelain)) { throw 'Wrong or dirty checkout' }
}
function Run([string]$name,[string]$command,[switch]$Fresh,[switch]$StopOnFailure) {
  Write-Host "Running $name"
  $argsForCheck = $worker + @('run-check')
  if ($Fresh) { $argsForCheck += '--fresh' }
  $argsForCheck += @('--timeout', '150', '--', $command)
  & node @argsForCheck *> "$e/$name.log"
  $code = $LASTEXITCODE
  $summary = "$name exit=$code command=$command"
  Add-Content -LiteralPath "$e/exits.txt" -Value $summary
  Write-Host $summary
  $delivery = & node @worker check 2> "$e/mailbox.stderr.log"
  if ($LASTEXITCODE -ne 0) { throw 'Mailbox check failed' }
  Add-Content -LiteralPath "$e/mailbox.jsonl" -Value $delivery
  if (($delivery | ConvertFrom-Json).message -ne $null) { throw 'Control delivery requires foreground handling' }
  if ($StopOnFailure -and ($code -ne 0)) { throw $summary }
}
AssertCheckout
$vt = '.verification-skills/verify-tkitchen/scripts/vt.mjs'
Run world-new "node $vt new $e/live" -StopOnFailure
Run doctor "node $vt doctor $e/live" -StopOnFailure
foreach ($item in (Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required) { Run "gate-$($item.name)" $item.run }
New-Item -ItemType Directory -Path "$e/temp" | Out-Null
$env:TEMP = "$e/temp"
$env:TMP = "$e/temp"
Remove-Item Env:DST_SEEDS,Env:DST_SEED,Env:DST_TRACE_OUT -ErrorAction SilentlyContinue
Run focused 'npx vitest run modules/waiter/tests/ modules/board-http/tests/waiter-ping.test.ts modules/triggers/tests/board-trigger.test.ts --reporter=verbose' -Fresh
$env:DST_SEEDS = '300'
Run waiter-sweep 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts' -Fresh
Remove-Item Env:DST_SEEDS
$env:DST_SEED = '11'
$env:DST_TRACE_OUT = "$e/waiter-trace-11.jsonl"
Run waiter-trace 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts --reporter=verbose' -Fresh
Remove-Item Env:DST_SEED,Env:DST_TRACE_OUT
$formal = 'node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js'
Run mailbox-model "$formal .scratch/waiter-board/model/mailbox.mjs"
Run waiter-conformance "$formal .scratch/waiter-board/model/mailbox.mjs --trace $e/waiter-trace-11.jsonl"
$simDir = "$e/temp/tkitchen-waiter-sim"
$simItems = if (Test-Path $simDir) { @(Get-ChildItem -LiteralPath $simDir -Force) } else { @() }
"sim root: $simDir; entries: $(@($simItems | Where-Object { $_ }).Count)" | Set-Content "$e/temp-after.txt"
Run live-lock-retry "node $e/probe.mjs $e/live"
AssertCheckout
