# Affirm benchmark, run 1 (2026-12-07): incomplete, no résumé packets produced

Plan hash `187e7416efbeaf5f`, implementation fingerprint `6462c5bc41285e58`, Codex `gpt-6.2-sol` Medium, ceilings 4 attempts / 80,000 input / 45,000 output. Manifest and ledger: `docs/m16/m16j/private/affirm/runs/2026-12-07T05-23-03-964Z/` (git-ignored).

| Step | Result | Latency | Input | Output (reasoning) |
|---|---|---|---|---|
| `ats:B` | **FAILED**: output did not match the expected structure (`requirements.19.alternatives.0: Too big: expected array`) | 97.3 s | 16,468 | 5,238 (516) |
| `ats:C` | ok | 96.3 s | 18,492 | 5,373 (683) |
| `C:writer` | ok (M15 composition completed) | 180.4 s | 17,389 | 9,103 (212) |
| second `C:writer` (repair) | refused by the ledger before sending (deferred) | 0 | 0 | 0 |

Spent: 3 of 4 attempts, 52,349 input, 19,714 output tokens (all within ceilings). Nothing was retried, repaired or escalated; no fallback, no API billing.

Two failures, one of them mine:
1. **Model-side:** the `ats:B` interpretation returned a malformed field once. Arms B and B′ depend on it, so they were skipped by design (no retry allowed).
2. **Harness bug (mine):** the blind-packet leak check treats the text "GPT-4" as a model-name leak, but the Fridge bullet legitimately says GPT-4. It threw after the C result was built and before anything was written, and the run does not persist arm outputs until after that check. Codex sessions are ephemeral, so **C's composed résumé and the arm-C interpretation are lost** and cannot be recovered without new calls.

Measured against estimates: `ats:C` input 18,492 (est. 21,010), `C:writer` input 17,389 (est. 18,239), writer output 9,103 (est. 14,040 typical): estimates were conservative. The M15 writer arm took 180 s for one call versus 64 s for M14B's single generation call; with its interpretation (96 s) the M15 path is about 276 s versus about 160 s for M14B's generation plus its ATS call, so M15 is slower on this evidence.

Not recorded (nothing was produced): selected accomplishments, omitted evidence, validation findings and page utilization for B, B′ and C.

No production change, no M17B to H work, no implementation change after approval. The two known limitations (eight-skill line, seniority `intern`) stand in `AFFIRM_REHEARSAL.md`.
