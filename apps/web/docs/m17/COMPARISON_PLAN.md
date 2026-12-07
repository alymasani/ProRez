# Affirm comparison: A original, B M15 + corrected legacy evidence, C M15 + corrected structured evidence

**Status: PROPOSAL. No model call has been made. Nothing runs without your approval of the plan hash.** Companion documents: `M15_M16_ACCOUNTABILITY.md` (what ran), `ENRICHMENT_RECONCILIATION.md` (evidence and the five questions Q1 to Q6).

## 1. Held constant

Candidate: one frozen snapshot per evidence configuration. Job: the Affirm "Software Engineer I, Backend" posting exported read-only from production (`docs/m16/m16j/private/affirm-job.md`, 4,900 characters, gitignored). Template `classic` as used by the original (the M16J harness default `jakes` must be changed to match), page limit 1, fill target 85–97%, Codex CLI `gpt-6.2-sol` Medium for every new call (including the ATS interpretation), no router, no fallback, no effort escalation, no API billing. Rendering by the existing PDF pipeline for all arms.

## 2. Arms

| Arm | What | New model calls |
|---|---|---|
| A | The **existing** résumé `res-cd9eb175…` (M14B, legacy condensed evidence, 4 blocking guard issues, 65/65 reviews). Reused as stored: content, PDF render, review, run timings and token counts all exist | **0** |
| B | M15 `runComposition` on the corrected **legacy** evidence (supplement applied, flags per Q6, mode `legacy`) | interpretation + writer |
| C | M15 `runComposition` on the corrected **structured** evidence (backfill on the same copy, approved metrics, roles and pending notes, mode `structured`) | interpretation + writer |
| B′ (optional, free) | M15 with the master-sentence bank (no writer) on B's evidence; shares B's interpretation | **0** extra |

Reuse that is valid: A's artifact and review; B′ shares B's interpretation (identical evidence hash). Reuse that is not valid: B's interpretation for C (different evidence hash, so a shared one would let C's extra evidence be judged without mapping). A's stored review is not comparable to a B/C review unless the same review call is made (see optional calls).

## 3. Call budget (estimate; exact numbers come from the 0-call `plan` command)

Figures are scaled from the M16J measured model (9,700 fixed Codex tokens + characters ÷ 2.95; M16 pilot) and from the Affirm run's stored usage. The enriched evidence is longer than the proxy-job plan assumed, so treat input as ±15%. Output for writer calls is a schema-based hypothesis (the pilot measured only extraction calls).

| # | Call | Input tokens | Output typical | Output max |
|---|---|---|---|---|
| 1 | `ats:B` contextual-ATS interpretation (shared with B′) | 15,505 | 2,100 | 3,100 |
| 2 | `B:writer` batched candidate bank | 14,197 | 11,583 | 16,200 |
| 3 | `ats:C` | 15,505 | 2,100 | 3,100 |
| 4 | `C:writer` | 14,197 | 11,583 | 16,200 |
| **Primary total (4 attempts)** | | **59,404** | **27,366** | **38,600** |
| 5 (optional) | `review:B` hiring plus ATS, same call as A's | 19,874 | 5,182 | ~6,500 |
| 6 (optional) | `review:C` | 19,874 | 5,182 | ~6,500 |
| Conditional | `B:repair`, `C:repair` (only if M15 validation fails; each needs your separate approval) | 15,697 each | 2,500 each | — |

Minimum necessary: **4 attempts, about 59 k input and 27 k output (38.6 k at schema maximum)**. With both reviews: 6 attempts, about 99 k input and 38 k output. Proposed ceilings: 8 attempts, 140,000 input, 60,000 output; the ledger checks the budget before every call, reserves budget for unsent steps, makes no automatic repairs, escalation, fallback or API call. Cost is zero dollars (ChatGPT plan); the figures bound time and plan allowance.

