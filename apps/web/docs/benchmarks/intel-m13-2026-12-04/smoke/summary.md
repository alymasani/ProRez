# M13 live smoke (synthetic, bounded)

Run 2026-12-04 with `npx tsx scripts/intel-smoke-m13.mts --budget 8`. The inputs were `richBenchmarkEvidence` plus two postings: M12 `m12-backend` and the held-out `m12-h-robotics`. No owner records or database were used.

**This is a smoke test, not a quality benchmark.** It shows that the M13 path runs end to end with a real model. It does not show that M13 writes better résumés.

## Calls

All calls used gpt-6.2-sol (medium) through Codex.

| Step | Input tokens | Output tokens | Reasoning tokens | Time |
|---|---|---|---|---|
| A: ATS interpretation | 13,508 | 3,489 | 263 | 68 s |
| A: generation | 15,633 | 2,289 | 516 | 42 s |
| A: review | 17,558 | 4,391 | 706 | 76 s |
| B: ATS interpretation | 13,375 | 1,400 | 141 | 28 s |
| B: generation | 15,373 | 3,130 | 886 | 48 s |
| **Total: 5 of 8 calls, 0 failures** | 75,447 | 14,699 | | 264 s wall |

The cached input share was 0% on every call.

## Outcomes

| | A: backend | B: robotics (held out) |
|---|---|---|
| Requirements (mandatory) | 14 (5) | 5 (3) |
| Unknown or ungrounded requirements | 0 / 0 | 0 / 0 |
| Matches the validator downgraded from direct to contextual | 6 | 1 |
| Pages (measured) | 1 → 1, fill 0.87 | 1 → 1, fill 0.91 |
| Corrective pass | not needed | not needed |
| Free lines, short last lines, wrapped rows, clipping | 7, 6, 0, 0 | 4, 5, 0, 0 |
| Retention: planned / shown / shown but not planned | 9 / 7 / 4 | 8 / 8 / 3 |
| Retention: left out for space / for relevance | 11 / 3 | 10 / 4 |
| Strong results not shown | 1 (A20) | 0 |
| Blocking issues | 0 | 0 |
| ATS v1 vs contextual, rendered (different rubrics, not comparable) | 89 / 83 | 82 / 62 |
| Review | Hiring 75, ATS 83 (`ats-context-v1`); 5 recommendations, 3 auto-applicable | not run |
| Predicted impact of the auto-applicable recommendations | 0 material; 1 minor (a term removed, plus a hiring-vs-ATS conflict note) | |

## What was not exercised

- **Corrective pass:** neither draft needed one.
- **Interpretation reuse:** each posting was run once, so the relationships-only call and the cache hit were not tested live. Both are covered by the DB tests on a mocked provider.
- **Pre-apply refusal:** not triggered, because there were no material regressions.
