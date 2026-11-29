---
repo: C:/Hackathon/tkitchen
slice: 1
parent_tickets: [01-board-and-card-chat]
covers_decisions: [D1, D7, D12, D13, D14, D16, D17, D18]
status: open
labels: [ready-for-human]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 1
- Originating ticket & slice promise: `.scratch/waiter-board/wayfinder/01-board-and-card-chat.md#slice-1--board-and-card-chat`

## What to build

Human smoke verification of Slice 1 on the home PC behind the real Cloudflare Named Tunnel (`https://board.<domain>`, no Cloudflare Access policy in front) with a real GitHub OAuth App and two real GitHub accounts. Automated tests cannot prove real GitHub OAuth credentials, Cloudflare Tunnel HTTPS forwarding, or two-person browser UX over the public internet.

## Implementation map

- **Setup (one-time on home PC)**:
  1. In Cloudflare Zero Trust → *Networks → Tunnels*, route `board.<your-domain>` → `http://127.0.0.1:3000` (with **no** Cloudflare Access policy blocking friends). An agent can do this through the Cloudflare API MCP server declared in `.pi/mcp.json` (`cloudflare` → `https://mcp.cloudflare.com/mcp`; sign in once with `pi mcp login cloudflare -l`; the OAuth grant needs Cloudflare Tunnel Write and DNS Write):
     1. `GET /accounts/{account_id}/cfd_tunnel` to reuse an existing tunnel, else `POST /accounts/{account_id}/cfd_tunnel` with `{ "name": "tkitchen-board", "config_src": "cloudflare" }`.
     2. `PUT /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations` with ingress `[{ "hostname": "board.<your-domain>", "service": "http://127.0.0.1:3000" }, { "service": "http_status:404" }]`.
     3. `POST /zones/{zone_id}/dns_records` with a proxied `CNAME` `board` → `<tunnel_id>.cfargotunnel.com`.
     4. `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/token`, then on the home PC run `cloudflared service install <token>` (the token is a secret: never commit it or paste it into a card).
     - Done 2026-11-29 for `board.ailau.org` on the home PC (see **Hosts** below). Access is not enabled on the account.
     5. Check that no Access application covers `board.<your-domain>` (`GET /accounts/{account_id}/access/apps`), and after `tkitchen board` starts, `GET .../cfd_tunnel/{tunnel_id}/connections` shows live connectors.
  2. Create a GitHub OAuth App with Authorization callback URL = `https://board.<your-domain>/v1/auth/github/callback`.
  3. Set `TKITCHEN_BOARD_PUBLIC_URL=https://board.<your-domain>`, `TKITCHEN_BOARD_OWNER_GITHUB_ID=<your numeric GitHub id>`, `TKITCHEN_GITHUB_CLIENT_ID`, and `TKITCHEN_GITHUB_CLIENT_SECRET`.
- **Run**: `npm run build:web && tkitchen board --public-url https://board.<your-domain>`
- **Hosts**: one tunnel per machine, so no tunnel identity is ever copied between machines. Each token is created on its own machine and stays in `~/.cloudflared/`. The proxied `board.ailau.org` CNAME points at exactly one tunnel: the machine hosting right now.

  | Host | Tunnel | Id | Token |
  | --- | --- | --- | --- |
  | alpha (home PC) | `tkitchen-board-alpha` | `eb4f30b2-d694-48c9-8838-69e260122004` | `~/.cloudflared/tkitchen-board-alpha.token` |
  | beta (second laptop) | `tkitchen-board-beta` | not created yet | `~/.cloudflared/tkitchen-board-beta.token` |

  - **Set up beta** (once, on the second laptop, in Pi with the `cloudflare` MCP signed in): ask the agent to "set up tunnel tkitchen-board-beta for this machine". It creates the tunnel with `config_src: cloudflare`, sets the same ingress as alpha, downloads `cloudflared.exe` to `~/.cloudflared/bin/`, and saves the token to `~/.cloudflared/tkitchen-board-beta.token` without printing it. It leaves DNS alone. The laptop also needs its own `.env` (same OAuth App) and `npm install && npm run build:web`.
  - **Switch host** (ask the agent to "host the board from beta", or from alpha): `PATCH /zones/{zone_id}/dns_records/{record_id}` on the `board` CNAME with `content: <tunnel_id>.cfargotunnel.com`, then check that `GET .../cfd_tunnel/{tunnel_id}/connections` lists connectors. Stop the old host's `cloudflared` first; each machine keeps its own `board.db`, so cards do not follow the switch.
  - **Host**: `npm run host` (`deploy/host-board.ts`) starts the board and this machine's tunnel together; set `TKITCHEN_BOARD_HOST_NAME=alpha` or `beta` in that machine's `.env`. Ctrl+C stops both, and if either stops the other is stopped too. By hand it is `npm run board` plus `~/.cloudflared/bin/cloudflared.exe tunnel --no-autoupdate run --token-file ~/.cloudflared/tkitchen-board-<alpha|beta>.token`.
  - **Lost machine**: `DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}` for that machine's tunnel only (after `DELETE .../connections`); the other host keeps working.

## Acceptance criteria

- [ ] Two real GitHub users sign in over `https://board.<domain>`, join via invite link, move cards, chat live with `@waiter` autocomplete, and see instant revocation on removal / Close sharing
  - Run: Manual two-browser test (owner account + friend/secondary GitHub account) against `https://board.<your-domain>`
  - Test: HITL smoke
  - Expected:
    1. Owner signs in with GitHub, creates a card, and copies the `https://board.<your-domain>/invite/<token>` link.
    2. Second GitHub user opens the link, signs in with GitHub, sees the card on their board, chats live (including typing `@` to insert `@waiter `), and moves the card column.
    3. Owner removes the second user (or clicks **Close sharing**): the card vanishes from the second user's board and their open chat closes immediately without refreshing; re-opening the old invite link shows an invalid/expired message.
    4. Owner creates a fresh invite link and confirms the second user can join again.
    5. Owner deletes (soft-deletes) the card and confirms it disappears live while `kitchen.db` remains untouched.
  - Fails when: GitHub OAuth callback mismatches, cookies fail over HTTPS tunnel, SSE disconnects through Cloudflare Tunnel, or removal does not stop the second user's open chat immediately.

## Blocked by

- Local: `04-board-dst-and-model-conformance.md`
- Local: `05-board-web-ui.md`
