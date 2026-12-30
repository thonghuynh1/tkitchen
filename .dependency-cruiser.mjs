const MODULES = "modules";
const INTERNALS = `^${MODULES}/[^/]+/[^/]+/`;
const TESTS = `^${MODULES}/[^/]+/tests/`;
const TESTING = `^${MODULES}/testing/`;
const TESTING_ENTRY = `^${MODULES}/[^/]+/testing[.]ts$`;
const WEB = "(^|/)src/";
const PURE_LIB = "^modules/[^/]+/lib/(?!adapters/)";
const PURE_ENTRY = "^modules/[^/]+/index\\.ts$";
const NODE_SIDE = "^modules/[^/]+/(adapters\\.ts$|lib/adapters/)";
const DETERMINISTIC_BUILTINS = "^(node:)?crypto$";

const WEB_ENTRY = `^${MODULES}/[^/]+/web[.]ts$`;

const config = {
  forbidden: [
    {
      from: { pathNot: `^${MODULES}/` },
      name: "entry-points-only-from-app",
      severity: "error",
      to: { path: INTERNALS },
    },
    {
      from: { path: `^${MODULES}/([^/]+)/`, pathNot: TESTS },
      name: "entry-points-only-across-modules",
      severity: "error",
      to: { path: INTERNALS, pathNot: `^${MODULES}/$1/` },
    },
    {
      from: { path: `^${MODULES}/([^/]+)/tests/` },
      name: "tests-through-entry-points",
      severity: "error",
      to: { path: INTERNALS, pathNot: `^${MODULES}/$1/tests/` },
    },
    {
      from: { pathNot: TESTS },
      name: "tests-folder-is-private",
      severity: "error",
      to: { path: TESTS },
    },
    {
      from: { pathNot: [TESTS, TESTING] },
      name: "testing-only-from-tests",
      severity: "error",
      to: { path: TESTING },
    },
    {
      from: { path: TESTING },
      name: "testing-is-pure",
      severity: "error",
      to: { path: `^${MODULES}/`, pathNot: TESTING },
    },
    {
      from: { pathNot: [TESTS, TESTING_ENTRY] },
      name: "testing-entry-only-from-tests",
      severity: "error",
      to: { path: TESTING_ENTRY },
    },
    {
      from: { path: String.raw`\.test\.ts$`, pathNot: [TESTS, "^scripts/tests/", "^deploy/", "^src/tests/"] },
      name: "tests-only-in-tests-folders",
      severity: "error",
      to: {},
    },
    {
      from: { pathNot: WEB },
      name: "web-is-private",
      severity: "error",
      to: { path: "^src/" },
    },
    {
      from: { path: [WEB, WEB_ENTRY] },
      name: "web-never-imports-node",
      severity: "error",
      to: { dependencyTypes: ["core"] },
    },
    {
      from: { path: WEB },
      name: "web-reaches-app-through-web-entries",
      severity: "error",
      to: { path: `^${MODULES}/`, pathNot: WEB_ENTRY },
    },
    {
      from: { path: `^${MODULES}/`, pathNot: [NODE_SIDE, TESTS, TESTING] },
      name: "modules-import-no-npm",
      severity: "error",
      to: { dependencyTypes: ["npm"], dependencyTypesNot: ["type-only"] },
    },
    {
      from: {},
      name: "no-undeclared-dependencies",
      severity: "error",
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown", "unknown", "undetermined"] },
    },
    {
      from: {},
      name: "no-circular",
      severity: "error",
      to: { circular: true },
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
      name: "radix-only-in-components-ui",
      comment: "Only the generated shadcn components import Radix primitives.",
      severity: "error",
      from: { pathNot: "^src/components/ui/" },
      to: { path: "(^|/)@radix-ui/" },
    },
    {
      name: "simulations-live-in-sim",
      comment: "Simulation files live under sim/ at the root.",
      severity: "error",
      from: { path: String.raw`\.sim\.ts$`, pathNot: "^sim/" },
      to: {},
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
    parser: "swc",
    enhancedResolveOptions: {
      conditionNames: ["import", "require", "node", "default", "types"],
      exportsFields: ["exports"],
      extensions: [".ts", ".tsx", ".mjs", ".js", ".cjs"],
      mainFields: ["module", "main"],
    },
    exclude: { path: ["^scripts/tests/fixtures/", String.raw`\.d\.[cm]?ts$`] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    webpackConfig: { fileName: ".dependency-cruiser.aliases.mjs" },
  },
};

export default config;
