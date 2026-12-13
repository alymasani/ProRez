# ProRez — Astra vs Sol Model Benchmark Report

- **Benchmark ID:** `astra-vs-sol-2026-12-12`
- **Git Commit / Branch:** `68b24e830fd3` (`bench/astra-vs-sol`)
- **Codex CLI Version:** `codex-cli 0.177.4`
- **Active Production Pipeline:** `direct-v2.1` (`resume-fresh-v2.1`, structured evidence, expanded eligibility: 71 eligible units, `PROREZ_INTEL_CORRECTIVE_PASSES=0`, template `classic`, compact projects `true`)
- **Production Default Unchanged:** `gpt-6.2-sol` (`medium`)
- **Blind Evaluator (Constant):** `gpt-6.2-sol` (`medium`), rubrics `ats-context-v2.1`, `qualification-v3`, `hiring-review-v3.1`

## 1. Benchmark Jobs

| Slug | Employer | Position | Job ID | Posting Hash | Rationale |
|---|---|---|---|---|---|
| `backend` | Affirm | Software Engineer I, Backend | `job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9` | `8093343acd22` | Exact Affirm Software Engineer I, Backend posting previously used for ProRez résumé evaluation. |
| `ml-data` | Rivianvw | Data Engineering Intern - AI & Analytics (May - December 2027) | `job-7b749c76-f04a-4e0b-bd01-5cc01568e5b1` | `3e1e41ec86a6` | Real Rivian–VW Data Engineering Intern (AI & Analytics) posting requiring Python, SQL, data pipelines, and ML/analytics skills aligned with the owner's record. |
| `embedded` | gdmsi | Junior – Intermediate Embedded Software Developer | `job-29c9d070-90d4-482b-8c43-f7fa0f4f4c18` | `f96fc5a3d9fe` | Real GDMSI Junior–Intermediate Embedded Software Developer posting emphasizing C/C++, embedded firmware, RTOS/telemetry, and hardware-near systems aligned with the owner's avionics/embedded record. |

## 2. Aggregated Results per Model Configuration (Writer Stage Only)

| Configuration | Success | Avg Det ATS | Avg Qual v3 (prov.) | Avg Blind HM | HM Δ vs Sol | Avg Overall v2 | Avg Blind Rank (1=best) | Fact Guard Blocks | Avg Input Tok | Avg Cached Tok | Avg Uncached Tok | Avg Output Tok | Avg Reasoning Tok | Avg Total Tok | Tokens Δ vs Sol | Avg Gen Time (s) | Speed Δ vs Sol | 5h Allowance Δ | Weekly Allowance Δ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **GPT-6.2 Sol (medium)** | 3/3 | 82.7 | 42.0 | 73.0 | +0.0% | 60.7 | 1.67 | 0 | 24,043 | 0 | 24,043 | 3,698 | 1,164 | 27,742 | +0.0% | 77.2 | +0.0% | +4% | +0% |
| **GPT-6.3 Astra (low)** | 3/3 | 84.3 | 40.3 | 70.3 | -3.7% | 58.3 | 3.00 | 0 | 21,943 | 0 | 21,943 | 2,160 | 0 | 24,103 | -13.1% | 49.4 | -36.0% | +5% | +2% |
| **GPT-6.3 Astra (medium)** | 3/3 | 83.0 | 42.7 | 72.0 | -1.4% | 60.3 | 1.33 | 0 | 21,943 | 0 | 21,943 | 2,308 | 78 | 24,251 | -12.6% | 51.5 | -33.3% | +3% | +0% |

## 3. Individual Results (All 9 Runs, Counterbalanced Execution Order)

