# Cover letters

**Source (apps/web):**
- Guard: `lib/studio/letter-claims.ts` (clause-classified).
- Settings and voice: `letter-settings.ts`, `voice-profile.ts`, `package-readiness.ts`.
- Style checks: `lib/intelligence/letter-style.ts`.
- Writer skill: `lib/studio/skills/cover-letter-writer-v2/`.
- UI: `components/studio/letter-settings-section.tsx`.

**Status**
- `[V]` Production: writer/critique v3.1 (`PROREZ_LETTER_WRITER=v3`, `PROREZ_LETTER_REVIEW=v3`, since 2026-12-15).
- `[I]` M22, off: v4 (`lib/intelligence/letter-v4.ts`, skill `cover-letter-writer-v4`, `lib/studio/personal-intelligence.ts`, `letter-v4-context.ts`, `lib/intelligence/employer-sources.ts`) and the reference template (`lib/studio/letter-reference.ts`, `layout: reference-v1`). Editor: Settings → Voice → Personal Intelligence. Report: `apps/web/docs/m22/WORKSTREAM_B_COVER_LETTERS.md`.
- Letters carry `basis` (résumé id and content hash), so they go stale when the résumé changes.

**Docs:** `apps/web/docs/cl/CL1_AUDIT.md` (decisions D1–D13), `CL2_IMPLEMENTATION.md`, `LETTER_BASELINE_RESULTS.md`.

**Tests:** `lib/studio/letter-*.test.ts`, `lib/studio/cover-letter-v2.test.ts`.
