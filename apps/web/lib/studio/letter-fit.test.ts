import { describe, expect, it } from "vitest";
import type { CoverageUnit } from "../intelligence/coverage";
import { letterGeneratePromptV4 } from "../intelligence/letter-v4";
import { fitClass, letterFit, letterFitBlock } from "./letter-fit";
import type { JobContext } from "./proposals";

const unit = (unit: string, cls: CoverageUnit["class"], category = "preferred_qualification", over: Partial<CoverageUnit> = {}): CoverageUnit => ({
  requirementId: `r-${unit}`, requirement: `Experience with ${unit}`, category, unit, constraint: false, weight: 2, documentCredit: 0, recordCredit: 0,
  documentLevel: null, recordLevel: null, class: cls, duplicateOf: null, ...over,
});
const job: JobContext = { id: "j", title: "Robotics Software Intern", company: "Acme Robotics", description: "Build robot software.", responsibilities: [], qualifications: [], postingUrl: null, hash: "h", locations: "Calgary, AB" } as JobContext;

describe("letter role fit (spec §5)", () => {
  it("maps coverage classes onto the six letter classes, mandatory gaps kept apart", () => {
    expect(fitClass(unit("C++", "demonstrated"))).toBe("demonstrated");
    expect(fitClass(unit("FreeRTOS", "document_gap"))).toBe("in_record");
    expect(fitClass(unit("SQL", "partial"))).toBe("partial");
    expect(fitClass(unit("Go", "claimed_only"))).toBe("partial");
    expect(fitClass(unit("Kubernetes", "transferable"))).toBe("transferable");
    expect(fitClass(unit("ROS", "unknown", "mandatory_qualification"))).toBe("missing_mandatory");
    expect(fitClass(unit("Work permit", "unknown", "eligibility"))).toBe("missing_mandatory");
    expect(fitClass(unit("Robotics", "unknown"))).toBe("not_evidenced");
  });
  it("keeps the strongest class per unit, drops duplicates and zero-weight units, orders strongest first", () => {
    const items = letterFit({ units: [
      unit("Python", "partial"), unit("Python", "demonstrated", "mandatory_qualification"), unit("Docker", "transferable", "preferred_qualification", { duplicateOf: "r-x" }),
      unit("Teamwork", "unknown", "professional_behaviour", { weight: 0 }), unit("ROS", "unknown", "mandatory_qualification"), unit("Robotics", "unknown"),
    ] });
    expect(items.map((i) => [i.unit, i.class])).toEqual([["Python", "demonstrated"], ["ROS", "missing_mandatory"], ["Robotics", "not_evidenced"]]);
  });
  it("renders a compact, capped block and nothing without an analysis", () => {
    expect(letterFitBlock([])).toBe("");
    const many = letterFit({ units: Array.from({ length: 40 }, (_, i) => unit(`Skill number ${i}`, i % 2 ? "demonstrated" : "unknown")) });
    const block = letterFitBlock(many);
    expect(block.length).toBeLessThanOrEqual(900);
    expect(block).toMatch(/^- Demonstrated on the résumé: /);
    expect(block).toMatch(/learning connection only if <personal_intelligence> confirms/);
    expect((block.match(/Skill number/g) ?? []).length).toBeLessThanOrEqual(12);
  });
  it("adds <role_fit> to the v4 prompt only when a block is supplied", () => {
    const base = { evidenceText: "E", job, companyDisplay: null, resumeText: null, personal: "", style: "", employerSources: "", recentOpenings: [], tone: "plain", words: [230, 330] as [number, number], instructions: "" };
    expect(letterGeneratePromptV4(base)).not.toContain("<role_fit");
    const p = letterGeneratePromptV4({ ...base, fit: "- Missing mandatory qualifications (never disguise or claim; leave out or address honestly): ROS" });
    expect(p).toContain("<role_fit");
    expect(p.indexOf("<role_fit")).toBeLessThan(p.indexOf("<personal_intelligence>"));
  });
});

