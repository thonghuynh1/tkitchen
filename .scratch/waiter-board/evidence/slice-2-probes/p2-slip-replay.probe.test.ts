import { expect, it } from "vitest";
import { createThread, queryBoard, readJson, recordProp } from "./http-fixture.ts";

it.each([
  ["wrong parentId type", { text: "@waiter changed", parentId: 123 }],
  ["missing text", {}],
])("P2 %s: replay returns the original message without inserting rows", async (_case, changed) => {
  const orderSlip = "p2-original-slip";
  const { post } = await createThread();
  const original = await post({ text: "@waiter original", orderSlip });
  expect(original.status).toBe(201);
  const { waiter, ...originalEntry } = recordProp(await readJson(original), "message");
  expect(waiter).not.toBeNull();
  const initialMessages = queryBoard("SELECT * FROM messages ORDER BY id");
  const initialLetters = queryBoard("SELECT entry_id FROM waiter_delivery ORDER BY entry_id");
  expect(initialMessages).toHaveLength(1);
  expect(initialLetters).toHaveLength(1);
  const replay = await post({ ...changed, orderSlip });
  const body = await readJson(replay);
  console.log({ status: replay.status, body });
  expect(queryBoard("SELECT * FROM messages ORDER BY id")).toEqual(initialMessages);
  expect(queryBoard("SELECT entry_id FROM waiter_delivery ORDER BY entry_id")).toEqual(initialLetters);
  expect(replay.status).toBe(200);
  // The delivery status may legitimately advance between requests.
  expect(body).toEqual({ ok: true, message: expect.objectContaining(originalEntry) });
});
