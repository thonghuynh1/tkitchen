$ErrorActionPreference='Stop'
$w='C:/Hackathon/tstack/app/worker.ts'
$j='C:/Users/920287/.pi/agent/tstack/tstack.db'
$ev=$PSScriptRoot
$prior='40ce500f15315ea5d11f2ba739ddedac76ec6594'
$temp=Join-Path $env:TEMP ('q08-unfixed-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $temp | Out-Null
function Check-Inbox {
  $delivery=node --experimental-strip-types $w --journal $j check
  $delivery
  if ($LASTEXITCODE -ne 0 -or $delivery -ne '{"message":null}') { throw 'Inspect inbox delivery before continuing.' }
}
try {
  git archive --format=tar --output="$temp/base.tar" $prior modules package.json
  if($LASTEXITCODE){throw 'archive failed'}
  tar.exe -xf "$temp/base.tar" -C $temp
  if($LASTEXITCODE){throw 'extract failed'}
  Copy-Item dist "$temp/dist" -Recurse
  $cmd='node "'+$ev+'/mailbox-probe.mjs" "'+$temp+'" unfixed'
  node --experimental-strip-types $w --journal $j run-check --timeout 35 -- $cmd 2>&1 | Tee-Object -FilePath "$ev/baseline.log"
  $rc=$LASTEXITCODE
  Check-Inbox
  if ($rc -ne 2) { throw "Expected original production failure (exit 2), got $rc" }
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force
}
$cmd='node "'+$ev+'/mailbox-probe.mjs" . repaired'
node --experimental-strip-types $w --journal $j run-check --timeout 35 -- $cmd 2>&1 | Tee-Object -FilePath "$ev/treatment.log"
$rc=$LASTEXITCODE
Check-Inbox
exit $rc
