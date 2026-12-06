import { describe, expect, it } from "vitest";
import type { CommitInfo } from "../github/client";
import type { Identity } from "../github/identity";
import { checkAttribution } from "../profile/attribution";
import { collectAttributionEvidence, type AttributionReader } from "./collect";
import { applyAction, classifySources, eligibility, findContradictions, planMaterialization, reconcileSourceStatus, TRANSITIONS, type ContributionSnapshot, type ExistingContribution } from "./lifecycle";
import { assessAttribution, confirmAttribution, KIND_SEMANTICS } from "./ownership";
import { answerToEffect, generateQuestions, type QuestionInput } from "./questions";
import type { ValidProposal } from "./types";

const NOW = new Date("2026-12-05T12:00:00Z");
const ids = (...v: [Identity["kind"], string, Identity["status"]?][]): Identity[] => v.map(([kind, value, status]) => ({ kind, value, status: status ?? "confirmed", source: "t" }));
const commit = (n: number, login: string | null, msg = "feat: x", email = `${login}@x.com`, name = login ?? "?"): CommitInfo => ({ sha: String(n).padStart(40, "0"), authorLogin: login, authorName: name, authorEmail: email, date: "2026-01-01T00:00:00Z", message: msg });
const many = (n: number, login: string, msg = "feat: work") => Array.from({ length: n }, (_, i) => commit(i + 1 + login.length * 1000, login, msg));

describe("attribution assessment (M16G): evidence suggests, the owner decides", () => {
  const me = ids(["github", "alexd"], ["email", "alex@x.com"]);
  it("cannot attribute anything without a confirmed identity", () => {
    const a = assessAttribution({ identities: ids(["github", "alexd", "candidate"]), commitsByPath: { "a.c": many(5, "alexd") } });
    expect(a.suggestedKind).toBe("unknown"); expect(a.confidence).toBe("none");
  });
  it("a sole committer is only a moderate SUGGESTION; stored ownership stays unverified and ineligible", () => {
    const a = assessAttribution({ identities: me, commitsByPath: { "a.c": many(9, "alexd"), "b.c": [] } });
    expect(a.suggestedKind).toBe("authored_implementation"); expect(a.confidence).toBe("moderate");
    expect(a.persisted).toEqual({ ownership: "unverified_inferred", involvement: "unknown" }); expect(a.needsOwnerConfirmation).toBe(true);
  });
  it("a single bulk commit is weak: it may be an import or squash", () => {
    const a = assessAttribution({ identities: me, commitsByPath: { "a.c": [commit(1, "alexd", "Initial import of vendor code")] } });
    expect(a.confidence).toBe("weak"); expect(a.conflicts.join(" ")).toMatch(/import|squash/);
  });
  it("a matching author NAME alone is flagged, not trusted", () => {
    const a = assessAttribution({ identities: ids(["name", "Alex Doe"], ["github", "alexd"]), commitsByPath: { "a.c": [{ ...commit(1, null, "feat", "other@y.com", "Alex Doe") }, ...many(3, "sam")] } });
    expect(a.stats.matchedByNameOnly).toBe(1); expect(a.conflicts.join(" ")).toMatch(/name only/);
  });
  it("review activity yields a code_review suggestion, never implementation", () => {
    const a = assessAttribution({ identities: me, commitsByPath: { "a.c": many(6, "sam") }, pulls: [{ number: 3, authorLogin: "sam", merged: true, reviewers: ["alexd"] }] });
    expect(a.suggestedKind).toBe("code_review"); expect(a.stats.commits).toBe(6); expect(a.stats.own).toBe(0);
  });
  it("small fixes to code others wrote suggest maintenance", () => {
    const a = assessAttribution({ identities: me, commitsByPath: { "a.c": [...many(8, "sam"), commit(900, "alexd", "fix: typo"), commit(901, "alexd", "chore: bump")] } });
    expect(a.suggestedKind).toBe("maintenance");
  });
  it("shared history suggests collaboration or team work, not authorship", () => {
    const a = assessAttribution({ identities: me, commitsByPath: { "a.c": [...many(6, "sam"), ...many(4, "alexd"), ...many(3, "kim")] } });
    expect(["collaborative_implementation", "team_level"]).toContain(a.suggestedKind);
  });
  it("no commit history means unknown; emails never appear in the assessment", () => {
    expect(assessAttribution({ identities: me, commitsByPath: {} }).suggestedKind).toBe("unknown");
    expect(JSON.stringify(assessAttribution({ identities: me, commitsByPath: { "a.c": many(3, "alexd") } }))).not.toContain("@x.com");
  });
});

