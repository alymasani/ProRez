# M18 — ProRez Resume Studio Stabilization Plan

**Baseline Commit:** `83bf26a3f57cdc722883beaf5d43bf5d2cdc22f8` (`main`) `[V]`  
**Date:** 2026-12-10  
**Target Standard:** Automatically generated résumé + cover letter packages competitive with high-quality manual frontier-model tailoring, while preserving strict factual grounding and ATS readiness.

---

## Governing Architecture (Reused, Not Rebuilt) `[V]`
- **Generation baseline:** Direct V2.1 (`resume-fresh-v2.1`, Codex `gpt-6.2-sol` medium). M15 remains frozen/retired.
- **Evidence:** M16 structured evidence (`lib/profile/`, `lib/repo-index/`, `lib/repo-ai/`).
- **ATS & Critique:** Separate `ats-context-v2.1` + `qualification-v3` + `coverage.ts` and `hiring-review-v3.1`.
- **Safety & Rendering:** Existing `lib/studio/facts.ts`, `render.ts`, `pdf.ts`, `docx.ts`, and Chromium DOM/PDF measurement.
- **Cover Letters:** Existing CL-B (`letter-generate-v2`, `letter-review-v2`, `letter-claims.ts`, `voice-profile.ts`, `letter-style.ts`, `package-readiness.ts`).

---

## Sub-Milestones & Execution Status

| Phase | Scope | Local Implementation Status | Production Activation |
|---|---|---|---|
| **M18A** | HEAD/clean-tree verification, `debug.log` audit + `.gitignore`, migration FK safety, live config & Kepler baseline | **Complete locally `[V]`** (Kepler live DB `[B]` in sandbox) | Awaits owner SQL run + DB password rotation |
| **M18B** | Participle attribution guard fix, evidence reconciliation review (ParaGuardian/ATCO/SOAR), M16 GitHub extraction plan | **Guard fixed & tested `[V]`**; reconciliation & M16 extraction plans prepared `[P]` | Awaits owner confirmation + manifest/extraction approval |
| **M18C** | Pre-gen ATS requirement contract (`ats-hint.ts`), Evidence Utilization Diagnostic (`coverage.ts`), independent ATS Readiness Policy (`scoring.ts`) | **Implemented & unit-tested `[V]`** (0 extra model calls) | Wire into `fresh-generation.ts` behind flag after review |
| **M18D** | Compact single-bullet projects (`render.ts`/`docx.ts`), cross-version evidence preservation ledger (`evidence-ledger.ts`), deterministic reserve-bullet fitting (`reserve-fit.ts`) | **Implemented & unit-tested `[V]`** (0 extra model calls) | Opt-in flag; zero breaking schema changes |
| **M18E** | Critique oscillation accepted-decision ledger (`decision-ledger.ts`), partial Skills apply verified (`review.ts:430-445`), CL-B Voice Profile & validation prep | **Implemented & verified `[V]`** | Awaits populated Voice Profile + recomputed CL-B plan approval |
| **M18F** | External quality baseline (Manual ChatGPT/Claude vs Direct V2.1 vs Stabilized ProRez across Kepler, Affirm, GDMSI, Rivian–VW) | **Evaluation protocol ready `[P]`** | Awaits M18B/E production evidence & owner approval |

---

## Rollback Procedure
- All new M18C–E capabilities are additive modules or opt-in options (`compactSingleBulletProjects?: boolean`, default `false`).
- Existing production defaults (`direct-v2.1`, `v3`, `separate`, `structured`, `expanded`, `CORRECTIVE_PASSES=0`) remain completely unchanged until explicitly opted in.
- Local changes can be reverted cleanly via `git checkout -- <file>` or `git revert`.
