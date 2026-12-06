/**
 * Evidence lifecycle (M16G): the pure rules behind every review operation M16H will expose. No database here; `service.ts`
 * loads a snapshot, calls `applyAction`, and writes the returned patch, claim patches and events in one transaction.
 *
 * Principles:
 *  - Factual approval (claims) and personal ownership are separate decisions; approving a contribution never grants ownership.
 *  - AI output never overwrites an owner-edited, approved, rejected or superseded contribution (`planMaterialization`).
 *  - Approved evidence stays valid historically when its sources later change or disappear; it is flagged, not demoted.
 *  - Confidentiality changes and revocations change `state`/`disclosure` immediately, which removes the item from retrieval
 *    (`documentEligibility`) and changes the semantic hash that every generation cache is keyed on.
 */
import { createHash } from "node:crypto";
import { documentEligibility } from "../profile/attribution";
import type { Disclosure, ImplementationStatus, Involvement, Ownership, ReviewState } from "../profile/types";
import { confirmAttribution, CONTRIBUTION_KINDS, type AttributionAssessment, type ContributionKind } from "./ownership";
import { similarity } from "./validate";
import type { ValidProposal, ValidRef } from "./types";

export interface ClaimSnapshot { id: string; claimType: string; verification: ReviewState; statement: string }
export interface ContributionSnapshot {
  id: string; userId: string; state: ReviewState; ownership: Ownership; involvement: Involvement; implementationStatus: ImplementationStatus; disclosure: Disclosure;
  origin: string; version: number; ownerEditedAt: string | null; sourceStatus: "current" | "changed" | "removed"; title: string; canonicalText: string | null;
  detail: Record<string, unknown>; claims: ClaimSnapshot[]; proposalKey: string | null; repositoryDisclosure: "undecided" | "allowed" | "denied" | null;
}

export type Action =
  | { type: "approve_claims"; claimIds: string[] }
  | { type: "reject_claims"; claimIds: string[]; reason: string }
  | { type: "approve" }
  | { type: "reject"; reason: string }
  | { type: "reopen" }
  | { type: "confirm_ownership"; kind: ContributionKind; note: string; suggestion?: Pick<AttributionAssessment, "suggestedKind" | "confidence" | "signals"> }
  | { type: "correct"; fields: Partial<{ title: string; problem: string | null; implementation: string | null; mechanism: string | null; outcome: string | null; validation: string | null; limitations: string[]; implementationStatus: ImplementationStatus; canonicalText: string | null }>; reason: string }
  | { type: "add_context"; text: string }
  | { type: "set_disclosure"; disclosure: Disclosure }
  | { type: "supersede"; byId: string; reason: string }
  | { type: "mark_stale"; reason: string }
  | { type: "resolve_stale"; resolution: "keep_historical" | "re_review" | "supersede" }
  | { type: "revoke"; reason: string };

export interface EventDraft { entityType: "contribution" | "claim"; entityId: string; action: string; fromState: string | null; toState: string | null; actor: "owner" | "system" | "ai"; diff?: Record<string, unknown> }
export interface ContributionPatch {
  state?: ReviewState; ownership?: Ownership; involvement?: Involvement; ownershipBasis?: string; implementationStatus?: ImplementationStatus; disclosure?: Disclosure;
  title?: string; canonicalText?: string | null; detail?: Record<string, unknown>; ownerEditedAt?: string; sourceStatus?: ContributionSnapshot["sourceStatus"];
}
export interface ClaimPatch { id: string; verification: ReviewState; verifiedBy: "owner" | null; statement?: string }
export type Applied =
  | { ok: true; patch: ContributionPatch; claimPatches: ClaimPatch[]; events: EventDraft[]; invalidateCaches: boolean; context?: { text: string } }
  | { ok: false; error: string };

/** Legal state moves. `stale` is never entered from `approved` automatically (see `reconcileSourceStatus`). */
export const TRANSITIONS: Record<ReviewState, readonly ReviewState[]> = {
  extracted: ["needs_review", "approved", "rejected", "superseded", "stale"],
  needs_review: ["approved", "rejected", "superseded", "stale"],
  approved: ["needs_review", "rejected", "superseded", "stale"],
  rejected: ["needs_review"],
  superseded: [],
  stale: ["needs_review", "rejected", "superseded"],
};
const canMove = (from: ReviewState, to: ReviewState) => from === to || TRANSITIONS[from].includes(to);
const fail = (error: string): Applied => ({ ok: false, error });
const clip = (s: string, n = 1000) => s.trim().slice(0, n);

