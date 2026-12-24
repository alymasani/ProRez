import { describe, expect, it } from "vitest";
import { analyzeRequirements } from "../recommend/engine";
import { seniority } from "../intelligence/job";
import { withoutAgeLimits } from "./age";
import { extractExperienceRequirement } from "./experience";

const AGES = ["Applicants must be 18 years or older.", "Must be at least 18 years of age", "Minimum age of 18", "You are 19+ years old", "Must be 18 years of age or older to work on site"];
const job = (description: string) => ({ title: "Network Analyst", company: "Synthetic", jobType: "internship", summary: "", description, responsibilities: [], qualifications: [], experienceRequirement: null, locations: [] }) as unknown as Parameters<typeof analyzeRequirements>[0];

describe("age conditions are not experience requirements", () => {
  it.each(AGES)("%s", (line) => {
    expect(extractExperienceRequirement([line]).minYears).toBeNull();
    expect(analyzeRequirements(job(`Requirements\n- ${line}`)).minimum).toBeNull();
    expect(seniority("Network Analyst", line)).toBe("new_grad");
  });
  it.each(["3+ years of experience required", "Minimum 5 years experience", "2 years or over of work experience required"])("keeps %s", (line) => {
    expect(withoutAgeLimits(line)).toBe(line);
    expect(analyzeRequirements(job(line)).minimum?.years).toBeGreaterThan(1);
  });
  it("keeps the experience requirement next to an age limit", () => {
    expect(analyzeRequirements(job("Must be 18 years or older with at least 2 years of experience")).minimum?.years).toBe(2);
  });
});
