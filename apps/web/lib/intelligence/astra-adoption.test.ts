import { describe, expect, it } from "vitest";
import { intelConfigFromEnv, modelFor, OPERATION_POLICY, PREFERRED_CODEX_MODEL, type IntelOperation } from "./config";
import { cacheKey } from "./cache";
import { interpretationKey } from "./ats-context";
import { productionProvider } from "../repo-ai/worker";

const OPS: IntelOperation[] = ["generate", "letterGenerate", "hiringReview", "letterReview", "condense", "atsContext"];

describe("GPT-6.3 Astra adoption: model and reasoning effort per operation", () => {
  it("defaults every Professional operation to GPT-6.3 Astra with the policy effort", () => {
    const cfg = intelConfigFromEnv({});
    const got = Object.fromEntries(OPS.map((op) => [op, `${modelFor("professional", cfg, op).model}/${modelFor("professional", cfg, op).effort}`]));
    expect(got).toEqual({
      generate: `${PREFERRED_CODEX_MODEL}/medium`, letterGenerate: `${PREFERRED_CODEX_MODEL}/medium`,
      hiringReview: `${PREFERRED_CODEX_MODEL}/medium`, letterReview: `${PREFERRED_CODEX_MODEL}/medium`,
      condense: `${PREFERRED_CODEX_MODEL}/medium`, atsContext: `${PREFERRED_CODEX_MODEL}/low`,
    });
    expect(OPS.every((op) => modelFor("professional", cfg, op).provider === "codex")).toBe(true);
  });

  it("Deep stays high everywhere; Quick is unchanged (Gemini router or a light Codex model at low)", () => {
    const cfg = intelConfigFromEnv({});
    expect(OPS.map((op) => modelFor("deep", cfg, op).effort)).toEqual(OPS.map(() => "high"));
    expect(modelFor("quick", cfg, "generate").provider).toBe("auto");
    expect(modelFor("quick", intelConfigFromEnv({ PROREZ_INTEL_QUICK_PROVIDER: "codex" }), "generate")).toMatchObject({ model: "gpt-6-luna", effort: "low" });
  });

  it("GPT-6.2 Sol stays selectable: the legacy pin, the new variable and per-role variables", () => {
    expect(modelFor("professional", intelConfigFromEnv({ PROREZ_INTEL_SOL_MODEL: "gpt-6.2-sol" }), "generate").model).toBe("gpt-6.2-sol");
    expect(modelFor("professional", intelConfigFromEnv({ PROREZ_INTEL_MODEL: "gpt-6.2-sol" }), "hiringReview").model).toBe("gpt-6.2-sol");
    // The new variable wins over the legacy pin.
    expect(modelFor("professional", intelConfigFromEnv({ PROREZ_INTEL_SOL_MODEL: "gpt-6.2-sol", PROREZ_INTEL_MODEL: "gpt-6.3-astra" }), "generate").model).toBe("gpt-6.3-astra");
    const split = intelConfigFromEnv({ PROREZ_INTEL_CRITIC_MODEL: "gpt-6.2-sol" });
    expect([modelFor("professional", split, "generate").model, modelFor("professional", split, "hiringReview").model, modelFor("professional", split, "atsContext").model]).toEqual([PREFERRED_CODEX_MODEL, "gpt-6.2-sol", "gpt-6.2-sol"]);
  });

  it("per-operation effort can be overridden by env; invalid values keep the policy", () => {
    const cfg = intelConfigFromEnv({ PROREZ_INTEL_EFFORT_ATS_CONTEXT: "medium", PROREZ_INTEL_EFFORT_GENERATE: "extreme" });
    expect(modelFor("professional", cfg, "atsContext").effort).toBe("medium");
    expect(modelFor("professional", cfg, "generate").effort).toBe("medium");
    expect(modelFor("professional", cfg, "atsContext", { effort: "high" }).effort).toBe("high");
  });

  it("the policy records non-generation settings as provisional and the AI-free operations as deterministic", () => {
    expect(OPERATION_POLICY.generate.status).toBe("benchmarked");
    for (const k of ["letterGenerate", "hiringReview", "letterReview", "condense", "atsContext", "githubEvidence"] as const) expect(OPERATION_POLICY[k].status).toBe("provisional");
    expect(OPERATION_POLICY.projectPlanning).toMatchObject({ effort: "high", status: "reserved" });
    expect(OPERATION_POLICY.masterSkills.status).toBe("deterministic");
    expect(OPERATION_POLICY.jobRecommendations.status).toBe("deterministic");
  });

  it("GitHub evidence extraction runs on the preferred model at low effort, never silently on another model", () => {
    const env = { PROREZ_STUDIO_PROVIDER: "codex" };
    const p = productionProvider("codex", env);
    expect(p && { model: p.model, effort: p.effort }).toEqual({ model: PREFERRED_CODEX_MODEL, effort: "low" });
    const sol = productionProvider("codex", { ...env, PROREZ_INTEL_SOL_MODEL: "gpt-6.2-sol" });
    expect(sol?.model).toBe("gpt-6.2-sol");
    expect(productionProvider("codex", { ...env, PROREZ_REPO_AI_EFFORT: "medium" })?.effort).toBe("medium");
  });
});

describe("cache keys separate models and reasoning efforts", () => {
  const base = { userId: "u", kind: "review" as const, documentHash: "d", jobHash: "j", evidenceHash: "e", template: "classic", pageTarget: 1 };
  it("review cache key changes with model and with effort", () => {
    const astra = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.3-astra", effort: "medium" } });
    const sol = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } });
    const astraLow = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.3-astra", effort: "low" } });
    expect(new Set([astra, sol, astraLow]).size).toBe(3);
  });
  it("ATS interpretation key changes with model and with effort", () => {
    const k = (model: string, effort: "low" | "medium") => interpretationKey({ userId: "u", jobHash: "j", model: { provider: "codex", model, effort }, ats: "v2" });
    expect(new Set([k("gpt-6.3-astra", "low"), k("gpt-6.3-astra", "medium"), k("gpt-6.2-sol", "low")]).size).toBe(3);
  });
});
