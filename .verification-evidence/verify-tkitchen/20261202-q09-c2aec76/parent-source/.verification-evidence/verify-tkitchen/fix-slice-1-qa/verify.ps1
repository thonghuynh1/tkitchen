$ErrorActionPreference='Stop'
$E=$PSScriptRoot.Replace('\','/')
$After='C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0'
$Before='C:/GitRepos/worktrees/tkitchen/tstack-3e3b87b7'
$Source='C:/Hackathon/tkitchen'
$J='C:/Users/920287/.pi/agent/tstack/tstack.db'
$W='C:/Hackathon/tstack/app/worker.ts'
$Formal='C:/Hackathon/hackathon-grill-me/dist/formal/cli.js'
$P='.scratch/waiter-board/evidence/slice-1-probes'
$Summary="$E/results.log"
function Worker { & node --disable-warning=ExperimentalWarning --experimental-strip-types $W --journal $J @args }
function Result($line) { $line | Tee-Object -FilePath $Summary -Append }
function Inbox {
  $reply=Worker check
  if ($LASTEXITCODE -ne 0 -or ($reply | ConvertFrom-Json).message -ne $null) {
    $reply | Tee-Object -FilePath "$E/inbox.json"; throw 'Mailbox requires manual processing.'
  }
}
function Check($tag,$cmd,$cwd=$After) {
  Push-Location $cwd
  try {
    Worker run-check '--timeout' 300 '--' $cmd *> "$E/$tag.log"
    $code=$LASTEXITCODE
    Result "$tag exit=$code $cmd"
    if (!(Select-String -Quiet -LiteralPath "$E/$tag.log" -SimpleMatch '"exitCode":')) { throw "Tstack did not record $tag. See $E/$tag.log" }
    Inbox
  } finally { Pop-Location }
}
function Vitest($tag,$argsText,$cwd=$After) { Check $tag "node node_modules/vitest/vitest.mjs run $argsText" $cwd }
function RequireHead($root,$head) {
  if ((git -C $root rev-parse HEAD) -ne $head -or (git -C $root status --porcelain -uno)) { throw "Unexpected source identity at $root" }
}
RequireHead $After '3f301e4c30457c605f6183afaacb75e70d50002b'
RequireHead $Before 'f0d0db51077cddbfba4db1371f169abc446e97b1'
Result "Node $(node -v); base $Before; treatment $After"
$i=0
(Get-Content "$After/.tstack/checks.json" -Raw | ConvertFrom-Json).required | ForEach-Object { $i++; Check ('gate-'+$i+'-'+$_.name) $_.run }
if (!(Test-Path "$E/node_modules")) { New-Item -ItemType Junction -Path "$E/node_modules" -Target "$After/node_modules" | Out-Null }
$raw=Get-Content "$After/$P/chat-history-first-open.probe.test.ts" -Raw
$lo=Get-Content "$Source/.verification-skills/verify-tkitchen/scripts/journeys/waiter-board.mjs" -Raw
Copy-Item "$Source/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs" "$E/fake-github-fetch.mjs"
foreach ($phase in @('before','after')) {
  $root=if($phase -eq 'before'){$Before}else{$After}
  $cfg="$E/$phase-vitest.config.mts"
  "export default {test:{root:'$E',include:['$phase-*.probe.test.ts'],testTimeout:60000}};" | Set-Content $cfg
  $raw.Replace($Source,$root) | Set-Content "$E/$phase-history.probe.test.ts"
  $run="$E/run-logout.ps1"
  Vitest "$phase-fb1" "--config $cfg history" $root
  Check "$phase-fb2-logout" "pwsh -NoProfile -File $run $root $E $phase" $root
  Check "$phase-fb4" "pwsh -NoProfile -File $E/repeat-web.ps1 $root $E $phase" $root
  $beforeChat='    await alicePage.waitForText("Card H");'
  $last=$raw.IndexOf($beforeChat)
  if ($last -lt 0) { throw 'Could not locate FB5 checkpoint.' }
  $memberCheck=@'
    await ownerPage.waitFor(`document.querySelector('[data-testid="member-github:2"]') !== null`);
    const name = await ownerPage.evaluate(`document.querySelector('[data-testid="member-github:2"] button')?.getAttribute('aria-label')`);
    console.log('Idle member removal label:', name);
    expect(name).toBe('Remove alice');
'@
  ($raw.Substring(0,$last + $beforeChat.Length)+"`n"+$memberCheck+"`n  }, 60_000);`n});`n").Replace($Source,$root).Replace('FB-1 probe: opening a card chat shows its whole history','FB-5: owner can name an idle member').Replace('a live message that arrives before the first open does not hide earlier history','owner sees the login before Alice sends any chat') | Set-Content "$E/$phase-member.probe.test.ts"
  Vitest "$phase-fb5" "--config $cfg member" $root
  Push-Location $root
  try {
    git grep -nE 'timingSafeEqual|Buffer\.' HEAD -- ':(glob)modules/*/lib/*.ts' *> "$E/$phase-fb6.log"
    Result "$phase-fb6 grep_exit=$LASTEXITCODE (1=none)"
  } finally { Pop-Location }
  Check "$phase-fb3-guard" "pwsh -NoProfile -File $E/guard.ps1 $root $E $phase" $root
}
Vitest 'after-focused' 'modules/board-http/tests/live-chat.test.ts modules/live modules/identities modules/board-http/tests/auth.test.ts modules/board-http/tests/cards.test.ts modules/export'
$lo.Replace('const REPO = resolve(HERE, "..", "..", "..", "..");',"const REPO = '$After';").Replace('join(HERE, "..", "fake-github-fetch.mjs")','join(HERE, "fake-github-fetch.mjs")') | Set-Content "$E/waiter-board.mjs"
Check 'after-journey' "node $E/waiter-board.mjs $E/after-journey"
& "$E/prepare-expiry.ps1" $After $E
Vitest 'after-fb2-expiry' "--config $E/after-vitest.config.mts expiry"
Check 'formal-model' "node $Formal .scratch/waiter-board/model/model.mjs"
Check 'formal-sweep' 'set DST_SEEDS=2000&& node node_modules/vitest/vitest.mjs run --config vitest.sim.config.ts sim/board.sim.ts'
foreach($seed in @(1,7,42,1234,99999,'42-repeat')) {
  $n=([string]$seed).Split('-')[0]
  $trace="$E/trace-$seed.jsonl"
  Check "formal-dst-$seed" "set DST_SEED=$n&& set DST_TRACE_OUT=$trace&& node node_modules/vitest/vitest.mjs run --config vitest.sim.config.ts sim/board.sim.ts"
  Check "formal-trace-$seed" "node $Formal .scratch/waiter-board/model/model.mjs --trace $trace"
}
Get-FileHash "$E/trace-42.jsonl","$E/trace-42-repeat.jsonl" | Format-List | Out-File "$E/formal-replay-hashes.log"
RequireHead $After '3f301e4c30457c605f6183afaacb75e70d50002b'
RequireHead $Before 'f0d0db51077cddbfba4db1371f169abc446e97b1'
Result 'Batch complete.'
