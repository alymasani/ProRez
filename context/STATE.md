# Current state

Last updated: 2026-12-12 · `main` at `92fb9da` (local; not pushed; `origin/main` is at `68b24e8`).

## Live in production (owner's PC + Supabase)
| Area | State | Reference |
|---|---|---|
| Résumé Studio (Direct V2.1, critique v3, structured evidence) | `[V]` live | `modules/resume-studio.md` |
| Cover letters CL-B | `[V]` live | `modules/cover-letters.md` |
| Quick Apply (M19) | `[V]` live | `modules/quick-apply.md` |
| Writer model | Sol (`PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol` pin) | `modules/ai-providers.md` |
| Worker | one `worker:cloud` process | `modules/deployment.md` |

## Merged, not active
| Item | State | Reference |
|---|---|---|
| M20 Autofill | `[V]` committed `baab332`; off (`PROREZ_EXTENSION_IDS` unset) | `milestones/ACTIVE.md` |
| Astra adoption | `[V]` merged `2d6ba55`; runtime still pinned to Sol | `apps/web/docs/benchmarks/astra-adoption-2026-12-12.md` |
| Bullet-structure fitting | `[V]` merged `281942f` | `apps/web/docs/benchmarks/direct-v21-structure-2026-12-12.md` |

## Pending owner approval `[B]`
- Production migrations `20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry`.
- Setting `PROREZ_EXTENSION_IDS`, the M20 Stage 1 posting list and Stage 2.
- Push to GitHub.

## Tests (latest full runs)
| Suite | Result | Date · commit |
|---|---|---|
| tsc | clean | 2026-12-12 · `92fb9da` |
| Unit | 1,416 / 1,417 (fail: `m16i` timeout under load) | 2026-12-12 · `92fb9da` |

## Next
See `milestones/ACTIVE.md`.
