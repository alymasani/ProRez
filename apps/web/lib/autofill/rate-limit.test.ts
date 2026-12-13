import { describe, expect, it } from "vitest";
import { createFailureBrake } from "./rate-limit";

describe("pairing failure brake", () => {
  it("blocks after the limit of failures inside the window and reopens when the window ends", () => {
    const b = createFailureBrake({ limit: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) { expect(b.blocked(1_000 + i)).toBe(false); b.fail(1_000 + i); }
    expect(b.blocked(2_000)).toBe(true);
    expect(b.blocked(60_999)).toBe(true);
    expect(b.blocked(61_000)).toBe(false);
  });
  it("does not count successful attempts (only fail() counts)", () => {
    const b = createFailureBrake({ limit: 1, windowMs: 60_000 });
    for (let i = 0; i < 5; i++) expect(b.blocked(10 + i)).toBe(false);
    b.fail(20);
    expect(b.blocked(21)).toBe(true);
  });
});
