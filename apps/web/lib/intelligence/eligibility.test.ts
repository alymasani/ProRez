import { describe, expect, it } from "vitest";
import { blocking, guardResume } from "../studio/facts";
import { baseResume, TO_CONFIRM, type Evidence, type EvidenceExperience } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { applyEligibility, entryConfirmation } from "./eligibility";
import { guardedCandidates } from "./bullet-structure";
import { independentEvidencePack } from "./evidence";
import { interpretJob } from "./job";

const acc = (id: string, text: string, verification: "verified" | "needs_verification" = "verified", archived = false) => ({ id, text, verification, note: "", archived, position: 0 });
const proj = (id: string, title: string, description: string, accs: ReturnType<typeof acc>[]): EvidenceExperience => ({
  id, kind: "project", title, organization: null, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description, technologies: ["C"], source: "imported", accomplishments: accs,
});
const ID = (n: number, p = "f") => `${p}2000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

function record(): Evidence {
  const ev = sampleEvidence();
  ev.experiences.push(
    proj(ID(1), "Console Build", "Dates: Date to confirm", [acc(ID(1, "b"), "Built a handheld console on an Arduino Mega with a display and speakers")]),
    proj(ID(2), "Team Capstone", "Team capstone: embedded safety device. Personal scope to confirm.", [acc(ID(2, "b"), "Implemented a FreeRTOS sensor pipeline on an STM32H7"), acc(ID(3, "b"), "Led front-end development of the interface")]),
    proj(ID(3), "Analyzer", "Team or solo to confirm.", [acc(ID(4, "b"), "Built a stock analysis web application")]),
    proj(ID(4), "Hackathon App", "Hackathon; role to confirm.", [acc(ID(5, "b"), "Wrote web scrapers for financial institution websites")]),
    proj(ID(5), "Mystery Project", "Employer to confirm.", [acc(ID(6, "b"), "Built a thing")]),
    proj(ID(6), "In-progress App", "Solo project, in progress.", [acc(ID(7, "b"), "Developing a desktop app in C#"), acc(ID(8, "b"), "Designing focus modes", "needs_verification"), acc(ID(9, "b"), "Old archived line", "verified", true)]),
  );
  ev.experiences.find((x) => x.kind === "education")!.accomplishments.push(acc(ID(10, "b"), "Expected May 2027 | GPA 3.6", "needs_verification"));
  return ev;
}

describe("evidence eligibility policy (expanded, 2026-12-08)", () => {
  it("classifies entry notes by why they are unconfirmed", () => {
    expect(entryConfirmation("Dates: Date to confirm")).toBe("dates_only");
    expect(entryConfirmation("University group project; personal scope to confirm.")).toBe("attribution");
    expect(entryConfirmation("Course project; team or solo to confirm.")).toBe("attribution");
    expect(entryConfirmation("Hackathon; role to confirm.")).toBe("attribution");
    expect(entryConfirmation("Employer to confirm.")).toBe("uncertain");
    expect(entryConfirmation("Course project.")).toBe("none");
  });

  it("expanded: dated-only and attribution entries become eligible; unverified, archived, Project Builder and uncertain stay out", () => {
    const { evidence, inventory } = applyEligibility(record(), "expanded");
    const ids = new Set(evidence.experiences.flatMap((x) => x.accomplishments.map((a) => a.id)));
    for (const n of [1, 2, 3, 4, 5, 7]) expect(ids.has(ID(n, "b"))).toBe(true);
    for (const n of [6, 8, 9, 10]) expect(ids.has(ID(n, "b"))).toBe(false);
    expect(ids.has("a1000000-0000-0000-0000-000000000003")).toBe(false); // needs_verification
    expect(ids.has("a1000000-0000-0000-0000-000000000005")).toBe(false); // Project Builder draft
    expect(inventory.byClass).toEqual({ verified: 4, datesOnly: 1, teamAttributed: 4 });
    expect(inventory.excluded.map((e) => e.reason)).toContain("entry details are uncertain in the master record");
  });

  it("strict reproduces the earlier policy: no 'to confirm' entry is eligible", () => {
    const { inventory } = applyEligibility(record(), "strict");
    expect(inventory.byClass).toEqual({ verified: 4, datesOnly: 0, teamAttributed: 0 });
  });

  it("missing dates: the entry keeps its work, loses the 'to confirm' wording and is not blocked by the guard", () => {
    const { evidence } = applyEligibility(record(), "expanded");
    const x = evidence.experiences.find((e) => e.title === "Console Build")!;
    expect(TO_CONFIRM.test(x.description)).toBe(false);
    expect(x.description).toMatch(/show no dates/);
    const r = baseResume(evidence, []);
    const entry = { ...r.entries.find((e) => e.section === "projects")!, experienceId: x.id, title: x.title, organization: "", dates: "", bullets: [{ id: "b1", text: x.accomplishments[0].text, sourceIds: [x.accomplishments[0].id], origin: "ai" as const }] };
    const issues = blocking(guardResume({ ...r, entries: [entry] }, evidence));
    expect(issues.filter((i) => i.kind === "needs_verification")).toEqual([]);
  });

  it("team attribution: marked for the model, individual claims and unframed bullets blocked, team-framed bullets pass", () => {
    const { evidence } = applyEligibility(record(), "expanded");
    const x = evidence.experiences.find((e) => e.title === "Team Capstone")!;
    expect(x.attribution).toBe("team");
    expect(TO_CONFIRM.test(x.description)).toBe(false);
    const pack = independentEvidencePack(evidence, interpretJob({ title: "Embedded Engineer", company: "Co", description: "FreeRTOS", responsibilities: [], qualifications: [] }), "FreeRTOS", { atsContext: null, pageLimit: 1, maxProjects: 1_000, maxAccomplishments: 10_000, relevanceLabels: false });
    expect(pack.text).toMatch(/Team Capstone.*TEAM WORK \(personal scope unconfirmed\)/);
    expect(pack.text).toMatch(/never as sole ownership, leadership or a personal result/);

    const r = baseResume(evidence, []);
    const base = r.entries.find((e) => e.section === "projects")!;
    const check = (text: string, src: string) => blocking(guardResume({ ...r, entries: [{ ...base, experienceId: x.id, title: x.title, organization: "", dates: "", bullets: [{ id: "b", text, sourceIds: [src], origin: "ai" as const }] }] }, evidence)).filter((i) => i.kind === "attribution_mismatch");
    expect(check("Led front-end development of the interface", ID(3, "b"))).toHaveLength(1);
    expect(check("Implemented a FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(1);
    expect(check("With a capstone team, implemented a FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(0);
    expect(check("Contributed to a team's FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(0);
    expect(check("As part of a team, single-handedly built a FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(1);
    // Cross-role run 2026-12-09 (GDMSI, Direct V1): progressive co-verbs are team wording too; the bare verb is still blocked.
    expect(check("Co-designing embedded sensor fusion using Madgwick attitude estimation and barometric data", ID(2, "b"))).toHaveLength(0);
    expect(check("Co-developing a FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(0);
    expect(check("Contributing to a FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(0);
    expect(check("Designing embedded sensor fusion using Madgwick attitude estimation and barometric data", ID(2, "b"))).toHaveLength(1);
    expect(check("Co-leading the FreeRTOS sensor pipeline on an STM32H7", ID(2, "b"))).toHaveLength(1);
  });

  it("structure fitting never adds a verified master bullet the fact guard would block (2026-12-13 benchmark finding)", () => {
    const { evidence } = applyEligibility(record(), "expanded");
    const x = evidence.experiences.find((e) => e.title === "Team Capstone")!;
    const r = baseResume(evidence, []);
    const base = r.entries.find((e) => e.section === "projects")!;
    const doc = { ...r, entries: [{ ...base, experienceId: x.id, title: x.title, organization: "", dates: "", bullets: [] }] };
    const c = (text: string) => ({ entryId: x.id, text, sources: [ID(2, "b")], priority: 100, origin: "master" as const });
    const kept = guardedCandidates(doc, [c("Designing embedded sensor fusion using Madgwick attitude estimation and barometric data"), c("Contributed to a team's FreeRTOS sensor pipeline on an STM32H7")], evidence);
    expect(kept.map((k) => k.text)).toEqual(["Contributed to a team's FreeRTOS sensor pipeline on an STM32H7"]);
    expect(guardedCandidates(doc, [{ ...c("Contributed to a team's FreeRTOS sensor pipeline"), entryId: "missing" }], evidence)).toEqual([]);
  });

  it("owner-confirmed ownership of every unit answers 'personal scope to confirm' (ParaGuardian, 2026-12-12); one unconfirmed unit keeps it team work", () => {
    const owned = (ownership: "owner_confirmed" | "unverified_inferred") => ({ contributionId: "k", claimIds: [], origin: "legacy", ownership, ownershipBasis: null, involvement: "implemented", implementationStatus: "implemented", verifiedBy: "owner", metrics: [], technologies: [], competencies: [], problem: null, action: null, mechanism: null, outcome: null }) as unknown as NonNullable<EvidenceExperience["accomplishments"][number]["structured"]>;
    const withOwnership = (both: boolean) => {
      const ev = record();
      const x = ev.experiences.find((e) => e.title === "Team Capstone")!;
      x.accomplishments = [{ ...acc(ID(2, "b"), "Implemented a FreeRTOS sensor pipeline on an STM32H7"), structured: owned("owner_confirmed") }, { ...acc(ID(3, "b"), "Built the device's alert firmware"), structured: owned(both ? "owner_confirmed" : "unverified_inferred") }];
      return applyEligibility(ev, "expanded").evidence;
    };
    const resolved = withOwnership(true).experiences.find((e) => e.title === "Team Capstone")!;
    expect(resolved.attribution).toBe("units");
    expect(TO_CONFIRM.test(resolved.description)).toBe(false);
    expect(resolved.description).not.toMatch(/TEAM WORK|Personal scope/);
    expect(resolved.description).toContain("Team capstone: embedded safety device.");
    const evidence = withOwnership(true);
    const r = baseResume(evidence, []);
    const base = r.entries.find((e) => e.section === "projects")!;
    const issues = blocking(guardResume({ ...r, entries: [{ ...base, experienceId: resolved.id, title: resolved.title, organization: "", dates: "", bullets: [{ id: "b", text: "Implemented a FreeRTOS sensor pipeline on an STM32H7", sourceIds: [ID(2, "b")], origin: "ai" as const }] }] }, evidence));
    expect(issues.filter((i) => i.kind === "attribution_mismatch")).toEqual([]);
    // Confirmed ownership of each unit is not sole authorship of the project.
    const sole = blocking(guardResume({ ...r, entries: [{ ...base, experienceId: resolved.id, title: resolved.title, organization: "", dates: "", bullets: [{ id: "b", text: "Single-handedly implemented a FreeRTOS sensor pipeline on an STM32H7", sourceIds: [ID(2, "b")], origin: "ai" as const }] }] }, evidence));
    expect(sole.filter((i) => i.kind === "attribution_mismatch")).toHaveLength(1);

    const partial = withOwnership(false).experiences.find((e) => e.title === "Team Capstone")!;
    expect(partial.attribution).toBe("team");
    expect(partial.description).toMatch(/^TEAM WORK/);
    // Legacy evidence (no structured ownership) is never resolved.
    expect(applyEligibility(record(), "expanded").evidence.experiences.find((e) => e.title === "Team Capstone")!.attribution).toBe("team");
  });

  it("entries without the attribution marker are unaffected (production evidence never has it)", () => {
    const ev = sampleEvidence();
    const r = baseResume(ev, ["python"]);
    expect(blocking(guardResume(r, ev)).filter((i) => i.kind === "attribution_mismatch")).toEqual([]);
  });
});
