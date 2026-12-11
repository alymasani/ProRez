# M18 — End-to-End Integration & Implementation Report

**Date:** 2026-12-11  
**TypeScript:** `tsc --noEmit` → `TSC_EXIT=0` `[V]`  
**Unit & Integration Tests:** 7/7 files, **115/115 tests passed** (3.09s) `[V]`

---

## End-to-End Integration Verification Matrix `[V]`

| M18 Requirement | Active Wiring Path | Verification |
|---|---|---|
| **Participle Attribution Fix (M18B.1)** | `lib/profile/attribution.ts` (`PARTICIPLE_LEXICON`, `verbClassesOf`, `clauseVerbs`) | `profile.test.ts` (41/41 pass) |
| **Pre-Gen ATS Contract & Cached Reuse (M18C.2)** | `tasks.ts` (`ensureAtsContext(..., { ats: "v2", cachedOnly: true })`) → `fresh-generation.ts` (`buildPreGenAtsContract` + `formatAtsGuidanceBlock`) → model prompt `<ats_guidance role="guidance_only">` | `m18.test.ts` E2E test + live Kepler run (`cachedAts=HIT`, omitted supported units 2 → 1) |
| **Evidence Utilization Diagnostic (M18C.3)** | `lib/intelligence/coverage.ts` (`evidenceUtilization`) → `service.ts` (`v3.utilization`) → `components/studio/intelligence-v3.tsx` (`data-testid="v3-utilization"`) | `m18.test.ts` + `tsc --noEmit` + live Kepler run |
| **Independent ATS Readiness Policy (M18C.4)** | `lib/intelligence/scoring.ts` (`atsReadinessPolicy`, preserving `0.4/0.6` overall) → `service.ts` (`v3.readinessPolicy`) → `intelligence-v3.tsx` (`data-testid="v3-ats-policy-warning"`) | `m18.test.ts` + `tsc --noEmit` + live Kepler run |
| **Primary & Reserve Accomplishments + Guarded Fitting (M18D.4)** | `freshResumeOutputSchema.reserves` → `fresh-generation.ts` (per-bullet `resolveSources` + `guardResume` filtering) → `fitWithReserves()` using real `measure()` | `m18.test.ts` E2E test (fabricated `9999%` reserve blocked; 0 extra model calls) |
| **Compact Single-Bullet Projects (M18D.5)** | `format.ts` (`compactProjects: boolean`) → `render.ts` (`Block` bullet `lead`) → `docx.ts` (`<w:b/>` run) → wired at `load.ts`, `worker.ts`, `pipeline.ts`, `fit.ts`, `layout-tools.ts` | `m18.test.ts` (HTML + text + DOCX) + live `kepler-m18.pdf` |
| **Cross-Version Evidence Preservation (M18D.3)** | `lib/intelligence/evidence-ledger.ts` (`compareResumeEvidence`) → `tasks.ts` (`fresh_generate` compares against prior latest `ResumeArtifact` and persists `evidencePreservation` in `DocumentCheck`) | `m18.test.ts` + live Kepler run (caught 3 high-value losses) |
| **Internship Summary Suppression & Adaptive Allocation (M18D.1–2)** | `fresh-generation.ts` (`freshGeneratePrompt` injects internship default `summary.include=false`, soft 4–5/3–4/2–3/1 allocation, sponsored capstone eligibility) | `m18.test.ts` + live Kepler run (`hasSummary: false`) |
| **Critique Oscillation Ledger (M18E.1)** | `lib/intelligence/decision-ledger.ts` → `tasks.ts` (`runReviewV3Task` loads `intel:applied:*` history and filters oscillating recommendations) | `m18.test.ts` + `tsc --noEmit` |
| **Partial Skills Apply (M18E.2)** | Verified already implemented in `lib/intelligence/review.ts:430-445` | Source verified `[V]` |
