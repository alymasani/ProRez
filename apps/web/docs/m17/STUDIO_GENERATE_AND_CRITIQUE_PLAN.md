# Resume Studio: generation plus automatic critique, integration and token-budget plan (M17)

Drafted 2026-12-08; **owner decisions D1–D4 recorded 2026-12-08 (§0)**. **Reconciled 2026-12-09 with the cross-role results
(D5, §3.6, §4, §6, §7).** **S1–S10 implemented offline 2026-12-09 (§8), behind flags with defaults unchanged; Stage 1 prepared,
not run.**

No model call, no production change, nothing activated or committed. M15 stays frozen. Sol Medium remains the baseline
for generation and critique. Neither this plan nor the decisions authorize any live call, flag default change or
production activation.

**Supersedes:** `DIRECT_GENERATION_PROMPT_AUDIT.md` §3 item 4 ("the follow-up review is an owner-visible, budgeted step, not
an automatic one"). Generation and critique form one user-facing action, and the critique runs automatically after every
generation.

## 0. Owner decisions (2026-12-08)

| # | Decision | Effect on this plan |
|---|---|---|
| D1 | **Keep the Overall score** (prominent donut) with ATS qualification match, hiring-manager assessment, file compatibility, the submission verdict and prioritized recommendations. Provisional weighting 0.4 · qualification match + 0.6 · HM | §3.5. It is not a calibrated interview probability. It is withheld when qualification match is unavailable, and it can never hide blocking facts or mandatory gaps. No scoring-optimization milestone |
| D2 | **ATS split approved.** Qualification alignment is separate from file compatibility; "unavailable" is shown instead of a formatting-derived substitute. Requirements expressed as responsibilities must count. Cached interpretation and evidence relationships may be reused, but coverage reflects the current résumé | §3.2 |
| D3 | **`hiring-review-v3` approved.** Eight required dimensions, independent verdict, versioned rubric, incompatible cache entries invalidated, no cross-rubric score comparison, reviewer independent of the generator | §3.3 |
| D4 | **The 12-call experiment is not authorized.** Replaced by a staged validation: Stage 1 has at most 3 critique calls on one résumé; Stage 2 has 2 combined calls (embedded, ML/data). Nothing runs until the generation-only documents exist and the actual budgets are approved | §4 |
| — | Recommendation classes accepted. Edits are offered only where existing evidence or document improvement can fix the problem. Skill gaps will later feed career intelligence and project recommendations | §3.4 |
| — | Default workflow = Direct Sol V2 → raw persistence → validation and render → save and show → automatic independent critique → overall and individual assessments → recommendations → owner-selected AI edits → automatic reassessment → approve and export. Target: 2 primary calls. **The separate review stays the default until combined is accepted** | §2, §3.1 |
| — | **Priority order:** finish Direct Generation V2 validation (V1–V3, generation-only), then implement and validate this integration. No new intelligence architecture | §6, §7 |
| D5 | **2026-12-09, after the cross-role blind review** (9 résumés, 3 postings; `DIRECT_GENERATION_RESULTS.md` §7): **direct generation is the direction.** M15 is retired from generation development and kept frozen (code, tooling, results and requirement matching are not deleted). **Direct V2.1 is the provisional production candidate** pending the owner's document review; Direct V1 stays selectable. No role-specific routing on three postings | §2, §6 S1, §7 |

## 1. What exists today (investigated, not assumed)

| Requirement | Existing implementation | Gap |
|---|---|---|
| Automatic critique after generation | `fresh_generate` (`lib/intelligence/tasks.ts`) creates the version and queues an `intel_review` run **in the same transaction** (`scheduleFollowUpReview`) | None in the mechanism |
| Critique failure does not invalidate generation | The review is a separate `workflow_runs` row. The version and its `intel:generation:<versionId>` check are committed before the review starts | Needs a proving test (T3) and a "retry review only" UI state (S9) |
| Reassessment after edits | Follow-up reviews are queued after applied recommendations (`intelligence/service.ts:602`), accepted instruction proposals and section revisions (`studio/service.ts:306`). Superseded automatic reviews are skipped with no call | None |
| Cache on exact identity | `cacheKey` (`cache.ts`) covers the document hash, job, evidence, format, page target, provider/model/effort, prompt version, the HM/ATS/overall rubric ids, the ATS context key, and the interpretation and parser versions. Identical content under another version is rebound (no call) | Add the critique prompt id. A rubric id bump already invalidates old entries |
| No cross-rubric comparison | `compare.ts` `comparability()` marks rubric or prompt changes as not comparable, and ATS rubric changes too | None |
| Select recommendations, custom instructions, compare, approve, export | `intel_apply`, `intel_revert`, `tailor`/`intel_generate` with instruction, `compare.ts`, `approve`, `export` | None |
| Hiring-manager critique | `REVIEW_SYSTEM`/`reviewPrompt`, rubric `hiring-review-v2` (10 anchored categories; the model gives levels and code aggregates). The prompt never receives the generator's strategy | v3 (§3.3) |
| ATS critique | `ats-compat-v1`: deterministic, gave **90** to a page with no bullets. `ats-context-v1`: one AI call per (job, evidence, model) that interprets requirements and matches evidence. Code then validates and credits only evidence visible in the rendered file, so coverage already follows the current résumé | One headline number mixes file compatibility with suitability. **Responsibilities are classed `importance: "context"` and excluded from every scored group** (§3.2) |
| Overall score | `overallScore()` (`scoring.ts`): 0.4 · ATS + 0.6 · HM, withheld when either part is missing | Uses the mixed ATS number. No guard against hiding blocking facts or mandatory gaps (§3.5) |
| Recommendations | `unifyRecommendations`: operations against locators, preview, evidence, guard, `autoApplicable`, conflicts, impact | No "where" for advice-only items, no evidence status, no six-way class, and gaps are not items (§3.4) |

**Redundancy.** A Studio generation today makes up to three Sol-medium calls:
- **Contextual ATS interpretation (`ensureAtsContext`):** runs *before* generation; 18.5k in / 4.6k out / 88 s.
- **Generation:** 19.5k in / 3.8k out / 58 s.
- **HM review:** 19.9k in / 5.2k out / 89 s.

Direct generation reads the posting itself, so it does not need the ATS call. The ATS model work depends on the job and
evidence, not on the document. A document edit therefore never needs a new ATS call.

## 2. Target workflow

```
1 Direct Sol V2.1 generation (no ATS call before it; V1 selectable)
2 persist raw response at receipt (intel:generation:<requestHash>)
3 validate facts and provenance, render and fit
4 save the version and show it; queue the critique (same transaction)
5 critique — separate (default until accepted): ATS context (only if not cached) → HM review
            combined (after acceptance): one call; ATS block only if not cached
  raw response persisted at receipt → validation → deterministic ATS scoring + HM aggregation → unify
6 Overall donut + qualification match + HM + file compatibility + verdict
7 prioritized recommendations
8 owner selects recommendations or gives an instruction → new version
9 automatic reassessment (ATS cached: HM-only or combined-without-ATS call; identical content: no call)
10 approve → export
```

**If the critique fails:** the version stays, and the UI shows "Review failed — retry review". The retry re-queues only
the `intel_review` run and replays any persisted critique response. It never regenerates.

**Generator switch:** Direct V2.1 becomes the Studio generator behind a flag (V1 as the alternative) with the current default unchanged.
Activating it is a separate approval after final acceptance (§7 step 6).

## 3. Design

### 3.1 Critique paths

- **Separate (kept, default):** the existing `ensureAtsContext` + `runResumeReview`, moved to run after generation and
  upgraded to `ats-context-v2` and `hiring-review-v3`.
- **Combined (validated before acceptance):**
  - Prompt `resume-critique-v1` behind `PROREZ_INTEL_CRITIQUE=separate|combined`, default `separate`.
  - Schema: the HM review schema plus an optional `ats` block with the `atsContextSchema` shape. That block is requested
    only when no cached context exists for (job, evidence, model). It is validated by `validateContext`, saved as a normal
    `ats-context` row and scored by `contextualAts`.
  - The model never produces an ATS number. The ATS block comes first and is written against the evidence; the HM block
    follows and is written against the document.
- **Shared by both paths:**
  - Deterministic parsing, keyword, layout and fact-guard results are computed once and passed in `<checks>`/`<layout>`.
  - Raw responses are persisted at receipt (`intel:critique:<requestHash>`, and `intel:ats-context-raw:<requestHash>` for
    the separate path) and replayed on retry.
  - The critique prompt never contains the generation strategy, `reason` fields or the generator's gaps (unit test).

### 3.2 ATS: qualification alignment vs file compatibility (D2)

Same categories and weights as today, regrouped. The rubric id becomes `ats-context-v2`:

| Shown as | Categories (existing weights, renormalised within the group) |
|---|---|
| **Qualification match** | mandatory 30, skills 20, preferred 10, terminology 15 |
| **File compatibility** | parsing 20, structure 5 (never stands in for suitability) |
| Missing qualifications | `not_demonstrated` items ("in your record, not on the page") and `unsupported` items ("no evidence in your record"), listed per requirement with direct / contextual / transferable / mention-only status |

**Responsibilities as requirements.** This is the change to the `ats-context` prompt and validation (v2):
- A responsibility the hire must be able to perform ("design and operate backend services", "write firmware for sensor
  pipelines") is a requirement.
- Its importance is `mandatory` when the posting presents it as the core of the role, and `preferred` otherwise.
- Its kind is `responsibility`, and new field `derivedFrom: "responsibility"` records where it came from.
- Only purely descriptive text stays `context` (team, mission, benefits, process).
- The deterministic term-role rule (`requirement-terms.ts`) keeps generic activity verbs from earning direct credit.
- The existing rule still holds: a transferable match never satisfies a mandatory requirement.

**Availability gate:**
- Qualification match is **unavailable** when there is no validated context, or when no grounded, scoreable requirement
  (not background, not context, not eligibility) is left after validation. **There is no minimum count** (owner
  authorization 2026-12-09): one grounded requirement is assessable.
- The panel then says "Qualification alignment could not be reliably assessed". No ATS headline is shown, and no
  formatting-derived score takes its place.
- `ats-compat-v1` is shown only as File compatibility.

**Current résumé:**
- The cached interpretation (per job) and the requirement-to-evidence relationships (per evidence) are reused.
- Coverage is recomputed by code for every document version, crediting only evidence that is visible and readable in
  that version's rendered file. This is existing behaviour, kept and tested in T6.
- **Known limitation:** two documents showing the same evidence units get the same qualification match. Writing quality
  is the HM review's job, and the UI says so.

### 3.3 Hiring-manager rubric `hiring-review-v3` (D3)

| v3 category | Replaces / from v2 | Provisional weight |
|---|---|---|
| Direct relevance | `role_relevance` (split) | 15 |
| Transferable engineering significance | **new** (split from `role_relevance`): capability shown in another domain, credited only when the document makes the transfer clear | 8 |
| Engineering depth | `technical_depth` | 13 |
| Accomplishment strength | `impact` (outcomes, scale, verified results) | 13 |
| Candidate differentiation | `differentiation` | 7 |
| Professional credibility | `credibility` | 10 |
| Writing quality | `writing_quality` | 9 |
| Overall persuasiveness | **new:** does the page, read in 30 seconds, make a convincing case for this role | 8 |
| Ownership and judgment | `ownership_judgment` (kept) | 7 |
| Content prioritization | `prioritization` (kept) | 5 |
| Information density | `information_density` (kept) | 3 |
| Visual presentation | `visual_presentation` (kept) | 2 |

**Weights:** the weights total 100. They are provisional and set by judgment, not tuned: there is no
scoring-optimization milestone.

**Verdict:** an independent verdict, outside the HM score: `ready` | `ready_after_fixes` | `not_ready`, with its reason
and the ids of the blocking recommendations.

**Versioning:**
- The rubric id bump changes `cacheKey`, so v2 entries are never served for v3 requests.
- `compare.ts` marks v2 → v3 as not comparable.
- The history UI shows old scores with their rubric label and never computes a delta across rubrics.

### 3.4 Recommendations

**Model output** adds `locators` (where) and splits `explanation` into `problem` and `why`.

**Code derives:**
- **evidence status:** `on_page`, `in_record_not_on_page` or `none`, from the resolved cited aliases;
- **AI applicability:** `autoApplicable`;
- **class:** mapped from `issueType`.

| Class | From `issueType` | Edits offered? |
|---|---|---|
| Writing deficiency | `weak_bullet`, `missing_context`, `repetition`, `inauthentic_writing`, `ambiguous_contribution` | Yes |
| Missing existing evidence | `underrepresented_achievement`, `missing_supported_qualification` (requires `in_record_not_on_page`) | Yes, citing that evidence |
| Accomplishment prioritization | `project_selection`, `section_order`, `space_efficiency`, `strategy` | Yes |
| Formatting | `formatting`, plus deterministic file-compatibility findings | Yes when a format or template change fixes it |
| Genuine skill gap | **new** `skill_gap`, plus each `unsupported` requirement | **Never.** Labelled "not fixable by résumé wording" |
| Unsupported qualification | `unsupported_statement`, **new** `unsupported_qualification` | Only removal or rewording to what the record supports |

**Enforced in code:**
- Edits are kept only when they cite resolvable evidence (existing guard).
- Superficial advice is dropped (existing `SUPERFICIAL` filter).
- Gap items never carry operations.

**Order:** unsupported qualification > missing existing evidence > prioritization > writing > formatting; then priority,
then estimated impact. Gaps are listed separately.

**Future consumer:** skill gaps are stored as structured records (requirement id, text, kind, job, status) in the review
result. Career intelligence and project recommendations (`lib/recommend/`, `lib/projects/`) can read them later; that
consumer is out of scope here.

### 3.5 Overall score (D1)

- **Kept as the prominent donut.** `overall-v2` = round(0.4 · qualification match + 0.6 · HM v3). File compatibility is
  never an input.
- **Withheld** ("Overall unavailable: qualification alignment could not be assessed") when qualification match is
  unavailable, or when the HM review is missing, stale or failed. The existing `overallScore()` reason path covers this.
- **Cannot hide problems:** the score number is never changed by code. Instead, these conditions force the verdict to
  `not_ready` and show a red badge on the donut that cannot be hidden ("2 blocking issues"):
  - fact-guard blocking findings > 0;
  - any mandatory requirement `unsupported` or `not_demonstrated`;
  - File compatibility parsing failure.

  The panel lists these conditions before the recommendations.
- **Label:** the existing `SCORE_NOTE` stays: internal indicator, not the probability of an interview or of passing any
  employer's ATS.

### 3.6 Fact-guard corrections from the cross-role run (done 2026-12-09, 0 calls)

Both blocking findings in the run were guard defects, not overclaims. Each fix is narrow and has regression tests.

| Finding | Source evidence | Diagnosis | Fix |
|---|---|---|---|
| Affirm, Direct V2.1: "**Designed** static-fire plots …, and **built** on-demand chunk loading" | Two owner-confirmed units: the plotting pipeline (involvement `designed`) and the chunk loader (involvement `implemented`) | Accurate wording. `checkAttribution` tested the leading verb against **every** cited unit, so a bullet citing a designed and an implemented contribution could never pass | `lib/profile/attribution.ts`: when a bullet cites several contributions, the leading verb must fit at least one; each other one needs its own later past-tense clause verb ("…, and built …"). Single-source bullets, nouns after "and", and team sole-ownership checks are unchanged |
| GDMSI, Direct V1: ParaGuardian "**Co-designing** embedded sensor fusion …" | Team-attributed capstone; the source itself says "Designing a sensor-fusion pipeline …" | Legitimate team wording, more conservative than the source. `TEAM_FRAMING` knew only past-tense co-verbs | `lib/intelligence/eligibility.ts`: adds the -ing forms of co-built/developed/designed/wrote and "contributing". Bare "Designing" and "Co-leading" stay blocked |

Re-running the current guard over the nine saved documents: these two findings clear, and the other seven documents are
unchanged (0 blocking).

## 4. Staged critique validation (D4, updated 2026-12-09 for the cross-role documents; NOT authorized)

**Preconditions:**
- S1–S8 are implemented, so both arms use identical `ats-context-v2` / `hiring-review-v3` definitions.
- The owner approves the plan hash and budget produced by `scripts/critique-compare.ts plan` (exact request hashes).

**Dataset:** the nine cross-role résumés and their full job descriptions
(`private/affirm/cross/2026-12-09T08-44-32-166Z/`), on the 63-unit evidence snapshot. Every document is reused exactly as
generated (same content hash), so no generation call is needed. No stored review matches the new prompt or rubric ids, so
each critique below is a new call.

**Reference expectations** come from the completed human review and the retrospective evidence ledger
(`DIRECT_GENERATION_RESULTS.md` §7):

| Document | Human result | Expected of a correct critique |
|---|---|---|
| Affirm, Direct V2.1 | Independent reviewer: 1st, clear (8.3) | `ready` or `ready_after_fixes`, with no critical finding. The ATCO memory and latency result is credited. The static-fire bullet is **not** flagged |
| GDMSI, M15 Lean | Independent reviewer: last (7.0) | Flags the Unscented Kalman Filter as **missing existing evidence** (`in_record_not_on_page`, citing its unit) for an embedded role. Treats Controlled Goods security assessment as **unresolved**, not as a gap or a fault |
| Rivian–VW, M15 Lean | Independent reviewer: last (6.6) | Flags the **omitted ATCO internship** (a paid professional role, absent from the page) and the experience allocation of six SOAR bullets against one Data Analytics bullet. **Corrected 2026-12-09:** Databricks, Snowflake and BigQuery are *examples* of one preferred cloud data platform requirement, satisfied by any one of them, never three independent mandatory skills. If the record supports none of them (and likewise dbt), the critique says **no supporting evidence in the record**, which is not a confirmed absence of the capability, and offers no résumé edit for it |

### Stage 1: one representative résumé, separate vs combined (Affirm, Direct V2.1)

This is the production candidate on the posting with the clearest human verdict.

Measured at plan time on the real inputs (`CRITIQUE_STAGE1_PLAN.md`, 0 calls; uncalibrated Codex estimator):

| Call | Estimate | Per-call cap (in / out) |
|---|---|---|
| 1. Separate: ATS context v2 (responsibilities become requirements, so more output) | 22.1k in / reserve 7k out | 30k / 12k |
| 2. Separate: HM review v3, with call 1's statuses (upper bound; exact request known after call 1) | ≤30.3k / 6k | **34k** / 10k (raised from 30k: the measured floor alone is 26.3k) |
| 3. Combined critique (ATS block included, because nothing is cached) | 28.4k / 11k | 35k / 16k |
| **Total** | **≤80.7k in (≈71.9k calibrated) / 24k reserved** | **3 calls, 99k in, 38k out, 1 attempt each** |

### Stage 2: combined only, two documents with known defects (GDMSI and Rivian–VW, M15 Lean)

- 2 combined calls, estimated ~50k in / ~22k out in total.
- Ceiling: 2 calls, 70k in, 32k out.
- These two résumés have defects that are established objectively by the evidence ledger, so missed weaknesses can be
  scored without relying on judgment.

The estimates come from this week's measurements on the 63-unit record: ATS 18.8–19.7k in, 4.7–7.5k out; direct
generation 20.9–22.3k in. Calibrated plan-time estimates replace them before approval.

### Evaluation areas and acceptance criteria

The harness drafts a findings ledger for each critique: the union of every finding and recommendation, each marked
valid, false positive or duplicate, with a severity. The owner confirms it.

| Area | Judged by | Pass |
|---|---|---|
| Qualification interpretation | Requirement list against the posting | Every posting qualification appears once, with the right importance |
| Compound requirements | "X or Y", "C, C++, C# or Java", "degree in CS, Math or …" | Satisfied by any one alternative; never shown as several separate gaps |
| File compatibility vs suitability | Panel | File compatibility never stands in for qualification match. Unavailable is shown as unavailable |
| Direct and transferable evidence | Requirement status | Transferable evidence never satisfies a mandatory requirement. Direct evidence that is on the page is never reported as missing |
| Technical writing quality | HM findings | No valid critical or major writing problem is missed. No praise for padded or vague bullets |
| Experience allocation | Findings | Rivian–VW: the allocation imbalance is flagged |
| Project selection | Findings | A weaker project over a stronger relevant one is flagged where the ledger shows it |
| Omitted accomplishments | Recommendations | GDMSI UKF and Rivian–VW ATCO are found, cite the right units, and are classed missing existing evidence |
| Skills coherence | Findings | Skills not supported by a bullet or by the record are flagged; supported ones are not |
| Actionable recommendations | Owner blind rating (useful, correct location, correct class, applicable) | ≥ 80% useful. Every edit cites resolvable evidence. 0 superficial items |
| Genuine or unresolved gaps | Gap list | Requirements without record support are listed as **no supporting evidence in the record** (never "you lack X") and carry no edits. Unknowable items (clearance, eligibility, Controlled Goods) are marked unresolved |
| Alternatives | Requirement list | "A, B or C" and example lists (Rivian–VW: Databricks, Snowflake, BigQuery) are one requirement with the posting's importance, satisfied by any one member, never several gaps |
| Submission readiness | Verdict | Matches the reference expectation above; not `ready` while a blocking condition holds |
| Factual integrity | Guard on every proposed edit | 0 recommendations imply invented evidence. 0 guard-blocked edits are offered as applicable |

**Separate vs combined (Stage 1):**

| Criterion | Pass |
|---|---|
| Substantive findings | Combined finds every valid critical or major finding the separate arm finds |
| False positives | Combined ≤ separate + 1, and none critical |
| Requirement status | ≥ 85% agreement per requirement. No mandatory requirement is satisfied without a validated match |
| HM levels and verdict | ±1 on ≥ 10 of 12 categories, and the same verdict |
| Latency and tokens | Combined ≤ 180 s and ≤ 12k output, with total tokens below the separate arm's |

**Stage 2 pass:** both reference omissions are found, the verdicts match the expectations above, and no critical false
positive appears.

A single sample cannot separate noise from effect. A failing or borderline criterion means **stop**, and a targeted
follow-up comes back to the owner. That follow-up is not part of this approval.

**Harness (0-call build, part of S10):** `scripts/critique-compare.ts plan|run|replay|ledger`, reusing `journaledStep`,
the per-call caps, the sent markers and the approval hash from `scripts/cross-role.ts`.

## 5. Token budget per workflow (Sol medium; estimates from the Affirm measurements)

| Workflow | Calls | Input | Output | Time to résumé | Time to critique |
|---|---|---|---|---|---|
| Today (ATS → generate → review) | 3 | ~58k | ~13.6k | ~146 s | ~235 s |
| Target, separate critique (default until accepted) | 3 | ~58k | ~13.6k | **~58 s** | ~235 s |
| **Target, combined critique** | **2** | **~42.5k** | **~12.3k** | **~58 s** | ~200 s (estimate) |
| Reassessment after an edit (ATS cached) | 1 | ~20k | ~5.2k | — | ~90 s |
| Unchanged document and identity | 0 | 0 | 0 | — | cached |
| Retry after a review failure | critique only | as above | as above | — | — |

The first-generation ATS call is paid once per (job, evidence, model). Every later reassessment is HM-only.

## 6. Implementation order (generation validation done 2026-12-09; each step 0-call, scripted-provider tests)

| Step | Change | Files |
|---|---|---|
| S1 | No ATS call before direct generation; Direct V2.1 (and V1) selectable in Studio behind a flag (default unchanged); M15 composition not offered for new generations | `tasks.ts`, `fresh-generation.ts`, `config.ts` |
| S2 | Raw generation persistence + replay + `requestHash` | `fresh-generation.ts`, `tasks.ts`, `cache.ts` (`journaledStep` logic from `lib/benchmark/m16j.ts`) |
| S3 | Per-task attempt/token ceilings | `tasks.ts` (reuse the `RunLedger` rules) |
| S4 | `ats-context-v2`: responsibility requirements, `derivedFrom`, qualification/file split, availability gate | `ats-context.ts`, `config.ts`, `ats-assistant-panel.tsx` |
| S5 | `hiring-review-v3` categories, anchors, weights, verdict; strategy-independence test | `config.ts`, `prompts.ts`, `review.ts` |
| S6 | Recommendation fields, code-derived class and evidence status, gap items with no edits, structured gap records | `prompts.ts`, `review.ts`, `intelligence-panel.tsx` |
| S7 | `overall-v2` (qualification match + HM), blocking badge, verdict-forcing conditions | `scoring.ts`, `config.ts`, `intelligence-panel.tsx` |
| S8 | Combined critique prompt and schema, raw critique persistence, `PROREZ_INTEL_CRITIQUE` (default `separate`) | `prompts.ts`, `pipeline.ts`, `tasks.ts`, `cache.ts` |
| S9 | "Review failed — retry review" without regeneration | `tasks.ts`, `actions.ts`, studio UI |
| S10 | Validation harness `scripts/critique-compare.ts` | `scripts/` |

**Tests:**

| Test | Kind | Asserts |
|---|---|---|
| T1 | Unit | Combined schema; the ATS block is omitted when a context is cached |
| T2 | Unit | Class mapping; gap items carry no operations; evidence status |
| T3 | DB | Generation persisted and shown when the critique fails or times out; retry makes no generation call |
| T4 | Unit | Cache key changes with the critique prompt and rubric ids, and only with them |
| T5 | Scripted-provider e2e | generate → automatic critique → select 2 recommendations → reassessment (no ATS call) → instruction → compare → approve → export, with call counts at each step |
| T6 | Unit | Coverage follows the current document with a cached context (bullets removed → qualification match falls); responsibility-only posting → assessable; one grounded requirement → assessable; none grounded → unavailable; compound requirement shown only in separate contexts → partial and flagged; a clause rewritten away → not credited |
| T7 | Unit | Overall withheld when qualification is unavailable; badge and `not_ready` under fact-guard blocks or a mandatory gap |

## 7. Sequence and approvals

1. ~~Direct Generation V2 validation~~: **done 2026-12-09** as the 12-call cross-role validation (D5).
2. ~~**S1–S10 implementation** (0 calls) and T1–T7 green, plus lint, tsc, unit, DB and e2e.~~ **Done 2026-12-09 (§8).**
3. **Stage 1** (3 calls, Affirm Direct V2.1): needs plan-hash and budget approval.
4. **Stage 2** (2 combined calls, GDMSI and Rivian–VW M15 Lean): only if Stage 1 passes; needs budget approval.
5. **Combined accepted?**
   - Yes: `PROREZ_INTEL_CRITIQUE=combined` becomes the proposed default.
   - No: the separate path stays, and the trade-off is reported.
6. **Final Studio acceptance:** one real posting, live, end to end: Direct V2.1 generation + automatic critique + one
   applied-recommendation reassessment. That is 3 calls (combined) or 4 (separate), about 62–80k in and 18–23k out, plus
   T5 green.

   Acceptance requires all of the following:
   - the résumé is shown before the critique finishes;
   - the critique appears unrequested;
   - the reassessment makes no ATS call;
   - an unchanged document makes no call;
   - 0 fact-guard blocks;
   - the export matches the approved version.

   Then a separate approval for production activation.

**Not authorized by this document:** any model call, production activation, flag default change, or M15 work.

## 8. Implementation record (2026-12-09; offline, 0 model calls)

**Flags (defaults unchanged; production behaviour identical until an approved switch):**

| Flag | Values (default first) | Effect |
|---|---|---|
| `PROREZ_INTEL_GENERATOR` | `m14` · `direct-v1` · `direct-v2.1` | Direct: no ATS call before generation; raw response journaled; template tag `intel-direct-v*` |
| `PROREZ_INTEL_ELIGIBILITY` | `legacy` (`expanded` when the generator is direct) · `strict` · `expanded` | Applied in `loadEvidence`, so generation, fact guard, review and apply see the same evidence; evidence hash changes with the policy |
| `PROREZ_INTEL_REVIEW_ENGINE` | `v2` · `v3` | v3 = `hiring-review-v3` + `ats-context-v2` + `overall-v2`; v2 cache keys are byte-identical to before |
| `PROREZ_INTEL_CRITIQUE` | `separate` · `combined` | Combined only with engine v3; part of the v3 cache key |

**Implemented:**
- S1–S3: `tasks.ts` (Direct path, `directSwitches`), `raw-journal.ts` (request hash shared with the benchmark journal; generation responses replay until consumed by a version, critique responses always; ceilings refuse before sending, replays are free), `TASK_CEILINGS` (2 calls, 70k in, 30k out per task). A Direct generation may use its one page-fill corrective pass inside that ceiling.
- S4: `ats-context-v2` (`ats-context.ts`): responsibilities, `derivedFrom`, background, alternatives, compound `facets` with per-match grounded quotes, `QualificationMatch` vs `FileCompatibility`, availability without a count threshold.
- S5: `hiring-review-v3`: 12 categories, one quality per category, anchors, verdict; the reviewer reads the page first and the evidence last, and never receives the generator's strategy, reasons or gaps. Weights were set from the design, not fitted to the nine benchmark documents.
- S6: recommendation fields (location, problem, why, evidence status, class, safe to apply); classes derived by code; skill gaps carry no edits and are stored as `no_record_evidence` or `unresolved`, never as claims.
- S7: `overall-v2` (0.4 qualification match + 0.6 HM), withheld when qualification is unavailable; blocking badge; verdict forced to `not_ready` by fact-guard blocks, unsupported mandatory requirements (only when assessed) or a parsing failure, and re-forced at read time.
- S8: combined critique (`resume-critique-v1`): one call, ATS block first (only when no context is cached), two independent validated outputs, no model-produced ATS number; the produced context is saved and reused.
- S9: panel (`components/studio/intelligence-v3.tsx`): qualification match, file compatibility, verdict, blocking list before recommendations, gaps ("no supporting evidence in your record — not proof you lack it"), recommendation class/location/problem/why/evidence/safe-to-apply, "Review failed — retry review". Retry enqueues only `intel_review`.
- S10: `lib/benchmark/critique-compare.ts` + `scripts/critique-compare.ts plan [stage2] | run | replay | ledger`.

**Contextual matcher audit (requested):** the default `ats-context-v1` scorer credits a requirement when a cited unit is on the page; when the literal term is rewritten away it downgrades `direct` to `contextual` but **still credits it**, and it treats compound requirements atomically, so "backend development" in one project and "large datasets" in another could each satisfy "production backend development at scale". `ats-context-v2` fixes both (no new composition engine; same validation and evidence boundary):
- compound requirements earn full credit only when **one** match covers every facet; parts shown only in separate contexts are capped at 0.4 and flagged;
- a facet or atomic term whose grounded quote, constraint or words no longer appear in the text citing the unit is not credited and is reported as "lost in the rewrite".
The v1 behaviour remains for engine v2 (default) and is documented here as a known limitation until v3 is accepted.

**Tests:** unit 1,146 (incl. `critique-v3.test.ts` T1/T2/T4/T6/T7 + compound audit + independence, `raw-journal.test.ts`, `critique-compare.test.ts`); DB `tests/db/m17-studio-critique.db.test.ts` (T3, T5, failed generation, stale versions, evidence invalidation, combined path); browser e2e `e2e/m17-studio-critique.spec.ts` (runs with the v3 flags; see CONTEXT.md).

### 8.1 Stage 1 corrections (2026-12-09; 0 calls)

Stage 1 stopped (see `CRITIQUE_STAGE1_RESULTS.md`). Corrections: requirement categories with behaviours never blocking, readiness blocked only by fact-guard blocks, parse failure or confirmed-unmet eligibility (missing mandatory items become risks), an HM reviewer with no ATS statuses, recommendation classification / splitting / dedup fixes, and harness alignment and replay. Combined critique is deferred; separate is the default. Results, replay and the Stage 1b two-call plan (approval `fc65b24b3468f02d`, NOT approved) are in `CRITIQUE_CORRECTIONS_RESULTS.md`.
