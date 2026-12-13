# Cover letters

**Source (apps/web):**
- Guard: `lib/studio/letter-claims.ts` (clause-classified).
- Settings and voice: `letter-settings.ts`, `voice-profile.ts`, `package-readiness.ts`.
- Style checks: `lib/intelligence/letter-style.ts`.
- Writer skill: `lib/studio/skills/cover-letter-writer-v2/`.
- UI: `components/studio/letter-settings-section.tsx`.

**Status**
- `[V]` CL-B is active in production (`PROREZ_LETTER_WRITER=v2`, `PROREZ_LETTER_REVIEW=v2`; rubric `letter-review-v2`).
- Letters carry `basis` (résumé id and content hash), so they go stale when the résumé changes.

**Docs:** `apps/web/docs/cl/CL1_AUDIT.md` (decisions D1–D13), `CL2_IMPLEMENTATION.md`, `LETTER_BASELINE_RESULTS.md`.

**Tests:** `lib/studio/letter-*.test.ts`.
