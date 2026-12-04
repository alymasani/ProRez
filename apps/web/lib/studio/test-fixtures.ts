/** Synthetic evidence for Milestone 6 tests (no personal data). */
import type { Evidence } from "./master";

export function sampleEvidence(over: Partial<Evidence> = {}): Evidence {
  return {
    userId: "00000000-0000-0000-0000-00000000aaaa",
    header: { name: "Sam Rivera", headline: "", email: "sam.rivera@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [{ label: "GitHub", url: "github.com/samrivera" }] },
    summary: "Software engineering student building embedded and backend systems.",
    awards: [{ text: "Dean's List, Example University", verification: "verified" }, { text: "1st Place, Example Cup", verification: "needs_verification" }],
    letterPreferences: {},
    masterVersion: 1,
    hash: "h",
    experiences: [
      { id: "e1000000-0000-0000-0000-000000000001", kind: "employment", title: "Software Developer Intern", organization: "Northwind Energy", role: "Software Developer Intern", location: "Calgary, AB",
        startDate: new Date("2025-05-01T00:00:00Z"), endDate: new Date("2025-08-31T00:00:00Z"), isCurrent: false, description: "Automation and dashboards.", technologies: ["Python", "PostgreSQL", "Power BI"], source: "manual",
        accomplishments: [
          { id: "a1000000-0000-0000-0000-000000000001", text: "Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", verification: "verified", note: "", archived: false, position: 0 },
          { id: "a1000000-0000-0000-0000-000000000002", text: "Built Power BI dashboards on PostgreSQL data used by 3 teams", verification: "verified", note: "", archived: false, position: 1 },
          { id: "a1000000-0000-0000-0000-000000000003", text: "Delivered a production app in 3 weeks", verification: "needs_verification", note: "Verify: timeline", archived: false, position: 2 },
        ] },
      { id: "e1000000-0000-0000-0000-000000000002", kind: "project", title: "Flight Telemetry Viewer", organization: null, role: null, location: null,
        startDate: new Date("2024-01-01T00:00:00Z"), endDate: new Date("2024-04-30T00:00:00Z"), isCurrent: false, description: "Course project.", technologies: ["C++", "React"], source: "imported",
        accomplishments: [{ id: "a1000000-0000-0000-0000-000000000004", text: "Streamed sensor data from a C++ service to a React dashboard", verification: "verified", note: "", archived: false, position: 0 }] },
      { id: "e1000000-0000-0000-0000-000000000003", kind: "project", title: "AI Scanner", organization: null, role: null, location: null,
        startDate: null, endDate: null, isCurrent: false, description: "Built with the Project Builder.", technologies: ["Go"], source: "project_builder",
        accomplishments: [{ id: "a1000000-0000-0000-0000-000000000005", text: "Wrote a Go dependency scanner with 142 tests", verification: "unverified", note: "", archived: false, position: 0 }] },
      { id: "e1000000-0000-0000-0000-000000000004", kind: "education", title: "BSc Software Engineering", organization: "Example University", role: null, location: "Calgary, AB",
        startDate: new Date("2022-09-01T00:00:00Z"), endDate: new Date("2099-05-31T00:00:00Z"), isCurrent: false, description: "", technologies: [], source: "imported", accomplishments: [] },
    ],
    skills: [
      { skillId: "python", name: "Python", category: "Languages", verification: "user_confirmed" },
      { skillId: "postgresql", name: "PostgreSQL", category: "Databases", verification: "user_confirmed" },
      { skillId: "cpp", name: "C++", category: "Languages", verification: "user_confirmed" },
      { skillId: "react", name: "React", category: "Frontend", verification: "user_confirmed" },
      { skillId: "rust", name: "Rust", category: "Languages", verification: "unverified" },
    ],
    ...over,
  };
}

const uuid = (n: number, p = "e") => `${p}1000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const text = (i: number) => `Rebuilt the telemetry ingestion service ${i} in C++ and Python, cutting end-to-end latency from 900 ms to 120 ms across three ground-station feeds`;

/** A master record with far more verified material than one page holds. */
export function largeEvidence(template?: string): Evidence {
  const base = sampleEvidence();
  let a = 100;
  const acc = (n: number) => Array.from({ length: n }, (_, i) => ({ id: uuid(a++, "a"), text: text(a), verification: "verified" as const, note: "", archived: false, position: i }));
  const jobs = [1, 2, 3, 4].map((i) => ({ ...base.experiences[0], id: uuid(10 + i), title: `Software Engineer ${i}`, accomplishments: acc(6) }));
  const projects = [1, 2, 3, 4, 5].map((i) => ({ ...base.experiences[1], id: uuid(20 + i), title: `Project ${i}`, accomplishments: acc(4) }));
  return { ...base, letterPreferences: template ? { template } : {}, experiences: [...jobs, ...projects, base.experiences[3]] };
}
