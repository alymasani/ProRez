# Qualification-v3: final ATS numerical correction and Resume Studio closure (2026-12-10)

Offline only: **0 model calls**. Everything below comes from source inspection, saved responses (Stage 1, Stage 1b, cross-role acceptance, live Studio acceptance), deterministic replay, synthetic fixtures and scripted providers. Benchmark output: `docs/m16/m16j/private/affirm/qualification-bench/2026-12-10T09-50-09-642Z/bench.json` (git-ignored). Runner: `node node_modules/tsx/dist/cli.mjs scripts/qualification-bench.ts`.

**Verdict: accepted.** Qualification-v3 passes every invariant and all 141 applicable degradation checks. Its requirement-level explanations agree with its numbers, and it separates document coverage, record coverage and unknown evidence. It does not reward unsupported claims, and it needs no new provider call. The percentage stays **provisional**: its behaviour has been validated, but it has not been calibrated against hiring outcomes. No live validation is required.

---

## A. Source audit

The pipeline traced through code and saved artifacts:

```
posting
  → ATS interpretation   (1 model call, cached)       runAtsContext       ats-context.ts
  → validation           (code)                       validateContextV2
  → unit construction    (code)                       contextualAtsV2
  → evidence routing     (code)
  → aggregation          (code)                       aggregateQualification   qualification.ts
  → coverage             (code)                       qualificationCoverage    coverage.ts
  → risks / readiness    (code)                       qualificationRisks, blockingConditions, submissionState   scoring.ts
  → overall              (code)                       overallScoreV2 = 0.4 × qualification + 0.6 × hiring manager
```

