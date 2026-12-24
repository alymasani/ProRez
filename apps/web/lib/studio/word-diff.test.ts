import { describe, expect, it } from "vitest";
import { wordDiff } from "./word-diff";

describe("wordDiff", () => {
  it("marks only the words that change", () => {
    expect(wordDiff("Build and maintain the test pipeline", "Built the test pipeline")).toEqual([
      { kind: "removed", text: "Build and maintain" }, { kind: "added", text: "Built" }, { kind: "same", text: "the test pipeline" },
    ]);
  });
  it("gives up on lines that are mostly different", () => {
    expect(wordDiff("Built dashboards in Power BI", "Led a team of four through a product launch")).toBeNull();
    expect(wordDiff("", "New line")).toBeNull();
  });
});
