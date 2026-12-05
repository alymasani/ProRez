# M12H benchmark: Luna vs Sol, pre- vs post-M12 (synthetic data)

Run 2026-12-05T01:11:00.072Z → 2026-12-05T01:45:40.378Z. 65 model calls (budget 90). Fixtures: richBenchmarkEvidence (bench-m12-master-v1) + M12_POSTINGS. Template jakes, 1-page target. All model calls through the Codex CLI with a ChatGPT account (gpt-6-luna, gpt-6.2-sol; medium unless stated). The CLI does not report the served model id; an unknown id is rejected, so there is no silent substitution.

Every number is from one run per cell unless stated: treat differences of a few points as noise (see repeatability).

## 1. Generated documents (deterministic metrics, measured on the rendered PDF)

| posting | document | ATS | mandatory met | pages | fill | bullets | avg chars | unused verified acc. | unsupported claims | corrective pass | generation time |
|---|---|---|---|---|---|---|---|---|---|---|---|
| m12-embedded | base (no AI) | 68 | 2/4 | 1 | 0.93 | 11 | 120 | 10 | 0 | — | — |
| m12-embedded | pre-M12 Sol | 81 | 3/4 | 1 | 0.96 | 15 | 120 | 3 | 0 | — | 43 s / 1 call(s) |
| m12-embedded | M12 Luna | 81 | 3/4 | 1 | 0.88 | 11 | 120 | 5 | 0 | none: not_needed | 31 s / 1 call(s) |
| m12-embedded | M12 Sol | 79 | 3/4 | 1 | 0.97 | 13 | 124 | 5 | 1 | expand: accepted | 111 s / 2 call(s) |
| m12-backend | base (no AI) | 79 | 2/4 | 1 | 0.95 | 11 | 121 | 10 | 0 | — | — |
| m12-backend | pre-M12 Sol | 89 | 3/4 | 1 | 0.79 | 11 | 101 | 6 | 0 | condense | 73 s / 2 call(s) |
| m12-backend | M12 Luna | 90 | 3/4 | 1 | 0.87 | 14 | 108 | 5 | 0 | expand: accepted | 57 s / 2 call(s) |
| m12-backend | M12 Sol | 89 | 3/4 | 1 | 0.85 | 12 | 113 | 3 | 1 | none: not_needed | 55 s / 1 call(s) |
| m12-mldata | base (no AI) | 78 | 3/4 | 1 | 0.93 | 11 | 119 | 10 | 0 | — | — |
| m12-mldata | pre-M12 Sol | 75 | 3/4 | 1 | 0.96 | 14 | 118 | 4 | 0 | — | 46 s / 1 call(s) |
| m12-mldata | M12 Luna | 75 | 3/4 | 1 | 0.92 | 12 | 120 | 7 | 1 | none: not_needed | 21 s / 1 call(s) |
| m12-mldata | M12 Sol | 77 | 3/4 | 1 | 0.98 | 15 | 118 | 4 | 0 | expand: accepted | 104 s / 2 call(s) |
| m12-devops | base (no AI) | 86 | 4/5 | 1 | 0.96 | 12 | 121 | 9 | 0 | — | — |
| m12-devops | pre-M12 Sol | 83 | 4/5 | 1 | 0.96 | 14 | 114 | 3 | 3 | — | 37 s / 1 call(s) |
| m12-devops | M12 Luna | 79 | 4/5 | 1 | 0.71 | 7 | 108 | 8 | 0 | expand: rejected | 43 s / 2 call(s) |
| m12-devops | M12 Sol | 84 | 4/5 | 1 | 0.96 | 15 | 109 | 2 | 3 | expand: accepted | 92 s / 2 call(s) |

| document | mean ATS | mean fill | mean bullets | mean unused verified | total unsupported claims |
|---|---|---|---|---|---|
| pre-M12 Sol | 82 | 0.9 | 13.5 | 4 | 3 |
| M12 Luna | 81.3 | 0.8 | 11 | 6.3 | 1 |
| M12 Sol | 82.3 | 0.9 | 13.8 | 3.5 | 5 |

## 2. Hiring Manager Review, every document by both critics (rubric hiring-review-v2)

| posting | pre-M12 Sol by Luna | pre-M12 Sol by Sol | M12 Luna by Luna | M12 Luna by Sol | M12 Sol by Luna | M12 Sol by Sol |
|---|---|---|---|---|---|---|
| m12-embedded | 79 | 78 | 75 | 79 | 77 | 77 |
| m12-backend | 65 | 75 | 74 | 77 | 70 | 77 |
| m12-mldata | 73 | 75 | 71 | 72 | 74 | 71 |
| m12-devops | 77 | 77 | 60 | 70 | 78 | 78 |

| critic | mean HM: pre-M12 Sol | mean HM: M12 Luna | mean HM: M12 Sol | mean recommendations | mean review time (s) | mean input tokens | mean cached input |
|---|---|---|---|---|---|---|---|
| Luna | 73.5 | 70 | 74.8 | 3.8 | 44.5 | 15181.6 | 1450.7 |
| Sol | 76.3 | 74.5 | 75.8 | 4.8 | 81.1 | 17632.6 | 0 |

