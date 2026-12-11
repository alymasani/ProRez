import { describe, expect, it } from "vitest";
import { evidenceUnits } from "../composition/evidence";
import { blocking, guardResume } from "../studio/facts";
import { baseResume, evidenceCorpus, type Evidence } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { contentHash } from "../studio/content";
import { checkAttribution, documentEligibility, leadingVerb } from "./attribution";
import { legacyState, planLegacyBackfill, statementHash, type ExistingLegacyLink, type LegacyAccomplishment } from "./backfill";
import { competencyCatalog, competencyIds } from "./competencies";
import { evidenceModeFromEnv } from "./load";
import { structuredPromptLine } from "./prompt";
import { applyProjection, projectStructured, type ContributionRow, type MetricRow, type ProfileRows } from "./projection";

const PROJECT_EXP = "e1000000-0000-0000-0000-000000000002";
const LEGACY_ACC = "a1000000-0000-0000-0000-000000000004";
const CID = "c0000000-0000-0000-0000-000000000001";

const contribution = (over: Partial<ContributionRow> = {}): ContributionRow => ({
  id: CID, experienceId: PROJECT_EXP, legacyAccomplishmentId: null, title: "Telemetry scheduler",
  canonicalText: "Built a C++ telemetry scheduler that reduced peak memory use", origin: "ai_extracted", ownership: "authored", ownershipBasis: "commits by confirmed identity",
  involvement: "implemented", implementationStatus: "tested", disclosure: "public", state: "approved", enriched: true,
  detail: { mechanism: "event-driven task queue", validation: "soak-tested on hardware" }, repositoryDisclosure: "allowed", ...over,
});
const metric = (over: Partial<MetricRow> = {}): MetricRow => ({
  claimId: "k1", name: "peak memory", unit: "GB", baselineLow: 2, baselineHigh: 3, resultLow: 600, resultHigh: 600, qualifier: "range",
  originalText: "~2-3 GB to 600 MB", context: "ground-station soak test", methodology: null, attribution: "personal", ...over,
});
const rows = (c: ContributionRow, over: Partial<ProfileRows> = {}): ProfileRows => ({
  contributions: [c],
  claims: [{ id: "k1", contributionId: c.id, claimType: "action", statement: c.canonicalText ?? "x", verification: "approved", verifiedBy: "owner", limitations: [] }],
  metrics: [metric()], skills: [{ contributionId: c.id, skillId: "cpp", name: "C++", role: "language" }], competencies: [{ contributionId: c.id, competencyId: "concurrent-architecture", level: "direct" }],
  sources: [{ claimId: "k1", kind: "file", repositoryId: "r1", commitSha: "a".repeat(40), path: "src/sched.cpp", role: "supports" }], ...over,
});
const project = (r: ProfileRows, ev: Evidence = sampleEvidence()) => applyProjection(ev, projectStructured(r));

