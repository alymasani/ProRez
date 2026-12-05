# M15 Resume Composition Intelligence: benchmark summary (2026-12-05)

All data is **synthetic**. Labels in `SYNTHETIC_LABELS` were assigned by the author, not by humans. **No human evaluation has been run.**
Frozen config: `m15-config-2026-12-05-b`, policy `score-m15-v2`. Raw data: `results.json` (dev), `holdout-results.json` (sealed holdout), `live/` (live pilot), `pdf/`, `holdout-pdf/`.

Status labels: VERIFIED = measured here; HYPOTHESIS = a chosen constant or design that has not been validated against human judgement; PENDING = not run; FAILED = ran and missed its target.

## Arms (deterministic, 0 model calls)

| Arm | What it is |
|---|---|
| A | Legacy `baseResume` + fit (the pre-M14 path) |
| C′ | M14B deterministic proxy (the M14B planner without a writer) |
| D | M15 composition without renderer local search |
| E | M15 full: matrix → retrieval → master bank → scoring → packages → beam/greedy → DOM local search → PDF |

### Dev set: 16 postings, rich and data profiles (`results.json`)

| Arm | Mean PDF fill | Mean bullets | Essential recall (labelled) | Strong recall | Blocking guard issues | Overflow |
|---|---|---|---|---|---|---|
| A | 0.919 | 11.5 | 0.818 | 0.523 | 0 | 0 |
| C′ | 0.843 | 15.9 | 0.970 | 0.977 | 0 | 0 |
| D | 0.845 | 13.5 | 1.000 | 0.879 | 0 | 0 |
| **E** | **0.926** | **16.0** | **1.000** | 0.955 | 0 | 0 |

- **VERIFIED:** the rich profile fills ≥ 0.90 on all 13 postings (range 0.901–0.991).
- **VERIFIED, evidence-limited:** the data/automation profile (3 postings, including `m15-rivian-like-de`) fills 0.787 with 12 bullets. Every eligible source with non-zero relevance is used. The remaining source (lab inventory) has R = 0, so the status is reported as `evidence_limited` rather than padded. Arm A fills 0.822 with the same bullet count, because it prints longer original text and unrelated content.

### Sealed holdout: 12 postings, unseen until the config was frozen (`holdout-results.json`)

| Arm | Mean PDF fill | Mean bullets | Blocking | Overflow |
|---|---|---|---|---|
| A | 0.940 | 11.25 | 0 | 0 |
| C′ | 0.880 | 16.75 | 0 | 0 |
| **E** | **0.957** | **16.7** | 0 | 0 |

- E is ≥ 0.90 on all 12 postings (range 0.900–0.991).
- Holdout postings have no labels, so recall is **not measured** (PENDING human labels).

## Search quality (VERIFIED, dev set)

- Exact DFS completed within its budget on all 16 sub-problems (4–5 entries); mean time 228 ms.
- Beam widths 8, 16, 32 and 64 matched the exact optimum on all 16 sub-problems (gap 0). Beam 32 mean time is 49 ms.
- Greedy gap to the exact optimum: mean 3.7%, max 6.6%. Greedy is kept only as an extra shortlist candidate.

## Ablations (dev, rich profile)

| Variant | Essential recall | PDF fill | Mean ms |
|---|---|---|---|
| Full | 1.000 | 0.917 | 3289 |
| No packages (1 per entry) | 1.000 | 0.916 | 2843 |
| No renderer local search | 1.000 | 0.837 | 1552 |
| No wording variants | 0.939 | 0.905 | 2728 |
| No corroboration | 1.000 | 0.917 | 3273 |
| No redundancy penalties | 1.000 | 0.919 | 2956 |
| No domain relevance | 0.970 | 0.868 | 4989 |
| Beam width 8 | 1.000 | 0.917 | 2894 |

What the ablations show:
- **VERIFIED:** the renderer-driven local search adds +8 points of fill.
- **VERIFIED:** domain relevance and wording variants each affect recall and fill.
- Packages and corroboration did not measurably change these synthetic outcomes. They are kept for their stated purpose but are **unproven** (HYPOTHESIS).

## Sensitivity sweeps (dev)

- Coverage/quality weights from 80/15/5 to 25/70/5, K ∈ {6, 9, 12, 18} × aggregation, and credit tables ±: essential recall stays 0.94–0.97 and fill 0.90–0.92. Jaccard overlap with the default selection is ≥ 0.966. ±10% perturbations of the weights and credits change nothing.
- Sensitive parameters:

| Parameter | Value | Bullets | Jaccard to default | Essential recall |
|---|---|---|---|---|
| Domain credit | 0 | 13.1 | 0.77 | — |
| Utility floor | 0.08 | 14.0 | 0.89 | — |
| Professional-context weight | 0 | — | — | 0.94 |

- The defaults are therefore HYPOTHESIS constants chosen on the dev set. They need human calibration.

## Renderer calibration (VERIFIED, 5 templates × 4 postings)