| Seq | Job | Configuration | Reported Model | Anon ID | Det ATS | Qual v3 | Blind HM | Overall v2 | Verdict | Rank | Guard Blocks | Writing Q | Input | Cached | Uncached | Output | Reasoning | Total Tok | Gen (s) | Eval (s) | E2E (s) | 5h Δ | Wk Δ | Pages / Fill | PDF |
|---:|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| 1 | `backend` | GPT-6.2 Sol (medium) | `gpt-6.2-sol` | `DOC-B2` | 96 | 39 | 72 | 59 | ready_after_fixes | 1 | 0 | 60 | 23,358 | 0 | 23,358 | 3,388 | 788 | 26,746 | 71.2 | 111.8 | 183.0 | +1% | +0% | 1p / 97% | valid (`results/backend/gpt-6.2-sol-medium.pdf`) |
| 2 | `backend` | GPT-6.3 Astra (low) | `gpt-6.3-astra` | `DOC-B3` | 96 | 36 | 72 | 58 | ready_after_fixes | 3 | 0 | 60 | 21,258 | 0 | 21,258 | 2,180 | 0 | 23,438 | 50.5 | 93.3 | 143.9 | +1% | +0% | 1p / 99% | valid (`results/backend/gpt-6.3-astra-low.pdf`) |
| 3 | `backend` | GPT-6.3 Astra (medium) | `gpt-6.3-astra` | `DOC-B1` | 96 | 34 | 72 | 57 | ready_after_fixes | 2 | 0 | 60 | 21,258 | 0 | 21,258 | 2,252 | 103 | 23,510 | 50.3 | 103.7 | 154.0 | +1% | +0% | 1p / 100% | valid (`results/backend/gpt-6.3-astra-medium.pdf`) |
| 4 | `ml-data` | GPT-6.3 Astra (low) | `gpt-6.3-astra` | `DOC-M2` | 80 | 39 | 71 | 58 | ready_after_fixes | 3 | 0 | 80 | 22,533 | 0 | 22,533 | 2,295 | 0 | 24,828 | 53.1 | 100.3 | 153.4 | +2% | +1% | 1p / 98% | valid (`results/ml-data/gpt-6.3-astra-low.pdf`) |
| 5 | `ml-data` | GPT-6.3 Astra (medium) | `gpt-6.3-astra` | `DOC-M3` | 76 | 39 | 72 | 59 | ready_after_fixes | 1 | 0 | 60 | 22,533 | 0 | 22,533 | 2,433 | 69 | 24,966 | 54.7 | 106.5 | 161.2 | +1% | +0% | 1p / 100% | valid (`results/ml-data/gpt-6.3-astra-medium.pdf`) |
| 6 | `ml-data` | GPT-6.2 Sol (medium) | `gpt-6.2-sol` | `DOC-M1` | 78 | 38 | 72 | 58 | ready_after_fixes | 2 | 0 | 60 | 24,633 | 0 | 24,633 | 3,572 | 1,228 | 28,205 | 74.8 | 104.4 | 179.3 | +2% | +0% | 1p / 97% | valid (`results/ml-data/gpt-6.2-sol-medium.pdf`) |
| 7 | `embedded` | GPT-6.3 Astra (medium) | `gpt-6.3-astra` | `DOC-E2` | 77 | 55 | 72 | 65 | ready_after_fixes | 1 | 0 | 60 | 22,039 | 0 | 22,039 | 2,239 | 62 | 24,278 | 49.5 | 96.3 | 145.8 | +1% | +0% | 1p / 99% | valid (`results/embedded/gpt-6.3-astra-medium.pdf`) |
| 8 | `embedded` | GPT-6.2 Sol (medium) | `gpt-6.2-sol` | `DOC-E3` | 74 | 49 | 75 | 65 | not_ready | 2 | 0 | 60 | 24,139 | 0 | 24,139 | 4,135 | 1,475 | 28,274 | 85.6 | 91.3 | 176.9 | +1% | +0% | 1p / 93% | valid (`results/embedded/gpt-6.2-sol-medium.pdf`) |
| 9 | `embedded` | GPT-6.3 Astra (low) | `gpt-6.3-astra` | `DOC-E1` | 77 | 46 | 68 | 59 | ready_after_fixes | 3 | 0 | 60 | 22,039 | 0 | 22,039 | 2,005 | 0 | 24,044 | 44.6 | 92.7 | 137.3 | +2% | +1% | 1p / 99% | valid (`results/embedded/gpt-6.3-astra-low.pdf`) |