export function applyAction(c: ContributionSnapshot, a: Action, now: Date): Applied {
  const at = now.toISOString();
  const ev = (action: string, toState: string | null, diff?: Record<string, unknown>, entity: EventDraft["entityType"] = "contribution", id = c.id, from: string | null = c.state): EventDraft => ({ entityType: entity, entityId: id, action, fromState: from, toState, actor: "owner", ...(diff ? { diff } : {}) });
  const detail = () => ({ ...c.detail });
  const move = (to: ReviewState): string | null => (canMove(c.state, to) ? null : `A ${c.state} contribution cannot become ${to}.`);

  switch (a.type) {
    case "approve_claims": {
      const targets = c.claims.filter((x) => a.claimIds.includes(x.id));
      if (!a.claimIds.length || targets.length !== a.claimIds.length) return fail("One or more claims do not belong to this contribution.");
      if (c.state === "rejected" || c.state === "superseded") return fail(`Claims of a ${c.state} contribution cannot be approved.`);
      const claimPatches: ClaimPatch[] = targets.filter((x) => x.verification !== "approved").map((x) => ({ id: x.id, verification: "approved", verifiedBy: "owner" }));
      return { ok: true, patch: {}, claimPatches, events: claimPatches.map((p) => ev("claim_approved", "approved", undefined, "claim", p.id, c.claims.find((x) => x.id === p.id)!.verification)), invalidateCaches: false };
    }
    case "reject_claims": {
      const targets = c.claims.filter((x) => a.claimIds.includes(x.id));
      if (!a.claimIds.length || targets.length !== a.claimIds.length) return fail("One or more claims do not belong to this contribution.");
      const claimPatches: ClaimPatch[] = targets.map((x) => ({ id: x.id, verification: "rejected", verifiedBy: null }));
      return { ok: true, patch: {}, claimPatches, events: claimPatches.map((p) => ev("claim_rejected", "rejected", { reason: clip(a.reason, 300) }, "claim", p.id, c.claims.find((x) => x.id === p.id)!.verification)), invalidateCaches: c.state === "approved" };
    }
    case "approve": {
      const bad = move("approved"); if (bad) return fail(bad);
      const open = c.claims.filter((x) => x.verification === "extracted" || x.verification === "needs_review");
      if (open.length) return fail(`${open.length} claim(s) still need your decision. Approve or reject each factual claim first.`);
      if (!c.claims.some((x) => x.verification === "approved")) return fail("Approve at least one factual claim before approving the contribution.");
      // Approval is factual only. Ownership stays whatever it is; eligibility is evaluated separately.
      return { ok: true, patch: { state: "approved" }, claimPatches: [], events: [ev("approved", "approved")], invalidateCaches: true };
    }
    case "reject": {
      const bad = move("rejected"); if (bad) return fail(bad);
      return { ok: true, patch: { state: "rejected" }, claimPatches: c.claims.filter((x) => x.verification !== "rejected").map((x) => ({ id: x.id, verification: "rejected" as const, verifiedBy: null })), events: [ev("rejected", "rejected", { reason: clip(a.reason, 300) })], invalidateCaches: true };
    }
    case "reopen": {
      if (c.state !== "rejected") return fail("Only a rejected contribution can be reopened.");
      return { ok: true, patch: { state: "needs_review" }, claimPatches: [], events: [ev("reopened", "needs_review")], invalidateCaches: true };
    }
    case "confirm_ownership": {
      if (c.state === "superseded" || c.state === "rejected") return fail(`A ${c.state} contribution cannot be attributed.`);
      if (!CONTRIBUTION_KINDS.includes(a.kind)) return fail("Unknown contribution type.");
      const r = confirmAttribution(a.kind, a.note, a.suggestion);
      if (!r.ok) return fail(r.error);
      const d = detail(); d.attribution = { kind: a.kind, confirmedAt: at, basis: r.value.basis };
      return { ok: true, patch: { ownership: r.value.ownership, involvement: r.value.involvement, ownershipBasis: r.value.basis, detail: d, ownerEditedAt: at }, claimPatches: [], events: [ev("ownership_confirmed", c.state, { kind: a.kind, ownership: r.value.ownership, involvement: r.value.involvement, from: { ownership: c.ownership, involvement: c.involvement } })], invalidateCaches: true };
    }
    case "correct": {
      if (c.state === "superseded") return fail("A superseded contribution cannot be edited.");
      const d = detail(); const changed: Record<string, unknown> = {}; const patch: ContributionPatch = {};
      for (const k of ["problem", "implementation", "mechanism", "outcome", "validation"] as const) if (k in a.fields) { changed[k] = { from: d[k] ?? null, to: a.fields[k] ?? null }; d[k] = a.fields[k] ? clip(a.fields[k]!, 600) : null; }
      if (a.fields.limitations) { changed.limitations = true; d.limitations = a.fields.limitations.map((x) => clip(x, 200)).slice(0, 8); }
      if (a.fields.title) { patch.title = clip(a.fields.title, 160); changed.title = true; }
      if ("canonicalText" in a.fields) { patch.canonicalText = a.fields.canonicalText ? clip(a.fields.canonicalText, 600) : null; changed.canonicalText = true; }
      if (a.fields.implementationStatus) { patch.implementationStatus = a.fields.implementationStatus; changed.implementationStatus = { from: c.implementationStatus, to: a.fields.implementationStatus }; }
      if (!Object.keys(changed).length) return fail("Nothing to change.");
      const corrections = Array.isArray(d.corrections) ? (d.corrections as unknown[]).slice(-19) : []; d.corrections = [...corrections, { at, reason: clip(a.reason, 300), fields: Object.keys(changed) }];
      return { ok: true, patch: { ...patch, detail: d, ownerEditedAt: at }, claimPatches: [], events: [ev("corrected", c.state, changed)], invalidateCaches: true };
    }
    case "add_context": {
      const text = a.text.trim(); if (text.length < 3) return fail("Context is empty.");
      const d = detail(); const list = Array.isArray(d.ownerContext) ? (d.ownerContext as unknown[]).slice(-19) : []; d.ownerContext = [...list, { at, text: clip(text, 800) }];
      return { ok: true, patch: { detail: d, ownerEditedAt: at }, claimPatches: [], events: [ev("context_added", c.state)], invalidateCaches: true, context: { text: clip(text, 800) } };
    }
    case "set_disclosure": {
      if (c.disclosure === a.disclosure) return fail(`Already ${a.disclosure}.`);
      return { ok: true, patch: { disclosure: a.disclosure }, claimPatches: [], events: [ev("disclosure_changed", c.state, { from: c.disclosure, to: a.disclosure })], invalidateCaches: true };
    }
    case "supersede": {
      if (a.byId === c.id) return fail("A contribution cannot supersede itself.");
      const bad = move("superseded"); if (bad) return fail(bad);
      return { ok: true, patch: { state: "superseded" }, claimPatches: c.claims.filter((x) => x.verification !== "superseded").map((x) => ({ id: x.id, verification: "superseded" as const, verifiedBy: null })), events: [ev("superseded", "superseded", { by: a.byId, reason: clip(a.reason, 300) })], invalidateCaches: true };
    }
    case "mark_stale": {
      const bad = move("stale"); if (bad) return fail(bad);
      return { ok: true, patch: { state: "stale" }, claimPatches: [], events: [ev("marked_stale", "stale", { reason: clip(a.reason, 300) })], invalidateCaches: true };
    }
    case "resolve_stale": {
      // Approved evidence whose cited code changed or was removed is resolved the same way as stale proposals.
      if (c.state === "approved" && c.sourceStatus !== "current") {
        if (a.resolution === "supersede") return applyAction(c, { type: "supersede", byId: "(owner)", reason: "no longer accurate" }, now);
        if (a.resolution === "re_review") return applyAction(c, { type: "revoke", reason: "owner requested re-review after source change" }, now);
        const d = detail(); d.historicalConfirmedAt = at;
        return { ok: true, patch: { detail: d, ownerEditedAt: at }, claimPatches: [], events: [ev("confirmed_historical", c.state, { sourceStatus: c.sourceStatus })], invalidateCaches: true };
      }
      if (c.state !== "stale") return fail("Only a stale contribution, or approved evidence whose sources changed, needs this resolution.");
      if (a.resolution === "supersede") return applyAction(c, { type: "supersede", byId: "(owner)", reason: "stale evidence retired" }, now);
      const claimPatches: ClaimPatch[] = a.resolution === "re_review" ? c.claims.filter((x) => x.verification === "approved").map((x) => ({ id: x.id, verification: "needs_review" as const, verifiedBy: null })) : [];
      return { ok: true, patch: { state: "needs_review", sourceStatus: a.resolution === "keep_historical" ? c.sourceStatus : "current" }, claimPatches, events: [ev(a.resolution === "keep_historical" ? "stale_kept_historical" : "stale_re_review", "needs_review")], invalidateCaches: true };
    }
    case "revoke": {
      if (c.state !== "approved") return fail("Only approved evidence can be revoked.");
      return { ok: true, patch: { state: "needs_review" }, claimPatches: c.claims.filter((x) => x.verification === "approved").map((x) => ({ id: x.id, verification: "needs_review" as const, verifiedBy: null })), events: [ev("revoked", "needs_review", { reason: clip(a.reason, 300) })], invalidateCaches: true };
    }
  }
}

