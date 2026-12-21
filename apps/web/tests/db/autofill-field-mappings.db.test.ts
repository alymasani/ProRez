/**
 * Resolver v2 field knowledge base on PostgreSQL (synthetic data, 0 model calls: the AI identifier is a local fake).
 * Migration posture, owner scoping, owner-over-AI precedence, approval-bound confirmation (A3), execution evidence,
 * contradiction, expiry, scope and owner actions, and the v2 session path.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { authenticateDevice, createPairingCode, createSession, pairDevice, recordReport, resolveForSession, validateSession } from "@/lib/autofill/service";
import type { FieldDescriptor } from "@/lib/autofill/protocol";
import { buildFieldContext } from "@/lib/autofill/semantic/context";
import { applyOwnerAction, confirmMappingsFromApproval, contradictMappings, listMappings, loadKnowledge, mappingFromContext, recordMappingExecution, recordOwnerCorrection, saveMappings } from "@/lib/autofill/semantic/knowledge";
import type { AiIdentifier } from "@/lib/autofill/semantic/ai";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedApprovedPackage, seedOwner } from "./m20-seed";

const db = createTestPrisma();
const dir = mkdtempSync(join(tmpdir(), "prorez-kb-db-"));
const store = createLocalStore(dir);
const EXT = "bckkegajekbejppafailgbclppmfmbnl";
const ORIGIN = `chrome-extension://${EXT}`;
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); delete process.env.PROREZ_EXTENSION_IDS; });
beforeEach(async () => { await truncateAll(db); process.env.PROREZ_EXTENSION_IDS = EXT; });

let n = 0;
const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ id: `f${n++}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra });
const V2 = { PROREZ_AUTOFILL_RESOLVER: "v2" };

describe("autofill_field_mappings table", () => {
  it("has row security on and enforces statuses", async () => {
    const [rls] = await db.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname = 'autofill_field_mappings'`;
    expect(rls.relrowsecurity).toBe(true);
    const userId = await seedOwner(db);
    await expect(db.autofillFieldMapping.create({ data: { userId, questionNormalized: "q", controlClass: "text", canonicalId: "email", status: "rejected", source: "owner" } })).rejects.toThrow();
    await expect(db.autofillFieldMapping.create({ data: { userId, questionNormalized: "q", controlClass: "text", canonicalId: "email", status: "bogus", source: "owner" } })).rejects.toThrow();
    await expect(db.autofillFieldMapping.create({ data: { userId, questionNormalized: "q", controlClass: "text", canonicalId: null, status: "confirmed", source: "ai" } })).rejects.toThrow();
    await expect(db.autofillFieldMapping.create({ data: { userId, scope: "anywhere", questionNormalized: "q", controlClass: "text", canonicalId: "email", status: "proposed", source: "ai" } })).rejects.toThrow();
  });

  it("is owner-scoped, and an owner decision is never downgraded by a later AI proposal", async () => {
    const a = await seedOwner(db);
    const fc = buildFieldContext(field("Your alma mater"), "Acme");
    await recordOwnerCorrection(db, a, { questionNormalized: fc.question, controlClass: fc.controlClass, optionsSignature: fc.optionsSignature, canonicalId: "education.school" });
    await saveMappings(db, a, [mappingFromContext(fc, "name.full", "proposed", "ai", 0.99)]);
    const k = await loadKnowledge(db, a, [fc.question]);
    expect(k.lookup(fc)).toMatchObject({ kind: "mapped", intent: "education.school", status: "verified" });
    const other = await db.appUser.create({ data: { authSubject: "other-owner" } });
    expect((await loadKnowledge(db, other.id, [fc.question])).size).toBe(0);
  });

  it("A3: a read-back is execution evidence only; an approval that displayed the answer confirms, once per authorization", async () => {
    const userId = await seedOwner(db);
    const fc = buildFieldContext(field("Your moniker"), "Acme");
    await saveMappings(db, userId, [mappingFromContext(fc, "name.preferred", "proposed", "ai", 0.9)]);
    const key = { questionNormalized: fc.question, controlClass: fc.controlClass, optionsSignature: fc.optionsSignature };
    expect(await recordMappingExecution(db, userId, [key])).toBe(1);
    let row = await db.autofillFieldMapping.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ status: "proposed", fillVerifiedCount: 1 });
    const approval = { authorizationId: "auth-1", packageId: "00000000-0000-4000-8000-000000000001", snapshotVersion: 2, integrityHash: "h".repeat(64), channel: "telegram", at: "2026-12-18T00:00:00Z" };
    const item = { mappingKey: fc.mappingKey, canonicalId: "name.preferred", question: "Your moniker", answer: "Sammy" };
    expect(await confirmMappingsFromApproval(db, userId, [item], approval)).toBe(1);
    expect(await confirmMappingsFromApproval(db, userId, [item], approval)).toBe(0); // same authorization: no duplicate history
    // A different canonical id in the approval never confirms this mapping.
    expect(await confirmMappingsFromApproval(db, userId, [{ ...item, canonicalId: "name.full" }], { ...approval, authorizationId: "auth-2" })).toBe(0);
    row = await db.autofillFieldMapping.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ status: "confirmed", confidence: 1, expiresAt: null });
    expect(row.approvals).toEqual([{ ...approval, question: "Your moniker", answer: "Sammy" }]);
    // A later AI opinion cannot overwrite a confirmed mapping.
    await saveMappings(db, userId, [mappingFromContext(fc, "name.full", "proposed", "ai", 0.99)]);
    expect((await loadKnowledge(db, userId, [fc.question])).lookup(fc)).toMatchObject({ kind: "mapped", intent: "name.preferred", status: "confirmed" });
  });

  it("contradiction and expiry: contradicted or stale proposals are re-evaluated, never reused", async () => {
    const userId = await seedOwner(db);
    const fc = buildFieldContext(field("Your moniker"), "Acme");
    const now = new Date("2026-12-18T00:00:00Z");
    await saveMappings(db, userId, [mappingFromContext(fc, "name.preferred", "proposed", "ai", 0.9, now)], now);
    expect((await loadKnowledge(db, userId, [fc.question], { now })).lookup(fc)).toMatchObject({ kind: "mapped" });
    expect((await loadKnowledge(db, userId, [fc.question], { now: new Date("2027-02-01T00:00:00Z") })).lookup(fc)).toBeNull(); // past the 30-day TTL
    expect(await contradictMappings(db, userId, fc.question, "owner answered", now, "email")).toBe(1);
    expect((await loadKnowledge(db, userId, [fc.question], { now })).lookup(fc)).toBeNull();
    const row = await db.autofillFieldMapping.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ status: "proposed", contradictions: 1, statusReason: "owner answered" });
  });

  it("owner actions: correct, reject, disable/enable, scope; narrowest scope wins within a status", async () => {
    const userId = await seedOwner(db);
    const fc = buildFieldContext(field("Your moniker"), "Acme");
    await saveMappings(db, userId, [mappingFromContext(fc, "name.preferred", "proposed", "ai", 0.9)]);
    const [row] = (await listMappings(db, userId))!;
    expect(await applyOwnerAction(db, userId, row.id, { action: "scope", scope: "host:boards.greenhouse.io" })).toEqual({ ok: true });
    expect((await loadKnowledge(db, userId, [fc.question])).lookup(fc)).toBeNull(); // not on this host
    expect((await loadKnowledge(db, userId, [fc.question], { scope: { host: "boards.greenhouse.io" } })).lookup(fc)).toMatchObject({ kind: "mapped", scope: "host:boards.greenhouse.io" });
    expect(await applyOwnerAction(db, userId, row.id, { action: "scope", scope: "nowhere" })).toMatchObject({ ok: false });
    expect(await applyOwnerAction(db, userId, row.id, { action: "correct", canonicalId: "name.full" })).toEqual({ ok: true });
    expect((await loadKnowledge(db, userId, [fc.question], { scope: { host: "boards.greenhouse.io" } })).lookup(fc)).toMatchObject({ intent: "name.full", status: "verified" });
    expect(await applyOwnerAction(db, userId, row.id, { action: "disable" })).toEqual({ ok: true });
    expect((await loadKnowledge(db, userId, [fc.question], { scope: { host: "boards.greenhouse.io" } })).lookup(fc)).toBeNull();
    expect(await applyOwnerAction(db, userId, row.id, { action: "enable" })).toEqual({ ok: true });
    expect(await applyOwnerAction(db, userId, row.id, { action: "reject" })).toEqual({ ok: true });
    expect((await loadKnowledge(db, userId, [fc.question], { scope: { host: "boards.greenhouse.io" } })).lookup(fc)).toEqual({ kind: "rejected" });
    expect(await applyOwnerAction(db, userId, "00000000-0000-4000-8000-000000000009", { action: "disable" })).toMatchObject({ ok: false });
    // Another owner cannot act on this mapping.
    const other = await db.appUser.create({ data: { authSubject: "other-owner-2" } });
    expect(await applyOwnerAction(db, other.id, row.id, { action: "disable" })).toMatchObject({ ok: false });
  });
});

describe("v2 session path", () => {
  it("resolves offline, asks the AI once, stores a proposal, reuses it without a second call; a read-back does not confirm it", async () => {
    const userId = await seedOwner(db);
    const { code } = await createPairingCode(db, userId);
    const p = await pairDevice(db, { code, origin: ORIGIN });
    if (!p.ok) throw new Error(p.message);
    const dev = await authenticateDevice(db, { authorization: `Bearer ${p.value.token}`, origin: ORIGIN });
    if (!dev.ok) throw new Error(dev.message);
    const a = await seedApprovedPackage(db, store, { userId });
    const c = await createSession(db, store, dev.value, { packageId: a.packageId, url: `${a.url}#app`, tabId: 7, frameId: 0 });
    if (!c.ok) throw new Error(c.message);
    const s = await validateSession(db, dev.value, c.value.sessionId, { url: a.url, seq: 1 });
    if (!s.ok) throw new Error(s.message);

    let calls = 0;
    const identifier: AiIdentifier = { async identify(fields) { calls++; return { ok: true, results: fields.map((f) => ({ fieldId: f.fieldId, canonicalId: /electronic mailbox/i.test(f.label) ? "email" : null, confidence: 0.95 })), usage: null }; } };
    const deps = { env: V2, ai: { identifier, provider: "fixture", model: "fake" } };
    const fields = [field("Given name"), field("Your electronic mailbox"), field("Lucky number"), field("Are you legally eligible to work in Canada?", { control: "radio_group", options: [{ value: "y", label: "Yes" }, { value: "n", label: "No" }] })];
    const plan = await resolveForSession(db, s.value, fields, new Date(), deps);
    expect(calls).toBe(1);
    expect(plan.items.map((i) => i.kind)).toEqual(["fill", "fill", "abstain", "sensitive"]);
    expect(plan.items[1].resolution?.stage).toBe("ai");
    const rows = await db.autofillFieldMapping.findMany({ where: { userId }, orderBy: { questionNormalized: "asc" } });
    expect(rows.map((r) => [r.questionNormalized, r.canonicalId, r.status])).toEqual([["lucky number", null, "proposed"], ["your electronic mailbox", "email", "proposed"]]);

    const s2 = await validateSession(db, dev.value, c.value.sessionId, { url: a.url, seq: 2 });
    if (!s2.ok) throw new Error(s2.message);
    const again = await resolveForSession(db, s2.value, fields.map((f, i) => ({ ...f, id: `f${900 + i}` })), new Date(), deps);
    expect(calls).toBe(1); // cached mapping and cached "no field": no second model call
    expect(again.items[1].resolution?.stage).toBe("knowledge");

    const s3 = await validateSession(db, dev.value, c.value.sessionId, { url: a.url, seq: 3 });
    if (!s3.ok) throw new Error(s3.message);
    await recordReport(db, s3.value, { fields: [{ fieldId: "f901", status: "filled_verified" }] });
    const executed = await db.autofillFieldMapping.findFirstOrThrow({ where: { userId, questionNormalized: "your electronic mailbox" } });
    expect(executed).toMatchObject({ status: "proposed", fillVerifiedCount: 1 });
  });
});
