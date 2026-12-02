$ErrorActionPreference = 'Stop'
$e = $PSScriptRoot.Replace('\', '/')
$worker = @('--experimental-strip-types','C:/Hackathon/tstack/app/worker.ts','--journal','C:/Users/920287/.pi/agent/tstack/tstack.db')
if (!(Test-Path env:TSTACK_WORKER_ATTEMPT)) { throw 'Missing inherited worker token' }
if ((git rev-parse HEAD) -ne '8c91d0496a52142db232e938454834fddd85e9f9' -or (git status --porcelain)) { throw 'Wrong or dirty checkout' }
function Inbox {
  $delivery = & node @worker check 2> "$e/mailbox.stderr.log"
  if ($LASTEXITCODE -ne 0) { throw 'Mailbox check failed' }
  Add-Content -LiteralPath "$e/mailbox.jsonl" -Value $delivery
  if (($delivery | ConvertFrom-Json).message -ne $null) { throw 'Control delivery requires foreground handling' }
}
function Run([string]$name,[string]$command) {
  Write-Host "Running $name"
  & node @worker run-check --timeout 150 -- $command *> "$e/$name.log"
  $code = $LASTEXITCODE
  $summary = "$name exit=$code command=$command"
  Add-Content -LiteralPath "$e/exits.txt" -Value $summary
  Write-Host $summary
  Inbox
}
$vt = '.verification-skills/verify-tkitchen/scripts/vt.mjs'
Run world-new "node $vt new $e/live"
Run doctor "node $vt doctor $e/live"
if (!(Select-String -Path "$e/exits.txt" -Pattern '^doctor exit=0 ' -Quiet)) { throw 'Doctor did not pass' }
$required = (Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required
foreach ($item in $required) { Run "gate-$($item.name)" $item.run }
New-Item -ItemType Directory -Path "$e/temp" | Out-Null
$env:TEMP = "$e/temp"
$env:TMP = "$e/temp"
Remove-Item Env:DST_SEEDS,Env:DST_SEED,Env:DST_TRACE_OUT -ErrorAction SilentlyContinue
Run issue10-tests 'npx vitest run modules/waiter/tests/ modules/board-http/tests/waiter-ping.test.ts'
$env:DST_SEEDS = '300'
Run waiter-sweep 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts'
Remove-Item Env:DST_SEEDS
$env:DST_SEED = '11'
$env:DST_TRACE_OUT = "$e/waiter-trace-11.jsonl"
Run waiter-trace 'npx vitest run --config vitest.sim.config.ts sim/waiter.sim.ts --reporter=verbose'
Remove-Item Env:DST_SEED,Env:DST_TRACE_OUT
$formal = 'node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js'
Run mailbox-model "$formal .scratch/waiter-board/model/mailbox.mjs"
Run waiter-conformance "$formal .scratch/waiter-board/model/mailbox.mjs --trace $e/waiter-trace-11.jsonl"
Run live-lock-retry "node $e/probe.mjs $e/live"
Get-ChildItem -Path "$e/temp/tkitchen-waiter-sim" -Force | Select-Object Name | Out-File "$e/temp-after.txt"
if ((git rev-parse HEAD) -ne '8c91d0496a52142db232e938454834fddd85e9f9' -or (git status --porcelain)) { throw 'Checkout changed while verifying' }
Get-Content "$e/exits.txt"
