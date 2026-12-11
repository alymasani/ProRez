import { describe, expect, it } from "vitest";
import { analyzeRequirements, defaultWeights, geographyTier, rankJob, skillForAlias, type RecommendationJob, type RecommendationProfile } from "./engine";

const job: RecommendationJob = {
  title: "Embedded Software Developer Co-op",
  description: "Required qualifications\nBuild firmware in C++.\nExperience with real-time scheduling.\nPreferred qualifications\nPrior experience using Linux is an asset.",
  qualifications: [], responsibilities: [], experienceRequirement: null, summary: "", jobType: "co_op",
  locations: [{ city: "Calgary", province: "AB", arrangement: "onsite", arrangementStated: true }],
};
const profile: RecommendationProfile = {
  claims: [
    { id: "skill-cpp", skillId: "cpp", verification: "user_confirmed", learningGoal: false, interest: 3, evidence: [] },
    { id: "skill-rtos", skillId: "freertos", verification: "project_supported", learningGoal: false, interest: 3,
      evidence: [{ id: "evidence", experienceId: "project", text: "Designed scheduling tasks in FreeRTOS.", evidenceType: "project" }] },
    { id: "skill-linux", skillId: "linux", verification: "inferred", learningGoal: false, interest: 1, evidence: [] },
  ],
  careerLevel: "student", roles: ["embedded"], weights: defaultWeights, workAuthorized: true, clearance: false,
};

describe("skills and the recommendation engine", () => {
  it("normalizes aliases while keeping distinct languages separate", () => {
    expect(skillForAlias(" JS ")).toBe("javascript");
    expect(skillForAlias("postgres")).toBe("postgresql");
    expect(skillForAlias("C++")).toBe("cpp");
    expect(skillForAlias("C")).toBe("c");
    expect(analyzeRequirements(job).skills.map((skill) => skill.skillId)).not.toContain("c");
  });

  it("distinguishes direct, transferable and inferred skills with real evidence", () => {
    const ranked = rankJob(job, profile);
    expect(ranked.category).toBe("transferable");
    expect(ranked.requirements.skills).toEqual(expect.arrayContaining([
      expect.objectContaining({ skillId: "cpp", status: "direct", priority: "required", userSkillId: "skill-cpp" }),
      expect.objectContaining({ skillId: "realtime", status: "strong_transfer", evidence: [expect.objectContaining({ id: "evidence" })] }),
      expect.objectContaining({ skillId: "linux", status: "missing", priority: "preferred" }),
    ]));
    const removed = rankJob(job, { ...profile, claims: profile.claims.map((claim) => ({ ...claim, evidence: [] })) });
    expect(removed.requirements.skills.find((s) => s.skillId === "realtime")?.status).toBe("missing");
  });

  it("gates unsuitable senior roles, clearance and missing location evidence", () => {
    const ranked = rankJob({ ...job, title: "Senior Firmware Engineer", qualifications: ["Security clearance is required.", "Minimum 6 years of experience."] }, profile);
    expect(ranked.category).toBe("stretch");
    expect(ranked.gates).toHaveLength(3);
    expect(ranked.score).toBeLessThan(rankJob(job, profile).score);
    expect(rankJob({ ...job, locations: [] }, profile).category).toBe("not_relevant");
  });

  it("ranks Calgary and Canadian remote eligibility explicitly", () => {
    const tier = (city: string, province: string | null, arrangement: string, arrangementStated = true) =>
      geographyTier([{ city, province, arrangement, arrangementStated }]);
    expect([tier("Calgary", "AB", "onsite"), tier("Cochrane", "AB", "onsite"), tier("Calgary", "AB", "hybrid"),
      tier("Alberta", "AB", "remote"), tier("Edmonton", "AB", "onsite"), tier("Remote (Canada)", null, "remote"), tier("Vancouver", "BC", "onsite")])
      .toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(tier("Remote", null, "remote")).toBe(8);
    expect(tier("Remote (Canada)", null, "remote", false)).toBe(8);
    expect(rankJob({ ...job, locations: [], description: `${job.description}\nLocation: Remote (Canada)` }, profile).geoTier).toBe(6);
  });

  it("recognises software-field internship titles and keeps non-software roles outside the focus", () => {
    const role = (title: string, description = "") => analyzeRequirements({ ...job, title, description, jobType: "internship" }).role;
    expect(role("Intern, Data Scientist - Summer 2027")).toBe("data_ai");
    expect(role("Intern, Data Analytics Engineering - Summer 2027")).toBe("data_ai");
    expect(role("Data Engineering Intern - AI & Analytics (May - December 2027)")).toBe("data_ai");
    expect(role("FPGA Digital Design Engineering Intern (May 2027) (4 months)")).toBe("embedded");
    expect(role("Systems Engineering Intern (May 2027) (8-16 months)")).toBe("embedded");
    expect(role("Web Developer Co-op")).toBe("software");
    expect(role("Full Stack Developer Intern")).toBe("software");
    expect(role("Cloud Engineering Intern")).toBe("infrastructure");
    expect(role("Test Engineering Intern")).toBe("qa_automation");
    // A generic early-career title counts when the description is hands-on software work (two distinct signals).
    expect(role("Engineering Intern - Fall 2027", "Write Python and SQL to automate reporting pipelines.")).toBe("software");
    expect(role("Engineering Intern - Environment & Sustainability", "Support environmental site assessments and sustainability reporting.")).toBeNull();
    expect(role("Technology Co-op", "Occasionally document API changes.")).toBeNull();
    expect(role("Part time- Co-Op Process Coordinator", "Coordinate process documentation.")).toBeNull();
    expect(role("Web Content Coordinator")).toBeNull();
    expect(role("Cloud Sales Intern")).toBeNull();
    expect(role("Marketing Data Analyst", "Build marketing reports.")).toBeNull();
  });
});
