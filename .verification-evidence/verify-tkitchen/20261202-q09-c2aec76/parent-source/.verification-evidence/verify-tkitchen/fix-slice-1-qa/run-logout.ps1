param($Root,$E,$Phase)
$ErrorActionPreference='Stop'
$env:TKITCHEN_HOME="$E/$Phase-logout-home"
New-Item -ItemType Directory $env:TKITCHEN_HOME | Out-Null
$env:TKITCHEN_GITHUB_CLIENT_ID='verify-client'
$env:TKITCHEN_GITHUB_CLIENT_SECRET='verify-secret'
$env:TKITCHEN_BOARD_OWNER_GITHUB_ID='42'
$env:TKITCHEN_BOARD_PUBLIC_URL=''
$env:FAKE_GITHUB_USERS='{"owner":[42,"owner"],"alice":[2,"alice"]}'
$env:FAKE_GITHUB_LOG="$E/$Phase-logout-github.log"
$out="$E/$Phase-logout-board.log"
$board=Start-Process -PassThru node -WorkingDirectory $Root -ArgumentList @('--import',"file:///$E/fake-github-fetch.mjs","$Root/modules/cli/lib/adapters/main.ts",'board','--port','0') -RedirectStandardOutput $out -RedirectStandardError "$E/$Phase-logout-board-stderr.log"
try {
  $base=$null
  for($i=0;$i -lt 100 -and !$board.HasExited;$i++){
    if ((Get-Content $out -Raw) -match 'board at (http://\S+)') { $base=$Matches[1].TrimEnd('/'); break }
    [System.Threading.Thread]::Sleep(100)
  }
  if (!$base) { throw 'Disposable board not ready.' }
  $p='C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0/.scratch/waiter-board/evidence/slice-1-probes'
  $parts=(& node "$p/logout-probe-setup.mjs" $base) -split ' '
  if ($LASTEXITCODE -ne 0 -or $parts.Length -ne 3) { throw 'Logout setup failed.' }
  & node "$p/logout-closes-stream.probe.mjs" $base @parts
  exit $LASTEXITCODE
} finally {
  if (!$board.HasExited) { Stop-Process -Id $board.Id }
}
