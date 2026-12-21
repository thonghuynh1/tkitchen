import type { CdpSession, UiAction, UiClickable, UiDiscovery, UiPropSpec, UiScrollable } from "./types.ts";
import { setTimeout as sleep } from "node:timers/promises";

const LCG_MULT = 1_664_525;
const LCG_INC = 1_013_904_223;
const UINT32_MOD = 4_294_967_296;
const ONE = 1;
const ZERO = 0;
const RELOAD_CUTOFF = 0.06;
const VIEWPORT_CUTOFF = 0.16;
const SCROLL_CUTOFF = 0.28;
const RELOAD_DELAY_MS = 320;
const VIEWPORT_DELAY_MS = 80;
const SCROLL_DELAY_MS = 50;
const CLICK_DELAY_MS = 90;
const SELECT_DELAY_MS = 120;
const TYPE_DELAY_MS = 70;
const WAIT_DELAY_MS = 120;
const SCROLL_RANGE = 320;
const HALF = 0.5;
const TEXT_SUFFIX_SPAN = 900;
const TEXT_SUFFIX_BASE = 100;

const SAMPLE_TEXTS = [
  "Ship waiter board slice",
  "Fix edge case #42",
  "Check live SSE update",
  "Review PR feedback",
  "Smoke test card",
] as const;

interface ViewportControl {
  readonly baseHeight: number;
  readonly baseWidth: number;
  readonly recordViewport: (width: number) => void;
}

function createRng(seed: number): () => number {
  let state = Math.abs(Math.trunc(seed)) % UINT32_MOD;
  return () => {
    state = (state * LCG_MULT + LCG_INC) % UINT32_MOD;
    return state / UINT32_MOD;
  };
}

function pickRandom<Item>(items: readonly Item[], rand: () => number): Item | null {
  if (items.length === ZERO) {
    return null;
  }
  return items[Math.floor(rand() * items.length)] ?? null;
}

function mouseParams(entries: readonly (readonly [string, number | string])[]): Readonly<Record<string, unknown>> {
  return Object.fromEntries(entries);
}

async function runViewportAction(params: {
  readonly breakpoints: readonly number[];
  readonly cdp: CdpSession;
  readonly rand: () => number;
  readonly viewport: ViewportControl;
}): Promise<UiAction> {
  const width =
    pickRandom([...params.breakpoints, params.viewport.baseWidth], params.rand) ?? params.viewport.baseWidth;
  await params.cdp.send("Emulation.setDeviceMetricsOverride", {
    deviceScaleFactor: ONE,
    height: params.viewport.baseHeight,
    mobile: false,
    width,
  });
  params.viewport.recordViewport(width);
  await sleep(VIEWPORT_DELAY_MS);
  return { label: `Viewport ${String(width)}x${String(params.viewport.baseHeight)}`, type: "SetViewport" };
}

function scrollDelta(axis: "can-scroll" | "fixed", rand: () => number): number {
  if (axis === "can-scroll") {
    return Math.round((rand() - HALF) * SCROLL_RANGE);
  }
  return ZERO;
}

async function runScrollAction(cdp: CdpSession, scrollBox: UiScrollable, rand: () => number): Promise<UiAction> {
  const deltaX = scrollDelta(scrollBox.axisX, rand);
  const deltaY = scrollDelta(scrollBox.axisY, rand);
  await cdp.send(
    "Input.dispatchMouseEvent",
    mouseParams([
      ["deltaX", deltaX],
      ["deltaY", deltaY],
      ["type", "mouseWheel"],
      ["x", scrollBox.posX],
      ["y", scrollBox.posY],
    ]),
  );
  await sleep(SCROLL_DELAY_MS);
  return { label: `Scroll (${String(deltaX)}, ${String(deltaY)})`, type: "Scroll" };
}

async function runSelectAction(cdp: CdpSession, element: UiClickable, rand: () => number): Promise<UiAction> {
  const idx = Math.floor(rand() * element.optionsCount);
  await cdp.evalJson(
    `const sel = document.elementFromPoint(${String(element.posX)}, ${String(element.posY)}); if (sel && sel.tagName === 'SELECT') { sel.selectedIndex = ${String(idx)}; sel.dispatchEvent(new Event('change', { bubbles: true })); }`,
  );
  await sleep(SELECT_DELAY_MS);
  return { label: `Select #${String(idx)} on ${element.text || "select"}`, type: "Select" };
}