describe("contribution kinds enforce claim semantics", () => {
  it("leadership cannot be recorded without the owner's own description and is never inferable", () => {
    expect(confirmAttribution("technical_leadership", "").ok).toBe(false);
    expect(confirmAttribution("technical_leadership", "I set the technical direction for a team of four and made the final design calls.").ok).toBe(true);
    expect(KIND_SEMANTICS.technical_leadership.inferable).toBe(false);
  });
  it("evidence of reviewing an implementation can never be worded as implementing it", () => {
    const r = confirmAttribution("code_review", "I reviewed every PR for this module.");
    expect(r.ok && r.value.involvement).toBe("reviewed");
    if (r.ok) {
      expect(checkAttribution("Implemented the telemetry subsystem", [{ involvement: r.value.involvement, ownership: r.value.ownership }]).ok).toBe(false);
      expect(checkAttribution("Reviewed the telemetry subsystem", [{ involvement: r.value.involvement, ownership: r.value.ownership }]).ok).toBe(true);
    }
  });
  it("team work cannot be worded as sole ownership; integration cannot claim the component was built", () => {
    const t = confirmAttribution("team_level", ""); const i = confirmAttribution("integration", "");
    if (t.ok) expect(checkAttribution("Built the platform", [{ involvement: t.value.involvement, ownership: t.value.ownership }]).ok).toBe(false);
    if (i.ok) expect(checkAttribution("Built the HAL", [{ involvement: i.value.involvement, ownership: i.value.ownership }]).ok).toBe(false);
  });
  it("accepting matching repository evidence records 'authored'; the owner's own word records 'owner_confirmed'", () => {
    const sug = { suggestedKind: "authored_implementation" as const, confidence: "moderate" as const, signals: ["9 of 10 commits"] };
    expect(confirmAttribution("authored_implementation", "", sug)).toMatchObject({ ok: true, value: { ownership: "authored" } });
    expect(confirmAttribution("authored_implementation", "I wrote it offline before the repo existed.")).toMatchObject({ ok: true, value: { ownership: "owner_confirmed" } });
  });
});

const snap = (over: Partial<ContributionSnapshot> = {}): ContributionSnapshot => ({
  id: "c1", userId: "u1", state: "needs_review", ownership: "unverified_inferred", involvement: "unknown", implementationStatus: "implemented", disclosure: "public", origin: "ai_extracted", version: 1, ownerEditedAt: null,
  sourceStatus: "current", title: "DMA telemetry", canonicalText: "Built DMA telemetry", detail: {}, proposalKey: "k1", repositoryDisclosure: "allowed",
  claims: [{ id: "k-a", claimType: "action", verification: "needs_review", statement: "x" }, { id: "k-b", claimType: "outcome", verification: "needs_review", statement: "y" }], ...over,
});
const run = (c: ContributionSnapshot, a: Parameters<typeof applyAction>[1]) => { const r = applyAction(c, a, NOW); if (!r.ok) throw new Error(r.error); return r; };