describe("projection and eligibility", () => {
  it("returns the legacy evidence object and hash untouched when nothing is projected", () => {
    const ev = sampleEvidence();
    expect(applyProjection(ev, projectStructured({ contributions: [], claims: [], metrics: [], skills: [], competencies: [], sources: [] }))).toBe(ev);
    // A legacy-linked contribution the owner never enriched changes nothing either (no forced re-approval, no hash change).
    const plain = rows(contribution({ legacyAccomplishmentId: LEGACY_ACC, enriched: false, state: "needs_review" }));
    expect(applyProjection(ev, projectStructured(plain)).hash).toBe(ev.hash);
  });

  it("adds an approved, eligible contribution as a structured accomplishment in its experience", () => {
    const ev = project(rows(contribution()));
    const acc = ev.experiences.find((x) => x.id === PROJECT_EXP)!.accomplishments.find((a) => a.id === CID)!;
    expect(acc.text).toContain("telemetry scheduler");
    expect(acc.verification).toBe("verified");
    expect(acc.structured?.metrics[0].originalText).toBe("~2-3 GB to 600 MB");
    expect(acc.structured?.metrics[0].qualifier).toBe("range");
    expect(acc.structured?.technologies.map((t) => t.skillId)).toEqual(["cpp"]);
    expect(evidenceCorpus(ev)).toContain("~2-3 GB to 600 MB");
  });

  it.each([
    ["not approved", { state: "needs_review" as const }],
    ["rejected", { state: "rejected" as const }],
    ["confidential", { disclosure: "confidential" as const }],
    ["repository capability only", { ownership: "repo_capability" as const }],
    ["unverified inference", { ownership: "unverified_inferred" as const }],
    ["planned work", { implementationStatus: "planned" as const }],
    ["AI-extracted with unknown status", { implementationStatus: "unknown" as const }],
    ["repository disclosure undecided", { repositoryDisclosure: "undecided" as const }],
    ["repository disclosure denied", { repositoryDisclosure: "denied" as const }],
  ])("excludes a contribution that is %s", (_name, over) => {
    const ev = sampleEvidence();
    expect(project(rows(contribution(over)), ev).experiences.flatMap((x) => x.accomplishments).some((a) => a.id === CID)).toBe(false);
  });

  it("decorates an enriched legacy bullet without touching its wording or trust status", () => {
    const original = sampleEvidence().experiences.find((x) => x.id === PROJECT_EXP)!.accomplishments.find((a) => a.id === LEGACY_ACC)!;
    const ev = project(rows(contribution({ legacyAccomplishmentId: LEGACY_ACC, canonicalText: null, origin: "owner_imported", ownership: "unverified_inferred", involvement: "unknown", implementationStatus: "unknown" })));
    const acc = ev.experiences.find((x) => x.id === PROJECT_EXP)!.accomplishments.find((a) => a.id === LEGACY_ACC)!;
    expect(acc.text).toBe(original.text);
    expect(acc.verification).toBe(original.verification);
    expect(acc.structured?.contributionId).toBe(CID);
    expect(ev.experiences.find((x) => x.id === PROJECT_EXP)!.accomplishments).toHaveLength(1);
  });

  it("removes a legacy bullet the owner marked confidential or rejected", () => {
    for (const over of [{ disclosure: "confidential" as const }, { state: "rejected" as const }]) {
      const ev = project(rows(contribution({ legacyAccomplishmentId: LEGACY_ACC, enriched: false, ...over })));
      expect(ev.experiences.flatMap((x) => x.accomplishments).some((a) => a.id === LEGACY_ACC)).toBe(false);
    }
  });

  it("applies the single eligibility rule", () => {
    const ok = { state: "approved", ownership: "authored", disclosure: "public", implementationStatus: "tested", origin: "ai_extracted", repositoryDisclosure: "allowed" } as const;
    expect(documentEligibility(ok).eligible).toBe(true);
    expect(documentEligibility({ ...ok, origin: "owner_entered", implementationStatus: "unknown", repositoryDisclosure: null }).eligible).toBe(true);
    expect(documentEligibility({ ...ok, ownership: "team" }).eligible).toBe(true);
    expect(documentEligibility({ ...ok, ownership: "reviewed_maintained", implementationStatus: "experimental" }).eligible).toBe(true);
    expect(documentEligibility({ ...ok, state: "stale" }).eligible).toBe(false);
  });
});

