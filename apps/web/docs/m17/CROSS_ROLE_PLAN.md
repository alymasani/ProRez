# Cross-role architecture validation: execution plan (prepared; 0 calls)

Approval hash **`1e84594d9dda14d1`** · implementation `acb856cddd620674` (git 7e2f6d1 plus uncommitted changes) · codex gpt-6.2-sol (medium).
Supersedes plan `4b4cdf6220aa94b7` (3-call V2-only), which was not executed.

Checks: pass (master snapshot = run 2; 63 eligible units).

| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |
|---|---|---|---|---|---|---|
| affirm:v1 | Direct generation (64 units) | `67ef9f3b1be41cae` | 41,885 | 23,899 | 30,000 / 10,000 | 7,000 |
| affirm:v2 | Direct generation (64 units) | `7cc9d40271d6ed07` | 42,681 | 24,169 | 30,000 / 10,000 | 7,000 |
| affirm:lean-ats | M15 ATS interpretation | `d1e8e8274bc89d2e` | 34,793 | 21,495 | 35,000 / 12,000 | 7,000 |
| affirm:lean-writer | M15 lean writer (≤40 retrieved of 63; bound) | run-time (floor `7bdd8e139df8`) | 37,080 | 22,270 | 30,000 / 10,000 | 6,000 |
| embedded:v1 | Direct generation (64 units) | `24ead1a9fd8a8492` | 47,128 | 25,676 | 30,000 / 10,000 | 7,000 |
| embedded:v2 | Direct generation (64 units) | `792a837dfe682aff` | 45,361 | 25,077 | 30,000 / 10,000 | 7,000 |
| embedded:lean-ats | M15 ATS interpretation | `e4d53ed95b9fcc03` | 37,272 | 22,335 | 35,000 / 12,000 | 7,000 |
| embedded:lean-writer | M15 lean writer (≤40 retrieved of 63; bound) | run-time (floor `a4a25048fd18`) | 41,382 | 23,728 | 30,000 / 10,000 | 6,000 |
| mldata:v1 | Direct generation (64 units) | `ff3084739814d168` | 48,402 | 26,108 | 30,000 / 10,000 | 7,000 |
| mldata:v2 | Direct generation (64 units) | `879766ee6952e096` | 47,143 | 25,681 | 30,000 / 10,000 | 7,000 |
| mldata:lean-ats | M15 ATS interpretation | `095c21ea46609e06` | 39,696 | 23,157 | 35,000 / 12,000 | 7,000 |
| mldata:lean-writer | M15 lean writer (≤40 retrieved of 63; bound) | run-time (floor `4b7ee85bb32b`) | 41,703 | 23,837 | 30,000 / 10,000 | 6,000 |

**Budget.** 12 calls, 1 attempt each. Ceilings (sum of per-call caps): 375,000 input, 126,000 output incl. reasoning. Estimated input 287,432 (writer steps at their upper bound); calibrated ×0.89 ≈ 255,814. Output reserved 81,000.
**Latency.** Sequential. Per posting 290–440 s (Direct 60–90 s ×2, ATS 90–140 s, writer 80–120 s); whole run ≈ 15–22 min plus rendering.
**Writer requests** depend on each ATS interpretation, so their hashes are fixed at run time (journaled); the plan fixes their system text, contract, evidence and size bound (floor + 30 requirement lines + relation tags), and the per-call cap refuses anything larger.
Every request is under its per-call input cap.

Run (from `apps/web`, after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CROSS_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/cross-role.ts run`
