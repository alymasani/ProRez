# M12H benchmark: Luna vs Sol, pre- vs post-M12 (synthetic data)

Run 2026-12-05T01:47:23.616Z → 2026-12-05T01:58:12.427Z. 25 model calls (budget 25). Fixtures: richBenchmarkEvidence (bench-m12-master-v1) + M12_HOLDOUT (4 of 8: fullstack, data, robotics, sre); Sol critic and judge only. Template jakes, 1-page target. All model calls through the Codex CLI with a ChatGPT account (gpt-6-luna, gpt-6.2-sol; medium unless stated). The CLI does not report the served model id; an unknown id is rejected, so there is no silent substitution.

Every number is from one run per cell unless stated: treat differences of a few points as noise (see repeatability).

## 1. Generated documents (deterministic metrics, measured on the rendered PDF)

| posting | document | ATS | mandatory met | pages | fill | bullets | avg chars | unused verified acc. | unsupported claims | corrective pass | generation time |
|---|---|---|---|---|---|---|---|---|---|---|---|
| m12-h-fullstack | base (no AI) | 83 | 2/4 | 1 | 0.95 | 11 | 122 | 10 | 0 | — | — |
| m12-h-fullstack | M12 Luna | 81 | 2/4 | 1 | 0.9 | 12 | 114 | 8 | 1 | expand: accepted | 44 s / 2 call(s) |
| m12-h-fullstack | M12 Sol | 83 | 2/4 | 1 | 0.93 | 15 | 112 | 2 | 0 | expand: accepted | 90 s / 2 call(s) |
| m12-h-data | base (no AI) | 80 | 1/2 | 1 | 0.93 | 11 | 119 | 10 | 0 | — | — |
| m12-h-data | M12 Luna | 76 | 1/2 | 1 | 0.78 | 11 | 113 | 6 | 1 | expand: accepted | 46 s / 2 call(s) |
| m12-h-data | M12 Sol | 80 | 1/2 | 1 | 0.94 | 15 | 112 | 3 | 0 | expand: accepted | 87 s / 2 call(s) |
| m12-h-sre | base (no AI) | 85 | 3/3 | 1 | 0.95 | 12 | 121 | 9 | 0 | — | — |
| m12-h-sre | M12 Luna | 83 | 3/3 | 1 | 0.86 | 13 | 104 | 7 | 1 | none: not_needed | 21 s / 1 call(s) |
| m12-h-sre | M12 Sol | 85 | 3/3 | 1 | 0.86 | 13 | 106 | 3 | 0 | none: not_needed | 55 s / 1 call(s) |
| m12-h-robotics | base (no AI) | 72 | 1/3 | 1 | 0.95 | 12 | 121 | 9 | 0 | — | — |
| m12-h-robotics | M12 Luna | 71 | 2/3 | 1 | 0.9 | 12 | 114 | 9 | 0 | none: not_needed | 22 s / 1 call(s) |
| m12-h-robotics | M12 Sol | 77 | 2/3 | 1 | 0.83 | 10 | 127 | 6 | 0 | expand: rejected | 89 s / 2 call(s) |

| document | mean ATS | mean fill | mean bullets | mean unused verified | total unsupported claims |
|---|---|---|---|---|---|
| pre-M12 Sol | — | — | — | — | 0 |
| M12 Luna | 77.8 | 0.9 | 12 | 7.5 | 3 |
| M12 Sol | 81.3 | 0.9 | 13.3 | 3.5 | 0 |

## 2. Hiring Manager Review, every document by both critics (rubric hiring-review-v2)

| posting | pre-M12 Sol by Luna | pre-M12 Sol by Sol | M12 Luna by Luna | M12 Luna by Sol | M12 Sol by Luna | M12 Sol by Sol |
|---|---|---|---|---|---|---|
| m12-h-fullstack | — | — | — | 72 | — | 73 |
| m12-h-data | — | — | — | 70 | — | 75 |
| m12-h-sre | — | — | — | 77 | — | 77 |
| m12-h-robotics | — | — | — | 72 | — | 72 |

| critic | mean HM: pre-M12 Sol | mean HM: M12 Luna | mean HM: M12 Sol | mean recommendations | mean review time (s) | mean input tokens | mean cached input |
|---|---|---|---|---|---|---|---|
| Luna | — | — | — | — | — | — | — |
| Sol | — | 72.8 | 74.3 | 5 | 84 | 17355.4 | 4272 |

Critic agreement: mean |Luna − Sol| = NaN points over 0 documents; Luna minus Sol mean = NaN.

Self-preference check (mean HM a critic gives its own model's documents vs the other model's): Luna NaN own vs NaN other; Sol 74.3 own vs 72.8 other.

## 3. Blinded comparison (labels A/B/C by seeded shuffle; decoded after judging)

| posting | judge | ranking (best first) | margin | rationale (truncated) |
|---|---|---|---|---|
| m12-h-fullstack | Sol | M12 Sol > M12 Luna | slight | Both drafts show React with TypeScript, Node.js API work, PostgreSQL, Docker, and WebSockets. Both leave GraphQL and the REST requirement for Node.js unsubstantiated. B is shorter, while A earns a slight edge by retainin |
| m12-h-data | Sol | M12 Sol > M12 Luna | slight | B makes Python ETL, SQL, and AWS easier to find and adds verified evidence of reproducible experiment tracking. A is leaner and presents the same strongest measured outcomes, so the margin is slight. Both lack Airflow or |
| m12-h-sre | Sol | M12 Sol > M12 Luna | clear | Both drafts demonstrate every must-have through the homelab and Go or Python work. B ranks first because it leads with operational ownership and uses its experience bullets to show how the candidate deployed, monitored,  |
| m12-h-robotics | Sol | M12 Sol > M12 Luna | slight | B describes the filter and its validation more precisely and gives the relevant avionics work greater prominence. Both show C++, sensor fusion, Python, and measured firmware results. Both lack verified ROS or ROS 2 exper |

| document | first places (Luna judge) | first places (Sol judge) | claims flagged unsupported by judges | role_relevance | technical_depth | ownership_judgment | impact_specificity | credibility | writing_quality | information_density |
|---|---|---|---|---|---|---|---|---|---|---|
| pre-M12 Sol | 0 | 0 | 0 | — | — | — | — | — | — | — |
| M12 Luna | 0 | 0 | 8 | 3.5 | 4 | 3.8 | 4.8 | 3.3 | 3.8 | 4 |
| M12 Sol | 0 | 4 | 6 | 3.8 | 4.5 | 4.3 | 5 | 3.5 | 4.5 | 4.3 |

## 8. Tokens, latency and caching

| step | runs | failures | input tokens | cached input | cache share | output tokens | mean wall time (s) |
|---|---|---|---|---|---|---|---|
| gen | 8 | 0 | 185540 | 40576 | 22% | 27070 | 57 |
| review | 8 | 0 | 138843 | 34176 | 25% | 40110 | 84 |
| judge | 4 | 0 | 56211 | 0 | 0% | 4035 | 19 |

## Files

- `results.json`: all metrics and the call log (no personal data; synthetic fixtures).
- `raw/`: every generation, review, judgement and letter as returned (after schema validation).
- `blind/<posting>-A|B|C.txt`: the documents as the judges saw them; `blind/key.json`: the decoding key.
- `pdf/`: rendered PDFs of every document (Jake's template), including `*-applied.pdf` after the apply loop.
- `utilization-templates.json`: measured vs estimated fill for every template.
