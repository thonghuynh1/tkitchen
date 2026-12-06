---
repo: F:/MyWork/tkitchen
slice: 3
parent_tickets: [03-waiter-reads-and-replies]
covers_decisions: [D36, D37]
status: closed
labels: [ready-for-agent]
---

## Parent

- Wayfinder map: `.scratch/waiter-board/map.md`
- Slice: 3
- Originating ticket and slice promise: `.scratch/waiter-board/wayfinder/03-waiter-reads-and-replies.md#slice-3--the-waiter-answers-on-the-card`

## What to build

Members can tell the waiter apart and read every label at a glance. A waiter entry shows a `waiter` badge. Each ping's label is styled for `sending…`, `received`, `thinking…`, `replied`, `not delivered · Retry` and `not answered · <reason> · Retry`. Covers the UI parts of **D36** (badge) and **D37** (label copy, reason, Retry on `not_answered`).

## Implementation map

### Accepted decisions (carry verbatim)

- **D36**: the UI shows a "waiter" badge on waiter entries (shadcn `Badge`; styling left to the implementer).
- **D37**: label copy and icons are left to the implementer. Every status is visible, `not_answered` shows its reason, and both `not_delivered` and `not_answered` show Retry. Retry calls the existing `POST /v1/cards/:id/messages/:entryId/waiter-retry` through `retryWaiterPing` (`src/lib/board-api.ts:169`). The server branch for `not_answered` is issue 19; this issue only renders and calls it.

### Current code (Base `ab279b0`)

- `src/components/card-chat-panel.tsx:35-70` `EntryRow`:
  - It shows `@waiter` `Badge` when `entry.mentionsWaiter`.
  - It shows plain spans for `sending`, `received` and `not_delivered`, with the Retry button `aria-label="Retry waiter ping"`.
  - Issue 15 adds plain text for the new statuses.
- Badge component: `src/components/ui/badge.tsx` (shadcn). `@radix-ui/*` only from `src/components/ui/`.
- Retry result: `retryWaiterPing` returns `{ ok: true } | { ok: false, error }`. **Required edit**: accept `{ ok: true, status: "sending" | "received" }` (the body from issue 19). The UI still waits for the `waiter_status` frame to change the label.

### Callers of changed symbols

- `EntryRow` and the `CardChatPanel` props are **required edits**.
- `retryWaiterPing` (`src/app.tsx:356`) is a **required edit** (it parses the new body).

### Mechanics left to implementer

Label copy, icons, colours and badge variant. Keep the `aria-label` values below stable for tests.

## Acceptance criteria

- [x] A waiter entry shows the badge, and a person's entry does not
  - Run: `npx vitest run modules/board-http/tests/web-e2e.test.ts`
  - Test: existing `web-e2e.test.ts` → add `waiter entry has the waiter badge`
  - Expected: the published waiter entry's row contains an element with `data-testid="waiter-badge"` and the text `waiter`. A member's entry row has none.
  - Fails when: the badge keys on text instead of `authorId === "waiter"`.
- [x] Every label renders, including the reason
  - Test: same file → `every waiter label renders`
  - Expected: `waiter_status` frames at increasing rev for one ping produce, in turn: `sending`, `received`, `thinking`, `replied`, `not_answered` with reason `waiter timed out`, and `not_delivered`.
    - The label element `data-testid="waiter-label"` shows distinct text for each.
    - The `not_answered` one contains `waiter timed out`.
    - Retry (`aria-label="Retry waiter ping"`) is present only for `not_answered` and `not_delivered`.
  - Fails when: a status renders empty, or Retry is missing on `not_answered`.
- [x] Retry on `not answered` calls the route and accepts the new body
  - Test: same file → `retry on not answered posts waiter-retry`
  - Expected: clicking Retry on a `not_answered` label sends one `POST …/waiter-retry`. A `202 { ok: true, status: "received" }` reply shows no error. The label changes only when the following frame arrives.
  - Fails when: the client treats `status: "received"` as an error, or changes the label without a frame.
- [x] The repo gate stays green
  - Run: `npm run verify`
  - Expected: it passes.

## Blocked by

- Local: `14-waiter-reply-entries.md`. It provides waiter entries with `authorId: "waiter"` on the wire. Consumer: `EntryRow` badge. Proof: the badge AC uses a real published waiter entry.
- Local: `15-waiter-label-reason-and-rev.md`. It provides the parsed `{ status, reason?, rev }` labels and frames. Consumer: `EntryRow` label. Proof: the label AC drives real `waiter_status` frames through the page's stream.

## Comments

QA review of `4f2ac7d`: **verdict: fail**. The browser criteria passed (12 independent checks, six label screenshots, and 10 checked-in Chromium tests). `npm run verify` failed its test stage twice, with the clean-tree test timing out on both runs. The issue 18 commit did not edit checker configuration; the incoming issue 14 commit `5865260` changed `.oxfmtrc.json` without an approval trailer. See [QA review and evidence](../../../.verification-evidence/issue-18-waiter-replies-look-right/qa18/review.md).

QA re-review of `3cc549695e06637d3c0f6ff9ed05e0948f22a91c`: **verdict: fail**. Chromium passed all 11 independent assertions with six label screenshots, and all 10 checked-in web E2E tests passed using Chromium Headless Shell. The exact `npm run verify` failed twice at the test stage; both attempts hit the default browser's DevTools startup deadline, while the clean-tree test passed. Issue 18 and its repair changed no checker config. The inherited issue 14 formatter change still has no approval trailer. See [re-review and evidence](../../../.verification-evidence/issue-18-waiter-replies-look-right/qa18-recheck/review.md).

QA round 2 at `c0b19fe798b1f79fe8be7ace2b1ac506224deb20`: **verdict: pass**. Fresh exact `npm run verify` passed (285 tests, 25 simulations, and the web build), and Chromium passed all 11 independent assertions with six fresh label screenshots. The repair changes test timing and teardown only. The inherited issue 14 formatter change still lacks a trailer and is noted separately. See [round 2 review and evidence](../../../.verification-evidence/issue-18-waiter-replies-look-right/qa18-round-2/review.md).
