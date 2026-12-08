import { describe, expect, it } from "vitest";
import { M12_POSTINGS } from "../studio/benchmark-fixtures";
import { FRESH_GENERATE_SYSTEM, FRESH_GENERATE_SYSTEM_V2, FRESH_PROMPT_VERSION_V2, freshGeneratePrompt } from "./fresh-generation";
import { interpretJob } from "./job";
import { PROMPT_VERSIONS } from "./config";
import { TRUTH_RULES } from "./prompts";

const job = M12_POSTINGS[0].job;
const args = { evidenceText: "E1 | employment | Engineer\n  A1: Built a service", job, interp: interpretJob(job), educationSummary: "", pageTarget: 1, space: { lines: 38, entryHeaderLines: 2, charsPerLine: 120 }, plan: [] };

describe("revised direct-generation prompt (resume-fresh-v2, prepared; not the default)", () => {
  it("keeps the truth rules and names no employer, project or preferred accomplishment", () => {
    expect(FRESH_GENERATE_SYSTEM_V2).toContain(TRUTH_RULES);
    expect(FRESH_GENERATE_SYSTEM_V2).not.toMatch(/affirm|atco|soar|kalman|apogee|static-fire|power automate/i);
    expect(FRESH_PROMPT_VERSION_V2).not.toBe(PROMPT_VERSIONS.freshGenerate);
  });

  it("separates relevance, transferable significance and strength, and supersedes the skill's counts and one-line preference", () => {
    for (const s of ["Direct relevance", "Transferable significance", "Strength", "Never present a mechanism without the accomplishment it served", "copied exactly", "takes precedence over any counts or one-line preference in the skill"]) expect(FRESH_GENERATE_SYSTEM_V2).toContain(s);
  });

  it("v2 omits the deterministic requirements digest; v1 keeps it (default unchanged)", () => {
    expect(freshGeneratePrompt(args)).toContain("<job_requirements>");
    expect(freshGeneratePrompt({ ...args, requirementsDigest: false })).not.toContain("<job_requirements>");
    expect(freshGeneratePrompt({ ...args, requirementsDigest: false })).toContain("<job_posting>");
    expect(FRESH_GENERATE_SYSTEM).not.toBe(FRESH_GENERATE_SYSTEM_V2);
  });
});
