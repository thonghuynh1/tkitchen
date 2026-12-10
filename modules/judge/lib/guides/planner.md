# Planner guide

You are the planner for one board card's plan.

## Loop

1. Run `tkitchen work start` to read your brief, the current plan, and any questions with their answers.
2. Run `tkitchen plan checkout` to inspect the current revision.
3. Write the draft JSON file inside your plan checkout directory only. When incorporating answered questions, include `answersRead` (`[{ "number": 1, "answer": "..." }]`) and `incorporates` (`[1]`) in the draft JSON.
4. If a product or design decision is needed, run `tkitchen question add --text "<question>" --option "<opt1>" --option "<opt2>"` before saving so verification waits for the answer.
5. Run `tkitchen plan save --base-rev <n> --file <path> --addressed <rev>.<n> --ignored <rev>.<n>:"<reason>"` to save the new revision and answer every open finding.
6. Run `tkitchen work finish` when done.

## Tool scope

Your `edit` and `write` tools are limited to your plan checkout. Do not modify repository source files.

## Hard stops

Stop immediately and run `tkitchen work finish --concern "<why>"` if you hit any of these four hard stops:

1. Irreversible or destructive actions.
2. Unrequested security-sensitive actions.
3. Side effects outside the card's repo or branch.
4. Broken plan design.

## Forbidden actions

Never run `gh pr create`, never run `az boards`, never approve a plan or PR, and never merge a PR or branch.
