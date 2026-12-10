import { describe, expect, it } from "vitest";
import { M12_POSTINGS } from "../studio/benchmark-fixtures";
import { FRESH_GENERATE_SYSTEM, FRESH_GENERATE_SYSTEM_V2, FRESH_PROMPT_VERSION_V2, freshGeneratePrompt, freshSystemV2, v2SkillBody } from "./fresh-generation";
import { loadSkill, withSkill } from "../studio/writing-skills";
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
    for (const s of ["Direct relevance", "Transferable significance", "Strength", "Never present a mechanism without the accomplishment it served", "copied exactly", "the skill below is for wording and style only"]) expect(FRESH_GENERATE_SYSTEM_V2).toContain(s);
  });

  it("v2 omits the deterministic requirements digest; v1 keeps it (default unchanged)", () => {
    expect(freshGeneratePrompt(args)).toContain("<job_requirements>");
    expect(freshGeneratePrompt({ ...args, requirementsDigest: false })).not.toContain("<job_requirements>");
    expect(freshGeneratePrompt({ ...args, requirementsDigest: false })).toContain("<job_posting>");
    expect(FRESH_GENERATE_SYSTEM).not.toBe(FRESH_GENERATE_SYSTEM_V2);
  });

  it("v2 assembly has no contradictory counts, length or selection rules (the skill is wording-only); v1 assembly is unchanged", async () => {
    const skill = await loadSkill("resume-writer");
    expect(skill).toMatch(/One line is ideal/);
    const sys = freshSystemV2(skill);
    for (const bad of [/One line is ideal/, /2–3 projects/, /3–4 bullets/, /Rank by that/, /Follow the skill above for selection/, /Choosing what to include/, /drop the rest rather than shrinking/]) expect(sys).not.toMatch(bad);
    for (const keep of ["## Writing bullets", "## Non-negotiables", "## Skills", "Does it fit on one or two lines"]) expect(v2SkillBody(skill)).toContain(keep);
    expect(sys).toContain("never more than two");
    expect(withSkill(FRESH_GENERATE_SYSTEM, "resume-writer", skill)).toMatch(/One line is ideal[\s\S]*Follow the skill above for selection/);
  });

  it("v2.1 states the owner's general principles without naming any employer, industry rule or bullet allocation", () => {
    for (const s of ["industry and mission", "Alternatives", "Distinguish familiarity from practical experience", "debugging, testing, maintainability, code review, monitoring, collaboration", "its purpose or the problem it solved", "collectively repeat", "Transferable evidence never satisfies a required qualification", "TEAM WORK (personal scope unconfirmed)"]) expect(FRESH_GENERATE_SYSTEM_V2).toContain(s);
    expect(FRESH_GENERATE_SYSTEM_V2).not.toMatch(/fintech|payments?|backend role|\d+\s*bullets?/i);
  });
});