describe("Personal Intelligence theme matching", () => {
  it("links a posting's wording to the owner's own words (computer vision ↔ CNN coursework; mapping ↔ skiing)", async () => {
    const { mergePersonalItems, parsePersonalProfileMarkdown, selectPersonalContext } = await import("./personal-intelligence");
    const { voiceProfileSchema } = await import("./voice-profile");
    const md = ["| ID | Confirmed statement | Appropriate use |", "|---|---|---|", "| P01 | Enjoys skiing and mountain biking. | Outdoor roles. |", "| P02 | Likes baking bread. | Food companies. |",
      "", "| Story ID | Experience | Evidence | Guardrails |", "|---|---|---|---|", "| A01 | Deep learning coursework | Custom CNN and ResNet-18 comparison. | No invented results. |"].join("\n");
    const { profile } = mergePersonalItems(voiceProfileSchema.parse({}), parsePersonalProfileMarkdown(md), { source: "t", ownerConfirmed: true });
    const pick = (title: string, description: string) => selectPersonalContext(profile, { applicationId: null, company: "X" }, { title, company: "X", description }).map((s) => s.item.ref);
    expect(pick("Machine Learning Intern", "Train computer vision models with PyTorch.")[0]).toBe("A01");
    expect(pick("Software Intern, Maps", "Navigation and mapping for an outdoor app.")[0]).toBe("P01");
    expect(pick("Software Intern, Maps", "Navigation and mapping for an outdoor app.")).not.toContain("P02");
  });
});

describe("Personal Intelligence import isolation", () => {
  it("leaves the v1–v3 voice block and guard motivations unchanged; v4 guard gets the selected items", async () => {
    const { mergePersonalItems, parsePersonalProfileMarkdown } = await import("./personal-intelligence");
    const { voiceProfileSchema, voiceBlock, confirmedMotivations } = await import("./voice-profile");
    const { buildLetterV4Context } = await import("./letter-v4-context");
    const before = voiceProfileSchema.parse({ items: [{ id: "m1", kind: "motivation", text: "Enjoys reliable systems.", status: "owner_confirmed", scope: "reusable", updatedAt: "2026-12-01" }] });
    const md = ["| ID | Confirmed statement | Appropriate use |", "|---|---|---|", "| P01 | Enjoys skiing and mountain biking. | Outdoor roles. |", "| P02 | Interested in robotics. | Robotics roles. |"].join("\n");
    const { profile: after } = mergePersonalItems(before, parsePersonalProfileMarkdown(md), { source: "t", ownerConfirmed: true });
    const t = { applicationId: null, company: "X" };
    expect(after.items.length).toBeGreaterThan(before.items.length);
    expect(voiceBlock(after, t)).toBe(voiceBlock(before, t));
    expect(confirmedMotivations(after, t)).toEqual(confirmedMotivations(before, t));
    const ls = { profile: after, target: t, notes: "", employerNotes: "" } as never;
    const ctx = buildLetterV4Context(ls, { title: "Software Intern, Maps", company: "X", description: "Mapping for skiers and mountain bikers." } as never, { experiences: [] }, []);
    expect(ctx.motivations.join(" ")).toContain("skiing");
  });
});

describe("Personal Intelligence table parsing", () => {
  it("keeps a P row's statement as the fact and an A row's guardrails labelled", async () => {
    const { parsePersonalProfileMarkdown } = await import("./personal-intelligence");
    const xs = parsePersonalProfileMarkdown(["| ID | Confirmed statement | Appropriate use |", "|---|---|---|", "| P01 | Was curious about software. | Origin story. |",
      "", "| Story ID | Experience | Evidence | Guardrails |", "|---|---|---|---|", "| A01 | Chess app | Built a chess app. | No invented dates. |"].join("\n"));
    expect(xs.find((x) => x.ref === "P01")?.text).toBe("Was curious about software. Use: Origin story.");
    expect(xs.find((x) => x.ref === "A01")?.text).toBe("Built a chess app. Guardrails: No invented dates.");
  });
});
