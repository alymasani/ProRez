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
| Worker | `[V]` one `worker:cloud` (pid 37192, restarted 2026-12-13 after `17ea538`) | `modules/deployment.md` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20 Autofill | `[V]` `baab332` + `6af01d3`; off (`PROREZ_EXTENSION_IDS` unset) | `milestones/ACTIVE.md` |
| Composition v2.1 (`PROREZ_INTEL_COMPOSITION=structure-v2`) | `[V]` offline and 3 live drafts (no coverage loss); `[PEND]` owner review | `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md` |
| Structure prompt `structure-pref-v2` | `[I]` mixed live result (2 of 3 jobs better by my non-blind read, qualification −1/−3/−7); not recommended yet | same |

## Commits since 2026-12-12 handoff
`ebb7c6a` composition v2.1 · `1b89050` ignore private benchmark folders · `17ea538` telemetry schema fix · `50f7815` sole-authorship guard · `a5dba55` coverage fallback + live harness (+ the context commit that updated this file).

## Pending owner approval `[B]`
- Push to GitHub.
- Production migrations: `20270120000000_m20_autofill`, then `20270125000000_ai_usage_telemetry` (rehearsed; see `modules/analytics.md`).
- M20 Stage 1 posting list, hash `aae5ea64e0095e82` (`apps/web/docs/m20/M20_OWNER_ACTIONS.md` §3); `PROREZ_EXTENSION_IDS`; Stage 2.
- Activating composition v2.1 (and, separately, the structure prompt after a repeat comparison).
- Optional: apply the CL-B evidence reconciliation to production (ParaGuardian sole developer).

## Tests (latest full runs, 2026-12-13 · `a5dba55`)
| Suite | Result |
|---|---|
| tsc | clean |
| ESLint | 0 errors, 10 warnings |
| Unit | 1,443 / 1,443 |
| DB (`test:db`) | 331 passed, 5 skipped |
| Fixture e2e (includes `next build`) | 124 passed, 106 skipped |
| DB e2e | 156 passed, 74 skipped |
| Render / extension / Stage 1 e2e | 3 / 9 / 5 passed |

## Next
1. Owner review of composition v2.1; then turn `structure-v2` on (prompt stays off).
2. M20 Stage 1 once the six URLs are approved. See `milestones/ACTIVE.md`.
