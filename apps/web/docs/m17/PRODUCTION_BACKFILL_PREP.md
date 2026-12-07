# Production legacy backfill: preparation (NOT executed)

Separate approval is required before anything below is run. Everything in this document was verified read-only on 2026-12-06.

## 1. Migration status
- `20270105000000_milestone16_master_profile` was applied to production on 2026-12-06 (additive; one migration was pending). `prisma migrate status`: "Database schema is up to date".
- Production counts now: 1 user, 20 experiences, 58 accomplishments, **0 contributions, 0 evidence claims, 0 repositories**. The migration created the tables and columns; the backfill that links each legacy bullet to a contribution has **not** run (the importer does not call it).

## 2. Effective database roles and RLS (read-only probe `scripts/db/prod-role-probe.cjs`, TLS verified against the supplied CA, run on both URLs)
- Server PostgreSQL **17.12**. Role `postgres`: not superuser, **BYPASSRLS = true**, CREATEROLE, CREATEDB; member of `anon`, `authenticated`, `authenticator`, `service_role`, `pg_read_all_data`, among others. Identical on the 6543 (transaction pooler) and 5432 (session pooler) URLs.
- 79 public tables, all owned by `postgres`, RLS enabled and **not forced**; 14 policies (the M16 per-user and shared-read policies).
- **Implication:** the app role bypasses RLS, so the M16 policies do not constrain the backfill or the app. Isolation relies on `user_id` predicates and composite foreign keys, as designed. Nothing in the backfill needs `app.user_id`. A future least-privilege runtime role (NOBYPASSRLS plus `SET LOCAL app.user_id`) is a separate decision and would need the backfill to set that setting.
- `anon` and `authenticated` are revoked from the new tables by the migration; the Supabase API cannot reach them.

## 3. Exactly what the backfill would do (dry run, `planLegacyBackfill` over production rows; 0 writes)
- Creates **58 contributions** (one per legacy bullet, `origin = owner_imported`, `ownership = unverified_inferred`, `involvement = unknown`, `disclosure = public`, `enriched = false`, `legacy_accomplishment_id` set), **58 `action` evidence claims** (statement = the bullet text, SHA-256 statement hash, `verified_by = owner_legacy` for verified bullets, limitations empty) and **58 `evidence_events`** (`backfilled`, actor `system`).
- Updates nothing: 0 state updates, 0 claim updates (nothing exists yet). Does not touch `resume_accomplishments`, `experiences`, résumés, documents or the master header. Idempotent and re-runnable (unique legacy link; a lost race is a no-op).
- States created: 52 `approved` (verified bullets), 6 `needs_review` (the six `needs_verification` bullets). Per entry:

| Entry | Contributions | approved | needs_review |
|---|---|---|---|
| Avionics Software Engineer (SOAR) | 9 | 6 | 3 |
| Software Developer Intern (ATCO) | 3 | 2 | 1 |
| Data Analytics Intern | 3 | 3 | 0 |
| ParaGuardian (capstone) | 3 | 3 | 0 |
| BSc Software Engineering (education) | 2 | 1 | 1 |
| Eleet | 3 | 2 | 1 |
| Boardly | 5 | 5 | 0 |
| WeSave / Fridge Scanning App | 4 / 4 | 4 / 4 | 0 |
| Cinema, Urbanlytics, ENSF 444, MoneyMoves | 3 each | 3 each | 0 |
| Stock Market Analyzer, Disaster Relief, Art Museum, Retro Console | 2 each | 2 each | 0 |
| Hero, DevOps Final Project | 1 each | 1 each | 0 |

- **Effect on résumés:** none. A legacy contribution with `enriched = false` is skipped by the projection (`if (legacy && !c.enriched) continue`), and the default `PROREZ_INTEL_EVIDENCE` mode is `legacy`. Evidence only changes once the owner enriches a bullet and the structured flag is on. Approved legacy contributions still require the owner's confirmed role before any structured use.
- Row growth: 58 + 58 + 58 = 174 rows, a few tens of KB.

## 4. Backup and restoration
- **Backup taken before the migration:** `D:\Side Projects\ProRez\backups\prorez-pre-m16-*.dump` (`pg_dump -Fc --schema=public`, PG 19 client against PG 17.12, 1.7 MB, 65 tables of data). **Restore verified** on 2026-12-06 into a throw-away local database (`pg_restore --no-owner`): 58 accomplishments, 20 experiences, 366 boards, 103 job postings and 23 résumé artifacts, matching production at dump time (the Supabase role and schema-creation lines fail harmlessly on a plain server). The test database was dropped.
- **Before the backfill, take a second dump** (the first predates the migration and the 320 approved boards): same command with the DIRECT URL and `PGSSLROOTCERT`; verify with `pg_restore -l` (expect 79 tables) and a restore to a scratch database.
- **Reversal of the backfill alone** (no schema change): the rows are identifiable (`origin = 'owner_imported'`, `legacy_accomplishment_id IS NOT NULL`, events `action = 'backfilled'`). Deleting those three row sets restores the previous state; cascades from contributions to claims and events are defined. Take `docs/m16/preserve-m16-evidence.sql` first if any owner-entered evidence has been added after the backfill.
- **Full rollback** of M16: `docs/m16/rollback-m16.sql`, only after `preserve-m16-evidence.sql`.

## 5. Preconditions and the run procedure (when approved)
1. Stop the worker and web app (or accept concurrent safety: the reconcile is race-safe).
2. Second backup and verified restore (section 4).
3. Run `reconcileLegacyContributions(db, ownerId)` once from a script (no UI path exists); it prints created / stateUpdated / claimsUpdated. Expected: 58 / 0 / 0.
4. Verify: 58 contributions, 58 claims, 58 events; the six `needs_review` match the flagged bullets; résumé generation output unchanged for the same job (compare content hashes) because `enriched = false`.
5. Record the result in HANDOFF.md.

## 6. Risks
- Low: additive rows only, race-safe, no effect on generation. The one operational risk is the 60-second transaction timeout, irrelevant at 174 rows.
- Known follow-up (not part of this approval): the importer should call the reconcile after each import so new bullets get contributions automatically.