## 4. Per-Job Blind Within-Job Rankings

### Backend / Software Engineering — Affirm (Software Engineer I, Backend)

I weighted production delivery and measurable internship outcomes most heavily, followed by evidence of Python backend work, database design, and testing. DOC-B2 makes the strongest case across those areas. DOC-B1 earns second place through broader professional evidence and cleaner phrasing. DOC-B3 gives the most detailed treatment of backend edge cases. Across all three, evidence of production monitoring, on-call support, and code review is limited.

- **#1 — `DOC-B2` (GPT-6.2 Sol (medium))** [HM 72, Qual v3 39, Guard blocks 0]: Leads with the strongest professional evidence: quantified performance gains and a production launch at ATCO. The Python and Flask work, plotting pipeline designed for roughly one million measurements, and transactional incident handling give Affirm concrete evidence of backend design. The personal bug-fix metric crowds the lead bullet, and the layout bullet uses product-specific language.
- **#2 — `DOC-B1` (GPT-6.3 Astra (medium))** [HM 72, Qual v3 34, Guard blocks 0]: Uses clear, readable bullets and preserves the ATCO production launch and lifecycle tracker alongside Python and Flask work. Its MySQL seat API and PostgreSQL versioning show how the candidate connects multiple components. Leading with student engineering puts the strongest measured internship achievements lower on the page, and the draft offers less evidence of work at scale than DOC-B2.
- **#3 — `DOC-B3` (GPT-6.3 Astra (low))** [HM 72, Qual v3 36, Guard blocks 0]: Provides the clearest account of alert cancellation, replay protection, and the scope of the project-wide test suite. The two ATCO bullets describe outcomes from the same redesign, while the production launch and lifecycle tracker are absent. The extra capstone and course-project detail shows technical depth but leaves less evidence of independent achievements in a professional setting.

### ML / Data Engineering — Rivianvw (Data Engineering Intern - AI & Analytics (May - December 2027))

The ranking gives the most weight to demonstrated Python and SQL work, telemetry pipelines, data reliability, and measurable results. DOC-M3 offers the broadest combination of telemetry and analytics evidence. DOC-M1 takes second on the strength of its quantified delivery and database testing examples. DOC-M2 presents a strong capstone but shows less breadth in its telemetry work. All three show SQL through the museum project, with limited evidence of SQL in professional pipelines. Cloud ELT experience and availability for the full internship term remain unconfirmed across all three.

- **#1 — `DOC-M3` (GPT-6.3 Astra (medium))** [HM 72, Qual v3 39, Guard blocks 0]: Shows three distinct telemetry workflows: live Python sensor acquisition, historical flight replay for validation, and visualization of roughly one million measurements. ATCO adds measurable workflow improvements and Power BI reporting. The Garmin capstone gives concrete examples of sensor validation and transactional SQLite processing while clearly attributing team contributions. Some skills, including time-series forecasting and Kalman filtering, lack supporting examples.
- **#2 — `DOC-M1` (GPT-6.2 Sol (medium))** [HM 72, Qual v3 38, Guard blocks 0]: Retains the live Python acquisition and flight-replay work and gives the most detail on ATCO delivery and impact. ProRez adds PostgreSQL revision handling and the clearest automated testing example, though the test count leaves coverage of that feature unclear. The crowded workflow metrics and SharePoint administration detail take space that could foreground analytics, and the draft omits the capstone's sensor validation and transactional processing.
- **#3 — `DOC-M2` (GPT-6.3 Astra (low))** [HM 71, Qual v3 39, Guard blocks 0]: Quantified ATCO improvements, Power BI reporting, and the Garmin capstone make this a credible application. Two SOAR bullets describe the same static-fire visualization workflow, and the draft drops the separate Python sensor acquisition tool. That trade leaves less evidence of end-to-end data ingestion, and the draft provides no concrete example of automated testing.

### Embedded Systems / Firmware — gdmsi (Junior – Intermediate Embedded Software Developer)

