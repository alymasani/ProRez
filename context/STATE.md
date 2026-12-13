# Current state

Last updated: 2026-12-13 · `main` at the commit that last changed this file (local; not pushed; `origin/main` is at `68b24e8`).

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
| Worker | `[V]` one `worker:cloud` (pid 27124, restarted 2026-12-13 03:01 local after `11a8cc3`) | `modules/deployment.md` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20 Autofill | `[V]` off (`PROREZ_EXTENSION_IDS` unset); Stage 1 live scan done, adapters fixed | `milestones/ACTIVE.md` |
| Structure prompt `structure-pref-v2` | `[D]` kept off (lower live qualification on 3 of 3 jobs) | `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md` |

## Commits 2026-12-13 (session 2)
`731a566` composition v2.2 · `43a35a4` M20 Stage 1 results + adapter fixes · `ebb9d98` schema compatibility gate + migration deployment plan · `11a8cc3` Telegram messaging audit + employer-auth design (+ the context commit that updated this file).

## Pending owner approval `[B]`
- Push to GitHub.
- Production migrations `20270120000000_m20_autofill` then `20270125000000_ai_usage_telemetry`: plan in `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`.
- New résumés default to Jake's: the owner's global template preference is still `classic` in production; switching it re-renders 8 unapproved drafts unless their applications are pinned to Classic first (approved versions are pinned and unaffected).
- M20 Stage 2 (live fill and attach, no submit); `PROREZ_EXTENSION_IDS`.
- Telegram redesign: Option B (optimized single bot) recommended, `apps/web/docs/telegram/TELEGRAM_MESSAGING_AUDIT.md`. No second bot.
- M20E resumable applications (employer authentication states): `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md`.
- Optional: apply the CL-B evidence reconciliation to production (ParaGuardian sole developer).

## Tests (latest full runs, 2026-12-13 · `11a8cc3`)
| Suite | Result |
|---|---|
| tsc | clean |
| ESLint | 0 errors, 10 warnings |
| Unit | 1,458 / 1,458 |
| DB (`test:db`) | 337 passed, 5 skipped |
| Fixture e2e (includes `next build`) | 124 passed, 106 skipped |
| DB e2e | 156 passed, 74 skipped |
| Render / extension / Stage 1 e2e | 3 / 9 / 8 passed |

## Next
1. Owner decisions above (template default, migrations, Telegram Option B, Stage 2).
2. M20: Stage 2 plan per `apps/web/docs/m20/M20_OWNER_ACTIONS.md` §4; open Stage 1 defects D7–D10 (`M20_ACCEPTANCE_RESULTS.md`). See `milestones/ACTIVE.md`.
