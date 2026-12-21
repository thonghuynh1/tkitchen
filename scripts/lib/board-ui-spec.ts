import type { UiClickable, UiPropSpec, UiSnapshot } from "../ui-prop/types.ts";

const MOUNT_DEADLINE_MS = 5000;
const EXPECTED_COLUMNS = 3;
const MAX_OVERFLOW_PX = 2;
const ZERO = 0;
const NEG_ONE = -1;

const BOARD_EXTRACT = `
  const board = document.querySelector('section[aria-label="Board"]');
  const authScreen = document.body?.innerText?.includes("Sign in with GitHub") ?? false;
  const cols = Array.from(document.querySelectorAll('[data-testid^="column-"]')).map((col) => {
    const testId = col.getAttribute("data-testid") || "";
    const heading = (col.querySelector("h2")?.textContent ?? "").trim();
    const m = heading.match(/\\((\\d+)\\)\\s*$/);
    const headerCount = m ? Number(m[1]) : -1;
    const cards = Array.from(col.querySelectorAll('[data-card-column]'));
    const mismatchedCol = cards.filter((c) => "column-" + c.getAttribute("data-card-column") !== testId).length;
    return { headerCount, mismatchedCol, renderedCount: cards.length };
  });
  const badCols = cols.filter((c) => c.headerCount !== c.renderedCount || c.mismatchedCol !== 0).length;
  const totalCards = cols.reduce((acc, c) => acc + c.renderedCount, 0);
  const dialogOpen = document.querySelector('[role="dialog"]') !== null;
  const chatOpen = document.querySelector('textarea') !== null;
  const overflowPx = Math.max(
    document.documentElement.scrollWidth,
    document.body ? document.body.scrollWidth : 0,
  ) - window.innerWidth;
  return {
    authScreen,
    badCols,
    boardMounted: board !== null,
    chatOpen,
    columnCount: cols.length,
    dialogOpen,
    overflowPx,
    totalCards,
  };
`;

function readBool(snap: UiSnapshot, key: string): boolean {
  return snap[key] === true;
}

function readNum(snap: UiSnapshot, key: string): number {
  const val = snap[key];
  if (typeof val === "number") {
    return val;
  }
  return NEG_ONE;
}

function skipBoardClick(item: UiClickable): boolean {
  const lowered = item.text.toLowerCase();
  if (lowered.includes("sign out")) {
    return true;
  }
  if (item.href.startsWith("http") || item.href.includes("/v1/auth/")) {
    return true;
  }
  return false;
}

const BOARD_UI_SPEC: UiPropSpec = {
  extractScript: BOARD_EXTRACT,
  properties: [
    {
      check: (snap) => readBool(snap, "boardMounted") && !readBool(snap, "authScreen"),
      kind: "eventually",
      name: "eventuallyLoadsAuthenticatedBoard",
      withinMs: MOUNT_DEADLINE_MS,
    },
    {
      check: (snap) => readNum(snap, "columnCount") === EXPECTED_COLUMNS,
      describe: (snap) => `columnCount=${String(readNum(snap, "columnCount"))}`,
      kind: "always",
      name: "alwaysThreeKanbanColumns",
      when: (snap) => readBool(snap, "boardMounted"),
    },
    {
      check: (snap) => readNum(snap, "badCols") === ZERO,
      describe: (snap) => `badCols=${String(readNum(snap, "badCols"))}`,
      kind: "always",
      name: "columnCountsMatchRenderedCards",
      when: (snap) => readBool(snap, "boardMounted") && readNum(snap, "columnCount") === EXPECTED_COLUMNS,
    },
    {
      check: (snap) => readNum(snap, "overflowPx") <= MAX_OVERFLOW_PX,
      describe: (snap) => `overflowPx=${String(readNum(snap, "overflowPx"))}`,
      kind: "always",
      name: "noHorizontalPageOverflow",
      when: (snap) => readBool(snap, "boardMounted"),
    },
    {
      check: (snap) => !readBool(snap, "authScreen"),
      kind: "always",
      name: "neverFallsBackToAuthScreen",
    },
  ],
  skipClick: skipBoardClick,
};

export { BOARD_UI_SPEC };
