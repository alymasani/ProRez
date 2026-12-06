import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { authorLogArgs, countAuthors } from "./git-authors";

describe("git authorship hint", () => {
  it("finds history for a root-relative path even when run from a subdirectory (regression: reported 'no history')", () => {
    const root = mkdtempSync(path.join(tmpdir(), "prorez-authors-"));
    const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=a@example.test", ...a], { cwd, encoding: "utf8" });
    g(root, "init", "-q"); mkdirSync(path.join(root, "apps", "web"), { recursive: true });
    writeFileSync(path.join(root, "apps", "web", "a.ts"), "1"); g(root, "add", "."); g(root, "commit", "-qm", "one");
    const sub = path.join(root, "apps", "web");
    expect(countAuthors(g(sub, ...authorLogArgs("HEAD", "apps/web/a.ts")))).toEqual([["Ada", 1]]);
    expect(countAuthors(g(sub, "log", "--format=%an", "HEAD", "--", "apps/web/a.ts"))).toEqual([]); // the old, broken form
  });
  it("counts authors and tolerates no output", () => { expect(countAuthors("A\nB\nA\n")).toEqual([["A", 2], ["B", 1]]); expect(countAuthors(null)).toEqual([]); });
});