Critic agreement: mean |Luna − Sol| = 3.4 points over 12 documents; Luna minus Sol mean = -2.7.

Self-preference check (mean HM a critic gives its own model's documents vs the other model's): Luna 70 own vs 74.8 other; Sol 75.8 own vs 74.5 other.

## 3. Blinded comparison (labels A/B/C by seeded shuffle; decoded after judging)

| posting | judge | ranking (best first) | margin | rationale (truncated) |
|---|---|---|---|---|
| m12-embedded | Luna | pre-M12 Sol > M12 Sol > M12 Luna | slight | A best uses verified evidence relevant to the posting while retaining the rocket-team ownership record and useful co-op outcomes. C has similarly strong firmware detail, but drops that leadership evidence and includes le |
| m12-embedded | Sol | M12 Luna > pre-M12 Sol > M12 Sol | slight | B edges A by preserving the same core firmware, verification, and avionics ownership evidence in less space. A retains more quantified accomplishments from adjacent work. C keeps the strong firmware section but omits the |
| m12-backend | Luna | M12 Sol > M12 Luna > pre-M12 Sol | slight | B edges C by including the verified ETL work and preserving the runbook detail, giving it the broadest evidence of backend data handling and production ownership. C is more polished and adds useful Raft snapshotting evid |
| m12-backend | Sol | M12 Luna > M12 Sol > pre-M12 Sol | slight | C narrowly leads B because it keeps the full backend co-op record and adds tested Go reliability work. B captures the ETL scale and on-call ownership that A omits. A still shows strong SQL performance, automated testing, |
| m12-mldata | Luna | M12 Luna > M12 Sol > pre-M12 Sol | slight | C leads slightly on technical depth and evidence of end-to-end sensor work, though its plural “pipelines” wording exceeds the record. B adds AWS deployment and Redis impact that fit the posting, but uses space on less re |
| m12-mldata | Sol | M12 Sol > pre-M12 Sol > M12 Luna | slight | B edges A by adding a measured Redis caching result and sensor-fusion validation while retaining the utility ETL, AWS deployment, and ML evaluation evidence. A adds tested telemetry ingestion and shows more operational o |
| m12-devops | Luna | pre-M12 Sol > M12 Sol > M12 Luna | slight | C narrowly leads A: it retains the most useful platform evidence while adding the verified 18% CPU reduction and clearer AWS/ETL details. A is also a strong, dense match but spends more space on firmware. B is credible a |
| m12-devops | Sol | M12 Sol > pre-M12 Sol > M12 Luna | slight | A narrowly leads C because it makes CI/CD setup and current cluster operation clearer and includes the measured 70% reduction in tariff endpoint database reads. C retains most of the same operational evidence. B covers t |

| document | first places (Luna judge) | first places (Sol judge) | claims flagged unsupported by judges | role_relevance | technical_depth | ownership_judgment | impact_specificity | credibility | writing_quality | information_density |
|---|---|---|---|---|---|---|---|---|---|---|
| pre-M12 Sol | 2 | 0 | 6 | 4.3 | 4.4 | 4.1 | 4.8 | 4.4 | 4 | 4.4 |
| M12 Luna | 1 | 2 | 10 | 4.1 | 4.1 | 4 | 4.3 | 3.9 | 4.4 | 3.9 |
| M12 Sol | 1 | 2 | 5 | 4.4 | 4.5 | 4.3 | 5 | 4.4 | 4 | 4.1 |

## 4. Critic repeatability (same document reviewed twice)

| document / critic | HM first | HM repeat | Δ | categories moved | max category move |
|---|---|---|---|---|---|
| m12-embedded/sol by luna | 77 | 77 | 0 | 0 | 0 |
| m12-embedded/sol by sol | 77 | 77 | 0 | 0 | 0 |
| m12-backend/sol by luna | 70 | 74 | 4 | 2 | 1 |
| m12-backend/sol by sol | 77 | 77 | 0 | 0 | 0 |

## 5. Apply → re-review loop (Sol critic, all non-conflicting recommendations applied)

- **m12-embedded/luna**: applied 3 (Name the flight-data recorder and surface verified firmware qualifications; Specify that the runtime gain was measured on the logger; Recover Docker ownership and add the Python validation example).
  - Comparison: ATS Compatibility 81 → 79 (regressed); Hiring Manager Review 79 → 78 (within_noise); Overall Resume Score 80 → 78 (within_noise).
  - After: fill 0.92 (within_target), 1 page(s), 12 bullets, unsupported claims 0, ATS 79.
- **m12-embedded/sol**: applied 3 (Show flight-computer ownership and reclaim the dashboard space; Name the recorder team and tie Python to firmware verification; Describe 1 Mbit/s as the CAN bit rate).
  - Comparison: ATS Compatibility 79 → 77 (regressed); Hiring Manager Review 77 → 81 (within_noise); Overall Resume Score 78 → 79 (within_noise).
  - After: fill 0.93 (within_target), 1 page(s), 12 bullets, unsupported claims 1, ATS 77.

