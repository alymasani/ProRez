# Critique cross-role acceptance (separate critique, qualification-v2): execution plan (prepared; 0 calls; NOT approved)

Approval hash **`d03bd27536e960b2`** · implementation `06b04a3cc01eb542` (git 7e2f6d1 plus uncommitted changes) · codex gpt-6.2-sol (medium).

Checks: pass (master snapshot and eligible evidence identical to the cross-role run; 63 eligible units).

| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |
|---|---|---|---|---|---|---|
| acc_embedded_ats | Corrected ATS interpretation (ats-context-v2.1) · embedded_lean | `a94b4b4440a9443787d2ed3d7c5a0cfbeb0f57187978cfd2f120ec52f8b8a723` | 39,387 | 23,052 | 30,000 / 12,000 | 7,000 |
| acc_embedded_hm | Independent HM review (hiring-review-v3.1; no ATS statuses) · embedded_lean | `7d9ad5d29fb7882f69e3dc6be4c8a4e9acb53a5f6ae2f5e532931abda799218f` | 51,052 | 27,006 | 34,000 / 10,000 | 6,000 |
| acc_mldata_ats | Corrected ATS interpretation (ats-context-v2.1) · mldata_lean | `2d30d08b65726b1e75b1feb47cfe5fcba07205e2181d41ea84efaebd3f437e1e` | 41,811 | 23,874 | 30,000 / 12,000 | 7,000 |
| acc_mldata_hm | Independent HM review (hiring-review-v3.1; no ATS statuses) · mldata_lean | `82b110ed88b05f3e51d91cdcadaddc9cc2628c1d8d82ae98b9389b29a5f0c252` | 53,390 | 27,799 | 34,000 / 10,000 | 6,000 |

**Budget.** 4 calls, 1 attempt each, no retry/repair/fallback. Ceilings (sum of per-call caps): 128,000 input, 44,000 output incl. reasoning. Estimated input 101,731; calibrated ×0.89 ≈ 90,541. Output reserved 26,000.
**Latency.** Sequential, about 6–9 min.

Every request is under its per-call input cap.

**HM independence (0 calls):** request hash with a real ATS context (2026-12-09T22-12-10-292Z s1b_ats (replayed)) is identical to the planned hash.
Both HM requests carry no ATS output (no statuses, scores or keywords): exact now; the run refuses any HM request whose recomputed hash differs. Each ATS context is used afterwards, by code only.

Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run acceptance`
