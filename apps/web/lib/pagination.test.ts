import { describe, expect, it } from "vitest";
import { pageNumbers, pageRangeLabel, pageWindow, parsePageParam } from "./pagination";

describe("pagination", () => {
  it("parses page params defensively", () => {
    expect(parsePageParam("3")).toBe(3);
    for (const bad of [undefined, "", "0", "-2", "1.5", "abc", ["2"], "99999999999"]) expect(parsePageParam(bad)).toBe(1);
  });

  it("clamps the page into range and computes the offset", () => {
    expect(pageWindow(1, 0)).toEqual({ page: 1, pages: 1, pageSize: 10, skip: 0 });
    expect(pageWindow(2, 127)).toEqual({ page: 2, pages: 13, pageSize: 10, skip: 10 });
    expect(pageWindow(50, 127).page).toBe(13); // shrunk list: clamp to last page
    expect(pageWindow(4, 30).page).toBe(3);
    expect(pageWindow(0, 30).page).toBe(1);
  });

  it("labels the visible range", () => {
    expect(pageRangeLabel({ page: 2, pageSize: 10, total: 127 }, "boards")).toBe("Showing 11–20 of 127 boards");
    expect(pageRangeLabel({ page: 13, pageSize: 10, total: 127 }, "boards")).toBe("Showing 121–127 of 127 boards");
    expect(pageRangeLabel({ page: 1, pageSize: 10, total: 0 }, "boards")).toBe("No boards");
  });

  it("elides long page lists", () => {
    expect(pageNumbers(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageNumbers(2, 13)).toEqual([1, 2, 3, null, 13]);
    expect(pageNumbers(7, 13)).toEqual([1, null, 6, 7, 8, null, 13]);
    expect(pageNumbers(13, 13)).toEqual([1, null, 12, 13]);
  });
});
