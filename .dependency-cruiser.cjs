const MODULE_INTERNALS = "^modules/[^/]+/(lib|tests)/";
const PURE_LIB = "^modules/[^/]+/lib/(?!adapters/)";
const PURE_ENTRY = "^modules/[^/]+/index\\.ts$";
const NODE_SIDE = "^modules/[^/]+/(adapters\\.ts$|lib/adapters/)";
const DETERMINISTIC_BUILTINS = "^(node:)?crypto$";

module.exports = {
  forbidden: [
    {
      name: "entry-points-only-across-modules",
      comment: "A module reaches another module only through its index.ts or adapters.ts.",
      severity: "error",
      from: { path: "^modules/([^/]+)/" },
      to: { path: MODULE_INTERNALS, pathNot: "^modules/$1/" },
    },
    {
      name: "entry-points-only-from-outside",
      comment: "The package entry, scripts, the sim and the deploy tests reach a module only through its entries.",
      severity: "error",
      from: { pathNot: "^modules/" },
      to: { path: MODULE_INTERNALS },
    },
    {
      name: "module-tests-through-own-entry",
      comment: "A module's tests use its index.ts or adapters.ts, never its lib.",
      severity: "error",
      from: { path: "^modules/([^/]+)/tests/" },
      to: { path: "^modules/$1/lib/" },
    },
    {
      name: "tests-folder-is-private",
      comment: "Production code in a module never imports that module's tests.",
      severity: "error",
      from: { path: "^modules/([^/]+)/(?!tests/)" },
      to: { path: "^modules/$1/tests/" },
    },
    {
      name: "pure-lib-imports-no-node",
      comment: "Outside lib/adapters a module's lib uses no Node built-in except deterministic hashing.",
      severity: "error",
      from: { path: PURE_LIB },
      to: { dependencyTypes: ["core"], pathNot: DETERMINISTIC_BUILTINS },
    },
    {
      name: "pure-lib-imports-no-adapters",
      comment: "Outside lib/adapters a module's lib never reaches any adapters; it uses contracts.",
      severity: "error",
      from: { path: PURE_LIB },
      to: { path: NODE_SIDE },
    },
    {
      name: "index-stays-pure",
      comment: "A module's index.ts exports contracts and pure operations only; Node code goes behind adapters.ts.",
      severity: "error",
      from: { path: PURE_ENTRY },
      to: { path: "^modules/[^/]+/lib/adapters/|^modules/[^/]+/adapters\\.ts$" },
    },
    {
      name: "web-never-imports-node",
      comment: "Browser code (src and any module web.ts) reaches no Node built-in.",
      severity: "error",
      from: { path: "^src/|^modules/[^/]+/web\\.ts$" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "web-reaches-modules-through-web-entry-only",
      comment: "Browser code reaches a module only through its web.ts, never its index.ts or adapters.ts.",
      severity: "error",
      from: { path: "^src/" },
      to: { path: "^modules/", pathNot: "^modules/[^/]+/web\\.ts$" },
    },
    {
      name: "testing-only-from-tests",
      comment: "The testing module holds helpers for tests; production code never imports it.",
      severity: "error",
      from: { pathNot: ["^modules/[^/]+/tests/", "^modules/testing/"] },
      to: { path: "^modules/testing/" },
    },
    {
      name: "radix-only-in-components-ui",
      comment: "Only the generated shadcn components import Radix primitives.",
      severity: "error",
      from: { pathNot: "^src/components/ui/" },
      to: { path: "(^|/)@radix-ui/" },
    },
    {
      name: "tests-live-in-tests-folders",
      comment: "A test file lives in a module's tests, the checker suites, or beside the deploy scripts.",
      severity: "error",
      from: { path: String.raw`\.test\.ts$`, pathNot: ["^modules/[^/]+/tests/", "^scripts/tests/", "^deploy/"] },
      to: {},
    },
    {
      name: "simulations-live-in-sim",
      comment: "Simulation files live under sim/ at the root.",
      severity: "error",
      from: { path: String.raw`\.sim\.ts$`, pathNot: "^sim/" },
      to: {},
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-undeclared-dependencies",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown", "unknown", "undetermined"] },
    },
    {
      name: "no-unresolvable-imports",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^scripts/tests/fixtures/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { extensions: [".ts", ".tsx", ".mjs", ".js", ".cjs"], mainFields: ["module", "main"] },
  },
};
