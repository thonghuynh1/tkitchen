param($Root,$E,$Phase)
$ErrorActionPreference='Stop'
$patches='C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/.scratch/waiter-board/evidence/slice-1-probes'
$WT="$env:TEMP/tkitchen-qa-3f301e4-$Phase"
function Baseline($tag) {
  node node_modules/vitest/vitest.mjs run modules --exclude '**/web-e2e.test.ts' *> "$E/$Phase-guard-$tag-unit.log"
  if($LASTEXITCODE -ne 0) { return $false }
  npm run test:sim *> "$E/$Phase-guard-$tag-sim.log"
  return ($LASTEXITCODE -eq 0)
}
if (Test-Path $WT) { throw "Sandbox already exists: $WT" }
git -C $Root -c core.autocrlf=false worktree add --detach $WT HEAD
if($LASTEXITCODE -ne 0) { exit 2 }
try {
  New-Item -ItemType Junction -Path "$WT/node_modules" -Target "$Root/node_modules" | Out-Null
  Push-Location $WT
  try {
    $missed=0
    if (Baseline 'base') { 'BASELINE unbroken code passes' } else { 'BASELINE unbroken code FAILS (probe cannot discriminate)'; $missed++ }
    foreach ($p in Get-ChildItem $patches/*.patch) {
      git restore --worktree -- .
      git apply $p.FullName
      if($LASTEXITCODE -ne 0) { "APPLY-FAILED $($p.Name)"; $missed++; continue }
      if(Baseline $p.BaseName) { "MISSED $($p.Name)"; $missed++ }
      else {
        "CAUGHT $($p.Name)"
        Get-ChildItem "$E/$Phase-guard-$($p.BaseName)-*.log" | Select-String -Pattern '^ FAIL | × ' | Select-Object -First 3 | ForEach-Object { $_.Line }
      }
    }
    git restore --worktree -- .
    $env:DST_SEEDS='50'
    node node_modules/vitest/vitest.mjs run --config vitest.sim.config.ts sim/board.sim.ts *> "$E/$Phase-guard-50.log"
    if ($LASTEXITCODE -eq 0) { 'BASELINE DST_SEEDS=50 passes' }
    else { 'BASELINE DST_SEEDS=50 fails on unbroken code'; $missed++ }
    exit [int]($missed -gt 0)
  } finally { Pop-Location }
} finally {
  if (Test-Path "$WT/node_modules") { [System.IO.Directory]::Delete("$WT/node_modules") }
  git -C $Root worktree remove --force $WT
}
