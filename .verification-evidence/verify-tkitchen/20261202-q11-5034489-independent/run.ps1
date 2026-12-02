$ErrorActionPreference = 'Stop'
$root = 'C:/GitRepos/worktrees/tkitchen/feature--waiter-slice-2'
$commit = '50344896e622b09f7e40f851898625587a3bbc62'
$worker = @('--experimental-strip-types','C:/Hackathon/tstack/app/worker.ts','--journal','C:/Users/920287/.pi/agent/tstack/tstack.db')
$results = Join-Path $PSScriptRoot 'results.log'
$formal = 'C:/Hackathon/hackathon-grill-me/dist/formal/cli.js'
$lastHeartbeat = Get-Date
function Invoke-Check([string]$name,[string[]]$command,[int]$seconds=120,[switch]$Fresh) {
    $argsToWorker = @('run-check', '--timeout', [string]$seconds)
    if ($Fresh) { $argsToWorker += '--fresh' }
    Write-Output "Running $name"
    $path = Join-Path $PSScriptRoot "$name.log"
    $joined = ($command | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
    ('Command: ' + $joined + ' fresh=' + $Fresh.IsPresent) | Set-Content -LiteralPath $path
    & node @worker @argsToWorker -- $joined 2>&1 | Add-Content -LiteralPath $path
    $code = $LASTEXITCODE
    "$name exit=$code" | Tee-Object -FilePath $results -Append
    $mail = & node @worker check 2>> (Join-Path $PSScriptRoot 'mailbox-stderr.log')
    if ($LASTEXITCODE -ne 0 -or ($mail | ConvertFrom-Json).message -ne $null) {
        $mail | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'mailbox-pending.json')
        throw 'Mailbox delivery or failure. Stop for review before proceeding.'
    }
    if (((Get-Date) - $script:lastHeartbeat).TotalMinutes -ge 5) {
        & node @worker send --type heartbeat --subject alive --phase reviewing
        if ($LASTEXITCODE -ne 0) { throw 'Heartbeat failed' }
        $script:lastHeartbeat = Get-Date
    }
}
Set-Location $root
if ((& git rev-parse HEAD) -ne $commit -or (& git status --porcelain)) { throw 'Wrong or dirty review revision' }
Invoke-Check -name 'browser' -command @('npx','vitest','run','modules/board-http/tests/web-e2e.test.ts','--reporter=verbose','-t','waiter status label updates live and Retry recovers') -Fresh
Invoke-Check -name 'http-sse' -command @('npx','vitest','run','modules/board-http/tests/live-chat.test.ts','modules/board-http/tests/waiter-ping.test.ts','--reporter=verbose')
$env:DST_SEEDS = '300'
try { Invoke-Check -name 'waiter-dst' -command @('npx','vitest','run','--config','vitest.sim.config.ts','sim/waiter.sim.ts','--reporter=verbose') -seconds 240 -Fresh }
finally { Remove-Item Env:DST_SEEDS }
Invoke-Check -name 'journey-run' -command @('node','.verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs',(Join-Path $PSScriptRoot 'journey')) -Fresh
$checks = (Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required
foreach ($check in $checks) { Invoke-Check -name "gate-$($check.name)" -command ($check.run -split ' ') }
$lf = Join-Path $env:TEMP ('tkitchen-q11-lf-' + $PID)
& git -c core.autocrlf=false worktree add --detach $lf $commit
if ($LASTEXITCODE -ne 0) { throw 'Could not materialize LF verification checkout' }
try {
    New-Item -ItemType Junction -Path (Join-Path $lf 'node_modules') -Target (Join-Path $root 'node_modules') | Out-Null
    Set-Location $lf
    & git ls-files --eol modules/board-http/tests/web-e2e.test.ts | Set-Content (Join-Path $PSScriptRoot 'lf.log')
    Invoke-Check -name 'verify' -command @('npm','run','verify') -seconds 240
} finally {
    Set-Location $root
    $junction = Join-Path $lf 'node_modules'
    if (Test-Path -LiteralPath $junction) { & cmd /d /c ('rd "' + $junction + '"') }
    & git worktree remove $lf
    "lf cleanup exit=$LASTEXITCODE" | Add-Content $results
}
Invoke-Check -name 'board-model' -command @('node',$formal,'.scratch/waiter-board/model/model.mjs')
$env:DST_SEEDS = '2000'
try { Invoke-Check -name 'board-dst' -command @('npx','vitest','run','--config','vitest.sim.config.ts','sim/board.sim.ts','--reporter=verbose') -seconds 240 -Fresh }
finally { Remove-Item Env:DST_SEEDS }
foreach ($seed in 1,7,42,1234,99999,42) {
    $tag = if ($seed -eq 42 -and (Test-Path (Join-Path $PSScriptRoot 'board-trace-42.jsonl'))) { '42-repeat' } else { [string]$seed }
    $trace = Join-Path $PSScriptRoot "board-trace-$tag.jsonl"
    $env:DST_SEED = [string]$seed
    $env:DST_TRACE_OUT = $trace
    try { Invoke-Check -name "board-dst-$tag" -command @('npx','vitest','run','--config','vitest.sim.config.ts','sim/board.sim.ts','--reporter=verbose') -Fresh }
    finally { Remove-Item Env:DST_SEED,Env:DST_TRACE_OUT }
    if (Test-Path $trace) { Invoke-Check -name "board-conformance-$tag" -command @('node',$formal,'.scratch/waiter-board/model/model.mjs','--trace',$trace) }
}
Get-FileHash -Algorithm SHA256 (Join-Path $PSScriptRoot 'board-trace-42.jsonl'),(Join-Path $PSScriptRoot 'board-trace-42-repeat.jsonl') | Format-List | Out-File (Join-Path $PSScriptRoot 'replay-hashes.log')