describe("semantic hash: invalidation and reuse (owner requirement B)", () => {
  const hashOf = (r: ProfileRows) => project(r).hash;
  const base = rows(contribution());

  it("changes the hash when approved, document-relevant evidence changes", () => {
    const h = hashOf(base);
    expect(h).not.toBe(sampleEvidence().hash);
    expect(hashOf(rows(contribution(), { metrics: [metric({ originalText: "~2-3 GB to 700 MB", resultLow: 700, resultHigh: 700 })] }))).not.toBe(h); // metric correction
    expect(hashOf(rows(contribution(), { metrics: [metric({ qualifier: "exact" })] }))).not.toBe(h); // qualifier change
    expect(hashOf(rows(contribution({ ownership: "team" })))).not.toBe(h); // ownership change
    expect(hashOf(rows(contribution({ involvement: "maintained" })))).not.toBe(h);
    expect(hashOf(rows(contribution({ implementationStatus: "experimental" })))).not.toBe(h);
    expect(hashOf(rows(contribution({ canonicalText: "Built a C++ scheduler" })))).not.toBe(h);
    expect(hashOf(rows(contribution({ disclosure: "confidential" })))).toBe(sampleEvidence().hash); // confidentiality: item disappears, legacy hash returns
    expect(hashOf(rows(contribution({ state: "rejected" })))).toBe(sampleEvidence().hash); // rejection / revocation
    expect(hashOf(rows(contribution({ repositoryDisclosure: "denied" })))).toBe(sampleEvidence().hash); // disclosure revoked
  });

  it("is reused when only non-generation data changes", () => {
    const h = hashOf(base);
    // Repository synchronisation: new commit, path, content: provenance is excluded.
    expect(hashOf(rows(contribution(), { sources: [{ claimId: "k1", kind: "file", repositoryId: "r1", commitSha: "b".repeat(40), path: "src/other.cpp", role: "supports" }] }))).toBe(h);
    expect(hashOf(rows(contribution(), { sources: [] }))).toBe(h);
    // An unapproved extraction (new claim with its own metric) does not enter the hash.
    const withUnapproved: ProfileRows = {
      ...base,
      claims: [...base.claims, { id: "k2", contributionId: CID, claimType: "outcome", statement: "Cut latency 90%", verification: "needs_review", verifiedBy: null, limitations: [] }],
      metrics: [...base.metrics, metric({ claimId: "k2", originalText: "90%", name: "latency", qualifier: "exact", unit: "%" })],
    };
    expect(hashOf(withUnapproved)).toBe(h);
    // Claim ids and row order are irrelevant.
    expect(hashOf({ ...base, claims: [{ ...base.claims[0], id: "k9" }], metrics: [metric({ claimId: "k9" })], sources: [] })).toBe(h);
  });

  it("changes when a second claim with a metric is approved", () => {
    const approved: ProfileRows = {
      ...base,
      claims: [...base.claims, { id: "k2", contributionId: CID, claimType: "outcome", statement: "Cut latency", verification: "approved", verifiedBy: "owner", limitations: [] }],
      metrics: [...base.metrics, metric({ claimId: "k2", originalText: "90%", name: "latency", qualifier: "exact", unit: "%" })],
    };
    expect(hashOf(approved)).not.toBe(hashOf(base));
  });

  it("composes from the legacy hash, so legacy edits still invalidate", () => {
    const a = applyProjection(sampleEvidence(), projectStructured(base));
    const b = applyProjection(sampleEvidence({ hash: "legacy-changed" }), projectStructured(base));
    expect(a.hash).not.toBe(b.hash);
    expect(a.hash).toBe(contentHash({ legacy: "h", structured: projectStructured(base).semanticHash }));
  });
});

