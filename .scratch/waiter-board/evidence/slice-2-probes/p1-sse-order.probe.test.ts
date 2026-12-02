import { expect, it } from "vitest";
import { createThread, openSse, readJson, recordProp, stringProp } from "./http-fixture.ts";

it.each(["root", "reply"])("P1 %s: message_created/sending precedes waiter_status/received on the wire", async (kind) => {
  const { cookie, post } = await createThread();
  let parentId: string | null = null;
  if (kind === "reply") {
    const root = await post({ text: "original root", orderSlip: "p1-original-root" });
    expect(root.status).toBe(201);
    parentId = stringProp(recordProp(await readJson(root), "message"), "id");
  }
  const stream = await openSse(cookie);
  try {
    const response = await post({ text: "@waiter hi", orderSlip: "p1-mention-slip", parentId });
    expect(response.status).toBe(201);
    const message = recordProp(await readJson(response), "message");
    expect(message.parentId).toBe(parentId);
    const observed = [];
    // These are the only two chat frames expected; never sort or reconstruct their order.
    for (let i = 0; i < 2; i++) {
      const frame = await stream.nextFrame(1500);
      if (frame === null) break;
      console.log(frame.raw);
      if (frame.kind === "message_created") {
        const created = recordProp(frame.data, "message");
        expect(created.id).toBe(message.id);
        expect(created.parentId).toBe(parentId);
        observed.push([frame.kind, recordProp(created, "waiter").status]);
      } else {
        expect(frame.data.entryId).toBe(message.id);
        observed.push([frame.kind, frame.data.status]);
      }
    }
    expect(observed).toEqual([["message_created", "sending"], ["waiter_status", "received"]]);
  } finally {
    await stream.close();
  }
});