Expected duration: about 75 s + about 3 minutes per arm sequentially (writer output of 11.6 k tokens at the observed 64 tokens per second), so **about 8 to 10 minutes of generation, 12 to 15 with reviews**. If M15's writer takes this long, M15 is not a latency improvement over M14B's measured 64 s of model time; that is itself a finding.

## 4. What is measured, and how

Rendered résumés (PDF and text) for A, B, (B′), C are the primary evidence. Blind packets: no arm label, composer, score or model name appears (existing `leaksIn` check), order shuffled with a seed recorded only in the key file.

| Question | Measure | Type |
|---|---|---|
| Experience and project selection | Entries and bullets printed against the 50-bullet inventory; which core accomplishments (ATCO A1/A3/A4, SOAR S1/S2/S8/S9, project backend work) appear; entries blocked by the guard | Deterministic count + your rating |
| Professional experience writing | Blind rating of ATCO, SOAR and Alternative Agency bullets (specific mechanism, ownership, honest scope); mean characters per employment bullet (A: about 91 in production) | Blind human |
| Technical specificity | Count of named technologies and mechanisms per employment bullet; blind rating | Deterministic + human |
| Accomplishment preservation | Of the core accomplishments in `ENRICHMENT_RECONCILIATION.md`, how many survive into the printed résumé and with which qualifiers kept | Deterministic |
| Job relevance | Blind rating against the posting; requirement coverage from the shared ATS interpretation (same call type for B and C; A uses its stored one) | Human + ATS (secondary) |
| Page allocation | Section shares, fill, free lines, clipping (A: Experience 34%, Projects 37%, Skills 10%, Education 11%, fill 93.5%) | Deterministic |
| Factual accuracy | `guardResume` blocking and warning counts (A: 4 blocking) and your mandatory gates: every claim true, nothing exceeds your role, nothing confidential, valid one-page render | Deterministic + your gates; a failed gate disqualifies a résumé |
| Latency | Wall time and model time per call from the ledger (A: 170 s and 64 s for generation; review 91 s) | Measured |
| Token consumption | Input, output, reasoning and cached tokens per call (A: 17,467/4,072 generation; 19,874/5,182 review) | Measured |

The internal ATS and hiring-review scores are reported but are **secondary**: they come from the same model family that wrote the text.

## 5. Decision rules (fixed before running)

- If C passes the gates and is rated above A, and B is not worse than A: M15 with structured evidence earns activation, and the evidence work (not the composer) is credited for the gain if B ≈ A.
- If B ≤ A and slower: keep M14B as the default; port the eligibility pre-filter and the richer evidence to M14B, and treat M15's writer as unproven.
- If C ≈ B: structured evidence adds nothing beyond the corrected legacy text for this job; M16 stays infrastructure until GitHub or other new evidence is approved.
- If B′ (no writer call) matches B: the batched writer call is unnecessary.
- Anything the blind review finds untrue is a defect in the evidence or the guard and is fixed before any further comparison.
- Features whose stated purpose is not visible in the three or four résumés (packages, corroboration, beam width beyond 8) are removed from the roadmap, not expanded.

## 6. Work required before approval (no model call)

Small changes to the existing M16J harness, no new subsystem: arm A loads the stored artifact instead of generating; arms B and C read two scratch databases (legacy, structured) built per `ENRICHMENT_RECONCILIATION.md` section 5 instead of attaching hypothetical GitHub items; arm D and the GitHub gate removed; template `classic`; budget ledger re-set to the numbers above; then `plan` prints exact prompts, token counts and the hash for approval. These steps need your answers to Q1 to Q6 and your approval of the enrichment text first.

## 7. What I need from you

1. Answer Q1 to Q6 in `ENRICHMENT_RECONCILIATION.md` section 4.
2. Approve the enrichment text there (it is applied only to a scratch copy).
3. Approve the plan hash after I regenerate it; then I run. Nothing is sent to a model, and nothing is written to production, before that.