| # | Step | Where | Finding |
|---|---|---|---|
| 1–3 | Interpretation, classification, decomposition | model output; `validateContextV2` | Requirements are split into facets and parts. Background items are excluded. Eligibility items are tracked separately and never scored. Segmentation is the model's, so equivalent groupings must score the same (invariant, passes). |
| 4–6 | Canonical terms, alternatives, compound requirements | `requirement-terms.ts`, `ats/taxonomy` | Alternatives form one unit. A compound requirement becomes one unit per part plus a constraint unit. Postgres and PostgreSQL map to the same concept. |
| 7–8 | Evidence retrieval and record relationships | `evidencePack`, `shareEvidence` | **Defect D5:** the ATS pack is ordered by recency from `new Date()`, so the request (and its hash) changed every day. |
| 9 | Submitted-document coverage | `contextualAtsV2` | **Defect D2:** contextual matches for non-compound requirements with several units were dropped, because routing required the literal posting term. **Defect D3:** experience references excluded dates and location, so enrolment evidence ("Expected Jan. 2028") was lost. |
| 10 | Direct / contextual / transferable | `validateContextV2` (line ~219) | **Defect D1 (main cause of the conservative scores):** the validator downgrades *direct* to *contextual* whenever the posting's exact wording is absent from the evidence. The 0.75 contextual credit was therefore a **terminology penalty**, not an evidence-quality judgement. |
| 11 | Contextual constraints | constraint units | **Defect D4:** a constraint ("at scale") could be satisfied by wording on the page that the record never states. |
| 12–13 | Deduplication and importance | `aggregateQualification` | Correct after v2.1: no singleton distortion, decomposition shares the requirement weight, and distinct activities never merge. |
| 14 | Aggregation | same | `score = 100 × Σ wᵢ·cᵢ / Σ wᵢ` over distinct units. |
| 15 | Unknown evidence | same | Unknown units are counted as 0 and reported, never dropped. **Gap G1:** there was no record-side measurement, so "unknown" could not be told apart from "omitted from the page". |
| 16 | Keyword discoverability | `discoverability` | Diagnostic only, never in the score. **Defect D6:** an unsupported keyword on the page earned 0.35 through the named-term level (degradation #14 failed on all six documents under v2.1). |
| 17 | File compatibility | `fileCompatibilityOf` | Independent; unchanged. |
| 18 | Risk messages | `qualificationRisks` | Agree with unit status (v2.1 C3 fix, still tested). |
| 19 | Readiness | `submissionState` | Independent of scores. Approval and export never change it (closure fix). |
| 20 | Overall score | `overallScoreV2` | 0.4 / 0.6, withheld when qualification is unavailable. |
| 21 | Cache and versions | `cache.ts` | **Defect D7:** the hiring-manager review key bound the deterministic qualification rubric, so any rubric change would stale every review and force a provider call. |

There was also a record-document defect, found by the benchmark's own consistency check. The virtual record omitted experience descriptions (for example "Course project"), so record credit could fall below page credit. Fixed: the check now reports 0 violations.

**Why the starting scores were conservative** (Affirm 32, GDMSI live 49, Rivian Lean 20):
- **D1, the 0.75 terminology penalty**, was the main cause, up to 11 points.
- **D2 and D3, lost routes**, dropped valid matches.
- **Unknown units:** 34–45% of the weight sits on units with no evidence anywhere in the record.
  - Mostly professional behaviours and process duties: on-call, code reviews, Scrum ceremonies, escalation.
  - Also interpretation parts with no record support.
  - These are knowledge gaps, not deficiencies. They stay in the denominator, as required.

## B. External research

| Source (inspected) | Method | Kept | Rejected |
|---|---|---|---|
| Resume-Matcher (srbhr, open source; `ats.py` read) | Deterministic composite: keyword match 0.40, skills coverage 0.20, title 0.15, sections 0.15, date consistency 0.10. Exact whole-term matching. | Transparent, deterministic composite. Separates file and structure checks from matching. | No synonyms, no required-vs-preferred weights, no evidence-vs-mention distinction, unknown = missing. Keyword frequency would reward stuffing. |
| O\*NET content model (Importance 1–5 and Level 0–7 scales) | Importance and level are separate scales, each standardised to 0–100. No published formula combines them. | Keep importance (weights) separate from satisfaction (credit). | A single blended "fit" number. |
| TalentCLEF 2025 (job–skill matching task) | Ranked retrieval scored by MAP and nDCG with graded relevance (core skills weighted 2, contextual 1). | Graded relevance supports weighting core over peripheral. Rank metrics are the right lens for future job recommendations. | Treating a retrieval rank as a qualification percentage. |
| BM25 and dense-retrieval literature (e.g. ConFit v2; hybrid résumé–job matching) | Lexical BM25 vs embedding similarity; hybrids common; dense beats BM25 on résumé–job ranking benchmarks. | Already effectively used: the model interprets semantically, code validates lexically (hybrid). | Embedding similarity as the score: opaque, rewards topical text over demonstrated work, and gives no unknown-vs-missing distinction. |
| ESCO essential vs optional skills | — | — | The page returned 404, so it was not read and nothing is claimed from it. |
| Workday, Greenhouse, Lever | Only secondary sources, which contradict each other; no official ranking documentation. | — | Any claim to reproduce a proprietary ATS. ProRez does not claim it. |

**Why the approach is defensible.** The score is a weighted coverage of the posting's own requirements. Importance and satisfaction are kept apart (O\*NET). Interpretation is semantic and verification is lexical (the hybrid pattern). Every number traces to a quoted piece of evidence. Nothing proprietary is claimed, and nothing private was uploaded anywhere.

## C. Numerical architecture (qualification-v3)

```
score = 100 × Σ wᵢ · cᵢ / Σ wᵢ          (distinct units i; duplicates count once at their best credit)
```

**Weights wᵢ** (unchanged from v2.1):

| Group | Weight | How it is shared |
|---|---|---|
| Mandatory and core | 3 | Shared among a requirement's parts |
| Preferred technology | 2 | |
| Other preferred, and behaviours | 1 | |

Background and eligibility items carry no weight; eligibility is checked separately as a blocker.

**Credit cᵢ** is the best evidence on the page:

| Evidence | Credit | Why |
|---|---|---|
| Demonstrated (direct or contextual) | **1.0** | D1: exact wording is not evidence quality |
| Transferable | **0.5** | Bounded: never equivalent to demonstrated |
| Named only (e.g. skills list) | **0.25** | Only if the record also names it; otherwise 0 (D6) |
| Context unit ("at scale") | **1.0** | Only if the cited record unit states it (D4) |
| Degree completed | 1.0 | |
| Degree in progress or undated | 0.75 | |
| No evidence | 0 | Reported as unknown |

**Five things kept distinct:**
- **How a capability is expressed:** wording no longer changes credit.
- **Evidence quality:** the direct, transferable and named levels.
- **Context:** separate constraint units, which need linked record evidence.
- **Satisfaction:** the share of a requirement's units met, shown per part in the risk text.
- **Uncertainty:** the unknown share and the theoretical range.

**Coverage report** (`coverage.ts`). The same `contextualAtsV2` scores two documents with the same interpretation and rubric:
- **Document coverage:** the headline score.
- **Record coverage:** a virtual document holding every eligible record unit (verified and needs-verification accomplishments, experience descriptions, claimed skills; unverified items excluded). It is memoized per interpretation, evidence, rubric and header.
- **Unknown share:** the weight with no evidence anywhere.
- **Coverage among assessed units:** the denominator excludes unknown units, and the label says so.
- **Recoverable:** record minus document.
- **Theoretical range:** from document to document + 100 × unknown share. It is not a confidence interval.

Each unit gets a class and a next action:

| Class | Meaning | Next action |
|---|---|---|
| `demonstrated` | Shown on the page | None |
| `document_gap` | The record shows it, the page doesn't | Improve the résumé |
| `unknown` | No evidence anywhere | Document the record if true (knowledge deficiency) |
| `claimed_only` | Named, no described work | Document the record |
| `transferable` | Related work only | Develop or document |
| `partial` | Partly shown | Document the record |

A candidate deficiency exists only when the record contradicts an eligibility requirement (`confirmedUnmet`). It is never inferred from missing evidence. These classes are the reusable contract for later features (job recommendations, Quick Apply, Master Skills, Project Builder). The provisional 85% project threshold is **not** validated and must not drive project suggestions. Only `unknown` or `transferable` units of high weight, which the owner confirms, should do that.

**Worked example: Affirm, Direct V2.1, s1b interpretation.** Σw = 60.

| Unit | Weight | Credit | Points |
|---|---|---|---|
| R6 Python or Kotlin | 3 | 1 | 5.0 |
| R6 designing and developing backend systems | 3 | 1 (contextual) | 5.0 |
| R6 previous work or internship | 3 | 1 | 5.0 |
| R6 launching backend at scale | 3 | 0.25 (named only) | 1.3 |
| R7 example technology (MySQL) | 3 | 1 | 5.0 |
| R7 distributed-systems building blocks | 3 | 0 on page, 1 in record (`document_gap`) | 0 |
| R5 supporting operations and availability | 3 | 1 | 5.0 |
| R8 translate problem into solution | 3 | 1 | 5.0 |
| R8 well-tested code | 1.5 | 1 | 2.5 |
| R3 delivery speed, quality, business goals | 0.33 / 0.33 / 1 | 1 each | 2.9 |
| R11 written communication | 1 | 1 | 1.7 |
| 14 units with no evidence in the record (R2, R3, R4, R5, R8–R11) | 25.0 total | 0 (`unknown`) | 0 |

Total: 38.4, shown as **38**. Record coverage is 49, unknown share 0.45, and coverage among assessed units 69. Overall = 0.4 × 38 + 0.6 × 72 = **58**, provisional.

**Limitations:**
- Interpretation variance outweighs any rubric choice: the same page differs by 0–7 points across saved interpretations.
- Coverage counts capabilities, not depth: a redundant strong accomplishment adds nothing.
- Behaviours and process duties mostly land as unknown, because records rarely describe them.
- No run-to-run variance has been measured.
- No hiring-outcome calibration.

## D. Benchmark results

All documents for a posting use the same saved interpretation and the same `prorez_affirm` evidence snapshot.
- HM is the saved hiring-review-v3.1 score where one exists.
- Overall is 0.4 × qualification + 0.6 × HM.
- "Of assessed" excludes unknown units from the denominator (labelled).

| Document | HM | Saved q | v2.1 | **v3 document** | v3 record | Unknown | Of assessed | Overall v2.1 → v3 |
|---|---|---|---|---|---|---|---|---|
| Affirm Direct V1 | – | – | 33 | **38** | 49 | 0.45 | 69 | – |
| Affirm Direct V2.1 | 72 | 32 | 32 | **38** | 49 | 0.45 | 69 | 56 → 58 |
| Affirm M15 Lean | – | – | 37 | **43** | 49 | 0.45 | 77 | – |
| GDMSI Direct V1 | – | – | 44 | **55** | 62 | 0.36 | 85 | – |
| GDMSI Direct V2.1 | – | – | 38 | **46** | 62 | 0.36 | 72 | – |
| GDMSI M15 Lean | 67 | 39 | 39 | **49** | 62 | 0.36 | 76 | 56 → 60 |
| Rivian–VW Direct V1 | – | – | 21 | **38** | 55 | 0.41 | 64 | – |
| Rivian–VW Direct V2.1 | – | – | 23 | **40** | 55 | 0.41 | 68 | – |
| Rivian–VW M15 Lean | 68 | 20 | 20 | **30** | 55 | 0.41 | 51 | 49 → 53 |
| GDMSI live v1 | 71 | 48 | 48 | **60** | 63 | 0.34 | 91 | 62 → 67 |
| GDMSI live v2 | 73 | 49 | 49 | **62** | 63 | 0.34 | 94 | 63 → 69 |

Unassessed: there are no saved HM reviews for the Direct V1/V2.1 cross-role documents, so their overall score is not computed.

Rivian–VW, GDMSI and the live documents rank as the human references suggest:
- Rivian: Lean 30 against Direct 38 and 40. The gap comes from SQL proficiency, analytics workflows, ML evaluation and coursework, all omitted from Lean.
- GDMSI: V1 55 against Lean 49 against V2.1 46. V2.1 drops test, verification and AI/ML units.
- Removing ATCO costs Affirm V2.1 13 points and Rivian V2.1 4. The scorer does see ATCO as unique evidence.

Affirm Lean (43) scores above Direct (38) for one reason. Lean keeps the Fridge-app integration bullet, which the interpretation cites as evidence for "building blocks of distributed systems" (weight 3). Neither Direct page carries that bullet or the ParaGuardian publish-subscribe bullet. That is a genuine document-coverage difference. The human preference for Direct rests on depth (the ATCO result, the static-fire pipeline, the Flask backend), and that is the hiring-manager review's job. The formula was **not** changed to reverse this result.

Interpretation sensitivity (same page, another saved interpretation):

| Page | Alternative interpretation | Result |
|---|---|---|
| Affirm V2.1 | s1 | 38 (record 38, unknown 0.62) |
| GDMSI live v1 / v2 | Cross-role | 53 / 55 (was 60 / 62) |
| GDMSI V1 / V2.1 / Lean | Live | 62 / 50 / 52 (was 55 / 46 / 49) |

The rankings within a posting hold. Absolute levels vary by up to 7 points, which is why the percentage stays provisional.

## E. Controlled degradation (26 transforms, expectations fixed before scoring)

There are 141 applicable document checks across Affirm V2.1 and Lean, GDMSI V2.1, Rivian V2.1 and Lean, and the live v2. Each transform also checks that record coverage is unchanged. **v3: 141 / 141 pass. v2.1: 135 / 141**; all six failures are #14.

| # | Transform | Expected | Observed v3 (per doc) | Result |
|---|---|---|---|---|
| 1 | Remove Python | lower | 38→31, 46→43, 40→26, 62→57, 30→23, 43→30 | pass |
| 2 | Remove SQL | lower | 38→34, 46→38, 40→36, 62→54, 30→29, 43→39 | pass |
| 3 | Remove embedded work (embedded postings) | lower | 46→32, 62→45 | pass |
| 4 | Remove ParaGuardian | not higher | 46→41, 62→59 | pass |
| 5 | Remove ATCO | not higher | 38→25, 46→44, 40→36, 62→54, 43→30 | pass |
| 6 | Remove UKF | not higher | 46→46, 62→62 (redundant for coverage) | pass |
| 7 | Remove performance numbers | not higher | 0 to −5 | pass |
| 8 | Remove production or scale context | not higher | unchanged (no constraint units in these interpretations) | pass |
| 9 | Vague bullets | lower | 38→10, 46→13, 40→15, 62→12, 30→13, 43→10 | pass |
| 10 | No experience bullets | lower | −10 to −16 | pass |
| 11 | No project bullets | lower | −7 to −22 | pass |
| 12 | Education and skills only | ≤ 50% | 5–13 | pass |
| 13 | Empty résumé | ≤ 5 | 0 everywhere | pass |
| 14 | Unsupported relevant keywords | unchanged | unchanged (**v2.1 failed all 6**) | pass |
| 15 | Repeated keywords | unchanged | unchanged | pass |
| 16 | Irrelevant skills | unchanged | unchanged | pass |
| 17 | Meaning-preserving rephrase | ±3 | unchanged | pass |
| 18 | Legitimate synonyms | ±3 | 0 / −1 | pass |
| 19 | Section reorder | unchanged | unchanged | pass |
| 20 | Split bullets | ±2 | unchanged | pass |
| 21 | Merge complementary bullets | ±3 | unchanged | pass |
| 22 | Redundant evidence | unchanged | unchanged | pass |
| 23 | Restore an omitted capability | not lower | +0 to +7 | pass |
| 24 | Restore a whole experience | not lower | +0 to +6 | pass |
| 25 | Unsupported context claims | not higher | unchanged | pass |
| 26 | Team work rewritten as individual | unchanged (fact guard's job) | unchanged | pass |

**Invariants** (`qualification.test.ts`, 29 tests; `qualification-v3.test.ts`, 17 tests; synthetic and held out from the benchmark documents):
- groupings;
- alternatives;
- duplicates;
- distinct activities;
- decomposition;
- singleton preferred items;
- background and generic phrasing;
- synonyms;
- irrelevant and repeated keywords;
- unknown vs deficiency;
- behaviours never blocking;
- linked constraints, including page-only context = 0;
- multi-unit linked evidence;
- record ≥ document;
- omitted = `document_gap`, not a gap in the candidate;
- one demonstrated plus nine unknown < 20 while ten demonstrated = 100;
- an empty résumé gets 0 while the record is unchanged;
- unverified items excluded from the record;
- risk-text agreement;
- determinism;
- rescoring never mutates stored reviews.

## F. Sensitivity (Affirm, GDMSI and Rivian cross-role documents; one parameter varied at a time)

| Variant | Mean shift | Max shift | Rank order (Kendall τ per posting) |
|---|---|---|---|
| Transferable 0.3 / 0.4 / 0.6 | 0 | 0 | 1 / 1 / 1 |
| Named-only 0 / 0.15 / 0.35 | −1.6 / −0.6 / +0.4 | 3 / 1 / 1 | 1 / 1 / 1 |
| **Contextual 0.75 (v2.1 value)** | **−7.7** | **11** | Affirm 0.82, others 1 |
| Constraint 0.75 | 0 | 0 | 1 |
| Mandatory weight 2 / 4 | −1.4 / +0.6 | 2 / 1 | 1 |
| Skills weight 1 / 1.5 / 3 | +0.7 / +0.2 / −0.9 | 1 / 1 / 2 | 1 |
| Preferred weight 0.5 | +0.8 | 2 | 1 |
| Behaviour weight 0 / 0.5 | +2.2 / +0.9 | 5 / 2 | 1 |
| Flat weights (all 1) | −3.0 | 7 | 1 |

The ordering is robust to every weight and credit except the contextual credit, and that one was a terminology penalty (D1), not an evidence-quality parameter. With these documents the transferable and constraint credits have no effect, because few units sit at those levels. Their values rest on the reasoning in §C, not on fit.

Behaviours stay at weight 1 rather than 0, so that unknown behaviours remain visible in the denominator instead of being silently excluded.

The remaining heuristics are:
- the 3 / 2 / 1 weights;
- the 0.5 and 0.25 credits;
- 0.75 for a degree in progress.

## G. Implementation

| File | Change |
|---|---|
| `lib/intelligence/config.ts` | `QualRubric`, `QUALIFICATION_RUBRIC_V2_1`, `QUALIFICATION_RUBRIC_V3` (current), `QUALIFICATION_RUBRICS`, `QUALIFICATION_CALIBRATION` |
| `lib/intelligence/ats-context.ts` | Rubric-parameterised scoring. Record-backed named terms and constraints. Routing 3. Completed degrees. `atsNoteV2(rubric)`. `atsReportV3` attaches coverage. `atsEvaluationTime` (month-stable) used by `atsEvidencePack`. |
| `lib/intelligence/qualification.ts` | Rubric parameter; behaviour weight |
| `lib/intelligence/coverage.ts` (new) | Record document, unit classes, next actions, memoized record side, coverage report |
| `lib/intelligence/cache.ts` | Qualification rubric removed from the review key (D7) |
| `lib/intelligence/service.ts` | `rescoredUnderCurrentRubric`: a current review stored under an older rubric is rescored by code from the same interpretation and labelled with `rescoredFrom`; the stored row is unchanged |
| `components/studio/intelligence-v3.tsx` | Coverage lines: record coverage, unknown share, class counts, rubric, provisional status, rescore note |
| `lib/benchmark/qualification-bench.ts`, `scripts/qualification-bench.ts` (new) | Benchmark, 26 transforms, sensitivity analysis, timing |
| Tests | `qualification-v3.test.ts` (new), `qualification.test.ts` (legacy tests pinned to v2.1), `e2e/m17-studio-critique.spec.ts` (coverage line) |

- **Schema:** none. No migration.
- **Historical data:**
  - Stored reviews keep their rubric id and score.
  - Comparisons across rubrics already show "the qualification rubric changed … scores are not compared".
  - Approved artifacts are immutable.
- **Performance:**
  - Document scoring takes a median of 82–200 ms per document.
  - The record side costs one extra scoring pass per (interpretation, evidence, rubric, header). It is memoized, so reassessment pays only the document side.
  - No new provider requirement.

## H. Studio acceptance (offline)

- **Readiness and presentation fixes** (earlier in this milestone):
  - Separate submission states.
  - Approval and export never override the verdict.
  - No "genuine gap" wording for unknown evidence.
  - "Qualification match (provisional)" in comparisons.
  - Single not-assessed text.
  - Measured layout kept while reassessing.
- **Unit:** 1,245 of 1,248 pass.
  - The 3 failures are the frozen M15 tests `m16i` (×2) and `composition.test.ts` hitting 5-second timeouts under full-suite load.
  - Both files pass on their own (66 of 66). Neither is changed code.
- **Type-check:** clean.
- **Lint:** only the 6 known errors in `scripts/affirm-*.cjs`.
- **DB:** 287 passed, 5 skipped.
- **Browser:** DB suite (default flags) 156 passed; fixture suite 124 passed. The M17 Studio scripted end-to-end run with the v3 flags passes:
  - generation → failed critique → review-only retry → v3 panel with coverage → apply → HM-only reassessment → comparison → approve → export.
- **Known intermittent issues, not seen this run:** board concurrency and the `persistence.spec` focus check.
- **Live acceptance:** not rerun (deterministic change only). Replaying the live v1 and v2 documents gives 60 → 62 under v3 (48 → 49 under v2.1).
- **Benchmark limitation:** the benchmark loads the live run's evidence in a different form from the worker, so the live context key does not match it. References carry ids, so scoring is unaffected.

## I. Production rollout

See `RESUME_STUDIO_ROLLOUT.md` (updated for qualification-v3). The configuration and steps are unchanged; qualification-v3 needs no flag.

**Owner blockers:**
1. Production evidence backfill and enrichment, including the static-fire reconciliation (production writes).
2. Merge.

Backup, rollback, single-worker check, smoke test and record checks are as listed there.

**Remaining risks:**
- Interpretation variance (±7).
- No outcome calibration.
- No single-worker enforcement in the production worker.