/** Résumé eligibility of a snapshot, with the reason. Single source of truth: profile/attribution.ts. */
export function eligibility(c: ContributionSnapshot) {
  return documentEligibility({ state: c.state, ownership: c.ownership, disclosure: c.disclosure, implementationStatus: c.implementationStatus, origin: c.origin as never, repositoryDisclosure: c.repositoryDisclosure, sourceRemovedUnconfirmed: c.sourceStatus === "removed" && !c.detail.historicalConfirmedAt });
}

// ---- source change handling -----------------------------------------------------------------------------------------
export type SourceChange = "current" | "changed" | "removed";
/** Compares a contribution's pinned source refs with the current snapshot files (path -> blob sha). Renames follow the blob. */
export function classifySources(refs: readonly Pick<ValidRef, "path" | "blobSha">[], current: ReadonlyMap<string, string>): SourceChange {
  if (!refs.length) return "current";
  const byBlob = new Set(current.values());
  let changed = 0; let removed = 0;
  for (const r of refs) {
    if (current.get(r.path) === r.blobSha || byBlob.has(r.blobSha)) continue;
    if (current.has(r.path)) changed++; else removed++;
  }
  return removed === refs.length ? "removed" : changed + removed > 0 ? "changed" : "current";
}

/**
 * What a source change does. Approved evidence is NEVER demoted by a later repository change: the accomplishment happened at the
 * pinned commit, so it stays approved and eligible and is only flagged for an optional look. Unapproved proposals whose sources
 * changed are `stale` (their text may no longer describe the code). A contribution rejected or superseded is left alone.
 * Renewed review is REQUIRED only when: AI re-extraction proposes materially different content (see planMaterialization), consent
 * or disclosure is revoked, or the owner marks it stale.
 */
