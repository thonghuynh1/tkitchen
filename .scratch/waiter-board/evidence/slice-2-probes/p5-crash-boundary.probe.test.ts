import { expect, it } from "vitest";
import { crashAfterKitchenWrite, createThread, kitchenStore, queryBoard } from "./http-fixture.ts";

it("P5 after-kitchen-write crash leaves one event and an unmodified pending letter before restart", async () => {
  const { post } = await createThread();
  const fault = crashAfterKitchenWrite();
  let atBoundary: ReturnType<typeof queryBoard> | undefined;
  fault.afterInsert = () => {
    atBoundary = queryBoard("SELECT status, attempts FROM waiter_delivery");
  };
  const response = await post({ text: "@waiter hi", orderSlip: "p5-crash-slip" });
  await response.text(); // The response itself is not the crash oracle.
  expect(fault.crashed).toBe(true);
  expect(atBoundary).toEqual([{ status: "pending", attempts: 0 }]);
  expect(kitchenStore.listTriggers({ source: "board" })).toHaveLength(1);
  const beforeRestart = queryBoard("SELECT status, attempts FROM waiter_delivery");
  console.log({ atBoundary, beforeRestart });
  expect(beforeRestart).toEqual(atBoundary);
});
