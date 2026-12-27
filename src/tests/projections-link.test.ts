import { expect, it } from "vitest";
import { fetchProjectionsIndex, matchPlanForCard, projectionViewUrl } from "../lib/projections-link.ts";

const ONE = 1;
const TWO = 2;
const FIRST = 0;

it("parses valid projections index items and ignores malformed entries", { timeout: 5000 }, async () => {
  expect.hasAssertions();
  const state = await fetchProjectionsIndex(async () =>
    Response.json({
      items: [
        {
          feature: "tkitchen-plans",
          id: "tkitchen-plans",
          openDecisions: TWO,
          publishState: "draft",
          title: "Plans Lifecycle",
          totalDecisions: TWO,
        },
        { bad: true },
      ],
    }),
  );
  expect(state.available).toBe(true);
  expect(state.plans).toHaveLength(ONE);
  const first = state.plans[FIRST];
  expect(first).toStrictEqual({
    feature: "tkitchen-plans",
    openDecisions: TWO,
    publishState: "draft",
    slug: "tkitchen-plans",
    title: "Plans Lifecycle",
    totalDecisions: TWO,
  });
});

it("matches a card title containing a plan slug or feature name", { timeout: 5000 }, () => {
  expect.hasAssertions();
  const plans = [
    {
      feature: "tkitchen-plans",
      openDecisions: TWO,
      publishState: "draft",
      slug: "tkitchen-plans",
      title: "Plans Lifecycle",
      totalDecisions: TWO,
    },
  ];
  const matched = matchPlanForCard("Review tkitchen-plans decisions", plans);
  expect(matched).not.toBeNull();
  expect(matchPlanForCard("Unrelated card", plans)).toBeNull();
});

it("builds clean same-origin /projections URLs", { timeout: 5000 }, () => {
  expect.hasAssertions();
  expect(projectionViewUrl(null)).toBe("/projections");
  expect(projectionViewUrl("tkitchen-plans")).toBe("/projections?plan=tkitchen-plans");
});
