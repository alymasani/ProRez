# Evidence and master profile (M16)

**Source (apps/web):**
- Profile: `lib/profile/` (`load.ts`, `projection.ts`, `attribution.ts` for the ownership classes, `provenance.ts`, `backfill.ts`).
- GitHub: `lib/github/`, `lib/repo-index/`; AI repository analysis: `lib/repo-ai/` (Astra low; effort is in the cache key).
- Eligibility for résumés: `lib/intelligence/eligibility.ts`.

**Status**
- `[V]` Structured evidence is live (`PROREZ_INTEL_EVIDENCE=structured`). The production backfill was applied on 2026-12-10 (311 operations).
- `[PEND]` The CL-B evidence reconciliation (ATCO outcomes; ParaGuardian sole developer, manifest `f559438a03b4609d`, 7 operations) is applied only to the scratch database `prorez_cl_b`, not to production.

- `[V]` 2026-12-13 (`50f7815`): such resolved entries are marked `units`; the guard blocks sole-authorship wording (solely, single-handedly, sole developer). Production ParaGuardian: 8 units, all `owner_confirmed`/`implemented` with a recorded basis.
- `[V]` 2026-12-12 (`dfbc8a6`): an "attribution" entry whose kept accomplishments are all `owner_confirmed` is no longer forced to team wording (fixed ParaGuardian's conservative wording; the production description still says "Personal scope to confirm.").

**Ownership rules:**
- Contributions carry an involvement level (`designed`, `implemented`, `contributed`, team).
- The guard blocks individual or leadership verbs on team-attributed units.
- Don't promote team work to personal work.

**Docs:** `apps/web/docs/m16/HANDOFF.md`, `M16I_INTEGRATION.md`, `apps/web/docs/m17/PRODUCTION_EVIDENCE_BACKFILL.md`.

**Tests:** `lib/profile/*.test.ts`, `tests/db/m16*.db.test.ts`.

**Gotchas**
- Known: `lib/profile/m16i.test.ts` times out (5 s) under full-suite load and passes alone.
- `migration.test.ts` fails on CRLF checkouts.
