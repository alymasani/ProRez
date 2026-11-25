import { describe, expect, it } from "vitest";
import { classifyOverlap, findOverlaps, normalizeEmployerName, normalizeSourceUrl, type SourceIdentity } from "./overlaps";

const src = (provider: string, boardToken: string, boardUrl: string, employerName: string | null = null, region: string | null = null): SourceIdentity =>
  ({ provider, boardToken, boardUrl, employerName, region });

describe("source overlap checker", () => {
  it("normalizes URLs: scheme, www, host case, trailing slash, query and fragment", () => {
    expect(normalizeSourceUrl("http://WWW.Example.com/Careers/?utm=x#top")).toBe("example.com/Careers");
    expect(normalizeSourceUrl("https://example.com/Careers")).toBe("example.com/Careers");
    expect(normalizeSourceUrl("ftp://example.com/")).toBeNull();
    expect(normalizeSourceUrl("not a url")).toBeNull();
  });

  it("normalizes employer names without inventing matches", () => {
    expect(normalizeEmployerName("Benevity, Inc.")).toBe("benevity");
    expect(normalizeEmployerName("Jobber Technologies Ltd")).toBe("jobber");
    expect(normalizeEmployerName("AB")).toBe("");
    expect(normalizeEmployerName(null)).toBe("");
  });

  it("same provider identity is a confirmed duplicate; another Lever region is a distinct board", () => {
    expect(classifyOverlap(src("greenhouse", "acme", "https://job-boards.greenhouse.io/acme"), src("greenhouse", "ACME", "https://boards.greenhouse.io/acme"))).toBe("confirmed_duplicate");
    expect(classifyOverlap(src("lever", "acme", "https://jobs.lever.co/acme"), src("lever", "acme", "https://jobs.eu.lever.co/acme", null, "eu"))).toBe("same_employer_distinct_board");
  });

  it("equivalent URLs are confirmed duplicates even with different tokens", () => {
    expect(classifyOverlap(src("company_site", "acme.com/careers", "https://www.acme.com/careers/"), src("company_site", "acme.com/careers/", "http://acme.com/careers?src=x"))).toBe("confirmed_duplicate");
  });

  it("distinct Workday career sites of one tenant are never duplicates", () => {
    const a = src("workday", "workday.wd5/workday", "https://workday.wd5.myworkdayjobs.com/workday");
    const b = src("workday", "workday.wd5/workday_early_career", "https://workday.wd5.myworkdayjobs.com/workday_early_career");
    expect(classifyOverlap(a, b)).toBe("same_employer_distinct_board");
    const other = src("workday", "acme.wd3/careers", "https://acme.wd3.myworkdayjobs.com/careers");
    expect(classifyOverlap(a, other)).toBeNull();
  });

  it("two career pages on one host are probable (not confirmed) duplicates", () => {
    expect(classifyOverlap(
      src("company_site", "www.cnrl.com/careers/careers-with-canadian-natural", "https://www.cnrl.com/careers/careers-with-canadian-natural"),
      src("company_site", "www.cnrl.com/careers/student-opportunities", "https://www.cnrl.com/careers/student-opportunities"),
    )).toBe("probable_duplicate");
  });

  it("cross-provider overlap requires a matching employer name; similar names do not match", () => {
    const ats = src("ashby", "benevity", "https://jobs.ashbyhq.com/benevity", "Benevity");
    expect(classifyOverlap(ats, src("company_site", "benevity.com/join-the-team", "https://benevity.com/join-the-team", "Benevity Inc."))).toBe("cross_provider_overlap");
    expect(classifyOverlap(ats, src("company_site", "x.com/careers", "https://x.com/careers", "Benevity Labs"))).toBeNull();
    expect(classifyOverlap(ats, src("company_site", "x.com/careers", "https://x.com/careers", null))).toBeNull();
    // Same provider, different tokens, same name: distinct boards are left alone.
    expect(classifyOverlap(ats, src("ashby", "benevity-eu", "https://jobs.ashbyhq.com/benevity-eu", "Benevity"))).toBeNull();
  });

  it("findOverlaps excludes self and orders by severity", () => {
    const me = src("company_site", "acme.com/careers", "https://acme.com/careers", "Acme");
    const list = [
      { ...src("ashby", "acme", "https://jobs.ashbyhq.com/acme", "Acme"), id: "1" },
      { ...src("company_site", "acme.com/students", "https://acme.com/students"), id: "2" },
      { ...me, id: "self" },
    ];
    expect(findOverlaps(me, list, (o) => o.id === "self").map((o) => [o.kind, o.other.id])).toEqual([
      ["probable_duplicate", "2"],
      ["cross_provider_overlap", "1"],
    ]);
  });
});
