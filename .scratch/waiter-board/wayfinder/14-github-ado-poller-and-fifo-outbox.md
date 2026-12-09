# GitHub & ADO reconciliation poller, PR ownership & FIFO outbox

Type: grilling
Status: open
Blocked by: 11 (plan runner phase 6: external GitHub/ADO loop after the board runs plans end-to-end)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Graduated 2026-12-09 from Mimer architecture transfer (`my-home/learn/mimer-architecture/04-memory/learning-records/0007-tkitchen-architecture-plan.md`).

## Question

How does `tkitchen` own external GitHub and Azure DevOps state reliably without losing events across laptop restarts or hitting GitHub rate limits?

- **Startup + periodic reconciliation poller:** Keep `tkitchen` Triggers for instant chat-kanban UX, and add a startup + periodic GitHub poller that writes raw PR/merge/review facts into SQLite so `nextActions(facts)` always converges even when the host laptop was asleep or restarted during a PR merge.
- **Rate-limit & cache hygiene (fixes Mimer's GitHub gaps):** Inspect `Retry-After` and `X-RateLimit-Remaining`, use REST `ETag` (`304 Not Modified`) before GraphQL batching, and expire installation/board caches without requiring a restart.
- **Control-Plane Gravity on PRs & threads:** `tkitchen` owns PR creation (stamping `AB#<workItemId>` and recording PR metadata in SQLite) and review-thread replies (verifying thread-to-PR ownership) — **never holding a SQLite transaction open across an external GitHub/ADO HTTP call** (fixing Mimer's `OpenStepPullRequest` bug).
- **Per-card FIFO SQL outbox for ADO writes:** Queue ADO state/assignee/link updates inside the same SQLite transaction as the card/plan transition and drain them in strict per-card `Sequence` order with exponential backoff retries — so ADO outages never block board actions and concurrent workers never overwrite PBI states backwards.
- **Crash-safe external idempotency:** Embed hidden HTML markers (`<!-- tkitchen:card=X;step=Y -->`) when creating external GitHub issues/PRs so crash-retries recover existing items instead of creating duplicates.

## Slice when resolved

Merging a PR while `tkitchen` is offline is detected on restart via the reconciliation poller, advances the card via `nextActions`, and updates the linked ADO PBI state in strict FIFO order with zero duplicate PRs/issues and zero open SQLite transactions during HTTP I/O.
