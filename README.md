# tkitchen

The kitchen takes orders from many sources, routes each to the stations that handle it, and records what each station did. One kitchen runs per machine. v1 watches git only. See `CONTEXT.md` for the language and `.scratch/tkitchen-v1/plan.md` for what the kitchen owns.

## Install on a machine

You need Node 22.19 or newer, git, and the GitHub CLI (`gh`) on the machine.

1. Get the code and link the `tkitchen` command. Clone this repo, then from the repo root run `pnpm install --frozen-lockfile`. Run `pnpm link` if you want the command on your PATH. Every command below names the script and its path, so pick the path that matches how you got the code.
2. Create `~/.tkitchen/config.json`. List each repo the kitchen watches on this machine.

```json
{
  "repos": [{ "name": "x", "path": "F:/r/x", "remote": "origin", "forge": "github", "bases": { "B": "C" } }],
  "roundMinutes": 15
}
```

`remote` defaults to `origin` and `forge` defaults to `github`. Set `"forge": "none"` for a repo that `gh` cannot read (for example a private repo reached only over SSH): the kitchen then never runs `gh` for it and takes bases from `bases` and your reflog only, so a teammate branch you never checked out needs an entry in `bases`. `roundMinutes` defaults to 15. The kitchen reads the file at every Round, so an edit takes effect without a restart of the task itself. 3. Check that git and `gh` act as you on this machine. Run `gh auth status` and fix any sign-in problem it reports. The scheduled task runs as you at sign-in, so it uses your git and `gh` credentials. 4. Register the sign-in task. From the repo root, run `powershell -NoProfile -File deploy/windows/install-task.ps1`. The task is named `tkitchen`. It starts `tkitchen serve` when you sign in. The 15-minute rhythm lives inside `serve`. 5. To restart the kitchen, end the running task and start it again. Run `schtasks /End /TN tkitchen`, then run `schtasks /Run /TN tkitchen`. 6. To remove the task, run `powershell -NoProfile -File deploy/windows/uninstall-task.ps1`. The script succeeds when no task is registered, so you can run it twice.

To inspect the task definition without registering it, run `powershell -NoProfile -File deploy/windows/install-task.ps1 -Export <path>`. The command writes the task XML to `<path>` and registers nothing.

## Waiter judge host setup

The waiter board's judge runs a bare Pi SDK session on the host and answers each `@waiter` ping by calling its one tool, `decide`. Set it up once per host.

1. Install the Pi SDK at the pinned version. tkitchen depends on `@earendil-works/pi-coding-agent` 1.7.0 (and `typebox` 1.3.27); `pnpm install --frozen-lockfile` installs exactly those. You also need a checkout of `my-pi`, which carries the account extension that registers the Claude bridge providers. On this machine that checkout is `C:/my-pi` (the machine this setup was first proven on used `F:/MyWork/my-pi`; use the path on your host).
2. Log in to Claude through `pi-claude-bridge`. The bridge profiles live in `~/.pi/agent/claude-profiles.json`; the second profile is provider `claude-bridge-2`. Log in with `CLAUDE_CONFIG_DIR` set to that profile's folder, for example `claude auth login` with `CLAUDE_CONFIG_DIR` pointing at `~/.claude-personal`.
3. Set the judge env vars in `.env` (see `.env.example`). `TKITCHEN_JUDGE_MODEL` is required and has no fallback. Set it to exactly this value on this host:

```
TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-sonnet-5-5
TKITCHEN_JUDGE_EXTENSIONS=C:/my-pi/extensions/account.ts;C:/my-pi/node_modules/pi-claude-bridge/src/index.ts
```

The model runs at the `medium` thinking level. The judge adapter sets that itself through the Pi SDK's `thinkingLevel: "medium"` option on `createAgentSession`, so the env value stays a plain provider/model ref with no thinking-level suffix and no extra env var. Join `TKITCHEN_JUDGE_EXTENSIONS` entries with `;` on Windows (`path.delimiter` on the host). Those two extension files are the only ones the bare judge session loads: no skills, prompt templates, context files, packages, or MCP tools.

The optional caps fall back when unset or invalid:

- `TKITCHEN_JUDGE_MAX_PARALLEL` (default 1): live judge sessions on this host.
- `TKITCHEN_JUDGE_MAX_PER_HOUR` (default 10): judge session starts per card per hour.
- `TKITCHEN_JUDGE_TIMEOUT_S` (default 180): seconds from a session's start to its judgment.

4. Check the setup without sending a prompt, then run one real fixture card:

```
TKITCHEN_JUDGE_MODEL=claude-bridge-2/claude-sonnet-5-5 node --env-file-if-exists=.env scripts/judge-probe.ts
```

Judge transcripts are kept, like chat transcripts, under `~/.tkitchen/sessions/judge/` (the `sessions/judge` folder inside the kitchen home). They stay on this machine only and are never deleted automatically.

Upgrade note: every tkitchen process on the host (`board`, `serve`, and `notices`) must run this build. Older builds' `notices` rejects judge Dispositions, so upgrade all of them together.
