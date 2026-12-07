# M15 / M16 accountability audit (what ran, what was promised, what is proven)

Read-only. No model call, no production write. Evidence: the stored Affirm artifact `res-cd9eb175…` and its two workflow runs (production, read-only queries), `docs/benchmarks/intel-m15-2026-12-05/summary.md`, `M16J0_REPORT.md`, the M17A audit, and the code. Facts are **confirmed** (seen in stored data or code) or **hypothesis**.

## 1. What actually ran for the Affirm résumé (confirmed from the stored run)

| Question | Answer | Where it was read |
|---|---|---|
| Composer | **M14B** (`intel.composer = "m14"`, `promptVersion resume-fresh-v1`) | run `run-21a19da4…` result |
| M15 candidate bank / optimisation used | **No.** `intel.composition = null`. No requirement matrix, retrieval, bank, scoring, beam search or renderer local search ran | same |
| Evidence mode | **Legacy** (`PROREZ_INTEL_EVIDENCE` default). Evidence hash `c8011ec6…`; 50 inventory bullets from `resume_accomplishments` | same |
| M16 structured evidence available | **No.** Production has 0 `contributions` (the M16 migration was applied to production today, after this run, and the backfill has not been executed) | `select count(*) from contributions` = 0 |
| GitHub-derived evidence available | **No.** 0 linked repositories, 0 approved GitHub items | audit M17A section 7 |
| Provider, model, effort | Codex CLI, `gpt-6.2-sol`, medium, for generation, the ATS interpretation and the review (`modelVerified: false`: the CLI does not confirm the served model) | usage block |
| Production defaults prevented M15/M16 | **Yes, completely.** The default composer is `m14` and the default evidence mode is `legacy`; the production database could not have served structured evidence | defaults plus the counts above |
| Time | Generation 170 s wall (64 s model); review 91 s; plus an ATS interpretation call; roughly 4 to 6 minutes in total | `workflow_runs` |
| Across all production tailor runs | 9 succeeded; 1 records `composer: m14`; 8 predate composer recording; **0 used M15** | query |

**Conclusion.** The Affirm résumé is a pure M14B result on condensed legacy bullets. Its 65% assessment says nothing about M15 or M16, for or against. Implemented is not the same as activated: M15 and M16 have never produced a résumé for a real posting from the real record.

## 2. Capability-by-capability accountability

Status words: **Implemented** (code and unit tests exist), **Integrated** (reachable from a real generation path), **Active** (on by default for the owner), **Shown** (measured effect on real résumé quality). No capability below is **Shown**: M15 was benchmarked only on synthetic candidates with author-assigned labels and no human evaluation; M16 has no résumé-level result at all.

### M15 (Resume Composition Intelligence)

| Capability | Objective | Implemented | Integrated | Active | Shown on a real résumé | Defects / verdict |
|---|---|---|---|---|---|---|
| Requirement matrix with provenance | One weighted list of what the posting needs, with source wording | Yes | Yes, in `runComposition` | No (flag) | No | Reasonable. Seniority hypothesis (Affirm interpretation said `intern` for "Software Engineer I") sits in the shared interpreter and affects M14B too |
| Protected retrieval (bounded to a page) | Never lose a strongly relevant unit | Yes | Yes | No | No | Relevance is technology-and-wording only (M16J0: 0 for 69 of 72 GitHub item/posting pairs; capability evidence earns nothing). Retrieval was not the binding constraint; eligibility was |
| Eligibility filter (verify flags, "Date to confirm") | Never print unconfirmed content | Yes | M15 only. **M14B has none**, so the Affirm résumé shipped four blocking guard issues | M15 no | Indirectly: it would have kept Alternative Agency, WeSave, Fridge, Eleet out | Correct idea, and it also removes the strongest SOAR/ATCO bullets until the owner clears the flags (owner action, not code) |
| Candidate bank, one batched writer call | Several truthful wordings per unit, then choose | Yes | Yes | No | No | Estimated output 11.6 k tokens against about 4 k for M14B. At the observed rate (4,072 tokens in 64 s) the writer alone is about 3 minutes, so **M15 is probably slower than M14B** (hypothesis, measurable in the comparison) |
| Master-sentence bank (`m15-master`, no writer call) | Zero-call composition from verified sentences | Yes | Yes | No | No | Cheapest arm; it can only print what is stored, and what is stored is condensed. Worth one offline rendering |
| Scoring F = 60C + 35A + 5B − P | Coverage, accomplishment quality, brevity, penalties | Yes | Yes | No | No | Weights are chosen constants; ±10% perturbation changes nothing (sensitivity sweep), meaning they are untested rather than validated. Quality ratings are capped at a text proxy (+1) so professional bullets and project bullets are scored symmetrically (M17 professional audit F5/F7) |
| Packages | Entry-level choices (utility, density, line count) | Yes | Yes | No | No | **Ablation: no measurable effect.** Candidate for removal or simplification |
| Corroboration bonus | Reward claims supported by several sources | Yes | Yes | No | No | **Ablation: no measurable effect.** Same |
| Beam search (width 8 to 64), exact DFS | Choose the best combination under the page budget | Yes | Yes | No | No | Beam 8 equals the exact optimum on all 16 synthetic sub-problems and greedy is within 3.7%. Widths above 8 are unnecessary |
| Renderer-driven local search | Fill the page by measuring real layout | Yes | Yes | No | Synthetic only: **+8 points of fill**, the one ablation with a clear effect | Keep. Also M14B already has a measured fill step (93.5% on Affirm) |
| Wording variants | Different lengths of the same fact | Yes | Yes | No | Synthetic recall 0.939 without them against 1.000 with | Keep; the owner's "alt" lines should feed it (importer drops them today) |
| Flag `PROREZ_INTEL_COMPOSER` | Safe rollout | Yes | Yes | **Off by default** | — | The reason nothing improved |

