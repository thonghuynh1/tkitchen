import { describe, expect, it } from "vitest";
import { validateMoves } from "../index.ts";

describe("validateMoves", () => {
  it("validateMoves needs one move per ping", () => {
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "escalate", to: 7, reason: "need a human" },
        ],
        [4, 7],
      ).ok,
    ).toBe(true);
    expect(validateMoves([{ kind: "reply", to: 4, text: "a" }], [4, 7]).ok).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 4, text: "b" },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 9, text: "b" },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 7, text: "   " },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 7, text: "x".repeat(8001) },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
  });
});
