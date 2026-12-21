import type { UiClickable, UiDiscovery, UiScrollable } from "./types.ts";

const ZERO = 0;

const DISCOVER_SCRIPT = `
  const vw = window.innerWidth, vh = window.innerHeight;
  const clickables = [];
  for (const el of document.querySelectorAll('button, a[href], [role="button"], select, input:not([type="hidden"]), textarea')) {
    if (el.disabled || el.readOnly) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    const posX = Math.round(r.left + r.width / 2), posY = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(posX, posY);
    if (!hit || (!el.contains(hit) && !hit.contains(el))) continue;
    const tag = el.tagName.toLowerCase();
    const kind = tag === 'select' ? 'select' : (tag === 'input' || tag === 'textarea' ? 'input' : 'button');
    clickables.push({
      tag, kind, posX, posY,
      text: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 48),
      href: tag === 'a' ? (el.getAttribute('href') || '') : '',
      optionsCount: tag === 'select' ? el.options.length : 0,
    });
  }
  const scrollables = [];
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 80 || r.height < 80 || r.bottom <= 0 || r.top >= vh) continue;
    if (el.scrollHeight > el.clientHeight + 20 || el.scrollWidth > el.clientWidth + 20) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowX + ' ' + st.overflowY)) {
        scrollables.push({
          posX: Math.round(r.left + r.width / 2),
          posY: Math.round(r.top + r.height / 2),
          axisX: el.scrollWidth > el.clientWidth + 20 ? 'can-scroll' : 'fixed',
          axisY: el.scrollHeight > el.clientHeight + 20 ? 'can-scroll' : 'fixed',
        });
      }
    }
  }
  const breakpoints = new Set();
  function walkRules(rules) {
    if (!rules) return;
    for (const rule of Array.from(rules)) {
      if (rule.conditionText) {
        for (const m of rule.conditionText.matchAll(/(?:(?:min|max)-width\\s*:\\s*|width\\s*(?:>=|<=|>|<)\\s*)(\\d+(?:\\.\\d+)?)(px|rem)/g)) {
          const w = Math.round(Number(m[1]) * (m[2] === 'rem' ? 16 : 1));
          if (w >= 480 && w <= 1920) { breakpoints.add(w - 1); breakpoints.add(w); breakpoints.add(w + 1); }
        }
      }
      if (rule.cssRules) walkRules(rule.cssRules);
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try { walkRules(sheet.cssRules); } catch {}
  }
  return { clickables: clickables.slice(0, 80), scrollables: scrollables.slice(0, 12), breakpoints: [...breakpoints] };
`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function strField(rec: Readonly<Record<string, unknown>>, key: string): string {
  const val = rec[key];
  if (typeof val === "string") {
    return val;
  }
  return "";
}

function numField(rec: Readonly<Record<string, unknown>>, key: string): number {
  const val = rec[key];
  if (typeof val === "number") {
    return val;
  }
  return ZERO;
}

function parseClickableKind(raw: string): UiClickable["kind"] {
  if (raw === "input" || raw === "select") {
    return raw;
  }
  return "button";
}

function parseClickables(raw: unknown): UiClickable[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: UiClickable[] = [];
  for (const item of raw) {
    if (isRecord(item)) {
      out.push({
        href: strField(item, "href"),
        kind: parseClickableKind(strField(item, "kind")),
        optionsCount: numField(item, "optionsCount"),
        posX: numField(item, "posX"),
        posY: numField(item, "posY"),
        tag: strField(item, "tag"),
        text: strField(item, "text"),
      });
    }
  }
  return out;
}

function parseAxis(raw: unknown): "can-scroll" | "fixed" {
  if (raw === "can-scroll") {
    return "can-scroll";
  }
  return "fixed";
}

function parseScrollables(raw: unknown): UiScrollable[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: UiScrollable[] = [];
  for (const item of raw) {
    if (isRecord(item)) {
      out.push({
        axisX: parseAxis(item["axisX"]),
        axisY: parseAxis(item["axisY"]),
        posX: numField(item, "posX"),
        posY: numField(item, "posY"),
      });
    }
  }
  return out;
}

function parseBreakpoints(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is number => typeof item === "number");
}

function parseDiscovery(raw: unknown): UiDiscovery {
  if (!isRecord(raw)) {
    return { breakpoints: [], clickables: [], scrollables: [] };
  }
  return {
    breakpoints: parseBreakpoints(raw["breakpoints"]),
    clickables: parseClickables(raw["clickables"]),
    scrollables: parseScrollables(raw["scrollables"]),
  };
}

export { DISCOVER_SCRIPT, parseDiscovery };
