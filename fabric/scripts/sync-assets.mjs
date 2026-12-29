import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const PUBLIC_ROOT = path.join(REPO_ROOT, "fabric", "public");
const BOARD_SRC = path.join(REPO_ROOT, "dist", "web");
const PROJECTIONS_CANDIDATES = [
  env.FABRIC_CODE_VIEWER_WEB ?? "",
  path.resolve(REPO_ROOT, "..", "code-viewer", "dist", "web"),
];

function copyClean(src, dst) {
  if (existsSync(dst)) {
    rmSync(dst, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });
  }
  mkdirSync(path.dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true });
}

function findProjectionsWeb() {
  for (const candidate of PROJECTIONS_CANDIDATES) {
    if (candidate !== "" && existsSync(path.join(candidate, "projections.html"))) {
      return candidate;
    }
  }
  return null;
}

if (!existsSync(path.join(BOARD_SRC, "index.html"))) {
  throw new Error(`Missing tkitchen web build at ${BOARD_SRC}. Run 'pnpm run build:web' first.`);
}

copyClean(BOARD_SRC, path.join(PUBLIC_ROOT, "board"));
console.log(`Synced board UI -> ${path.join(PUBLIC_ROOT, "board")}`);

const projSrc = findProjectionsWeb();
if (projSrc === null) {
  console.log(
    "Skipped projections UI (code-viewer/dist/web not found; set FABRIC_CODE_VIEWER_WEB if located elsewhere).",
  );
} else {
  copyClean(projSrc, path.join(PUBLIC_ROOT, "projections"));
  console.log(`Synced projections UI -> ${path.join(PUBLIC_ROOT, "projections")}`);
}
