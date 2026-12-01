param($Root,$E,$Phase)
$ErrorActionPreference='Stop'
$WT="$env:TEMP/tkitchen-qa-3f301e4-$Phase-focused"
if (Test-Path $WT) { throw "Sandbox exists: $WT" }
git -C $Root -c core.autocrlf=false worktree add --detach $WT HEAD
if($LASTEXITCODE -ne 0){exit 2}
try {
  New-Item -ItemType Junction -Path "$WT/node_modules" -Target "$Root/node_modules" | Out-Null
  Push-Location $WT
  try {
    $patches='C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/.scratch/waiter-board/evidence/slice-1-probes'
    $missed=0
    $v='node_modules/vitest/vitest.mjs'
    $tests=@('modules/board-http/tests/live-chat.test.ts','modules/board-http/tests/cards.test.ts','modules/cards/tests/cards.test.ts')
    node $v run @tests --reporter=verbose *> "$E/$Phase-guard-focused-baseline.log"
    if($LASTEXITCODE -ne 0) { 'Baseline focused guard tests failed'; exit 2 }
    'BASELINE focused guard tests pass'
    foreach($p in Get-ChildItem $patches/*.patch) {
      git restore --worktree -- .
      git apply $p.FullName
      if($LASTEXITCODE -ne 0){ "APPLY-FAILED $($p.Name)"; $missed++; continue }
      $log="$E/$Phase-guard-focused-$($p.BaseName).log"
      if($Phase -eq 'before' -and $p.BaseName -eq 'inv004-sqlite') {
        node $v run modules --exclude '**/web-e2e.test.ts' *> $log
      } else {
        node $v run @tests *> $log
      }
      $code=$LASTEXITCODE
      if($code -eq 0) {
        $env:DST_SEEDS='2000'
        node $v run --config vitest.sim.config.ts sim/board.sim.ts *> "$E/$Phase-guard-focused-$($p.BaseName)-sim.log"
        $code=$LASTEXITCODE
        Remove-Item Env:DST_SEEDS
      }
      if($code -eq 0){ "MISSED $($p.Name)"; $missed++ }
      else {
        "CAUGHT $($p.Name)"
        Select-String -Path $log -Pattern 'FAIL  |AssertionError' | Select-Object -First 5 | ForEach-Object {$_.Line}
      }
    }
    git restore --worktree -- .
    $env:DST_SEEDS='50'
    node $v run --config vitest.sim.config.ts sim/board.sim.ts *> "$E/$Phase-guard-focused-50.log"
    if($LASTEXITCODE -eq 0){'BASELINE DST_SEEDS=50 passes'}else{'BASELINE DST_SEEDS=50 fails on unbroken code'; $missed++}
    exit ([int]($missed -gt 0))
  } finally { Pop-Location }
} finally {
  if(Test-Path "$WT/node_modules") { [System.IO.Directory]::Delete("$WT/node_modules") }
  git -C $Root worktree remove --force $WT
}