describe("evidence lifecycle", () => {
  it("approval needs every claim decided and is factual only: ownership stays unverified so the item is NOT résumé-eligible", () => {
    expect(applyAction(snap(), { type: "approve" }, NOW)).toMatchObject({ ok: false });
    const a = run(snap(), { type: "approve_claims", claimIds: ["k-a"] });
    expect(a.claimPatches).toEqual([{ id: "k-a", verification: "approved", verifiedBy: "owner" }]);
    const c2 = snap({ claims: [{ id: "k-a", claimType: "action", verification: "approved", statement: "x" }, { id: "k-b", claimType: "outcome", verification: "rejected", statement: "y" }] });
    const ok = run(c2, { type: "approve" });
    expect(ok.patch).toEqual({ state: "approved" });
    const approved = snap({ ...c2, state: "approved" });
    expect(eligibility(approved)).toMatchObject({ eligible: false, reason: expect.stringMatching(/ownership not established/) });
  });
  it("confirming ownership (a separate decision) makes an approved item eligible, and is recorded as an event", () => {
    const base = snap({ state: "approved", claims: [{ id: "k-a", claimType: "action", verification: "approved", statement: "x" }] });
    const r = run(base, { type: "confirm_ownership", kind: "authored_implementation", note: "I wrote the DMA path myself." });
    expect(r.patch).toMatchObject({ ownership: "owner_confirmed", involvement: "implemented" }); expect(r.events[0].action).toBe("ownership_confirmed");
    expect(eligibility({ ...base, ownership: r.patch.ownership!, involvement: r.patch.involvement! }).eligible).toBe(true);
  });
  it("rejects illegal state moves: rejected cannot be approved, superseded is terminal", () => {
    expect(applyAction(snap({ state: "rejected" }), { type: "approve" }, NOW).ok).toBe(false);
    expect(TRANSITIONS.superseded).toHaveLength(0);
    expect(applyAction(snap({ state: "superseded" }), { type: "reopen" }, NOW).ok).toBe(false);
    expect(applyAction(snap({ state: "rejected" }), { type: "reopen" }, NOW).ok).toBe(true);
  });
  it("owner corrections are recorded, mark the item owner-edited and carry the reason", () => {
    const r = run(snap({ state: "approved" }), { type: "correct", fields: { mechanism: "Ring buffer + DMA half-transfer interrupt", implementationStatus: "tested" }, reason: "AI missed the ring buffer" });
    expect(r.patch.ownerEditedAt).toBe(NOW.toISOString()); expect((r.patch.detail as Record<string, unknown>).mechanism).toMatch(/Ring buffer/);
    expect(r.events[0].diff).toMatchObject({ mechanism: { from: null } });
  });
  it("marking evidence confidential or revoking approval removes it from retrieval immediately", () => {
    const approved = snap({ state: "approved", ownership: "owner_confirmed", involvement: "implemented", claims: [{ id: "k-a", claimType: "action", verification: "approved", statement: "x" }] });
    expect(eligibility(approved).eligible).toBe(true);
    const c = run(approved, { type: "set_disclosure", disclosure: "confidential" });
    expect(c.invalidateCaches).toBe(true); expect(eligibility({ ...approved, disclosure: "confidential" }).eligible).toBe(false);
    const rv = run(approved, { type: "revoke", reason: "wrong project" });
    expect(rv.patch.state).toBe("needs_review"); expect(rv.claimPatches[0].verification).toBe("needs_review"); expect(eligibility({ ...approved, state: "needs_review" }).eligible).toBe(false);
  });
  it("a denied repository disclosure also blocks eligibility", () => {
    expect(eligibility(snap({ state: "approved", ownership: "owner_confirmed", repositoryDisclosure: "denied" })).eligible).toBe(false);
  });
  it("duplicates are superseded, never silently deleted", () => {
    const r = run(snap(), { type: "supersede", byId: "c2", reason: "duplicate of c2" });
    expect(r.patch.state).toBe("superseded"); expect(r.claimPatches.every((p) => p.verification === "superseded")).toBe(true);
    expect(applyAction(snap(), { type: "supersede", byId: "c1", reason: "x" }, NOW).ok).toBe(false);
  });
  it("owner context is kept as traceable context, not a change of facts", () => {
    const r = run(snap(), { type: "add_context", text: "Measured on rig A with a logic analyser." });
    expect(r.context?.text).toMatch(/rig A/); expect((r.patch.detail as { ownerContext: unknown[] }).ownerContext).toHaveLength(1);
  });
});

describe("changed and removed sources", () => {
  const files = new Map([["a.c", "sha-new"], ["moved/b.c", "sha-b"]]);
  it("classifies changed, removed and renamed sources (a rename keeps its blob)", () => {
    expect(classifySources([{ path: "a.c", blobSha: "sha-new" }], files)).toBe("current");
    expect(classifySources([{ path: "a.c", blobSha: "sha-old" }], files)).toBe("changed");
    expect(classifySources([{ path: "b.c", blobSha: "sha-b" }], files)).toBe("current"); // renamed to moved/b.c
    expect(classifySources([{ path: "gone.c", blobSha: "zzz" }], files)).toBe("removed");
  });
  it("approved evidence stays approved and eligible when its code later changes or disappears; it is only flagged", () => {
    const r = reconcileSourceStatus({ id: "c1", state: "approved", sourceStatus: "current" }, "removed");
    expect(r.patch).toEqual({ sourceStatus: "removed" }); expect(r.event?.action).toBe("source_changed");
  });
  it("unapproved proposals whose sources changed become stale and need re-review", () => {
    expect(reconcileSourceStatus({ id: "c1", state: "needs_review", sourceStatus: "current" }, "changed").patch.state).toBe("stale");
    expect(run(snap({ state: "stale" }), { type: "resolve_stale", resolution: "re_review" }).patch.state).toBe("needs_review");
  });
  it("a no-op reconcile writes nothing", () => { expect(reconcileSourceStatus({ id: "c1", state: "approved", sourceStatus: "changed" }, "changed").event).toBeNull(); });
});

