import { mkdirSync, writeFileSync } from "node:fs";
import type { UiProofReport } from "./types.ts";
import path from "node:path";

const ZERO = 0;
const JSON_INDENT = 2;

const REPORT_STYLES = `
  body { margin: 0; font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; background: #efeee9; color: #1f1e1c; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; background: #1f1e1c; color: #f6f5f0; }
  .badge { padding: 3px 10px; border-radius: 999px; font-weight: 700; font-size: 12px; }
  .badge.pass { background: #1f7a4c; color: #fff; } .badge.fail { background: #b42318; color: #fff; }
  .grid { display: grid; grid-template-columns: 320px 1fr; height: calc(100vh - 48px); }
  aside { border-right: 1px solid #d5d2c8; overflow: auto; background: #f7f6f2; padding: 12px; }
  main { overflow: auto; padding: 16px 20px; }
  .meta { font-size: 12px; color: #57534e; margin-bottom: 10px; }
  .prop-row { display: flex; justify-content: space-between; padding: 5px 8px; border-radius: 6px; margin-bottom: 4px; background: #fff; border: 1px solid #e2dfd6; font-size: 12px; }
  .prop-row.bad { border-color: #d92d20; background: #fef3f2; }
  .step-btn { display: block; width: 100%; text-align: left; padding: 6px 8px; margin-bottom: 4px; border: 1px solid #e2dfd6; background: #fff; border-radius: 6px; cursor: pointer; font-size: 12px; }
  .step-btn.active { border-color: #1f1e1c; background: #ebe8df; font-weight: 600; }
  .step-btn.bad { border-color: #d92d20; background: #fef3f2; color: #912018; }
  .shot { max-width: 100%; border: 1px solid #cfcbc0; border-radius: 8px; background: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.06); }
  pre { background: #fff; border: 1px solid #e2dfd6; border-radius: 6px; padding: 10px; overflow: auto; font-size: 11.5px; }
  .viol-box { background: #fef3f2; border: 1px solid #f04438; border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; color: #7a271a; }
  .filter { margin: 8px 0; display: flex; gap: 6px; }
  .filter button { padding: 4px 8px; border: 1px solid #cfcbc0; background: #fff; border-radius: 6px; cursor: pointer; font-size: 12px; }
  .filter button.on { background: #1f1e1c; color: #fff; }
`;

const REPORT_SCRIPT = `
const R = JSON.parse(document.getElementById("proof-data").textContent);
let onlyBad = false, selected = (R.steps.find((s) => s.violations.length > 0) || R.steps[0] || {}).index ?? 0;
document.getElementById("props").innerHTML = R.properties.map((p) =>
  '<div class="prop-row ' + (p.failed > 0 ? 'bad' : '') + '"><span>' + p.name + '</span><span>' +
  (p.failed > 0 ? 'FAIL (' + p.failed + ')' : 'OK (' + p.triggered + ')') + '</span></div>'
).join("");
function renderSteps() {
  const list = onlyBad ? R.steps.filter((s) => s.violations.length > 0) : R.steps;
  document.getElementById("steps").innerHTML = list.map((s) =>
    '<button class="step-btn ' + (s.index === selected ? 'active ' : '') + (s.violations.length ? 'bad' : '') +
    '" data-i="' + s.index + '">#' + s.index + ' [' + s.elapsedMs + 'ms] ' + s.action.label + '</button>'
  ).join("");
  for (const b of document.querySelectorAll(".step-btn")) {
    b.onclick = () => { selected = Number(b.dataset.i); renderSteps(); renderDetail(); };
  }
}
function renderDetail() {
  const s = R.steps.find((x) => x.index === selected) || R.steps[0];
  if (!s) return;
  const vHtml = s.violations.length ? '<div class="viol-box"><strong>Violations:</strong><br>' +
    s.violations.map((v) => '<code>' + v.property + '</code>: ' + v.detail).join('<br>') + '</div>' : '';
  const imgHtml = s.screenshot ? '<img class="shot" src="data:image/jpeg;base64,' + s.screenshot + '" />' : '<p><em>No screenshot captured for this step.</em></p>';
  document.getElementById("detail").innerHTML =
    '<h3 style="margin-top:0">State #' + s.index + ' - ' + s.action.label + ' (' + s.viewport + ')</h3>' +
    vHtml + imgHtml + '<h4>Extracted State</h4><pre>' + JSON.stringify(s.snap, null, 2) + '</pre>';
}
document.getElementById("fAll").onclick = () => { onlyBad = false; fAll.className = "on"; fBad.className = ""; renderSteps(); };
document.getElementById("fBad").onclick = () => { onlyBad = true; fBad.className = "on"; fAll.className = ""; renderSteps(); };
renderSteps(); renderDetail();
`;

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function statusLabel(violationsCount: number): { readonly badgeClass: string; readonly text: string } {
  if (violationsCount === ZERO) {
    return { badgeClass: "pass", text: "PASS" };
  }
  return { badgeClass: "fail", text: `FAIL (${String(violationsCount)} violation(s))` };
}

function renderProofHtml(report: UiProofReport): string {
  const status = statusLabel(report.violationsCount);
  const embedded = JSON.stringify(report).replaceAll("</", String.raw`<\/`);
  const violatingStepCount = report.steps.filter((step) => step.violations.length > ZERO).length;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>UI Property Proof - ${escapeHtml(status.text)}</title>
<style>${REPORT_STYLES}</style></head><body>
<header>
  <div><strong>UI Property Proof</strong> &middot; ${escapeHtml(report.url)}</div>
  <span class="badge ${status.badgeClass}">${escapeHtml(status.text)}</span>
</header>
<div class="grid">
  <aside>
    <div class="meta">
      <div><strong>OS:</strong> ${escapeHtml(report.platform)} &middot; <strong>Seed:</strong> ${String(report.seed)}</div>
      <div><strong>States:</strong> ${String(report.totalStates)} (${String(report.statesPerSec)}/s) &middot; <strong>Time:</strong> ${String(report.elapsedMs)}ms</div>
      <div><strong>Viewports:</strong> ${escapeHtml(report.viewports.join(", "))}</div>
      <div><strong>Browser:</strong> ${escapeHtml(path.basename(report.browser))}</div>
    </div>
    <h4 style="margin:8px 0 6px">Properties (${String(report.properties.length)})</h4>
    <div id="props"></div>
    <div class="filter">
      <button id="fAll" class="on">All steps (${String(report.steps.length)})</button>
      <button id="fBad">Violations (${String(violatingStepCount)})</button>
    </div>
    <div id="steps"></div>
  </aside>
  <main id="detail"></main>
</div>
<script id="proof-data" type="application/json">${embedded}</script>
<script>${REPORT_SCRIPT}</script></body></html>`;
}

function writeProofArtifacts(
  report: UiProofReport,
  outHtml: string,
): { readonly htmlPath: string; readonly jsonPath: string } {
  const htmlPath = path.resolve(outHtml);
  mkdirSync(path.dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, renderProofHtml(report), "utf8");
  const jsonPath = htmlPath.replace(/\.html$/iu, ".json");
  const lightSteps = report.steps.map(({ screenshot: _shot, ...rest }) => rest);
  writeFileSync(jsonPath, JSON.stringify({ ...report, steps: lightSteps }, null, JSON_INDENT), "utf8");
  return { htmlPath, jsonPath };
}

export { writeProofArtifacts };