### M16 (Master Profile and GitHub Evidence)

| Capability | Objective | Implemented | Integrated | Active | Shown | Defects / verdict |
|---|---|---|---|---|---|---|
| Master record: contributions, claims, events (legacy-linked) | Structured, provenance-bearing evidence | Yes, migration applied to production on 2026-12-06 | Read by the composer only when `PROREZ_INTEL_EVIDENCE=structured` | **No: empty**, backfill prepared (58 each) and not run | No | Dry run only. It mirrors the existing condensed text, so by itself it adds no information |
| Structured evidence in generation | Use roles, technologies, metrics with qualifiers | Yes | Behind the flag | No | No | Its value depends on owner-approved enrichment, and none exists yet (0 approved structured bullets) |
| Repository indexing and GitHub proposals | Evidence for project work | Yes (live read-only indexing of `alymasani/ProRez` verified) | Yes, behind consent | No (0 linked in production) | No | Six pilot proposals, relevance 0 on every proxy posting. Irrelevant to Affirm's professional-experience gap |
| Evidence UI, review actions, attribution, disclosure | Owner control | Yes | Yes | Available | Not used for the real record yet | Owner review (30 to 45 minutes) is the bottleneck, not code |
| Skills catalogue, competencies | Capability vocabulary | Yes | Partly | Partly | No | Competencies never change scoring (by design), so they cannot yet help |
| Benchmark harness (M16J) | Blind four-arm comparison | Yes | Offline only | n/a | Not run | Built around a synthetic job; needs the real posting. Its arm D (GitHub) is not material for a backend internship résumé |

### Overlap and unnecessary complication (assessment, not a demand to delete)
- **Keep:** eligibility filter, renderer fill search, wording variants, requirement matrix, master record as the single source.
- **Unproven:** packages, corroboration, scoring weights, M15 writer bank over M14B. Do not extend any of these before the comparison.
- **Probably unnecessary:** beam widths above 8, GitHub arm D for this posting, further evidence architecture (the owner's instruction).
- **Never exercised:** structured evidence on a real record, structured-evidence résumé generation, GitHub items in any résumé.

## 3. Why the résumé did not improve (ranked, for the comparison to test)

1. Neither milestone was on. (Confirmed.)
2. The evidence was condensed and missing: 91-character employment bullets against 160 in the file; the static-fire work, recursive file-transfer work, lifecycle reconstruction detail and thermocouple calibration were never in production (read-only comparison of production against the enriched supplement, see `ENRICHMENT_RECONCILIATION.md`).
3. Owner flags excluded the strongest SOAR and ATCO bullets, while M14B still picked four entries the guard later blocked.
4. The posting's seniority was possibly misread.
5. Latency is model-bound (three sequential Codex calls plus about 9.7 k tokens of CLI overhead each); M15 adds a heavier writer call, so it will not fix latency without a cheaper path.

## 4. Acceptance rule going forward

Passing unit tests, synthetic recall and internal scores are **not** acceptance. A capability counts as improving a résumé only when the rendered résumés in `COMPARISON_PLAN.md` show it under the same job, candidate, template and one-page limit, on the criteria listed there, reviewed blind. Nothing in M17B to H starts before that comparison.