DOC-E2 leads because it connects embedded implementation to hardware interfaces, fault supervision, and verification. DOC-E3 presents the ATCO results more efficiently and opens with a strong embedded design achievement, while DOC-E1 gives the clearest account of hands-on calibration. All three list the same expected January 2028 graduation, so degree timing may affect eligibility equally.

- **#1 — `DOC-E2` (GPT-6.3 Astra (medium))** [HM 72, Qual v3 55, Guard blocks 0]: Best overall fit for embedded development and integration. The C++ SPI drivers, FreeRTOS heap constraint, portable interfaces, binary framing, and fault supervision show work close to the hardware. Flight-data replay for validation and a documented unit and integration test plan add evidence of verification. The ATCO section repeats details of the same workflow redesign.
- **#2 — `DOC-E3` (GPT-6.2 Sol (medium))** [HM 75, Qual v3 49, Guard blocks 0]: Leads with a concrete memory constraint, shows sensor-fusion and flight-data validation work, and consolidates the ATCO redesign metrics into one bullet. The capstone offers specific implementation details, but four bullets repeat the same setup and give substantial space to API and alert processing. The ProRez test count is impressive in scale, though the bullet leaves unclear how many tests cover document versioning.
- **#3 — `DOC-E1` (GPT-6.3 Astra (low))** [HM 68, Qual v3 46, Guard blocks 0]: The Kalman filter and hands-on sensor calibration are strong embedded evidence, and the apogee predictor is carefully described against a target heap budget. The draft gives less evidence of integration and verification, repeats the ATCO workflow redesign, and places the less relevant marketing analytics internship ahead of the Garmin-sponsored firmware capstone.

## 5. Best Configuration by Dimension

1. **Overall quality:** **GPT-6.2 Sol (medium)** (avg Blind HM 73.0, avg blind rank 1.67, total fact-guard blocks 0).
2. **Generation speed:** **GPT-6.3 Astra (low)** (avg generation 49.4s, -36.0% vs Sol Medium).
3. **Token efficiency:** **GPT-6.3 Astra (low)** (avg total tokens 24,103, -13.1% vs Sol Medium).
4. **Subscription efficiency:** **GPT-6.3 Astra (medium)** (observed 5h Δ 3%, weekly Δ 0% from Codex session rollout telemetry; note integer-percent granularity).
5. **Best quality–efficiency balance:** **GPT-6.3 Astra (medium)** (avg Blind HM 72.0, avg generation 51.5s, avg total tokens 24,251).

## 6. Evaluator Telemetry (Separated from Writer Stage)

- **Evaluator calls:** 17 (3 ATS context, 11 HM reviews, 3 within-job rankings).
- **Evaluator total input tokens:** 394,136 (cached: 0).
- **Evaluator total output tokens:** 78,974 (reasoning: 18,302).

## 7. Methodology Disclosures & Limitations

- **Small sample size ($n = 3$ jobs):** Results are comparative diagnostic signals, not statistically significant proof of superiority or verified employer hiring probabilities.
- **Evaluator bias:** All nine résumés were evaluated blindly by `gpt-6.2-sol` (`medium`). Using Sol as the fixed evaluator ensures consistency across arms, but self-preference bias toward Sol-style phrasing cannot be ruled out without human owner blind review of the anonymized PDFs under `anonymized/`.
- **Provider-level prompt caching:** Prompt caching was intentionally left enabled and observed directly (`cachedInputTokens` / `uncachedInputTokens`). Counterbalanced ordering reduces systematic order bias, but warm cache hits still affect latency and uncached input counts across sequential runs.
- **Subscription allowance granularity:** Codex CLI local session rollout telemetry reports 5-hour (`window_minutes: 300`) and weekly (`window_minutes: 10080`) `used_percent` as whole integers. Small per-call increments (<1%) can round to 0% on individual calls and jump by 1% on a later call; no synthetic token-to-allowance conversion formula was invented.
- **Token accounting verified:** Verified against Codex CLI `0.177.4` rollout telemetry (`last_usage_includes_reasoning: true`). `input_tokens` includes `cached_input_tokens`, `output_tokens` includes `reasoning_output_tokens`, and `total_tokens = input_tokens + output_tokens` with zero double-counting.
