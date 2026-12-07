# Affirm comparison: FINAL PLAN (nothing has run; no model call without your approval of the hash)

**Plan hash:** `187e7416efbeaf5f`

Job: Software Engineer I, Backend at Affirm (hash `8093343a…`, identical to the original run: yes). Template classic, one page, Codex `gpt-6.2-sol` Medium for every call including the ATS interpretation. No router, fallback, escalation, repair or API billing. Evidence: local scratch copy of the production record plus the owner's enrichment (`prorez_affirm`); production untouched.

Implementation fingerprint (pinned, covers every M15 source file, the harness and this script): `6462c5bc41285e58` on git HEAD `3e96392` plus uncommitted fixes; writer prompt version `m15-writer-v1` unchanged.

Design checks: pass (B and C have identical text and verification; C adds structured detail only; no synthetic or suppressed items).

## Arms

| Arm | What | New calls |
|---|---|---|
| A | Existing M14B résumé `res-cd9eb175…` (reused as stored: content, run timings, token counts, review) | 0 |
| B | M15 `runComposition`, enriched legacy evidence, AI bank | `ats:B`, `B:writer` |
| B′ | M15, master-sentence bank (no writer), enriched legacy evidence, uses B's interpretation | 0 |
| C | M15 `runComposition`, enriched structured evidence, AI bank | `ats:C`, `C:writer` |

## Calls (four, the minimum)

| # | Step | Prompt chars | Input tokens | Output typical | Output max | Notes |
|---|---|---|---|---|---|---|
| 1 | `ats:B` | 23,771 | 17,758 | 2,100 | 3,100 | contextual ATS interpretation of the enriched legacy evidence; also used by B′ (identical evidence hash) |
| 2 | `B:writer` | 14,990 | 14,782 | 14,040 | 16,200 | M15 batched candidate-bank writer on enriched legacy evidence (40 retrieved units) |
| 3 | `ats:C` | 33,362 | 21,010 | 2,100 | 3,100 | interpretation bound to arm C's evidence hash (different from B's) |
| 4 | `C:writer` | 25,189 | 18,239 | 14,040 | 16,200 | M15 batched candidate-bank writer on enriched structured evidence (40 retrieved units) |

Input tokens = 9,700 fixed Codex overhead + chars / 2.95 (measured in the M16 pilot). Output is a schema-based HYPOTHESIS (only extraction calls were measured).

## Token budget

| Quantity | Typical | Maximum | Run ceiling |
|---|---|---|---|
| Provider attempts | 4 | 4 | 4 |
| Input tokens | 71,789 | 71,789 | 80,000 |
| Output incl. reasoning | 32,280 | 38,600 | 45,000 |

The ledger checks, before every call, that this call and every unsent planned step still fit (attempts, input, typical output), refuses any step outside the plan, and never retries. Deferred, each needing your separate approval after you see the rendered résumés: `B:repair` (~16,282 in / 2,500 out, only if M15 validation fails); `C:repair` (~19,739 in / 2,500 out, only if M15 validation fails); AI critique calls for B and C (about 19.9k in / 5.2k out each, as measured on A's review).

Expected wall time: about 8 to 10 minutes for the four calls, plus about 1 minute of local rendering. Cost: zero dollars (ChatGPT plan).

## Run

```
export PROREZ_CODEX_BIN=<native codex.exe> PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium PROREZ_STUDIO_FALLBACK=none
export PROREZ_AFFIRM_APPROVED=187e7416efbeaf5f
node node_modules/tsx/dist/cli.mjs scripts/affirm-compare.ts run
```
