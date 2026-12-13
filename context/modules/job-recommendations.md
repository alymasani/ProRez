# Job recommendations and Telegram alerts

**Source (apps/web):**
- Recommendations: `lib/recommend/engine.ts` (deterministic, `ANALYSIS_VERSION` 4).
- Matching: `lib/matching/`.
- Telegram: `lib/telegram/` (`technical.ts` for the technical-internship alerts).

**Status**
- `[V]` Deterministic, with no AI calls; the Astra plan does not change this.
- `[V]` The `technicalInternships` setting is on for the owner (2026-12-10).

**Docs:** `apps/web/docs/matching.md`, the 2026-12-10 entries in `context/archive/CONTEXT_LOG_to_2026-12-12.md`.

**Tests:** `lib/recommend/engine.test.ts`.
