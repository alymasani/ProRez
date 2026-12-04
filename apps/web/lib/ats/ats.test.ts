/** ATS-1 regression cases (from the brief) and core behaviour of the hybrid engine. */
import { describe, expect, it } from "vitest";
import { analyzeResume, compareAnalyses } from "./analyze";
import { masterIndex, matchRequirement } from "./match";
import { DEFAULT_POLICY } from "./policy";
import { detectPlatform } from "./profiles";
import { extractRequirements, skillGroups } from "./requirements";
import { fromText } from "./resume-doc";
import { conceptIds } from "./taxonomy";
import { sampleEvidence } from "../studio/test-fixtures";
import type { Evidence } from "../studio/master";

const NOW = new Date("2026-11-30");
const resume = (body: string) => fromText(`Sam Rivera\nsam@example.com | 403-555-0100\n${body}`, NOW);
const judge = (jd: string, body: string, master: Evidence | null = null) => {
  const [r] = extractRequirements(jd);
  return matchRequirement(r, resume(body), masterIndex(master), NOW);
};
const skillsLine = (s: string) => `Technical Skills\nLanguages: ${s}`;
const exp = (bullets: string[], dates = "May 2025 – Aug. 2025") => `Experience\nSoftware Developer Intern ${dates}\nNorthwind Energy | Calgary, AB\n${bullets.map((b) => `• ${b}`).join("\n")}`;

describe("exact matching does not confuse look-alike skills", () => {
  it("JavaScript does not satisfy Java", () => expect(judge("Requirements:\n- Experience with Java", skillsLine("JavaScript, TypeScript")).status).toBe("missing"));
  it("C does not satisfy C++", () => expect(judge("Requirements:\n- Proficiency in C++", skillsLine("C, Python")).status).toBe("missing"));
  it("C++ does not satisfy C, and C# is neither", () => {
    expect(judge("Requirements:\n- Experience with C", skillsLine("C++")).status).toBe("missing");
    expect(judge("Requirements:\n- Experience with C++", skillsLine("C#")).status).toBe("missing");
  });
  it("Docker does not satisfy Kubernetes, and says why", () => {
    const r = judge("Requirements:\n- Experience with Kubernetes", exp(["Containerized services with Docker"]));
    expect(r.status).toBe("missing");
    expect(r.method).toBe("related");
  });
  it("C/C++ lists and whole tokens", () => {
    expect(conceptIds("Languages: C/C++, Java")).toEqual(expect.arrayContaining(["c", "cpp", "java"]));
    expect(conceptIds("JavaScript and React.js")).not.toContain("java");
    expect(conceptIds("Let's go to the lab")).not.toContain("go");
  });
});

describe("semantic matching counts only genuine evidence", () => {
  it("PostgreSQL supports a general SQL requirement", () => {
    const r = judge("Requirements:\n- Experience with SQL", exp(["Built dashboards on PostgreSQL data"]));
    expect(r.status).toBe("met");
    expect(r.method).toBe("semantic");
  });
  it("STM32 and FreeRTOS support embedded systems experience", () => expect(judge("Requirements:\n- Experience with embedded systems", exp(["Built a FreeRTOS sensor pipeline on an STM32H7"])).status).toBe("met"));
  it("Kalman filtering supports state estimation", () => expect(judge("Requirements:\n- Background in state estimation", exp(["Redesigned an Unscented Kalman Filter to estimate altitude"])).status).toBe("met"));
});

describe("numbers, degrees and negation", () => {
  it("two years does not satisfy five", () => {
    const r = judge("Requirements:\n- 5+ years of experience in software development", exp(["Built ETL jobs in Python"], "Jan. 2023 – Dec. 2024"));
    expect(r.kind).toBe("experience_years");
    expect(r.status).toBe("missing");
    expect(r.explanation).toMatch(/2\.0 years/);
  });
  it("a degree in progress does not satisfy a completed-degree requirement", () => {
    const r = judge("Requirements:\n- Bachelor's degree in Computer Engineering or Software Engineering", "Education\nUniversity of Calgary Sep. 2022 – May 2027 (expected)\nBSc Software Engineering");
    expect(r.status).toBe("partially_met");
    expect(r.explanation).toMatch(/in progress/);
  });
  it("…but satisfies a requirement for current students", () => {
    expect(judge("Requirements:\n- Currently pursuing a Bachelor's degree in Software Engineering", "Education\nUniversity of Calgary Sep. 2022 – May 2027 (expected)\nBSc Software Engineering").status).toBe("met");
  });
  it("negated experience is not a requirement", () => expect(judge("Requirements:\n- No prior experience with Rust is required", skillsLine("Python")).status).toBe("not_applicable"));
  it("repeated keywords do not raise coverage", () => {
    const once = analyzeResume({ resume: { text: `Sam Rivera\nsam@example.com\n${exp(["Wrote Python tools"])}` }, job: { description: "Requirements:\n- Python\n- Kubernetes" }, evidence: null, now: NOW });
    const many = analyzeResume({ resume: { text: `Sam Rivera\nsam@example.com\n${exp(["Wrote Python tools", "Python Python Python Python", "More Python"])}` }, job: { description: "Requirements:\n- Python\n- Kubernetes" }, evidence: null, now: NOW });
    expect(many.metrics.required.score).toBe(once.metrics.required.score);
    expect(many.metrics.keywords.score).toBe(once.metrics.keywords.score);
  });
});

