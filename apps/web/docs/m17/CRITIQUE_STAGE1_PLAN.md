# Critique validation, Stage 1: execution plan (prepared; 0 calls; NOT approved)

Approval hash **`82376f37fd5db7ee`** · implementation `d34714b6a799b099` (git 7e2f6d1 plus uncommitted changes) · codex gpt-6.2-sol (medium).

Checks: pass (master snapshot and eligible evidence identical to the cross-role run; 63 eligible units).

| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |
|---|---|---|---|---|---|---|
| s1_ats | Separate: ATS context v2 · affirm_v2 | `8b5499997a30c1d93de2eb4d7198a53887fe41352b4731b6d8fa408a099af5f6` | 36,432 | 22,050 | 30,000 / 12,000 | 7,000 |
| s1_hm | Separate: HM review v3 (with call 1's statuses) · affirm_v2 | run-time; floor `7554150f59bc9c16bcf4c03ea7712bf6513365b60aaeb9d1c9cf89703e068a8d` + bound | 60,881 | 30,338 | 34,000 / 10,000 | 6,000 |
| s1_combined | Combined critique (ATS block included) · affirm_v2 | `97ffcd26bb23d849c2eeb2ccc38a00fc3c6234aba8d5394deeee95b8e730ddee` | 55,049 | 28,361 | 35,000 / 16,000 | 11,000 |

**Budget.** 3 calls, 1 attempt each, no retry/repair/fallback. Ceilings (sum of per-call caps): 99,000 input, 38,000 output incl. reasoning. Estimated input 80,749; calibrated ×0.89 ≈ 71,867. Output reserved 24,000.
**Latency.** Sequential, about 5–8 min.
**s1_hm** contains call 1's requirement statuses, so its exact hash exists only after call 1. The plan fixes its system text, rubric, document, evidence and a size bound (floor + 14 findings + 24 requirement lines); the run recomputes the exact request and refuses it above the bound or the cap.
Every request is under its per-call input cap.

Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run`
