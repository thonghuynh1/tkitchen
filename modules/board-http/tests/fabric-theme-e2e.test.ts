import { expect, it } from "vitest";
import { runFabricThemeParityTest } from "./fabric-theme-e2e-helpers.ts";

const ZERO_TOGGLES = 0;
const ONE_TOGGLE = 1;

it(
  "live iframe storage sync, reload persistence, single toggle, and Dynamic Fabric theme parity evidence capture",
  { timeout: 120_000 },
  async () => {
    expect.hasAssertions();
    const outcome = await runFabricThemeParityTest();
    const expectedDarkParity = {
      iframeDarkAttr: "dark",
      iframeToggleCount: ZERO_TOGGLES,
      iframeWorkspaceBg: "rgb(24, 24, 22)",
      outerBodyBg: "rgb(24, 24, 22)",
      outerDarkAttr: "dark",
      outerHasDarkClass: true,
      outerToggleCount: ONE_TOGGLE,
      storedMode: "dark",
    };
    expect(outcome.lightParity).toStrictEqual({
      iframeDarkAttr: "",
      iframeToggleCount: ZERO_TOGGLES,
      iframeWorkspaceBg: "rgb(239, 238, 233)",
      outerBodyBg: "rgb(239, 238, 233)",
      outerDarkAttr: null,
      outerHasDarkClass: false,
      outerToggleCount: ONE_TOGGLE,
      storedMode: null,
    });
    expect(outcome.darkParity).toStrictEqual(expectedDarkParity);
    expect(outcome.domReadyTheme).toStrictEqual({
      bodyBg: "rgb(24, 24, 22)",
      dataTheme: "dark",
      hasDarkClass: true,
    });
    expect(outcome.reloadedParity).toStrictEqual(expectedDarkParity);
    expect(outcome.evidenceSaved).toStrictEqual({ dark: true, light: true });
  },
);
