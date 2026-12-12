import { afterEach, describe, expect, it, vi } from "vitest";
import { LETTER_VERSIONS, letterRubric } from "./config";
import { diagnoseStaleness } from "./service";

// M18 smoke (2026-12-11): with CL-B (letter-review-v2) active, a letter review made stale by a résumé edit was
// reported as "an older review engine or rubric produced this review", because the diagnosis compared against v1.
describe("letter review staleness uses the active letter reviewer", () => {
  afterEach(() => vi.unstubAllEnvs());
  const stored = (v: "v1" | "v2") => ({
    versions: { document: "cl-1", documentHash: "doc", resume: "res-v1", resumeHash: "hash-v1", job: "job", evidence: "ev", prompt: LETTER_VERSIONS[v].review },
    review: { rubric: { id: letterRubric(v).id } },
  }) as unknown as Parameters<typeof diagnoseStaleness>[0];
  const now = { kind: "cover_letter" as const, documentHash: "doc", job: "job", evidence: "ev", resumeId: "res-v2", resumeHash: "hash-v2" };

  it("a v2 review against an edited résumé is 'résumé changed' when v2 is active", () => {
    vi.stubEnv("PROREZ_LETTER_REVIEW", "v2");
    expect(diagnoseStaleness(stored("v2"), now).code).toBe("resume_changed");
  });

  it("a v1 review is still reported as an engine mismatch when v2 is active", () => {
    vi.stubEnv("PROREZ_LETTER_REVIEW", "v2");
    expect(diagnoseStaleness(stored("v1"), now).code).toBe("incompatible_engine");
  });

  it("v1 behaviour is unchanged when v1 is active", () => {
    vi.stubEnv("PROREZ_LETTER_REVIEW", "v1");
    expect(diagnoseStaleness(stored("v1"), now).code).toBe("resume_changed");
  });
});
