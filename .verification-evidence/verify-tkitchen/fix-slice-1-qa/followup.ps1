$ErrorActionPreference='Stop'
$E=$PSScriptRoot.Replace('\','/')
$After='C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0'
$Before='C:/GitRepos/worktrees/tkitchen/tstack-3e3b87b7'
$W='C:/Hackathon/tstack/app/worker.ts'
$J='C:/Users/920287/.pi/agent/tstack/tstack.db'
function Worker { & node --disable-warning=ExperimentalWarning --experimental-strip-types $W --journal $J @args }
function Check($tag,$cmd,$cwd=$After) {
  Push-Location $cwd
  try {
    Worker run-check '--timeout' 300 '--' $cmd *> "$E/$tag.log"
    $code=$LASTEXITCODE
    "$tag exit=$code $cmd" | Tee-Object -FilePath "$E/followup-results.log" -Append
    if (!(Select-String -Quiet -LiteralPath "$E/$tag.log" -SimpleMatch '"exitCode":')) {throw "Unrecorded $tag"}
    $reply=Worker check
    if($LASTEXITCODE -ne 0 -or ($reply | ConvertFrom-Json).message -ne $null){ $reply | Set-Content "$E/inbox.json"; throw 'Mailbox pending.' }
  } finally { Pop-Location }
}
$delay=@'
    await ownerPage.evaluate(`(() => {
      const fetchBefore = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await fetchBefore(input, init);
        if (input === '/v1/cards' && init?.method === 'POST' && JSON.parse(init.body).title === 'Card A') {
          await new Promise(resolve => setTimeout(resolve, 600));
        }
        return response;
      };
    })()`);
'@
$anchor='    await ownerPage.focusAndType("#new-card-title", "Card A");'
foreach($phase in @('before','after')) {
  $root=if($phase -eq 'before'){$Before}else{$After}
  $cfg="$E/$phase-vitest.config.mts"
  Check "$phase-fb2-logout-retry" "pwsh -NoProfile -File $E/run-logout.ps1 $root $E $phase-retry" $root
  $raw=Get-Content "$root/modules/board-http/tests/web-e2e.test.ts" -Raw
  if (([regex]::Matches($raw, [regex]::Escape($anchor))).Count -ne 1) { throw 'Unexpected FB4 anchor.' }
  $raw=$raw.Replace('resolve(import.meta.dirname, "..", "..", "..")',"'$root'")
  $raw=$raw.Replace('"../../','"'+$root+'/modules/').Replace('"../adapters.ts"','"'+$root+'/modules/board-http/adapters.ts"').Replace('"../index.ts"','"'+$root+'/modules/board-http/index.ts"')
  $raw.Replace($anchor,$delay+"`n"+$anchor) | Set-Content "$E/$phase-race.probe.test.ts"
  Check "$phase-fb4-delayed" "node node_modules/vitest/vitest.mjs run --config $cfg $phase-race -t switching" $root
  Check "$phase-fb3-focused" "pwsh -NoProfile -File $E/guard-focused.ps1 $root $E $phase" $root
}
Check 'formal-model-mutants' 'node C:/Hackathon/hackathon-grill-me/dist/formal/cli.js .scratch/waiter-board/model/model.mjs --mutants .scratch/waiter-board/model/mutants.mjs'