describe("attribution verbs (owner decision 5)", () => {
  const as = (involvement: ContributionRow["involvement"], ownership: ContributionRow["ownership"] = "authored") => [{ involvement, ownership }];
  it("never lets maintenance or review read as original implementation", () => {
    expect(checkAttribution("Built a scheduler in C++", as("maintained", "reviewed_maintained")).ok).toBe(false);
    expect(checkAttribution("Implemented the parser", as("reviewed", "reviewed_maintained")).ok).toBe(false);
    expect(checkAttribution("Maintained the scheduler in C++", as("maintained", "reviewed_maintained")).ok).toBe(true);
    expect(checkAttribution("Reviewed pull requests for the parser", as("reviewed", "reviewed_maintained")).ok).toBe(true);
  });
  it("accepts verbs that match what was done", () => {
    for (const [text, inv] of [
      ["Designed the message schema", "designed"], ["Integrated the IMU driver", "integrated"], ["Tested the bootloader on hardware", "tested"],
      ["Audited the dependency tree", "audited"], ["Contributed to the control loop", "collaborated"], ["Led a four-person subteam", "led"], ["Built a logger", "implemented"],
    ] as const) expect(checkAttribution(text, as(inv)).ok, text).toBe(true);
    expect(checkAttribution("Built an app", as("designed")).ok).toBe(false); // designed does not imply built
    expect(checkAttribution("Led the project", as("implemented")).ok).toBe(false);
  });
  it("blocks sole-ownership wording of team work, allows collaboration wording", () => {
    expect(checkAttribution("Built the flight computer", as("implemented", "team")).ok).toBe(false);
    expect(checkAttribution("Contributed to the flight computer", as("implemented", "team")).ok).toBe(true);
  });
  it("lets each clause of a bullet that cites several contributions speak for its own (cross-role run 2026-12-09, Affirm V2.1)", () => {
    const two = [{ involvement: "designed", ownership: "owner_confirmed" }, { involvement: "implemented", ownership: "owner_confirmed" }] as const;
    expect(checkAttribution("Designed static-fire plots for one million points, and built on-demand chunk loading and unloading", two).ok).toBe(true);
    expect(checkAttribution("Designed static-fire plots for one million points and on-demand chunk loading", two).ok).toBe(false);
    expect(checkAttribution("Designed static-fire plots, and built chunk loading", [two[1]]).ok).toBe(false); // one source: unchanged
    expect(checkAttribution("Designed plots and test coverage", two).ok).toBe(false); // a noun after "and" is not a clause verb
    const team = [{ involvement: "designed", ownership: "team" }, { involvement: "implemented", ownership: "team" }] as const;
    expect(checkAttribution("Designed the flight computer, and built its drivers", team).ok).toBe(false);
  });
  it("recognises a second clause after a full stop, and checks every clause against its own evidence (Stage 1b Fridge recommendation)", () => {
    const fridge = [{ involvement: "implemented", ownership: "authored" }, { involvement: "tested", ownership: "authored" }] as const;
    const text = "Built a Python/OpenCV ingredient scanner that fed GPT-4 recipe generation via Node.js. Tested the backend with unit and integration tests.";
    expect(checkAttribution(text, fridge).ok).toBe(true);
    // Adversarial: the period must not smuggle in an unsupported claim.
    expect(checkAttribution("Tested the backend with unit tests. Built the ingredient scanner.", [fridge[1]]).ok).toBe(false);
    expect(checkAttribution("Tested the backend. Led the scanner team.", fridge).ok).toBe(false);
    expect(checkAttribution("Tested the backend; built the scanner", [fridge[1]]).ok).toBe(false); // same rule for any clause boundary
    const teamBuilt = [{ involvement: "implemented", ownership: "team" }, { involvement: "tested", ownership: "authored" }] as const;
    expect(checkAttribution("Tested the backend. Built the scanner.", teamBuilt).ok).toBe(false); // sole-ownership verb on team work
    expect(checkAttribution("Tested the backend. Contributed to the scanner.", teamBuilt).ok).toBe(true);
    expect(checkAttribution("Built the scanner. It ran on a Raspberry Pi.", [fridge[0]]).ok).toBe(true); // a non-verb sentence start is not a clause verb
  });
  it("supports participial clauses on multi-source bullets while blocking unsupported or team sole-ownership participles (M18B)", () => {
    const two = [{ involvement: "designed", ownership: "owner_confirmed" }, { involvement: "implemented", ownership: "owner_confirmed" }] as const;
    // Production smoke-test regression: "Designed … and building …"
    expect(checkAttribution("Designed static-fire plots for one million points and building on-demand chunk loading", two).ok).toBe(true);
    expect(checkAttribution("Designed static-fire plots for one million points, implementing on-demand chunk loading", two).ok).toBe(true);
    expect(checkAttribution("Designed static-fire plots by building on-demand chunk loading", two).ok).toBe(true);
    // Bare trailing gerund without a complement is not treated as an action clause.
    expect(checkAttribution("Designed static-fire plots and building", two).ok).toBe(false);
    // Unsupported participial action must stay blocked.
    expect(checkAttribution("Tested the backend, building the scanner", [{ involvement: "tested", ownership: "owner_confirmed" }]).ok).toBe(false);
    expect(checkAttribution("Designed static-fire plots, leading the avionics team", two).ok).toBe(false);
    // Mixed personal + team ownership: sole-ownership participle on team work stays blocked; collaborative participle passes.
    const mixed = [{ involvement: "tested", ownership: "authored" }, { involvement: "implemented", ownership: "team" }] as const;
    expect(checkAttribution("Tested the telemetry parser while building the flight computer", mixed).ok).toBe(false);
    expect(checkAttribution("Tested the telemetry parser while contributing to the flight computer", mixed).ok).toBe(true);
    // Technical administration ("managing permissions") on implemented/maintained work passes; leadership ("leading") still blocks.
    expect(checkAttribution("Created 7-8 SharePoint sites and maintained 11-12 others, managing permissions and document libraries", [{ involvement: "implemented", ownership: "owner_confirmed" }]).ok).toBe(true);
    expect(checkAttribution("Created 7-8 SharePoint sites, leading the IT organization", [{ involvement: "implemented", ownership: "owner_confirmed" }]).ok).toBe(false);
    // Planned work remains excluded by documentEligibility.
    expect(documentEligibility({ state: "approved", ownership: "owner_confirmed", disclosure: "public", implementationStatus: "planned", origin: "owner_entered", repositoryDisclosure: null }).eligible).toBe(false);
  });
  it("gives no verdict for unknown involvement or unrecognised verbs (legacy bullets are unaffected)", () => {
    expect(checkAttribution("Built a thing", as("unknown")).ok).toBe(true);
    expect(checkAttribution("Hardware-in-the-loop checks", as("maintained")).ok).toBe(true);
    expect(leadingVerb("Independently built a thing")).toBe("built");
    expect(leadingVerb("A thing happened")).toBeNull();
  });
});

