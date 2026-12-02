# Host on the second laptop

Type: task
Status: open
Blocked by: 03 (slice 3 accepted)

## Parent

[Waiter board](../map.md). Ledger: [ledger.md](../ledger.md) (D46).

## Question

The user may run the tkitchen host and the board on their second laptop instead of this machine (one place hosts at a time). What must be installed and configured there so the board and its judge work the same way: Pi 1.7.0, a my-pi checkout with pi-claude-bridge, a Claude login, `TKITCHEN_JUDGE_MODEL` / `TKITCHEN_JUDGE_EXTENSIONS`, GitHub OAuth and the public URL? Run slice 3's README host setup there and record what breaks.

## Slice when resolved

A friend's `@waiter` on a card hosted on the second laptop gets a real answer from that laptop's judge.

## Comments

- 2026-12-03 (user, ticket 03 grill, D46): "both hosts" means one place hosts tkitchen and the board; the second laptop can become that place and then hosts both. Slice 3 is accepted on this machine only. Carries A-002 (the laptop can get Pi, my-pi and a login).
