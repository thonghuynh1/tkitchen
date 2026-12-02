$ErrorActionPreference = 'Stop'
$root = 'C:/GitRepos/worktrees/tkitchen/feature--waiter-slice-2'
$commit = '1ab1402eff29974b71fe035085f3a32bfe4ef1c7'
$worker = @('--experimental-strip-types','C:/Hackathon/tstack/app/worker.ts','--journal','C:/Users/920287/.pi/agent/tstack/tstack.db')
$results = Join-Path $PSScriptRoot 'results.log'
function Invoke-Check([string]$name,[string[]]$command,[int]$seconds=120,[switch]$Fresh) {
    $argsToWorker = @('run-check','--timeout',[string]$seconds)
    if ($Fresh) { $argsToWorker += '--fresh' }
    $joined = ($command | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
    $log = Join-Path $PSScriptRoot "$name.log"
    ('Command: ' + $joined + ' fresh=' + $Fresh.IsPresent) | Set-Content -LiteralPath $log
    Write-Output "Running $name"
    & node @worker @argsToWorker -- $joined 2>&1 | Add-Content -LiteralPath $log
    "$name exit=$LASTEXITCODE" | Tee-Object -FilePath $results -Append
    $mail = & node @worker check 2>> (Join-Path $PSScriptRoot 'mailbox-stderr.log')
    if ($LASTEXITCODE -ne 0 -or ($mail | ConvertFrom-Json).message -ne $null) {
        $mail | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'mailbox-pending.json')
        throw 'Mailbox delivery or failure; stop for review.'
    }
}
Set-Location $root
if ((& git rev-parse HEAD) -ne $commit -or (& git status --porcelain)) { throw 'Wrong or dirty review revision' }
Invoke-Check -name 'browser' -command @('npx','vitest','run','modules/board-http/tests/web-e2e.test.ts','--reporter=verbose','-t','waiter status label updates live and Retry recovers') -Fresh
Invoke-Check -name 'http-sse' -command @('npx','vitest','run','modules/board-http/tests/live-chat.test.ts','modules/board-http/tests/waiter-ping.test.ts','--reporter=verbose') -Fresh
Invoke-Check -name 'journey-run' -command @('node','.verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs',(Join-Path $PSScriptRoot 'journey')) -seconds 200 -Fresh
$checks = (Get-Content .tstack/checks.json -Raw | ConvertFrom-Json).required
foreach ($check in $checks) { Invoke-Check -name "gate-$($check.name)" -command ($check.run -split ' ') }
$lf = Join-Path $env:TEMP ('tkitchen-q11-rereview-lf-' + $PID)
& git -c core.autocrlf=false worktree add --detach $lf $commit
if ($LASTEXITCODE -ne 0) { throw 'Could not materialize LF verification checkout' }
try {
    New-Item -ItemType Junction -Path (Join-Path $lf 'node_modules') -Target (Join-Path $root 'node_modules') | Out-Null
    Set-Location $lf
    & git ls-files --eol .verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs | Set-Content (Join-Path $PSScriptRoot 'lf.log')
    Invoke-Check -name 'verify' -command @('npm','run','verify') -seconds 200
} finally {
    Set-Location $root
    $junction = Join-Path $lf 'node_modules'
    if (Test-Path -LiteralPath $junction) { & cmd /d /c ('rd "' + $junction + '"') }
    & git worktree remove $lf
    "lf cleanup exit=$LASTEXITCODE" | Add-Content $results
}
$checksLog = Join-Path $PSScriptRoot 'journey/checks.log'
if (!(Test-Path $checksLog)) { throw 'No journey check log' }
$actual = @(Get-Content $checksLog | Select-String '^PASS (W[1-7])\b' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Sort-Object -Unique)
$missing = @(1..7 | ForEach-Object { "W$_" } | Where-Object { $_ -notin $actual })
@('Required: W1 W2 W3 W4 W5 W6 W7',('Observed: '+($actual -join ' ')),('Missing: '+($missing -join ' '))) | Tee-Object (Join-Path $PSScriptRoot 'journey-coverage.log')
& git status --porcelain | Set-Content (Join-Path $PSScriptRoot 'final-worktree-status.log')