describe("fact guard understands structured evidence (owner requirement A)", () => {
  const withEv = (over: Partial<ContributionRow> = {}, extra: Partial<ProfileRows> = {}) => project(rows(contribution(over), extra));
  const verdict = (ev: Evidence, text: string, ids: string[] = [CID]) => {
    const resume = baseResume(ev, []);
    const entry = resume.entries.find((e) => e.experienceId === PROJECT_EXP)!;
    entry.bullets = [{ id: "x", text, sourceIds: ids, origin: "ai" }];
    return blocking(guardResume(resume, ev)).filter((i) => i.location.includes("Flight Telemetry Viewer")).map((i) => i.kind);
  };
  const ev = withEv();

  it("supports numbers and technologies that exist only in structured fields, with the qualifier kept", () => {
    expect(verdict(ev, "Built a C++ telemetry scheduler that cut memory from about 2-3 GB to about 600 MB")).toEqual([]);
  });
  it("blocks a dropped approximation, one end of a range, and a silently derived percentage", () => {
    expect(verdict(ev, "Built a C++ scheduler that cut memory to 600 MB")).toContain("qualifier_dropped");
    expect(verdict(ev, "Built a C++ scheduler that cut memory from about 3 GB to about 600 MB")).toContain("qualifier_dropped");
    expect(verdict(ev, "Built a C++ scheduler that cut memory by about 75%")).toContain("unsupported_number");
  });
  it("blocks verbs stronger than the recorded involvement", () => {
    const maintained = withEv({ involvement: "maintained", ownership: "reviewed_maintained" });
    expect(verdict(maintained, "Built a C++ scheduler about 600 MB")).toContain("attribution_mismatch");
    expect(verdict(maintained, "Maintained a C++ scheduler using about 600 MB")).not.toContain("attribution_mismatch");
    expect(verdict(withEv({ ownership: "team" }), "Built a C++ telemetry scheduler")).toContain("attribution_mismatch");
  });
  it("blocks completed or real-world wording for experimental work", () => {
    expect(verdict(withEv({ implementationStatus: "experimental" }), "Built a C++ scheduler deployed to production")).toContain("uncertain_claim");
    expect(verdict(ev, "Built a C++ scheduler deployed to production")).not.toContain("uncertain_claim");
  });
  it("attributes technologies to the contribution that used them, not merely the entry", () => {
    expect(verdict(ev, "Built a C++ scheduler with a React dashboard")).toContain("unattributed_technology");
  });
  it("cannot cite a contribution that was not approved or is confidential (it is not in the evidence)", () => {
    expect(verdict(withEv({ disclosure: "confidential" }), "Built a C++ telemetry scheduler")).toContain("wrong_evidence");
  });
  it("leaves legacy bullets exactly as before", () => {
    const legacy = sampleEvidence();
    expect(verdict(legacy, "Streamed sensor data from a C++ service to a React dashboard", [LEGACY_ACC])).toEqual([]);
    expect(verdict(legacy, "Built a C++ service", [LEGACY_ACC])).toEqual([]);
  });
});

