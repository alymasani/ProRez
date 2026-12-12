import { describe, expect, it } from "vitest";
import { conceptIds } from "../ats/taxonomy";
import { skillMentions } from "../recommend/engine";
import type { ResumeContent } from "../studio/content";
import { guardResume } from "../studio/facts";
import type { Evidence } from "../studio/master";
import { mentionsWindowsOs } from "./windows-os";

const NON_OS = [
  "Grouped telemetry events into timestamp windows, storing aggregates in PostgreSQL.",
  "Evaluated sensor anomalies across sliding windows and time windows.",
  "Configured debounce windows and retry windows for alert cancellation.",
  "Sliding Windows for real-time telemetry aggregation.",
];
const OS = [
  "Deployed background services on Windows 11 and Windows Server.",
  "Cross-platform CLI supporting Linux and Windows.",
  "Experience with linux or windows environments.",
  "Microsoft Windows kernel debugging.",
];

describe("Windows OS detection is the same in every matcher the fact guard uses", () => {
  it("skillMentions and the ATS taxonomy agree", () => {
    for (const t of NON_OS) {
      expect(mentionsWindowsOs(t)).toBe(false);
      expect(skillMentions(t).some((m) => m.skillId === "windows")).toBe(false);
      expect(conceptIds(t)).not.toContain("windows");
    }
    for (const t of OS) {
      expect(mentionsWindowsOs(t)).toBe(true);
      expect(skillMentions(t).some((m) => m.skillId === "windows")).toBe(true);
      expect(conceptIds(t)).toContain("windows");
    }
  });

  // M18 production smoke: "timestamp windows" in a bullet was reported as the unsupported skill "Windows"
  // through the taxonomy matcher (the M18 fix covered only skillMentions).
  const evidence: Evidence = {
    userId: "u1", masterVersion: 1, hash: "h", header: { name: "A", headline: "", phone: "", email: "a@example.com", location: "", links: [] }, summary: "", awards: [], letterPreferences: {},
    skills: [{ skillId: "postgresql", name: "PostgreSQL", category: "Databases", verification: "user_confirmed" }],
    experiences: [{
      id: "exp-p", kind: "project", source: "manual", title: "Telemetry Service", role: null, organization: "", location: "",
      startDate: new Date("2026-01-01"), endDate: null, isCurrent: true, description: "", technologies: ["PostgreSQL"],
      accomplishments: [{ id: "acc:t1", text: "Grouped telemetry events into fixed intervals by timestamp and stored aggregates in PostgreSQL.", verification: "verified", archived: false, note: "", position: 0 }],
    }],
  } as unknown as Evidence;
  const resume = (bullet: string): ResumeContent => ({
    kind: "resume", header: evidence.header, summary: { text: "", sourceIds: [], origin: "master" }, skills: [],
    entries: [{ experienceId: "exp-p", section: "projects", title: "Telemetry Service", organization: "", location: "", dates: "", technologies: "PostgreSQL",
      bullets: [{ id: "b1", text: bullet, sourceIds: ["acc:t1"], origin: "ai" }] }],
    awards: [], sectionOrder: ["projects"], pageLimit: 1,
  } as unknown as ResumeContent);
  const windowsFlags = (bullet: string) => guardResume(resume(bullet), evidence).filter((i) => i.kind === "unsupported_skill" && /Windows/.test(i.message));

  it("does not flag 'timestamp windows' as the Windows OS", () => {
    expect(windowsFlags("Grouped telemetry events into timestamp windows, storing aggregates in PostgreSQL.")).toHaveLength(0);
  });

  it("still blocks an unsupported Windows OS claim", () => {
    const flags = windowsFlags("Deployed the telemetry service on Windows Server with PostgreSQL.");
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe("blocking");
  });
});