## 6. Cover letters (each writer's letter, reviewed by both critics)

| letter / critic | score | words | pages | checks passed | unsupported claims | recommendations | time (s) |
|---|---|---|---|---|---|---|---|
| m12-embedded/luna by luna | 73 | 205 | 1 | 4/6 | 1 | 2 | 25 |
| m12-embedded/luna by sol | 69 | 205 | 1 | 4/6 | 1 | 4 | 50 |
| m12-embedded/sol by luna | 76 | 236 | 1 | 5/6 | 1 | 1 | 19 |
| m12-embedded/sol by sol | 71 | 236 | 1 | 5/6 | 1 | 4 | 50 |
| m12-backend/luna by luna | 54 | 193 | 1 | 4/6 | 0 | 3 | 21 |
| m12-backend/luna by sol | 56 | 193 | 1 | 4/6 | 0 | 4 | 60 |
| m12-backend/sol by luna | 56 | 262 | 1 | 5/6 | 0 | 3 | 22 |
| m12-backend/sol by sol | 54 | 262 | 1 | 5/6 | 0 | 4 | 50 |

## 7. Selective Sol High review

| document | HM Sol high | HM Sol medium | recommendations high / medium | time high / medium (s) | input tokens high |
|---|---|---|---|---|---|
| m12-embedded/sol by sol-high | 80 | 77 | 5 / 5 | 153 / 98 | 17808 |
| m12-backend/luna by sol-high | 75 | 77 | 6 / 5 | 139 / 88 | 17621 |

## 8. Tokens, latency and caching

| step | runs | failures | input tokens | cached input | cache share | output tokens | mean wall time (s) |
|---|---|---|---|---|---|---|---|
| gen | 8 | 0 | 189107 | 9856 | 5% | 32503 | 64 |
| review | 32 | 0 | 530341 | 32256 | 6% | 135063 | 68 |
| judge | 8 | 0 | 110698 | 7296 | 7% | 7226 | 17 |
| letter | 4 | 0 | 54548 | 0 | 0% | 2577 | 13 |
| letter-review | 8 | 0 | 116008 | 0 | 0% | 16803 | 37 |

## Files

- `results.json`: all metrics and the call log (no personal data; synthetic fixtures).
- `raw/`: every generation, review, judgement and letter as returned (after schema validation).
- `blind/<posting>-A|B|C.txt`: the documents as the judges saw them; `blind/key.json`: the decoding key.
- `pdf/`: rendered PDFs of every document (Jake's template), including `*-applied.pdf` after the apply loop.
- `utilization-templates.json`: measured vs estimated fill for every template.

## 9. Post-run fixes and re-checks (same day)

- **Fact-guard false positives found by this run, fixed:** skills items "Amazon ECS / S3 / CloudWatch" (records say "AWS ECS", "S3-backed", "CloudWatch") and "Device drivers" (records say "SPI and I2C drivers"). Re-checking the stored documents with the fixed guard: pre-M12 Sol 0, M12 Sol 0 and M12 Luna 1 unsupported claims (the remaining one is "Data engineering" listed as a skill in m12-mldata/luna, inferred only from Spark/Airflow; blocking it is intended). The "unsupported claims" column in §1 used the guard *before* this fix.
- **Expand pass lost content with Luna (m12-devops: 7 → 2 bullets, rejected).** Cause: revision passes saw the draft as review text (X-locators) instead of their own E#/A# JSON. Fixed (`draftForRevision`, prompts `resume-condense-v2`/`resume-expand-v2`), plus a merge-only-additions fallback and removal of guard-flagged additions. Live re-runs of m12-devops/Luna (`raw/gen-fix/`): after the format fix, expansion kept all content (7 → 10 bullets) but was rejected for one unsupported added claim; after the flagged-addition fix, accepted at 0.872 fill (within target), 11 bullets, 2 calls, 42 s.
- **Apply loop lowered ATS by 2 in both cases** (reviewer recommendations reworded bullets that carried job terms). The comparison reported it as "regressed", as designed; no automatic undo.

## 10. Held-out postings (`holdout/summary.md`, 25 calls, run after the fixes above)

Four of the eight held-out postings (full-stack, data, robotics, SRE), Luna and Sol writers, Sol critic and Sol blinded judge only (budget). Sol: mean ATS 81.3 vs 77.8, fill 0.89 vs 0.86, unused verified accomplishments 3.5 vs 7.5, unsupported claims 0 vs 3, mean Hiring Manager 74.3 vs 72.8 (within noise), blinded first place 4/4 (3 slight, 1 clear). Caveat: the only judge was Sol; on the main set the Sol judge split first places 2/2 between the writers, so strong self-preference was not seen there. Luna generated in 21–46 s vs 55–90 s for Sol.
