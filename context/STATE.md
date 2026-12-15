# Current state

Last updated: 2026-12-14 · `main` synchronized with `origin/main` (M20.1 complete and pushed).

## Live in production (owner's PC + Supabase)
| Area | State | Reference |
|---|---|---|
| Résumé Studio (Direct V2.1, critique v3, structured evidence) | `[V]` live | `modules/resume-studio.md` |
| Cover letters CL-B | `[V]` live | `modules/cover-letters.md` |
| Quick Apply (M19) | `[V]` live | `modules/quick-apply.md` |
| Writer and critic model | `[V]` `gpt-6.3-astra` (medium; ATS low). Checked with the worker's two env files; served model independently reported in 3 live calls (2026-12-13) | `modules/ai-providers.md` |
| Attribution | `[V]` entries with every unit owner-confirmed are "units": personal wording allowed, sole-authorship wording blocked (`50f7815`) | `modules/evidence.md` |
| Composition v2.2 (`PROREZ_INTEL_COMPOSITION=structure-v2`, original writer prompt) | `[V]` **active 2026-12-13** (owner-approved); effective config checked with the worker's env files | `modules/resume-studio.md` |
| Schema compatibility gate | `[V]` AI Studio tasks refused before the model call if essential tables are incompatible; worker logs `schema_compat` (production: ok) | `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md` |
| Jake's résumé default | `[V]` new résumés use Jake's; the 8 unapproved/legacy drafts were pinned to their current format first (`6d095b2`, applied 2026-12-13) | `modules/resume-studio.md` |
| AI usage telemetry | `[V]` columns written only when the live table has them (cached check); production (unmigrated) writes base rows as before (`dcda600`) | `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md` |
| M20.1 Supabase egress optimizations & monitoring | `[V]` **complete & live** (`6948b14`..`b60700e`) — idle Quick Apply loop eliminated (`-99.25%` rows/min over 2.63h), 60s event-driven worker fallback (`DIRECT_URL` `LISTEN prorez_wake`, `29/29` heartbeats connected), monitoring active (`PROREZ_DB_DIAGNOSTICS=true`, `PROREZ_EGRESS_ALERTS_ENABLED=true`, 67/100/167 MB thresholds); **7-day Supabase billing observation ongoing** (does not block M20/M21) | `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md` |
| Worker | `[V]` one `worker:cloud` (pid 9116, `pg_wakeup_connected channel=prorez_wake`, 60s event-driven idle fallback, diagnostics + alerts enabled) and `web:cloud` (`127.0.0.1:3000`); `schema_compat ok=true essential=ok optional=ok` | `modules/deployment.md` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20.1 Single-Writer SQLite & `sync_revisions` | `[V]` **deferred / OFF by default** (`PROREZ_LOCAL_CACHE_ENABLED=false`, `PROREZ_PDF_CACHE_ENABLED=false`); `SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` and `board_sync_runs` retention cleanup deferred unless 7-day billing telemetry justifies them | `apps/web/docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` |
| M20 Autofill | `[V]` off (`PROREZ_EXTENSION_IDS` unset); **active milestone resumed** (M20.1 closed) | `milestones/ACTIVE.md` |
| M20E resumable applications | `[V]` offline; needs Autofill on | `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md` §7 |
| Telegram Option B (panel v2) | `[V]` offline; off until `PROREZ_TELEGRAM_PANEL=v2` | `apps/web/docs/telegram/TELEGRAM_MESSAGING_AUDIT.md` §8 |
| Structure prompt `structure-pref-v2` | `[D]` kept off (lower live qualification on 3 of 3 jobs) | `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md` |

## Commits 2026-12-14
`d871223` M20 adapters D7–D11 · `dcda600` telemetry persistence · `267398d` Telegram Option B (flag) · `0aa2105` M20E · `31d4b9c` Stage 2 offline + live plan · `2534ab3` handoff · `6948b14` M20.1 Phase 0 · `beaa561` M20.1 Phase 1 · `882ac50` M20.1 Phase 2 foundation · `f88bd51` M20.1 docs · `7331a8e` M20.1 simplified `sync_revisions` + single-writer SQLite · `b60700e` M20.1 event-driven 60s fallback + egress monitor (+ M20.1 closure commit). Earlier: `6d095b2` Jake's default.

## Pending owner approval `[B]`
- Production migrations `20270120000000_m20_autofill` then `20270125000000_ai_usage_telemetry`: plan in `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`.
- Turn on Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`, then restart the worker).
- Live M20 Stage 2 (`apps/web/docs/m20/M20_OWNER_ACTIONS.md` §4) and `PROREZ_EXTENSION_IDS`.
- Deferred M20.1 infrastructure (only if 7-day Supabase billing justifies): `SYNC_REVISIONS_MIGRATION_PROPOSAL.sql`, `PROREZ_LOCAL_CACHE_ENABLED`, `PROREZ_PDF_CACHE_ENABLED`, and `board_sync_runs.details` retention cleanup.
- Optional: `quickApply.notifyBlockers` (Telegram line when the employer's site needs you); the CL-B evidence reconciliation (ParaGuardian sole developer).

## Tests (latest runs: 2026-12-14 at `b60700e` for M20.1 closure; full e2e baseline at `31d4b9c`)
| Suite | Result |
|---|---|
| tsc (`b60700e`) | clean |
| ESLint (`31d4b9c`; M20.1 files 0 errors / 0 warnings) | 0 errors, 10 warnings (unchanged) |
| Unit (`b60700e`, 114 files) | 1,484 / 1,484 passed (1 transient timeout in `composition.test.ts:357` during parallel DB run; reran `composition.test.ts` cleanly 52/52) |
| Targeted DB regression (`b60700e`, 12 suites incl. M20.1/M19/M20/Studio/ATS/Telegram/Worker) | 131 / 131 passed (baseline full `test:db` at `31d4b9c`: 352 passed, 5 skipped) |
| Fixture e2e (`31d4b9c`, includes `next build`) | 124 passed, 106 skipped |
| DB e2e (`31d4b9c`) | 156 passed, 74 skipped |
| Render / extension / Stage 1 e2e (`31d4b9c`) | 3 / 10 / 10 passed |

## Next
1. **Active milestone (M20 continuation):** M20E dashboard queue UI on `assistQueue`, Greenhouse react-select reader (D11), and (with owner approval) M20/telemetry migrations + live Stage 2. See `milestones/ACTIVE.md`.
2. **Next major priority (M21):** Authorized Quick Apply (long-term binary-review contract in `context/DECISIONS.md`), followed by Gmail correlation.
3. **Ongoing operational validation (non-blocking):** 7-day Supabase egress billing observation after M20.1 closure.
