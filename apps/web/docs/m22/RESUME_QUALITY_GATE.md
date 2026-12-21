# Résumé quality gate (resume-quality-v1)

Status: implemented and tested offline. Behind `PROREZ_RESUME_QUALITY_GATE` (unset = off). No live model call was made: 0 calls, 0 tokens.

## 1. Audit findings

| Question | Finding |
|---|---|
| What "ATS score" means in production | Review engine v3 shows the qualification match (qualification-v3, provisional). It is the weighted share of the posting's distinct capabilities that the page demonstrates: mandatory qualifications and core duties weigh 3, preferred technologies 2, other preferred items and behaviours 1. A capability with no evidence anywhere scores 0 and is reported as unknown. |
| Does it reflect the job's requirements? | It reflects all of them, including responsibilities and behaviours, so it can never exceed what the record can evidence. Over 10 stored résumés the **record ceiling** (a virtual page holding every eligible record item) averaged **52 %** (42–65 %). The **actual score** averaged **40.5 %** (29–48 %). |
| Is 75 % reachable honestly? | **Not for any of the 10 résumés.** That would take more documented evidence, or a different metric. The scoring system was not changed to reach the threshold. |
| Where the writer loses points | Evidence utilization (page ÷ record) averaged 77 %. The remaining gap is mostly page space: on one page the deterministic planner found +0 to +5 points (+2 on average). |
| Existing parts reused | Document vs record coverage (`coverage.ts`), the evidence utilization diagnostic, document/candidate gap classes, the fact guard, `bullet-structure` (policy and master candidates), `applyRecommendations`, page estimation, the v3 review (render, measure, hiring manager), the raw journal with replay, and the cache keys. |
| Kept unchanged | The writer, prompts, model configuration (Astra Medium), Jake's template, composition, the qualification rubric and the HM rubric. |

## 2. What was built

- **`lib/intelligence/resume-quality.ts`**, written as pure functions where possible:
  - **`qualityGateFromEnv`**: the mode (`off`, `report` or `optimize`) and validated thresholds.
  - **`assessQuality`**:
    - the actual score against the full posting, and the HM score;
    - the record ceiling;
    - the estimated achievable one-page score;
    - utilization against the 90 % target;
    - composition gaps (the record supports it, the page does not show it);
    - candidate gaps (no evidence in the record);
    - mandatory items that are missing: a mandatory qualification with no record evidence, or eligibility the record contradicts;
    - a diagnostic view in the requested weighting (35/30/15/15/5), with terminology taken from keyword discoverability;
    - the status: Target achieved, Minimum achieved, Improvement required, Evidence limited, or Mandatory qualification missing.
  - **`planCorrections`**, deterministic with 0 model calls. It works through tiers in the requested order and moves to a lower tier only when the higher one cannot help:
    1. auto-applicable rewrites and skill changes the review already proposed (already paid for);
    2. overlooked verified accomplishments added to the experiences shown, using the master text verbatim;
    3. adding a project, or swapping out the least relevant shown project, with the same bullet count as the projects section;
    4. removing the bullets that cost the least score to make room.

    It never removes an accomplishment with a measured result and never goes below the bullet minimum. Every step must keep the fact guard, the structure policy and the page estimate. A cheap relevance pre-filter only decides which candidates get scored; the real scorer decides what is kept. There is a time budget (15 s), and the planner yields between scorings.
  - **`acceptanceGate`**: accepts a candidate only if all of these hold:
    - measured ATS gain ≥ `minGain` (3);
    - HM no lower than the original minus the noise tolerance (4), and no fall below the HM minimum;
    - no new fact-guard block;
    - no parsing failure and no page overflow;
    - no structure-policy break;
    - no accomplishment with a measured result removed.
  - **`runQualityGate`**:
    - Runs at most 2 passes; each pass costs one independent v3 review (render, measurement and one HM call).
    - Stops early at the target.
    - Stops when there is no meaningful predicted gain.
    - Stops on a rejection.
    - Stops on a failure.
- **Integration (`lib/intelligence/tasks.ts`):**
  - **When it runs:** on the first automatic review after a fresh generation only. Never on an approved, edited or manual review, or on a version the gate itself produced (base template `intel-quality-gate-v1`). It therefore cannot loop.
  - **Provider:** the candidate review uses its own journaled provider, so a retry replays the saved response. It has its own ceiling: `maxPasses` calls.
  - **Failure:** an error is logged and the original review still succeeds.
  - **Accepted candidate:** saved as a new draft version whose parent is the original; the original is unchanged. Its independent review is stored under its own cache key, so it needs no further call. Both reviews carry the `qualityGate` report.
