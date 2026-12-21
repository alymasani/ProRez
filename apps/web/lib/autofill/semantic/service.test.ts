import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { FieldDescriptor } from "../protocol";
import { buildFacts } from "../facts";
import type { ResolveContext } from "../resolve";
import { resolvePlan } from "./service";
import { aiFallbackEnabled, aiIdentifierFromEnv, resolverV2Enabled } from "./config";

const f = (id: string, label: string): FieldDescriptor => ({ id, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null });
const facts = buildFacts({ master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [] }, resumeHeader: null, education: [], employment: [] });
const ctx: ResolveContext = { company: "Acme", employerKey: "acme", jobId: "j", now: new Date("2026-12-12T00:00:00Z"), documents: { resume: true, cover_letter: false } };
/** A client that fails the test on any access. */
const noDb = new Proxy({}, { get: (_t, p) => { throw new Error(`unexpected db access: ${String(p)}`); } }) as unknown as PrismaClient;

describe("flags", () => {
  it("are off by default and the AI fallback needs v2", () => {
    expect(resolverV2Enabled({})).toBe(false);
    expect(aiFallbackEnabled({ PROREZ_AUTOFILL_AI_FALLBACK: "on" })).toBe(false);
    expect(aiFallbackEnabled({ PROREZ_AUTOFILL_RESOLVER: "v2", PROREZ_AUTOFILL_AI_FALLBACK: "on" })).toBe(true);
    expect(aiIdentifierFromEnv({ PROREZ_AUTOFILL_RESOLVER: "v2" })).toBeNull();
  });
});

describe("resolvePlan", () => {
  it("v1 (default) touches no database and makes no model call", async () => {
    const r = await resolvePlan(noDb, "u1", "s1", [f("f1", "Email")], facts, [], ctx, { env: {} });
    expect(r.version).toBe("v1");
    expect(r.plan.items[0].kind).toBe("fill");
    expect(r.plan.items[0].resolution).toBeUndefined();
  });

  it("v2 keeps working when the knowledge table is not migrated, and records one AI usage row", async () => {
    const missing = Object.assign(new Error('The table `public.autofill_field_mappings` does not exist in the current database.'), { code: "P2021" });
    const usage = vi.fn(async () => ({}));
    const db = {
      autofillFieldMapping: { findMany: vi.fn(async () => { throw missing; }), findUnique: vi.fn(async () => { throw missing; }) },
      projectAiUsage: { create: usage },
    } as unknown as PrismaClient;
    const identify = vi.fn(async (fields: { fieldId: string }[]) => ({ ok: true as const, results: fields.map((x) => ({ fieldId: x.fieldId, canonicalId: null, confidence: 0.9 })), usage: { provider: "codex", model: "m", inputTokens: 900, outputTokens: 60, costUsd: 0, costNote: "" } }));
    const r = await resolvePlan(db, "u1", "s1", [f("f1", "Email"), f("f2", "Lucky number")], facts, [], ctx, { env: { PROREZ_AUTOFILL_RESOLVER: "v2" }, ai: { identifier: { identify }, provider: "codex", model: "m" } });
    expect(r.version).toBe("v2");
    expect(r.plan.items[0].kind).toBe("fill");
    expect(r.plan.items[1].kind).toBe("abstain");
    expect(identify).toHaveBeenCalledTimes(1);
    expect(r.stats?.aiCalls).toBe(1);
    expect(usage).toHaveBeenCalledTimes(1);
  });
});