const prop = (over: Partial<ValidProposal> = {}): ValidProposal => ({
  title: "DMA telemetry streaming", problem: null, implementation: "A FreeRTOS task streams telemetry through DMA transfers", decisions: [], technologies: [], competencies: [], outcome: null, validation: null, metrics: [], status: "implemented",
  facts: [], inferences: [], refs: [{ path: "a.c", blobSha: "s", lineStart: 1, lineEnd: 2, evidence: "implementation" }], limitations: [], confidence: 0.8, subsystem: "Core", proposalKey: "key-1", ...over,
});
const ex = (over: Partial<ExistingContribution> = {}): ExistingContribution => ({ id: "e1", proposalKey: "key-1", state: "needs_review", ownerEditedAt: null, subsystem: "Core", title: "DMA telemetry streaming", implementation: "A FreeRTOS task streams telemetry through DMA transfers", disclosure: "public", ...over });

describe("idempotent materialisation of proposals", () => {
  it("creates once; a repeat run only refreshes and never duplicates", () => {
    expect(planMaterialization([], [prop()]).map((s) => s.kind)).toEqual(["create"]);
    expect(planMaterialization([ex()], [prop()]).map((s) => s.kind)).toEqual(["refresh"]);
  });
  it("never overwrites approved or owner-edited evidence", () => {
    expect(planMaterialization([ex({ state: "approved" })], [prop()])[0].kind).toBe("keep");
    expect(planMaterialization([ex({ ownerEditedAt: NOW.toISOString() })], [prop()])[0].kind).toBe("keep");
  });
  it("a materially different later proposal becomes a NEW pending contribution flagged against the approved one", () => {
    const s = planMaterialization([ex({ state: "approved" })], [prop({ title: "Bootloader with signed firmware updates", implementation: "A dual-bank bootloader verifies signatures before swapping images" })])[0];
    expect(s.kind).toBe("create"); if (s.kind === "create") { expect(s.conflictsWith).toBe("e1"); expect(s.key).not.toBe("key-1"); }
  });
  it("does not resurrect what the owner rejected, and suppresses near-duplicates under another key", () => {
    expect(planMaterialization([ex({ state: "rejected" })], [prop()])[0].kind).toBe("skip_rejected");
    expect(planMaterialization([ex({ proposalKey: "other" })], [prop()])[0].kind).toBe("skip_duplicate");
  });
  it("collapses duplicates inside one batch", () => { expect(planMaterialization([], [prop(), prop()])).toHaveLength(1); });
  it("detects contradictory contributions about the same code", () => {
    const c = findContradictions([
      { id: "a", status: "implemented", paths: ["x.c", "y.c"], metrics: [{ name: "rate", originalText: "~950 Hz" }] },
      { id: "b", status: "planned", paths: ["x.c", "y.c"], metrics: [{ name: "rate", originalText: "400 Hz" }] },
    ]);
    expect(c.map((x) => x.reason).join(" ")).toMatch(/completion status/); expect(c.map((x) => x.reason).join(" ")).toMatch(/metric "rate"/);
  });
});