- Error against the PDF: L0 estimate within −14 to +40 px; DOM measurement within +2 to +4 px.
- No clipped or orphaned lines.
- Component line-count prediction (L0 vs DOM, 240 bullets): 154 exact, mean absolute error 0.36 lines. This is why the final choice is made on DOM/PDF measurement, not L0.
- The `compact` template fills 0.79–0.89. That template packs more per line, and the rich profile runs out of relevant evidence for it.

## Other checks (VERIFIED)

- **Determinism:** identical output on repeat runs (3 postings).
- **Adversarial:** none of the forbidden items appeared in the output, with 0 blocking issues. The forbidden items were:
  - unverified and injected evidence;
  - archived evidence;
  - `needs_verification` evidence;
  - unreviewed Project Builder evidence;
  - entries flagged "to confirm".
- **Cross-job convergence:** mean Jaccard of selected sources 0.73 (min 0.41). Near-identical postings (QA vs robotics) select identical sets, which is expected when they share requirements.
- **Latency:** E mean is 3.2 s per résumé (max 7.3 s). Most of it is DOM local search; search itself is about 0.5 s.

## Fixes made during M15H calibration (dev set only, before freezing config b)

1. **Explicit "X or Y" alternatives.** Alternatives written in the posting were dropped by the deterministic parser (audit JOB-05). They are now taken literally from the text by `textAlternatives`: "Power BI or Tableau", "such as Snowflake, BigQuery or Redshift", "ETL or ELT", "C++ or Go".
2. **Fill-shortfall term in layout selection (HYPOTHESIS, weight 20).** Layout selection now maximises G = F − 20·max(0, fill_min − util).
   - While the page is underfilled, the addition floor drops to 0.01, but R > 0 is still required.
   - This fixed the documented "visible unused space" defect without padding.
3. **General technical relevance R = 0.045 (HYPOTHESIS).** It applies to evidence that names a verified technology. It sits below the 0.05 utility floor, so it only competes for space that would otherwise stay blank and never counts as coverage. Fullstack fill went from 0.636 to 0.957.
4. **Local-search budget.** Shortlist options after the first now get 16 attempts instead of 8.

## Live pilot (Sol medium via Codex, synthetic, ≤ 20 calls)

Run with: `scripts/intel-live-m15.mts --budget 20`. All arms used the same evidence, posting, Jake's template, a 1-page target and the Professional model (`gpt-6.2-sol`, medium effort).

**Calls: VERIFIED.** 15 of 20 budgeted calls were sent and all 15 succeeded, with 0 failures and 0 fallbacks.

| Step | Calls | Mean latency |
|---|---|---|
| Contextual ATS | 4 | 47 s |
| M14B writer | 7 | 47 s |
| M15 batched writer | 4 | 103 s |

- Tokens: 222k input and 50k output in total.
- Wall time for the calls was 931 s.
- Unit and DB suites ran concurrently for part of the run, so latency may be slightly inflated.

**Per-posting results.** Cells show PDF fill / bullets / blocking guard issues.

| Posting | M14B (writer) | M15 writer bank | M15 master bank (0 calls) |
|---|---|---|---|
| m12-embedded | 0.976 / 20 / 0 | 0.900 / 14 / 0 | 0.912 / 15 / 0 |
| m12-backend | 0.984 / 21 / 0 | 0.992 / 17 / 0 | 0.980 / 17 / 0 |
| m15-rivian-like-de | 0.730 / 14 / 0 | **0.803** / 12 / 0, `evidence_limited` | 0.787 / 12 / 0 |
| m12-h-systems | 0.995 / 20 / 0 | 0.973 / 18 / 0 | 0.956 / 17 / 0 |

- **Writer bank: VERIFIED.** Each writer call produced 13–27 AI candidates, and 0 were rejected by validation. The bank also keeps the master floor of 28–67 candidates in total.
- **Essential recall: VERIFIED.** It was 1.0 for every arm on the 3 labelled postings.
- **Rivian-like posting: VERIFIED.** It fills 0.80 and is honestly marked `evidence_limited`. M14B fills 0.73 with no flag, so the visible-unused-space defect is reproduced by M14B and reduced by M15.
- **Bullet counts: VERIFIED.** M15 prints fewer bullets than M14B (14–18 vs 20–21) because it stops adding once the fill is ≥ 0.90 and an addition does not raise F. On embedded it omitted two weakly related projects at 0.90 fill.
  - Whether this is better or worse for a recruiter is **PENDING human judgement**.
  - HYPOTHESIS: raising `fill.min` toward 0.95 would add them.
- **Quality comparison: PENDING.** The blinded pairs (M14B vs M15-writer, randomised order) are in `live/blind-packets.md` and are awaiting human judgement. Do not open `blind-key.*.json` before judging.

## Not done (PENDING)

- Human blinded comparison and human requirement labels for the holdout.
- The real Rivian posting with the owner's real evidence (only a synthetic equivalent was tested).
- A multi-page (2-page) benchmark.
- Calibration of the HYPOTHESIS constants against human preference.
