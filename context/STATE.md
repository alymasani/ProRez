# Current state

Last updated: 2026-12-14 · `main` at the commit that last changed this file (local; not pushed; `origin/main` is at `68b24e8`).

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
| M20.1 Phase 0 + Phase 1 egress optimizations | `[V]` live (`6948b14` + `beaa561` + event-driven 60s fallback & egress monitor on local `main`) — idle Quick Apply loop eliminated (-98.9% rows/min), adaptive 60s event-driven backoff (`DIRECT_URL` `LISTEN prorez_wake`) live (-91.4% total calls/min); all SQLite/PDF/alert flags OFF by default | `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md` |
| Worker | `[V]` one `worker:cloud` (`pg_wakeup_connected channel=prorez_wake`, 60s event-driven idle fallback) and `web:cloud` (`127.0.0.1:3000`); `schema_compat ok=true essential=ok optional=ok` | `modules/deployment.md` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20.1 Simplified Single-Writer SQLite & `sync_revisions` | `[V]` merged to local `main`, **OFF by default** (`PROREZ_LOCAL_CACHE_ENABLED=false`, `PROREZ_PDF_CACHE_ENABLED=false`, `PROREZ_EGRESS_ALERTS_ENABLED=false`); row-level journal & timestamp fingerprint superseded by `sync_revisions` proposal + read-only consumer handles | `apps/web/docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` |
| M20 Autofill | `[V]` off (`PROREZ_EXTENSION_IDS` unset); paused during M20.1 | `milestones/ACTIVE.md` |
| M20E resumable applications | `[V]` offline; needs Autofill on | `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md` §7 |
| Telegram Option B (panel v2) | `[V]` offline; off until `PROREZ_TELEGRAM_PANEL=v2` | `apps/web/docs/telegram/TELEGRAM_MESSAGING_AUDIT.md` §8 |
| Structure prompt `structure-pref-v2` | `[D]` kept off (lower live qualification on 3 of 3 jobs) | `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md` |

## Commits 2026-12-14
`d871223` M20 adapters D7–D11 · `dcda600` telemetry persistence · `267398d` Telegram Option B (flag) · `0aa2105` M20E · `31d4b9c` Stage 2 offline + live plan · `2534ab3` handoff · `6948b14` M20.1 Phase 0 · `beaa561` M20.1 Phase 1 · `882ac50` M20.1 Phase 2 (cache flags off). Earlier: `6d095b2` Jake's default.

## Pending owner approval `[B]`
- Push to GitHub.
- Production migrations `20270120000000_m20_autofill` then `20270125000000_ai_usage_telemetry`: plan in `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`.
- Turn on Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`, then restart the worker).
- Live M20 Stage 2 (`apps/web/docs/m20/M20_OWNER_ACTIONS.md` §4) and `PROREZ_EXTENSION_IDS`.
- Optional: `quickApply.notifyBlockers` (Telegram line when the employer's site needs you); the CL-B evidence reconciliation (ParaGuardian sole developer).

## Tests (latest full runs, 2026-12-14, at `31d4b9c` plus the default-prefs test fix)
| Suite | Result |
|---|---|
| tsc | clean |
| ESLint | 0 errors, 10 warnings (unchanged) |
| Unit | 1,468 / 1,468 (the first run had 1 failure, the default-prefs expectation without `notifyBlockers`; fixed and rerun) |
| DB (`test:db`) | 352 passed, 5 skipped |
| Fixture e2e (includes `next build`) | 124 passed, 106 skipped |
| DB e2e | 156 passed, 74 skipped |
| Render / extension / Stage 1 e2e | 3 / 10 / 10 passed |

## Next
1. The owner decisions above: migrations, Telegram v2, live Stage 2.
2. Without approvals: the M20E dashboard queue view, and a reader for Greenhouse react-select options (D11). See `milestones/ACTIVE.md`.