export function reconcileSourceStatus(c: Pick<ContributionSnapshot, "id" | "state" | "sourceStatus">, observed: SourceChange): { patch: { sourceStatus?: SourceChange; state?: ReviewState }; event: EventDraft | null } {
  if (observed === c.sourceStatus) return { patch: {}, event: null };
  const patch: { sourceStatus: SourceChange; state?: ReviewState } = { sourceStatus: observed };
  let toState: ReviewState | null = null;
  if (observed !== "current" && (c.state === "extracted" || c.state === "needs_review")) { patch.state = "stale"; toState = "stale"; }
  return { patch, event: { entityType: "contribution", entityId: c.id, action: observed === "current" ? "source_restored" : "source_changed", fromState: c.state, toState: toState ?? c.state, actor: "system", diff: { sourceStatus: { from: c.sourceStatus, to: observed } } } };
}

// ---- materialising proposals ---------------------------------------------------------------------------------------
export interface ExistingContribution { id: string; proposalKey: string | null; state: ReviewState; ownerEditedAt: string | null; subsystem: string | null; title: string; implementation: string; disclosure: Disclosure }
export type MaterializeStep =
  | { kind: "create"; proposal: ValidProposal; key: string; conflictsWith?: string }
  | { kind: "refresh"; proposal: ValidProposal; existingId: string }
  | { kind: "keep"; proposal: ValidProposal; existingId: string; reason: string }
  | { kind: "skip_duplicate"; proposal: ValidProposal; existingId: string }
  | { kind: "skip_rejected"; proposal: ValidProposal; existingId: string };

const PROTECTED: ReadonlySet<ReviewState> = new Set(["approved", "rejected", "superseded"]);
const textOf = (p: ValidProposal) => `${p.title} ${p.implementation}`;

/**
 * Idempotent: running the same proposals twice yields only keep/refresh steps the second time. Never overwrites approved or
 * owner-edited evidence; a materially different later proposal becomes a NEW pending contribution flagged against the old one.
 */
