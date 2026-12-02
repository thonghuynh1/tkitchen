param($Root,$E,$Phase)
$ErrorActionPreference='Stop'
Set-Location $Root
$fails=0
for($i=1;$i -le 10;$i++){
  node node_modules/vitest/vitest.mjs run modules/board-http/tests/web-e2e.test.ts *> "$E/$Phase-web-$i.log"
  $code=$LASTEXITCODE
  Write-Output "Run $i exit=$code"
  if ($code -ne 0) { $fails++ }
}
Write-Output "web-e2e failures: $fails/10"
exit [int]($fails -gt 0)