describe("evidence against the master record", () => {
  const master = sampleEvidence();
  it("a résumé claim the master record does not support is unverified, never met", () => {
    const r = judge("Requirements:\n- Experience with Kubernetes", exp(["Deployed services on Kubernetes"]), master);
    expect(r.status).toBe("unverified");
  });
  it("a skill only in the master résumé is an opportunity, not a match", () => {
    const corpus = masterIndex(master)!;
    const skill = [...corpus.supported].find((s) => s === "postgresql" || s === "python" || s === "cpp")!;
    const name = { postgresql: "PostgreSQL", python: "Python", cpp: "C++" }[skill as "python"];
    const r = judge(`Requirements:\n- Experience with ${name}`, exp(["Wrote reports"]), master);
    expect(r.status).toBe("missing");
    expect(r.recommendation).toMatch(/master résumé supports/);
  });
});

describe("requirement extraction", () => {
  const jd = `About us\nWe use Kubernetes, Go and Rust across the company.\n\nResponsibilities\n- Build firmware in C for our devices\n\nRequirements\n- Experience with Python and SQL\n- Proficiency in Java or C++\n- Must be legally eligible to work in Canada\n- Must be enrolled in a co-op program\n\nNice to have\n- Familiarity with AWS, Azure, or GCP\n- Docker is an asset`;
  const reqs = extractRequirements(jd);
  it("separates required, preferred and context; ignores company prose", () => {
    expect(reqs.find((r) => r.text.includes("Python and SQL"))?.importance).toBe("required");
    expect(reqs.find((r) => r.text.includes("AWS"))?.importance).toBe("preferred");
    expect(reqs.find((r) => r.text.includes("Docker"))?.importance).toBe("preferred");
    expect(reqs.find((r) => r.text.includes("firmware"))?.importance).toBe("context");
    expect(reqs.some((r) => r.text.includes("Kubernetes, Go and Rust"))).toBe(false);
  });
  it("keeps AND/OR logic", () => {
    expect(skillGroups("Experience with Python and SQL")).toEqual([{ anyOf: ["python"] }, { anyOf: ["sql"] }]);
    expect(skillGroups("Proficiency in Java or C++")).toEqual([{ anyOf: ["java", "cpp"] }]);
    expect(skillGroups("Familiarity with AWS, Azure, or GCP")).toEqual([{ anyOf: ["aws", "azure", "gcp"] }]);
    expect(skillGroups("Experience with C/C++ and Git")).toEqual([{ anyOf: ["c", "cpp"] }, { anyOf: ["git"] }]);
    expect(skillGroups("A language such as Python, Go or Rust")).toEqual([{ anyOf: ["python", "go", "rust"] }]);
  });
  it("classifies eligibility and co-op requirements", () => {
    expect(reqs.find((r) => r.text.includes("eligible to work"))?.kind).toBe("authorization");
    expect(reqs.find((r) => r.text.includes("co-op"))?.kind).toBe("coop_enrolment");
  });
  it("counts duplicated requirements once", () => {
    expect(extractRequirements("Requirements:\n- Python experience\n- Experience with Python").filter((r) => r.kind === "skill")).toHaveLength(1);
  });
});

describe("analysis and scoring", () => {
  const jd = "Requirements:\n- Experience with Python and SQL\n- Must be legally eligible to work in Canada\nPreferred:\n- Experience with Docker";
  const text = `Sam Rivera\nsam@example.com | 403-555-0100 | Calgary, AB\nEducation\nUniversity of Calgary Sep. 2022 – May 2027\nBSc Software Engineering\n${exp(["Cut report time from 2 minutes to 15 seconds by rewriting Python ETL jobs on PostgreSQL"])}\nTechnical Skills\nLanguages: Python, SQL`;
  const a = analyzeResume({ resume: { text }, job: { description: jd }, evidence: null, now: NOW });
  it("reports eligibility separately from the index", () => {
    expect(a.eligibility.map((r) => r.kind)).toEqual(["authorization"]);
    expect(a.requirements.some((r) => r.kind === "authorization")).toBe(false);
  });
  it("computes an index from the versioned policy and explains lost points", () => {
    expect(a.index).not.toBeNull();
    expect(a.version.policy).toBe(DEFAULT_POLICY.id);
    expect(a.metrics.required.score).toBe(100);
    expect(a.metrics.preferred.score).toBe(0);
    expect(a.keywords.missing).toContain("Docker");
  });
  it("critical parsing failures surface even with a high index", () => {
    const bad = analyzeResume({ resume: { text }, job: { description: jd }, evidence: null, now: NOW, file: { text, recall: 0.6 } });
    expect(bad.criticalParsing.length).toBeGreaterThan(0);
    expect(bad.issues[0].severity).toBe("critical");
  });
  it("the target ATS never changes the index", () => {
    const gh = analyzeResume({ resume: { text }, job: { description: jd }, evidence: null, now: NOW, platform: "greenhouse" });
    const wd = analyzeResume({ resume: { text }, job: { description: jd }, evidence: null, now: NOW, platform: "workday" });
    expect(gh.index).toBe(wd.index);
    expect(gh.platform.name).toBe("Greenhouse");
  });
  it("compares versions", () => {
    const after = analyzeResume({ resume: { text: text.replace("Languages: Python, SQL", "Languages: Python, SQL, Docker") + "\n" }, job: { description: jd }, evidence: null, now: NOW });
    expect(compareAnalyses(a, after).metrics.preferred).toBeGreaterThan(0);
  });
  it("detects the platform from posting URLs", () => {
    expect(detectPlatform(["https://boards.greenhouse.io/acme/jobs/1"])).toBe("greenhouse");
    expect(detectPlatform(["https://acme.wd3.myworkdayjobs.com/x"])).toBe("workday");
    expect(detectPlatform(["https://jobs.lever.co/acme/1"])).toBe("lever");
    expect(detectPlatform([null, "https://example.com"])).toBe("generic");
  });
});