async function dispatchClick(cdp: CdpSession, posX: number, posY: number): Promise<void> {
  await cdp.send(
    "Input.dispatchMouseEvent",
    mouseParams([
      ["type", "mouseMoved"],
      ["x", posX],
      ["y", posY],
    ]),
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    mouseParams([
      ["button", "left"],
      ["clickCount", ONE],
      ["type", "mousePressed"],
      ["x", posX],
      ["y", posY],
    ]),
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    mouseParams([
      ["button", "left"],
      ["clickCount", ONE],
      ["type", "mouseReleased"],
      ["x", posX],
      ["y", posY],
    ]),
  );
}

async function runTypeAction(cdp: CdpSession, element: UiClickable, rand: () => number): Promise<UiAction> {
  const baseText = pickRandom(SAMPLE_TEXTS, rand) ?? SAMPLE_TEXTS[ZERO];
  const suffix = Math.floor(rand() * TEXT_SUFFIX_SPAN + TEXT_SUFFIX_BASE);
  const text = `${baseText} ${String(suffix)}`;
  await cdp.send("Input.insertText", { text });
  await sleep(TYPE_DELAY_MS);
  return { label: `Type "${text}" into <${element.tag}>`, type: "Type" };
}

async function runElementAction(cdp: CdpSession, element: UiClickable, rand: () => number): Promise<UiAction> {
  if (element.kind === "select" && element.optionsCount > ONE) {
    return runSelectAction(cdp, element, rand);
  }
  await dispatchClick(cdp, element.posX, element.posY);
  if (element.kind === "input") {
    return runTypeAction(cdp, element, rand);
  }
  await sleep(CLICK_DELAY_MS);
  return { label: `Click <${element.tag}> "${element.text}"`, type: "Click" };
}

function shouldSkipClickable(spec: UiPropSpec, item: UiClickable): boolean {
  if (!spec.skipClick) {
    return false;
  }
  return spec.skipClick(item);
}

async function runClickOrWait(params: {
  readonly cdp: CdpSession;
  readonly clickables: readonly UiClickable[];
  readonly rand: () => number;
  readonly spec: UiPropSpec;
}): Promise<UiAction> {
  const eligible = params.clickables.filter((item) => !shouldSkipClickable(params.spec, item));
  const picked = pickRandom(eligible, params.rand);
  if (picked !== null) {
    return runElementAction(params.cdp, picked, params.rand);
  }
  await sleep(WAIT_DELAY_MS);
  return { label: "Wait", type: "Wait" };
}

async function runScrollOrClick(params: {
  readonly cdp: CdpSession;
  readonly discovered: UiDiscovery;
  readonly rand: () => number;
  readonly roll: number;
  readonly spec: UiPropSpec;
}): Promise<UiAction> {
  if (params.roll < SCROLL_CUTOFF) {
    const scrollBox = pickRandom(params.discovered.scrollables, params.rand);
    if (scrollBox !== null) {
      return runScrollAction(params.cdp, scrollBox, params.rand);
    }
  }
  return runClickOrWait({
    cdp: params.cdp,
    clickables: params.discovered.clickables,
    rand: params.rand,
    spec: params.spec,
  });
}

async function performUiAction(params: {
  readonly cdp: CdpSession;
  readonly discovered: UiDiscovery;
  readonly rand: () => number;
  readonly spec: UiPropSpec;
  readonly viewport: ViewportControl;
}): Promise<UiAction> {
  const roll = params.rand();
  if (roll < RELOAD_CUTOFF) {
    await params.cdp.send("Page.reload", { ignoreCache: false });
    await sleep(RELOAD_DELAY_MS);
    return { label: "Reload page", type: "Reload" };
  }
  if (roll < VIEWPORT_CUTOFF && params.discovered.breakpoints.length > ZERO) {
    return runViewportAction({
      breakpoints: params.discovered.breakpoints,
      cdp: params.cdp,
      rand: params.rand,
      viewport: params.viewport,
    });
  }
  return runScrollOrClick({
    cdp: params.cdp,
    discovered: params.discovered,
    rand: params.rand,
    roll,
    spec: params.spec,
  });
}

export { createRng, performUiAction };
export type { ViewportControl };