- **Studio:** a "Quality gate" card shows:
  - the status badge;
  - the ATS score (full posting) and the HM score against their minimum and target;
  - the estimated achievable score, the record ceiling and evidence utilization;
  - composition gaps and skill gaps;
  - the corrective passes with their changes and reasons;
  - why optimization stopped.
- **Quick Apply:** it uses the same review task, so it uses the same gate, and the package follows the newest version as before. The panel and the Telegram "ready" message add one line: the gate status, "optimized draft" when applicable, and the limiting requirements. Approval remains mandatory, so a résumé below the threshold is shown for review and never sent automatically.

## 3. Benchmark (offline, read-only, 0 model calls)

`scripts/resume/quality-gate-benchmark.ts` covered the newest v3 review of 10 production résumés (7 software, 2 ML, 1 data, 0 embedded). Per-résumé rows are in `benchmarks/resume-quality/results/2026-12-21-v2.json`, which git ignores.

| Metric | Value |
|---|---|
| Actual ATS, mean (range) | 40.5 % (29–48) |
| Record ceiling, mean | 52.4 % |
| Predicted after planning, mean | 42.5 % (gain 0–5) |
| Reaching 75 % / 80 % | 0 / 0, before and after |
| Evidence utilization, mean | 77 % (target 90 %) |
| HM, mean (stored) | 72.4 % |
| Requested-framework diagnostic, mean | 48 % |
| Résumés the gate would try to optimize (predicted gain ≥ 3) | 4 of 10 (≤ 2 HM calls each) |
| Statuses | 5 evidence limited, 5 mandatory qualification missing |
| Planner latency | median 2.5 s, max 6.1 s (first version: median 46 s, rewritten) |
| Changes proposed | 5 bullets added, 3 projects added, 6 bullets removed to make room, 0 rewrites (the replay has no review recommendations) |

**Not measured, because each needs live calls:** the hiring-manager score of optimized versions, writing quality, end-to-end latency, and tokens per gate pass. Embedded and data-science roles are under-represented in stored reviews.

**Proposed live run, which needs owner approval:** the 4 résumés the gate would optimize, at ≤ 2 HM calls each, so ≤ 8 calls. At about 20k input and about 2k output tokens per call that is ≤ 160k input and ≤ 16k output tokens on Astra Medium.

## 4. Tests

| Test file | Result | What it covers |
|---|---|---|
| `lib/intelligence/resume-quality.test.ts` | 25 / 25 | configuration; composition vs candidate gaps; utilization not penalised by real skill gaps; mandatory items missing; statuses; tier order; verbatim master text only; no unsupported skills (keyword stuffing); one project format; an unsupported rewrite ignored even when auto-applicable; no plan when nothing more is supported; time budget; every acceptance-gate rejection; orchestration (accepted, HM regression, candidate review failure, no call above target or in report mode, unattainable threshold, pass limit, unavailable score) |
| `tests/db/resume-quality-gate.db.test.ts` | 3 / 3 | off by default; report mode stores the report with 0 extra calls and no new version; optimize mode never fails the review, makes ≤ 2 extra calls, never chains versions, and a manual re-review is not gated |

## 5. Limitations

- With qualification-v3 the 75/80 % thresholds are currently unreachable for the measured postings. The gate reports "Evidence limited" and the limiting requirements; it cannot reach the threshold honestly.
- A cover letter already written for the original version is not regenerated when the gate saves an optimized draft. Quick Apply shows the letter as written for the earlier version, as it already does for edits.
- Gains are predicted on structured content; the acceptance gate uses the measured scores of the independent review.
- Tier 1 (rewrites) can only use the review's auto-applicable rewrites; the gate never asks the writer for new text.

## 6. Recommended rollout

1. Keep it `off` until this report is reviewed.
2. Choose the threshold calibration. Either keep 75/80 and accept "Evidence limited" as the honest outcome for most postings, or set `PROREZ_RESUME_ATS_MIN` and `PROREZ_RESUME_ATS_TARGET` from the record ceilings above (for example 45/55). Changing the thresholds does not change the score.
3. Turn on `PROREZ_RESUME_QUALITY_GATE=report`: 0 extra calls, and the card and Telegram line show the assessment.
4. Approve the live run in §3 (≤ 8 calls) to measure HM stability and token use per pass.
5. Then turn on `optimize`, keeping `PROREZ_RESUME_OPT_MAX_PASSES=2` and `PROREZ_RESUME_OPT_MIN_GAIN=3`.

**Rollback:** unset the flag. Optimized drafts stay as ordinary versions, and nothing else changes.
