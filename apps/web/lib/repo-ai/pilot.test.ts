import { describe, expect, it } from "vitest";
import { scorePilot, type GoldItem, type ReviewedProposal } from "./pilot";

const gold = (n: number, confirmed = true): GoldItem[] => Array.from({ length: n }, (_, i) => ({ id: `g${i}`, title: `g${i}`, paths: [`a${i}.ts`], confirmedByOwner: confirmed }));
const prop = (i: number, over: Partial<ReviewedProposal> = {}): ReviewedProposal => ({ id: `p${i}`, title: `p${i}`, paths: [`a${i}.ts`], label: "valuable_accomplishment", refsChecked: 2, refsAccurate: 2, ownershipCorrect: true, correctAssociation: true, unsupportedClaims: 0, ...over });
const usage = { calls: 4, inputTokens: 1000, outputTokens: 200, costUsd: 0.01, latencyMs: 5000, cacheHits: 1, cacheMisses: 3 };

describe("scorePilot", () => {
  it("computes precision, recall, burden, ref accuracy and cache reuse", () => {
    const r = scorePilot(gold(4), [prop(0), prop(1), prop(2, { label: "duplicate", refsAccurate: 1 }), prop(9, { label: "incorrect_ownership", ownershipCorrect: false })], usage, "live");
    expect(r.precision).toBe(0.5); expect(r.recall).toBe(0.5); expect(r.duplicates).toBe(1); expect(r.incorrectOwnership).toBe(1);
    expect(r.reviewBurden).toBe(2); expect(r.refAccuracy).toBeCloseTo(7 / 8); expect(r.usage.cacheReuse).toBe(0.25); expect(r.status).toBe("scored");
  });
  it("is a draft while any gold item is unconfirmed or the set is empty", () => {
    expect(scorePilot(gold(2, false), [prop(0)], usage, "live").status).toBe("draft");
    expect(scorePilot([], [], usage, "live")).toMatchObject({ status: "draft", precision: null, recall: null });
  });
  it("never presents scripted runs as live quality and warns on tiny samples", () => {
    const r = scorePilot(gold(1), [prop(0)], usage, "scripted");
    expect(r.provenance).toBe("scripted"); expect(r.notes.join(" ")).toMatch(/not live extraction quality/); expect(r.notes.join(" ")).toMatch(/Fewer than 20/);
  });
  it("counts unlabelled proposals as not valuable and flags unsupported claims", () => {
    const r = scorePilot(gold(2), [prop(0), prop(1, { label: null }), prop(2, { label: "unsupported_or_misleading", unsupportedClaims: 1 })], usage, "live");
    expect(r.precision).toBeCloseTo(1 / 3); expect(r.unsupportedClaims).toBe(2); expect(r.notes.join(" ")).toMatch(/no quality label/);
  });
});

describe("ProRez pilot gold set (labelled before any live call)", () => {
  it("is well-formed, unconfirmed, and grounded in files that exist", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const { join, resolve } = await import("node:path");
    const set = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.json", "utf8")) as { commit: string; gold: GoldItem[]; negatives: { id: string; paths: string[] }[]; outOfTransmittedScope: { paths: string[] }[] };
    const root = resolve(process.cwd(), "..", "..");
    expect(set.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(set.gold.length).toBeGreaterThanOrEqual(6);
    expect(new Set(set.gold.map((g) => g.id)).size).toBe(set.gold.length);
    for (const g of set.gold) { expect(g.confirmedByOwner).toBe(false); expect(g.paths.length).toBeGreaterThan(0); for (const p of g.paths) expect(existsSync(join(root, p)), p).toBe(true); }
    for (const n of set.negatives) for (const p of n.paths) expect(existsSync(join(root, p)), p).toBe(true);
    for (const o of set.outOfTransmittedScope) for (const p of o.paths) expect(existsSync(join(root, p)), p).toBe(true);
    expect(set.negatives.length).toBeGreaterThanOrEqual(4);
    expect(scorePilot(set.gold, [], { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, cacheHits: 0, cacheMisses: 0 }, "scripted").status).toBe("draft");
  });
});
