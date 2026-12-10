# Critique validation, Stage 1b: execution plan (prepared; 0 calls; NOT approved)

Approval hash **`fc65b24b3468f02d`** · implementation `4669c7cfdcb62a43` (git 7e2f6d1 plus uncommitted changes) · codex gpt-6.2-sol (medium).

Checks: pass (master snapshot and eligible evidence identical to the cross-role run; 63 eligible units).

| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |
|---|---|---|---|---|---|---|
| s1b_ats | Corrected ATS interpretation (ats-context-v2.1) · affirm_v2 | `2bd7f2187f1f678351b83694741d8e8459231b4f2b797a512ffde8c0d949ad6b` | 36,907 | 22,211 | 30,000 / 12,000 | 7,000 |
| s1b_hm | Independent HM review (hiring-review-v3.1; no ATS statuses) · affirm_v2 | `99ba6068ac150f71a5842d35b927f0888140c75c69286c55f5d4e28e29110a80` | 49,047 | 26,327 | 34,000 / 10,000 | 6,000 |

**Budget.** 2 calls, 1 attempt each, no retry/repair/fallback. Ceilings (sum of per-call caps): 64,000 input, 22,000 output incl. reasoning. Estimated input 48,538; calibrated ×0.89 ≈ 43,199. Output reserved 13,000.
**Latency.** Sequential, about 3–5 min.

Every request is under its per-call input cap.

**HM independence (0 calls):** request hash with a real ATS context (2026-12-09T20-54-50-709Z s1_ats (replayed)) is identical to the planned hash.
**s1b_hm** no longer contains call 1's output (no requirement statuses, scores or keywords), so its exact hash is fixed now; the run refuses it if the recomputed request differs. Call 1's context is used afterwards, by code only.
Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run stage1b`
