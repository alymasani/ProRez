# Current state

Last updated: 2026-12-12 · `main` at the commit that last changed this file (local; not pushed; `origin/main` is at `68b24e8`).

## Live in production (owner's PC + Supabase)
| Area | State | Reference |
|---|---|---|
| Résumé Studio (Direct V2.1, critique v3, structured evidence) | `[V]` live | `modules/resume-studio.md` |
| Cover letters CL-B | `[V]` live | `modules/cover-letters.md` |
| Quick Apply (M19) | `[V]` live | `modules/quick-apply.md` |
| Writer and critic model | `[V]` `gpt-6.3-astra` (medium; ATS low). Sol pin commented out in `.env.supabase.local` | `modules/ai-providers.md` |
| Worker | `[V]` one `worker:cloud` (pid 27140, restarted 2026-12-12 after `dfbc8a6`) | `modules/deployment.md` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20 Autofill | `[V]` `baab332` + continuation `6af01d3`; off (`PROREZ_EXTENSION_IDS` unset) | `milestones/ACTIVE.md` |
| Composition v2 + structure prompt | `[V]` offline, `[PEND]` live validation; `dfbc8a6` | `apps/web/docs/benchmarks/composition-v2-2026-12-12.md` |
| ParaGuardian attribution fix | `[V]` `dfbc8a6` (active; not flagged) | `modules/evidence.md` |

## Commits this session (2026-12-12)
`baab332` M20A/B · `2d6ba55` Astra · `281942f` bullet structure · `92fb9da` merge · `5aea312` context · `ffb1df7` post-merge fixes · `6af01d3` M20 continuation · `dfbc8a6` composition v2.

## Pending owner approval `[B]`
- Push to GitHub.
- Production migrations `20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry`.
- `PROREZ_EXTENSION_IDS`, the M20 Stage 1 posting list (2 Greenhouse, 2 Ashby, 2 Lever URLs) and Stage 2.
- Composition v2 live validation: ≤3 Astra Medium writer calls.
- Optional: apply the CL-B evidence reconciliation to production (ParaGuardian sole developer; see `modules/evidence.md`).

## Tests (latest full runs, 2026-12-12 · `dfbc8a6`)
| Suite | Result |
|---|---|
| tsc | clean |
| ESLint | 0 errors, 10 warnings |
| Unit | 1,437 / 1,437 (`m16i` given 20 s for its two composition cases) |
| DB (`test:db`) | 331 passed, 5 skipped |
| Fixture e2e (includes `next build`) | 124 passed, 106 skipped |
| DB e2e | 156 passed, 74 skipped |
| Render e2e | 3 passed |
| Extension e2e | 9 passed |
| Stage 1 offline e2e | 5 passed |

## Next
1. With approval: composition v2 live validation (3 calls), then decide whether to turn the flags on.
2. M20 Stage 1 once the owner supplies posting URLs. See `milestones/ACTIVE.md`.
