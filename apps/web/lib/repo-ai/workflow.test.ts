import { describe, expect, it } from "vitest";
import { documentEligibility } from "../profile/attribution";
import { BULK_INTENTS, parseBulkForm, parseReviewForm, REVIEW_INTENTS } from "./forms";
import { historicalClass, QUALITY_LABELS } from "./lifecycle";
import { formatSubsystemMap, parseGlobs, parseSubsystemMap, PROVIDERS, TRANSMISSION_NOTICE } from "./workflow";

const ID = "6f1c2b0e-3f9a-4c1d-9a55-0d1e2f3a4b5c";
const ID2 = "7a1c2b0e-3f9a-4c1d-9a55-0d1e2f3a4b5d";
const form = (entries: [string, string][]) => ({ get: (n: string) => entries.find(([k]) => k === n)?.[1] ?? null, getAll: (n: string) => entries.filter(([k]) => k === n).map(([, v]) => v) });

describe("review form parsing", () => {
  it("covers all 13 intents and rejects unknown ones", () => {
    expect(REVIEW_INTENTS).toHaveLength(13);
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "nope"]])).ok).toBe(false);
    expect(parseReviewForm(form([["intent", "approve"]])).ok).toBe(false);
  });
  it("approves only the claims submitted", () => {
    const r = parseReviewForm(form([["contributionId", ID], ["intent", "approve_claims"], ["claimId", ID2], ["claimId", "junk"]]));
    expect(r).toMatchObject({ ok: true, action: { type: "approve_claims", claimIds: [ID2] } });
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "approve_claims"]])).ok).toBe(false);
  });
  it("requires a valid role for ownership confirmation", () => {
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "confirm_ownership"], ["kind", "ceo"]])).ok).toBe(false);
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "confirm_ownership"], ["kind", "code_review"]])).ok).toBe(true);
  });
  it("validates disclosure, resolution and duplicate target", () => {
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "set_disclosure"], ["disclosure", "secret"]])).ok).toBe(false);
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "resolve_stale"], ["resolution", "keep_historical"]])).ok).toBe(true);
    expect(parseReviewForm(form([["contributionId", ID], ["intent", "supersede"], ["byId", "x"]])).ok).toBe(false);
  });
});

describe("bulk restrictions", () => {
  it("allows only claim decisions, rejection and quality labels", () => {
    expect([...BULK_INTENTS].sort()).toEqual(["approve_claims", "classify", "reject"]);
    for (const intent of ["confirm_ownership", "set_disclosure", "approve", "revoke"]) {
      const r = parseBulkForm(form([["bulkIntent", intent], ["select", ID]]));
      expect(r.ok).toBe(false);
    }
  });
  it("dedupes, drops invalid ids and requires a selection", () => {
    expect(parseBulkForm(form([["bulkIntent", "reject"], ["select", ID], ["select", ID], ["select", "bad"]]))).toMatchObject({ ok: true, ids: [ID] });
    expect(parseBulkForm(form([["bulkIntent", "reject"]])).ok).toBe(false);
  });
});

describe("historical classification", () => {
  const base = { detail: {} as Record<string, unknown> };
  it("keeps approved changed-source evidence flagged, not hidden", () => {
    expect(historicalClass({ ...base, state: "approved", sourceStatus: "changed" })).toBe("source_changed");
  });
  it("requires confirmation when every source was removed", () => {
    expect(historicalClass({ ...base, state: "approved", sourceStatus: "removed" })).toBe("needs_confirmation");
    expect(historicalClass({ detail: { historicalConfirmedAt: "2026-01-01" }, state: "approved", sourceStatus: "removed" })).toBe("historical_confirmed");
  });
  it("classifies proposals, revoked and inactive items", () => {
    expect(historicalClass({ ...base, state: "stale", sourceStatus: "changed" })).toBe("stale_proposal");
    expect(historicalClass({ ...base, state: "needs_review", sourceStatus: "current" }, "revoked")).toBe("revoked");
    expect(historicalClass({ ...base, state: "rejected", sourceStatus: "current" })).toBe("inactive");
    expect(historicalClass({ ...base, state: "approved", sourceStatus: "current" })).toBe("current");
  });
});

describe("eligibility with removed sources", () => {
  const ok = { state: "approved", ownership: "owner_confirmed", disclosure: "public", implementationStatus: "implemented", origin: "ai_extracted", repositoryDisclosure: "allowed" } as const;
  it("is ineligible until the owner confirms historical work", () => {
    expect(documentEligibility({ ...ok, sourceRemovedUnconfirmed: true }).eligible).toBe(false);
    expect(documentEligibility({ ...ok, sourceRemovedUnconfirmed: false }).eligible).toBe(true);
  });
  it("changed sources alone do not block", () => { expect(documentEligibility(ok).eligible).toBe(true); });
});

describe("repository settings and labels", () => {
  it("parses exclusion globs and rejects traversal or absolute paths", () => {
    expect(parseGlobs("docs/**\r\n\n*.log")).toEqual({ ok: true, globs: ["docs/**", "*.log"] });
    for (const bad of ["../x", "/etc", "a\\b", "a/../b"]) expect(parseGlobs(bad).ok).toBe(false);
    expect(parseGlobs(Array.from({ length: 101 }, (_, i) => `p${i}`).join("\n")).ok).toBe(false);
  });
  it("offers the six calibration labels and four providers", () => {
    expect(QUALITY_LABELS).toHaveLength(6);
    expect(PROVIDERS).toEqual(["gemini", "openai", "codex", "claude"]);
  });
  it("transmission notice states what is and is not sent", () => {
    expect(TRANSMISSION_NOTICE).toMatch(/Nothing is sent until you press Analyse/);
    expect(TRANSMISSION_NOTICE).toMatch(/never selected/);
    expect(TRANSMISSION_NOTICE).toMatch(/cannot recall/);
  });
});

describe("subsystem map parsing (owner input)", () => {
  it("parses lines and JSON, round-trips, and the shipped ProRez pilot map is valid", async () => {
    const m = parseSubsystemMap("# comment\ncomposition: apps/web/lib/composition/**\nrendering: apps/web/lib/studio/render.ts, apps/web/lib/studio/pdf*.ts");
    expect(m).toEqual({ ok: true, map: { composition: ["apps/web/lib/composition/**"], rendering: ["apps/web/lib/studio/render.ts", "apps/web/lib/studio/pdf*.ts"] } });
    if (m.ok) expect(parseSubsystemMap(formatSubsystemMap(m.map))).toEqual(m);
    expect(parseSubsystemMap('{"a":["x/**"]}')).toEqual({ ok: true, map: { a: ["x/**"] } });
    expect(parseSubsystemMap("")).toEqual({ ok: true, map: {} });
    const { readFileSync } = await import("node:fs");
    const pilot = JSON.parse(readFileSync("docs/m16/pilot/prorez-subsystem-map.json", "utf8"));
    const parsed = parseSubsystemMap(JSON.stringify(pilot));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(Object.keys(parsed.map).length).toBeGreaterThanOrEqual(10);
  });
  it("refuses unsafe or malformed maps", () => {
    for (const bad of ["no colon here", "a:", "a: ../x", "a: /abs", "a: x\\y","bad<name>: x/**", "a: x\na: y", "{not json", "[1]", '{"a":"str"}'])
      expect(parseSubsystemMap(bad).ok, bad).toBe(false);
    expect(parseSubsystemMap(Array.from({ length: 41 }, (_, i) => `s${i}: x/**`).join("\n")).ok).toBe(false);
  });
});
