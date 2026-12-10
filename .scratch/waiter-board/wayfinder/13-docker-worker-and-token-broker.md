# Local Docker worker, sandbox boundary & token broker

Type: grilling
Status: open
Blocked by: 11 (replaces `LocalTerminalPiRunner` behind the `WorkerRunner` port once the board runs plans end-to-end)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md). Graduated 2026-12-09 from Mimer architecture transfer (`my-home/learn/mimer-architecture/04-memory/learning-records/0007-tkitchen-architecture-plan.md`).

## Question

How do we swap `LocalTerminalPiRunner` (Slice 5) for disposable local Docker containers (`docker run --rm`) on the host laptop while enforcing real secret and workspace isolation?

- **`DockerWorkerRunner` behind `WorkerRunner`:** Spawn `docker run --rm --cpus=2 --memory=4g` from a slow-changing base image (Node / .NET / Playwright / Claude Code) with **no host home-folder or `~/.ssh` mounts**, talking back to `tkitchen` over `http://host.docker.internal:<port>` using only the per-run `RUN_TOKEN`.
- **Control-plane token broker (fixes Mimer's Key Vault leak):** Keep the GitHub App private key and ADO credentials strictly inside `tkitchen` (never inside the container). `tkitchen` mints and hands the container only a short-lived, single-repo-scoped GitHub token on demand, and proxies synchronous ADO PBI reads + screenshots (with project-boundary and SSRF URL checks) so workers need zero Azure Boards permissions.
- **Clean-room verification:** Enforce fresh session + clean checkout (`rm -rf` / fresh `--rm` container) for `verifier`, `reviewer`, and Playwright Tester runs so `.gitignore` leftovers (`.env`, stale builds, local DBs) cannot produce false greens.
- **Circuit breakers & crash recovery (Slice 5 hardening):**
  - Per-card/host failure cooldown (`BackOffAfterFailure`, e.g. 15m) so a broken token/model cannot burn-loop failing containers.
  - Soft claim budget inside a hard container kill timeout (e.g. 80m / 120m) so in-flight work isn't `SIGKILL`ed mid-PR.
  - Heartbeat / container-health polling so a `SIGKILL`ed container's SQL locks are released automatically, paired with per-substep commits.
- **Cloudflare Tunnel + Access boundary (host laptop v1):** Verify `Cf-Access-Authenticated-User-Email` (via Access JWT) as `Kind = Human` on external tunnel traffic while keeping `/v1/tk/...` worker endpoints loopback/Docker-bridge only (`Kind = Agent`).

## Slice when resolved

A card's Dev step and Playwright verification run inside disposable `docker run --rm` containers on the host laptop with zero host secrets mounted, short-lived repo-scoped GitHub tokens brokered by `tkitchen`, and automatic lock release on `docker kill`.

## Comments

- From the ticket 10 grill (D89, 2026-12-10): the failure rules (setup failure pauses all workers, 3 failed runs in a row pause a card, note at 30 min, kill at 2 h) are built once in the dispatcher by ticket 10. This ticket's "Circuit breakers" item shrinks to `DockerWorkerRunner` reporting the same signals (ended, exit code, error text) through `docker wait`, `docker logs` and `docker kill`. Local terminal and Docker stay two selectable runners. This machine cannot run Docker (WSL blocked by group policy, virtualization off; grounding GROUND-041), so this ticket needs another host or an IT change.