export function planMaterialization(existing: readonly ExistingContribution[], proposals: readonly ValidProposal[]): MaterializeStep[] {
  const byKey = new Map(existing.filter((e) => e.proposalKey).map((e) => [e.proposalKey!, e]));
  const steps: MaterializeStep[] = []; const batch = new Map<string, ValidProposal>();
  for (const p of proposals) {
    if (batch.has(p.proposalKey)) continue; batch.set(p.proposalKey, p);
    const same = byKey.get(p.proposalKey);
    if (same) {
      const sim = similarity(textOf(p), `${same.title} ${same.implementation}`);
      if (same.state === "rejected") { steps.push({ kind: "skip_rejected", proposal: p, existingId: same.id }); continue; }
      if (PROTECTED.has(same.state) || same.ownerEditedAt) {
        if (sim >= 0.5) { steps.push({ kind: "keep", proposal: p, existingId: same.id, reason: "owner-reviewed evidence is unchanged in substance" }); continue; }
        steps.push({ kind: "create", proposal: p, key: `${p.proposalKey}:${createHash("sha256").update(textOf(p)).digest("hex").slice(0, 8)}`, conflictsWith: same.id }); continue;
      }
      steps.push({ kind: "refresh", proposal: p, existingId: same.id }); continue;
    }
    const twin = existing.find((e) => e.subsystem === p.subsystem && e.state !== "superseded" && similarity(textOf(p), `${e.title} ${e.implementation}`) >= 0.6);
    if (twin) { steps.push(twin.state === "rejected" ? { kind: "skip_rejected", proposal: p, existingId: twin.id } : { kind: "skip_duplicate", proposal: p, existingId: twin.id }); continue; }
    steps.push({ kind: "create", proposal: p, key: p.proposalKey });
  }
  return steps;
}

/** Pairs of live contributions that disagree about the same code (same files, different completion status or the same metric with different numbers). */
export function findContradictions(list: readonly { id: string; status: ImplementationStatus; paths: readonly string[]; metrics: readonly { name: string; originalText: string }[] }[]): { a: string; b: string; reason: string }[] {
  const out: { a: string; b: string; reason: string }[] = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const x = list[i], y = list[j];
    const shared = x.paths.filter((p) => y.paths.includes(p)).length / Math.max(1, Math.min(x.paths.length, y.paths.length));
    if (shared < 0.5) continue;
    if (x.status !== y.status && x.status !== "unknown" && y.status !== "unknown") out.push({ a: x.id, b: y.id, reason: `same files, different completion status (${x.status} vs ${y.status})` });
    for (const m of x.metrics) { const o = y.metrics.find((n) => n.name.toLowerCase() === m.name.toLowerCase()); if (o && o.originalText.trim() !== m.originalText.trim()) out.push({ a: x.id, b: y.id, reason: `metric "${m.name}" differs ("${m.originalText}" vs "${o.originalText}")` }); }
  }
  return out;
}

// ---- historical vs current-claim distinctions (shown in the interface) --------------------------------------------------------
export type HistoricalClass = "current" | "historical_confirmed" | "needs_confirmation" | "source_changed" | "stale_proposal" | "revoked" | "inactive";
/**
 * - current: cited sources still match the repository.
 * - source_changed: approved work whose cited files changed. Still eligible as COMPLETED work at the pinned commit, but
 *   present-tense claims (what the code does now) may be outdated; flagged for an optional look.
 * - needs_confirmation: approved work whose cited files are ALL gone. NOT eligible until the owner confirms it is historical work
 *   (resolve_stale keep_historical), re-reviews it, or retires it. Nothing contradicted is used silently.
 * - historical_confirmed: the owner confirmed removed/changed code is historical work.
 */
export function historicalClass(c: Pick<ContributionSnapshot, "state" | "sourceStatus" | "detail">, lastEvent?: string | null): HistoricalClass {
  if (c.state === "rejected" || c.state === "superseded") return "inactive";
  if (lastEvent === "revoked" && c.state !== "approved") return "revoked";
  if (c.state === "stale") return "stale_proposal";
  if (c.state !== "approved" || c.sourceStatus === "current") return "current";
  if (c.detail.historicalConfirmedAt) return "historical_confirmed";
  return c.sourceStatus === "removed" ? "needs_confirmation" : "source_changed";
}

/** Owner calibration labels for proposals. Recorded as events only; nothing adjusts prompts or scoring automatically. */
export const QUALITY_LABELS = ["valuable_accomplishment", "low_value_observation", "duplicate", "incorrect_interpretation", "incorrect_ownership", "unsupported_or_misleading"] as const;
export type QualityLabel = (typeof QUALITY_LABELS)[number];
