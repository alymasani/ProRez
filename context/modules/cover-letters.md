# Cover letters

**Source (apps/web):**
- Guard: `lib/studio/letter-claims.ts` (clause-classified).
- Settings and voice: `letter-settings.ts`, `voice-profile.ts`, `package-readiness.ts`.
- Style checks: `lib/intelligence/letter-style.ts`.
- Writer skill: `lib/studio/skills/cover-letter-writer-v2/`.
- UI: `components/studio/letter-settings-section.tsx`.

**Status**
- `[V]` Production since 2026-12-22: writer/critique v4.1 and the reference template (`PROREZ_LETTER_WRITER=v4`, `PROREZ_LETTER_REVIEW=v4`, `PROREZ_LETTER_TEMPLATE=reference`). v3.1 (2026-12-15) is the rollback. Notes below that call v4 off predate this.
- `[I]` 2026-12-22 **v4.2** (unit-tested, no live letter yet): employer-specific openings, ambitions always selected, role fit restored, smaller prompts, single name + `signOffLine`, left-aligned body. Rollout §14.
- `[I]` 2026-12-22 letter context (`lib/intelligence/letter-context.ts`): whole record in compact form, trimmed posting, role fit from older analyses, reviewer gets cited + 10 unused items. Audit: `scripts/cl/letter-context-audit.ts`; report `apps/web/docs/m22/LETTER_CONTEXT_OPTIMIZATION.md`. Live benchmark `[PEND]`.
- `[I]` M22, off: v4 (`lib/intelligence/letter-v4.ts`, skill `cover-letter-writer-v4`, `lib/studio/personal-intelligence.ts`, `letter-v4-context.ts`, `lib/intelligence/employer-sources.ts`) and the reference template (`lib/studio/letter-reference.ts`, `layout: reference-v1`). Editor: Settings → Voice → Personal Intelligence. Report: `apps/web/docs/m22/WORKSTREAM_B_COVER_LETTERS.md`.
- `[I]` 2026-12-24: standard length 350–400 words in the writer (`letter-generate-v4.3`), the checks and the reviewer (`letter-review-v4.3`, `LETTER_RUBRIC_V4`). No live letter yet.
- `[V]` 2026-12-21 Stage 3 check (`apps/web/docs/m22/WORKSTREAM_B_COVER_LETTERS.md` §9, uncommitted): v4 writer gets a `<role_fit>` block from the cached job analysis (`lib/studio/letter-fit.ts`, 0 calls); reference template date ordinal now inline (re-measured against both reference PDFs). Profile supplied 2026-12-21: parser fix, P/A items hidden from v1–v3 prompts (isolation tested), theme-weighted selection (§9.1). Production import waits for commit + worker restart `[PEND]`.
- Letters carry `basis` (résumé id and content hash), so they go stale when the résumé changes.

**Docs:** `apps/web/docs/cl/CL1_AUDIT.md` (decisions D1–D13), `CL2_IMPLEMENTATION.md`, `LETTER_BASELINE_RESULTS.md`.

**Tests:** `lib/studio/letter-*.test.ts`, `lib/studio/cover-letter-v2.test.ts`.
- `[V]` 2026-12-21 Personal Intelligence **saved to production** (27 items) after the worker restart; v3 prompt and guard verified byte-identical. Reduced v3-vs-v4 benchmark `scripts/cl/letter-v4-benchmark.ts` (plan 0 calls; run 12 calls ≈233k/37k, approval hash) `[PEND]`.
- `[V]` 2026-12-21 Affirm v3 vs v4 (live, 5 calls incl. job analysis, 107.6k in / 9.4k out): review 55 → 69; company-substitution and evidence tests flag concerns. Rivian + GDMSI pending owner `[PEND]`. Rollout §8.
- `[I]` 2026-12-22 **v4.1** prompt + checks (`lib/intelligence/letter-v4.ts`, `skills/cover-letter-writer-v4`): grounded motivations, no contrived openings, supported closings, opening substantiation; unit-tested, not yet run live. Remaining benchmark: 12 calls ≈272k in / 22k out `[PEND]`.

- `[I]` 2026-12-21 writer/reviewer v4.1 (grounded motivations, supported closings, precision; v4 only, still off). Plan opening evidence is resolved to record ids at generation (`openingEvidenceIds`). One live Affirm run: review 58, two reviewer issues open; Rivian/GDMSI not run. Rollout `apps/web/docs/m22/ROLLOUT_2026-12-21.md` §10.
- `[I]` 2026-12-22 v4: confirmed ambition + posted responsibility is enough; affinity and stacked-qualifier checks. Benchmark reviews all letters with one reviewer (earlier v3/v4 scores are not comparable). No new model calls.
