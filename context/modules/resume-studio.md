# Résumé Studio and generation

**Source (apps/web):**
- Studio: `lib/studio/` (`service.ts` mutations, `worker.ts` + `lib/intelligence/tasks.ts` AI tasks, `render.ts`/`format.ts` templates, `fit.ts`/`pdf-layout.ts`/`layout-tools.ts` measurement, `docx.ts`/`pdf.ts` export).
- Generation: `lib/intelligence/fresh-generation.ts` (Direct V2.1), `bullet-structure.ts` (structure fitting), `reserve-fit.ts`, `eligibility.ts`; fact guard `lib/studio/facts.ts`.
- Ownership checks: `lib/profile/attribution.ts`.
- UI: `components/studio/`. Studio actions: `app/jobs/[jobId]/apply/actions.ts`.

**Status**
- `[V]` Live since M17 (2026-12-10) and M18 (2026-12-11).
- Production flags: `PROREZ_INTEL_GENERATOR=direct-v2.1`, `_REVIEW_ENGINE=v3`, `_CRITIQUE=separate`, `_EVIDENCE=structured`, `_ELIGIBILITY=expanded`, `_CORRECTIVE_PASSES=0`.
- `[V]` Bullet-structure fitting (2–4 experience bullets, one project format) is merged (`281942f`). Offline benchmark: 9 résumés, 0 extra calls.
- `[PEND]` Owner visual and quality acceptance of the M18 drafts.

**Pipeline:** one writer call (primary bullets plus reserves), then the fact guard, render, Chromium measurement, structure fitting, and at most one corrective call (0 in production). After that come the ATS interpretation (cached) and HM critique, owner-selected edits, reassessment, approval and export.

**Docs:** `apps/web/docs/m17/STUDIO_GENERATE_AND_CRITIQUE_PLAN.md`, `apps/web/docs/m18/M18_IMPLEMENTATION_REPORT.md`, `apps/web/docs/benchmarks/direct-v21-structure-2026-12-12.md`; composition and template work: `apps/web/docs/composition/` (when present).

**Tests:** `lib/intelligence/*.test.ts`, `lib/studio/*.test.ts`, `e2e/*studio*.spec.ts` (DB e2e), `npm run test:e2e:render`.

**Gotchas**
- Pipeline functions own their renderer: pass a factory (`createChromiumRenderer`).
- With `compactProjects` on, single-bullet projects render inline as "Title: text" and lose their technologies line.
- Do not reuse résumé v3 or cover letter v6 from before the guard fixes. Do not reuse approved résumés that say "May 2027" (regenerate them).
