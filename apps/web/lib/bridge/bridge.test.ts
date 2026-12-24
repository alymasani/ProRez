/** Bridge flag and allow-list (no database): off by default, and an off flag answers before any database access. */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/client", () => ({ getPrisma: () => { throw new Error("database touched"); } }));

import { bridgeApiUnavailable, pairingUnavailable } from "../autofill/http";
import { bridgeApiEnabled, bridgeExtensionIds } from "../autofill/service";
import { bridgeDocumentSchema, bridgeFitSchema, bridgeJobSchema, bridgePackageSchema } from "./schemas";
import { POST as jobRoute } from "../../app/api/extension/bridge/job/route";
import { POST as statusRoute } from "../../app/api/extension/bridge/package/[packageId]/route";

const ID = "pkhgpjjofgnmdmmgfdmcmbjmbfbpelec";
const keys = ["PROREZ_BRIDGE_API", "PROREZ_BRIDGE_EXTENSION_IDS", "PROREZ_EXTENSION_IDS"] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
afterEach(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const req = () => new Request("http://localhost/api/extension/bridge/job", { method: "POST", headers: { "content-type": "application/json", origin: `chrome-extension://${ID}`, authorization: `Bearer ${"a".repeat(43)}` }, body: "{}" });

describe("Bridge flag", () => {
  it("is off unless both the flag and an allow-listed ID are set", () => {
    expect(bridgeApiEnabled({})).toBe(false);
    expect(bridgeApiEnabled({ PROREZ_BRIDGE_API: "on" })).toBe(false);
    expect(bridgeApiEnabled({ PROREZ_BRIDGE_EXTENSION_IDS: ID })).toBe(false);
    expect(bridgeApiEnabled({ PROREZ_BRIDGE_API: "true", PROREZ_BRIDGE_EXTENSION_IDS: ID })).toBe(false);
    expect(bridgeApiEnabled({ PROREZ_BRIDGE_API: "on", PROREZ_BRIDGE_EXTENSION_IDS: ID })).toBe(true);
    expect(bridgeExtensionIds({ PROREZ_BRIDGE_EXTENSION_IDS: `${ID}, not-an-id ,` })).toEqual([ID]);
  });

  it("answers 404 with no database access while off (every Bridge route)", async () => {
    for (const k of keys) delete process.env[k];
    expect(bridgeApiUnavailable()?.status).toBe(404);
    const r = await jobRoute(req());
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ ok: false, code: "disabled" });
    expect((await statusRoute(req(), { params: Promise.resolve({ packageId: "00000000-0000-0000-0000-000000000000" }) })).status).toBe(404);
  });

  it("keeps pairing closed when neither autofill nor Bridge is on", () => {
    for (const k of keys) delete process.env[k];
    expect(pairingUnavailable()?.status).toBe(404);
  });
});

describe("Bridge input validation", () => {
  it("strips unknown fields and bounds sizes", () => {
    const r = bridgeJobSchema.safeParse({ url: "https://www.linkedin.com/jobs/view/1/", title: "T", company: "C", description: "D", evil: "x" });
    expect(r.success && "evil" in r.data).toBe(false);
    expect(bridgeJobSchema.safeParse({ url: "u", title: "x".repeat(301), company: "C", description: "D" }).success).toBe(false);
  });
  it("needs exactly one of jobId or posting for a fit check", () => {
    expect(bridgeFitSchema.safeParse({}).success).toBe(false);
    expect(bridgeFitSchema.safeParse({ jobId: "job-1", posting: { title: "T", description: "D" } }).success).toBe(false);
    expect(bridgeFitSchema.safeParse({ jobId: "job-1" }).success).toBe(true);
  });
  it("regenerates only a named package at a named revision", () => {
    expect(bridgePackageSchema.safeParse({ jobId: "job-1", documents: "cover_letter", regenerate: { packageId: "p", revision: 2 } })).toMatchObject({ success: true, data: { regenerate: { packageId: "p", revision: 2 } } });
    expect(bridgePackageSchema.safeParse({ jobId: "job-1", regenerate: { packageId: "p" } }).success).toBe(false);
    expect(bridgePackageSchema.safeParse({ jobId: "job-1", regenerate: { packageId: "p", revision: 0 } }).success).toBe(false);
  });
  it("accepts only résumé/cover letter as PDF or Word", () => {
    expect(bridgeDocumentSchema.safeParse({ kind: "resume", format: "pdf" }).success).toBe(true);
    expect(bridgeDocumentSchema.safeParse({ kind: "transcript", format: "pdf" }).success).toBe(false);
  });
});