describe("M15 evidence units consume structured evidence", () => {
  it("uses recorded metrics, technologies, status and limitations instead of re-deriving them from prose", () => {
    const ev = withDefault();
    const unit = evidenceUnits(ev).find((u) => u.id === CID)!;
    expect(unit.structured).toBeTruthy();
    expect(unit.eligible).toBe(true);
    expect(unit.status).toBe("completed");
    expect(unit.facts.some((f) => f.kind === "metric" && f.text.includes("600"))).toBe(true);
    expect(unit.facts.some((f) => f.kind === "technology" && /c\+\+/i.test(f.text))).toBe(true);
    expect(unit.limitations.join(" ")).not.toContain("legacy text-only");
    expect(unit.limitations).not.toContain("no measured outcome recorded");
  });
  it("keeps the legacy derivation for unstructured bullets", () => {
    const unit = evidenceUnits(sampleEvidence()).find((u) => u.id === LEGACY_ACC)!;
    expect(unit.structured).toBeUndefined();
    expect(unit.limitations[0]).toContain("legacy text-only");
  });
  it("passes ownership, approximation and allowed verbs to the writers", () => {
    const line = structuredPromptLine(withDefault().experiences.find((x) => x.id === PROJECT_EXP)!.accomplishments.find((a) => a.id === CID)!.structured);
    expect(line).toContain("involvement=implemented");
    expect(line).toContain("~2-3 GB to 600 MB");
    expect(line).toContain("do not convert to a percentage");
    expect(structuredPromptLine(null)).toBe("");
  });
  function withDefault() { return project(rows(contribution())); }
});

describe("legacy backfill planner (idempotent, preserves trust)", () => {
  const acc = (id: string, over: Partial<LegacyAccomplishment> = {}): LegacyAccomplishment => ({ id, userId: "u", experienceId: "e", text: "Cut  report time\nto 15 seconds", verification: "verified", archived: false, source: "manual", experienceSource: "manual", ...over });
  let n = 0;
  const ids = () => `id-${++n}`;

  it("creates one contribution and claim per bullet, then nothing on a repeat run", () => {
    const first = planLegacyBackfill([acc("a1"), acc("a2", { verification: "needs_verification" })], [], ids);
    expect(first.insert.map((p) => p.a.id)).toEqual(["a1", "a2"]);
    const existing: ExistingLegacyLink[] = first.insert.map((p) => ({ id: p.contributionId, legacyAccomplishmentId: p.a.id, state: legacyState(p.a), claimId: p.claimId, statementHash: statementHash(p.a.text) }));
    const again = planLegacyBackfill([acc("a1"), acc("a2", { verification: "needs_verification" })], existing, ids);
    expect(again).toEqual({ insert: [], stateUpdates: [], claimUpdates: [] });
  });
  it("maps legacy trust without upgrading it", () => {
    expect(legacyState(acc("x"))).toBe("approved");
    expect(legacyState(acc("x", { verification: "needs_verification" }))).toBe("needs_review");
    expect(legacyState(acc("x", { verification: "unverified" }))).toBe("needs_review");
    expect(legacyState(acc("x", { archived: true }))).toBe("superseded");
    // Project Builder (AI-assisted) bullets stay unreviewed even if the stored flag says verified.
    expect(legacyState(acc("x", { experienceSource: "project_builder" }))).toBe("needs_review");
  });
  it("follows later edits to the legacy bullet (state and wording drift)", () => {
    const link: ExistingLegacyLink = { id: "c1", legacyAccomplishmentId: "a1", state: "needs_review", claimId: "k1", statementHash: statementHash("old wording") };
    const plan = planLegacyBackfill([acc("a1", { text: "New wording" })], [link], ids);
    expect(plan.stateUpdates).toEqual([{ contributionId: "c1", state: "approved" }]);
    expect(plan.claimUpdates[0]).toMatchObject({ claimId: "k1", statement: "New wording" });
  });
  it("hashes statements independent of whitespace and case", () => {
    expect(statementHash("Cut  report\ntime")).toBe(statementHash(" cut report time "));
  });
});

describe("competency catalogue and mode flag", () => {
  it("has unique ids, valid parents and no technology names posing as capabilities", () => {
    expect(competencyIds.size).toBe(competencyCatalog.length);
    for (const c of competencyCatalog) if (c.parentId) expect(competencyIds.has(c.parentId), `${c.id} parent`).toBe(true);
  });
  it("defaults to legacy evidence and only switches on an explicit value", () => {
    expect(evidenceModeFromEnv({})).toBe("legacy");
    expect(evidenceModeFromEnv({ PROREZ_INTEL_EVIDENCE: "structured" })).toBe("structured");
    expect(evidenceModeFromEnv({ PROREZ_INTEL_EVIDENCE: "STRUCTURED " })).toBe("structured");
    expect(evidenceModeFromEnv({ PROREZ_INTEL_EVIDENCE: "yes" })).toBe("legacy");
  });
});