const qi = (over: Partial<QuestionInput> = {}): QuestionInput => ({ id: "c1", title: "DMA telemetry", subsystem: "Core", status: "implemented", ownership: "unverified_inferred", state: "needs_review", attribution: null, metrics: [], validation: null, confidence: 0.8, evidenceCount: 3, ...over });
describe("owner clarification", () => {
  it("groups ownership questions per subsystem so related items cost one answer", () => {
    const q = generateQuestions([qi({ id: "a" }), qi({ id: "b", title: "IMU filter" }), qi({ id: "c", subsystem: "Tests" })]);
    const own = q.filter((x) => x.kind === "ownership");
    expect(own).toHaveLength(2); expect(own.find((x) => x.subsystem === "Core")!.contributionIds.sort()).toEqual(["a", "b"]);
  });
  it("asks nothing about decided evidence and nothing about dependencies or tools", () => {
    expect(generateQuestions([qi({ ownership: "owner_confirmed" })])).toHaveLength(0);
    expect(generateQuestions([qi({ ownership: "owner_confirmed", state: "rejected" })])).toHaveLength(0);
  });
  it("asks whether a prose-only benchmark was actually executed, and about completion when status is unknown", () => {
    const q = generateQuestions([qi({ ownership: "owner_confirmed", status: "unknown", metrics: [{ name: "rate", originalText: "~950 Hz", provenance: "documented" }] })]);
    expect(q.map((x) => x.kind).sort()).toEqual(["benchmark_executed", "completion_status"]);
    expect(q.find((x) => x.kind === "benchmark_executed")!.prompt).toContain("~950 Hz");
    expect(generateQuestions([qi({ ownership: "owner_confirmed", metrics: [{ name: "rate", originalText: "12 us", provenance: "recorded" }], validation: "recorded" })])).toHaveLength(0);
  });
  it("is capped and prioritises ownership", () => {
    const many = Array.from({ length: 30 }, (_, i) => qi({ id: `c${i}`, subsystem: `S${i}` }));
    const q = generateQuestions(many, { max: 5 }); expect(q).toHaveLength(5); expect(q.every((x) => x.kind === "ownership")).toBe(true);
  });
  it("question ids are stable so the same gap is never asked twice", () => {
    expect(generateQuestions([qi()])[0].id).toBe(generateQuestions([qi()])[0].id);
  });
  it("an ownership answer becomes lifecycle actions plus a traceable owner statement; invalid answers are rejected", () => {
    const [q] = generateQuestions([qi({ id: "a" }), qi({ id: "b" })]);
    const e = answerToEffect(q, { questionId: q.id, value: "integration", text: "I wired the vendor DMA driver." });
    expect(e.actions.map((a) => a.contributionId).sort()).toEqual(["a", "b"]); expect(e.evidence.kind).toBe("owner_statement"); expect(e.evidence.summary).toMatch(/integrated an existing component/);
    expect(answerToEffect(q, { questionId: q.id, value: "not-a-kind", text: null }).error).toBeTruthy();
    expect(answerToEffect(q, { questionId: q.id, value: "integration", text: null, contributionIds: ["zzz"] }).error).toMatch(/does not apply/);
  });
  it("a benchmark answer requires the owner's own description and is stored as context", () => {
    const q = generateQuestions([qi({ ownership: "owner_confirmed", metrics: [{ name: "rate", originalText: "~950 Hz", provenance: "documented" }] })]).find((x) => x.kind === "benchmark_executed")!;
    expect(answerToEffect(q, { questionId: q.id, value: null, text: null }).error).toBeTruthy();
    expect(answerToEffect(q, { questionId: q.id, value: "measured_by_me", text: "Logic analyser, 10 minute run." }).context[0].text).toMatch(/Logic analyser/);
  });
});

describe("bounded attribution collection", () => {
  it("pins history to the analysed commit and bounds the number of requests", async () => {
    const calls: string[] = [];
    const reader: AttributionReader = {
      listCommits: async (_o, _n, opts) => { calls.push(`c:${opts.branch}:${opts.path}`); return many(2, "alexd"); },
      listPulls: async () => Array.from({ length: 30 }, (_, i) => ({ number: i + 1, authorLogin: "sam", merged: true, title: "t" })),
      listReviewers: async () => { calls.push("r"); return ["alexd"]; },
    };
    const paths = Array.from({ length: 20 }, (_, i) => `f${i}.c`);
    const r = await collectAttributionEvidence(reader, { owner: "o", name: "r" }, "a".repeat(40), paths, ids(["github", "alexd"]), { maxPaths: 4, maxPulls: 5, maxRequests: 8 });
    expect(calls.filter((c) => c.startsWith("c:"))).toHaveLength(4); expect(calls.every((c) => !c.startsWith("c:") || c.includes("a".repeat(40)))).toBe(true);
    expect(r.requests).toBeLessThanOrEqual(8); expect(r.truncated).toBe(true);
  });
});
