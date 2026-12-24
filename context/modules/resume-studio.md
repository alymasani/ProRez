# Résumé Studio and generation

**Source (apps/web):**
- Studio: `lib/studio/` (`service.ts` mutations, `worker.ts` + `lib/intelligence/tasks.ts` AI tasks, `render.ts`/`format.ts` templates, `fit.ts`/`pdf-layout.ts`/`layout-tools.ts` measurement, `docx.ts`/`pdf.ts` export).
- Generation: `lib/intelligence/fresh-generation.ts` (Direct V2.1), `bullet-structure.ts` (structure-v1 fitting), `composition-v2.ts` (structure-v2, flagged), `reserve-fit.ts`, `eligibility.ts`; fact guard `lib/studio/facts.ts`.
- Ownership checks: `lib/profile/attribution.ts`.
- UI: `components/studio/`. Studio actions: `app/jobs/[jobId]/apply/actions.ts`.

**Status**
- `[V]` Live since M17 (2026-12-10) and M18 (2026-12-11).
- Production flags: `PROREZ_INTEL_GENERATOR=direct-v2.1`, `_REVIEW_ENGINE=v3`, `_CRITIQUE=separate`, `_EVIDENCE=structured`, `_ELIGIBILITY=expanded`, `_CORRECTIVE_PASSES=0`.
- `[V]` Bullet-structure fitting (2–4 experience bullets, one project format) is merged (`281942f`). Offline benchmark: 9 résumés, 0 extra calls.
- `[V]` 2026-12-13 **Composition v2.2 active in production** (`731a566`, `PROREZ_INTEL_COMPOSITION=structure-v2`; writer prompt unchanged). Minimums apply only to relevant entries: an experience with no job coverage and no relevant verified material is omitted, not padded; raise and fill use relevant, non-redundant material only. Master candidates are fact-guarded per bullet (`guardedCandidates`) like reserves. Offline 9×2 templates: 0 blocks, coverage and retention unchanged; the 3 live drafts unchanged.
- `[PEND]` New résumés use `letterPreferences.template` (production: `classic`), else Jake's. Switching the default to Jake's re-renders 8 unapproved drafts unless their applications are pinned first.
- `[V]` 2026-12-13 Composition v2.1 (`ebb7c6a`, `a5dba55`): profile registry, calibrated selection `[H]`, coverage fallback without an ATS context, `templateCacheTag` for review keys. Report: `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md`.
- `[I]` Composition v2 (`dfbc8a6`): template capability contract (`TEMPLATE_CAPABILITIES` in `format.ts`), profiles, value-ranked cuts, reserves saved with each generation. Off by default: `PROREZ_INTEL_COMPOSITION=structure-v2`, `PROREZ_INTEL_STRUCTURE_PROMPT=structure-pref-v1`. Offline `[V]`, live `[PEND]` (≤3 writer calls, owner approval).
- `[PEND]` Owner visual and quality acceptance of the M18 drafts.
- `[V]` 2026-12-23 `lib/studio/skill-rows.ts` assigns the owner's skill rows in `applyResumePresentationRules` and `baseResume`; longest row first, Certifications last; `mostRecentFirst` (`presentation.ts`) orders Experience by current, then end date. Practices ("Unit testing") get no row, so an AI edit that adds one to skills has no effect. `lib/intelligence/add-project.ts` places another project after composition (0 calls, master bullets word for word, fact-guarded, measured).
- `[I]` 2026-12-24 (committed `1f28d09`): `fillPage` in the same file brings pages into 92.5–95% (`page-fill-v2`), Awards section removed. Offline replay of the résumé that prompted it: 82.5% without awards → 92.7%. No live generation yet. Rules: `context/RESUME_AND_LETTER_RULES.md`.
- `[V]` offline 2026-12-24: default rubric `qualification-v3.2` (`requirement-structure.ts`, `lib/profile/standing.ts`); gate status `mandatory_unconfirmed` vs `mandatory_missing`; `applyTargetedPresentationRules` for accepted edits. Report: `apps/web/docs/m22/QUALIFICATION_MATCHING_FIX.md`.

- `[V]` 2026-12-21 **Quality gate** (`lib/intelligence/resume-quality.ts`, hooked in `runReviewV3Task`; off, `PROREZ_RESUME_QUALITY_GATE=report|optimize`): runs on the first automatic review after a fresh generation only; accepted candidates become a new draft (`baseTemplate: intel-quality-gate-v1`, never gated again). Benchmark `scripts/resume/quality-gate-benchmark.ts` (read-only). Report: `apps/web/docs/m22/RESUME_QUALITY_GATE.md`.
- `[V]` 2026-12-21 Stage 1 fixes (`apps/web/docs/m22/ATS_FIXES_REPORT.md`, uncommitted): `runResumeReviewV3` stores `deterministicAts`; gate `resume-quality-v2` reads it for ATS 75/80 (`structuredAts` fallback for old reviews), plans mandatory-first (−25 per omitted supported mandatory), keeps det. ATS within 2 points, lists unavoidable omissions. Default rubric `qualification-v3.1` (`config.ts`; revert to `QUALIFICATION_RUBRIC_V3` to roll back). Labels: "ATS (deterministic)", "Qualification match", "Evidence utilization" in `intelligence-v3.tsx`, `quick-apply-panel.tsx`, `quick-apply/messages.ts`.

**Pipeline:** one writer call (primary bullets plus reserves), then the fact guard, render, Chromium measurement, structure fitting, and at most one corrective call (0 in production). After that come the ATS interpretation (cached) and HM critique, owner-selected edits, reassessment, approval and export.

**Docs:** `apps/web/docs/m17/STUDIO_GENERATE_AND_CRITIQUE_PLAN.md`, `apps/web/docs/m18/M18_IMPLEMENTATION_REPORT.md`, `apps/web/docs/benchmarks/direct-v21-structure-2026-12-12.md`; composition v2: `apps/web/docs/benchmarks/composition-v2-2026-12-12.md`.

**Tests:** `lib/intelligence/*.test.ts`, `lib/studio/*.test.ts`, `e2e/*studio*.spec.ts` (DB e2e), `npm run test:e2e:render`.

**Gotchas**
- The frozen Astra benchmark rendered in **Classic**, not Jake's (it took the template from the letter preference). Compare in Jake's.
- Layers: the writer writes, composition only selects (never rewrites), the template renders. Keep Jake-specific constants out of the writer and composer; read `TEMPLATE_CAPABILITIES`.
- Pipeline functions own their renderer: pass a factory (`createChromiumRenderer`).
- With `compactProjects` on, single-bullet projects render inline as "Title: text" and lose their technologies line.
- Do not reuse résumé v3 or cover letter v6 from before the guard fixes. Do not reuse approved résumés that say "May 2027" (regenerate them).
- `[V]` 2026-12-21 quality gate live in **report** mode (`.env.worker.local`); `optimize` still off.
