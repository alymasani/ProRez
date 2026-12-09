# Resume Studio: generation plus automatic critique, integration and token-budget plan (M17, 2026-12-08)

No model call, no production change, nothing activated or committed. M15 stays frozen. Sol Medium is unchanged for both
generation and critique.

**Supersedes:** `DIRECT_GENERATION_PROMPT_AUDIT.md` §3 item 4 ("the follow-up review is an owner-visible, budgeted step, not
an automatic one"). Generation and critique form one user-facing workflow. The critique runs automatically after each
generation.

## 1. What exists today (investigated, not assumed)

| Requirement | Existing implementation | Gap |
|---|---|---|
| Automatic critique after generation | `fresh_generate` (`lib/intelligence/tasks.ts`) creates the version and queues an `intel_review` run **in the same transaction** (`scheduleFollowUpReview`) | None in the mechanism. The workflow already shows the résumé first and runs the review as its own run |
| Critique failure does not invalidate generation | The review is a separate `workflow_runs` row. The version and its `intel:generation:<versionId>` check are committed before the review starts | Needs a test that proves it (§5 T3), and the UI must offer "retry review" without regenerating |
| Refreshed review after edits | Follow-up reviews are queued after an applied recommendation (`intelligence/service.ts:602`), an accepted instruction proposal or a section revision (`studio/service.ts:306`). Superseded automatic reviews are skipped with no call | None |
| Cache on exact identity | `cacheKey` (`cache.ts`) covers document hash, job hash, evidence hash, template/format, page target, provider/model/effort, prompt version, the HM, ATS and overall rubric ids, ATS context key, job-interpretation and parser versions. Identical content under another version is rebound (no call) | Add the critique prompt id when the combined prompt exists |
| Select recommendations, custom instructions, compare, approve, export | `intel_apply`, `intel_revert`, `tailor`/`intel_generate` with instruction, `compare.ts` (noise bands, `not_comparable` on rubric change), `approve`, `export` | None |
| Hiring-manager critique | `REVIEW_SYSTEM`/`reviewPrompt` (`prompts.ts`), rubric `hiring-review-v2`: 10 anchored categories. Model gives levels; code aggregates | Transferable capability and persuasiveness are not explicit (§3.3). The prompt never receives the generator's strategy, which keeps the review independent; add a test that locks this in |
| ATS critique | Two engines. `ats-compat-v1` is deterministic and is the one that scored a page with no bullets at **90**. `ats-context-v1` is one AI call per (job, evidence, model): it interprets requirements and matches them to evidence. Code then validates the matches and credits only evidence visible in the rendered file | One headline number mixes file compatibility with suitability (§3.2) |
| Recommendations | One consolidated list (`unifyRecommendations`): operations against locators, preview, evidence, guard, `autoApplicable`, conflicts, impact estimate | No explicit "where" for advice-only items, no evidence-availability status, no six-way classification, and genuine gaps are not recommendation items (§3.4) |

**Where the redundancy is.** A real Studio generation today makes up to **three** Sol-medium calls:

| Call | When | Measured on Affirm | Needed? |
|---|---|---|---|
| Contextual ATS interpretation (`ensureAtsContext`) | **Before** generation, on both `fresh_generate` and the review | 18.5k in / 4.6k out / 88 s | Not before generation: direct generation reads the posting itself. Its result is needed only by the critique |
| Generation (M14B direct, v1 or v2 prompt) | — | 19.5k in / 3.8k out / 58 s | Yes |
| Hiring-manager review + recommendations | After the version is saved | 19.9k in / 5.2k out / 89 s | Yes |

**The ATS model work depends on the evidence, not the document.** `ats-context` maps requirements to master-record
evidence. The per-document ATS score is then computed by code from what the document shows. A document edit therefore
never needs a new ATS call. Only a new job, new evidence or a new model does.

## 2. Target workflow

```
1 load master record ─ 2 load posting ─ 3 direct generation (Sol medium, 1 call, no ATS call before it)
 → 4 persist raw response at receipt (intel:generation:<requestHash>) ─ 5 validate facts/provenance
 → 6 render + fit ─ 7 save version, show it in Studio, queue critique (same transaction)
 → 8 critique (1 call): ATS requirement assessment + HM assessment + recommendations
     → persist raw response at receipt → validate → deterministic ATS scoring + HM aggregation → unify
 → 9 show the ATS and HM assessments side by side, with recommendations
 → edit loop: select recommendations / custom instruction → new version → automatic refreshed critique
   (cached ATS context: HM-only call; identical content: no call) → compare → approve → export
```

If the critique fails, the version stays as it is. The UI shows "Review failed — retry". The retry reuses the persisted
generation and makes no new generation call.

## 3. Design

### 3.1 One combined critique call (proposed; activation only after §4 passes)

- **Prompt:** new `resume-critique-v1` behind `PROREZ_INTEL_CRITIQUE=separate|combined`. The default stays `separate`
  until the controlled comparison in §4 passes.
- **Schema:** `reviewOutputSchema` plus an optional `ats` block with the same shape as `atsContextSchema` (requirements,
  importance, kind, terms, alternatives, evidence matches). The ATS block is requested **only when no cached ats-context
  exists** for this (job, evidence, model). Later critiques of the same job and evidence send `known` requirements and
  omit the block, which is the current HM-only call.
- **Separate rubrics, separate sections, separate scores:**
  - The ATS block is validated by `validateContext` and saved as a normal `ats-context` row, so the existing reuse
    applies. It is scored by `contextualAts`, which is deterministic, credits only evidence visible in the rendered file,
    and never lets a transferable match count toward a mandatory requirement.
  - The HM block is aggregated by `hiringScore`.
  - The model never produces an ATS number, so a halo effect cannot reach the ATS score directly. It could still affect
    match levels; §4 measures that.
- **Order inside the response:** the ATS requirement assessment comes first and is written against the evidence. The HM
  assessment follows and is written against the document. The prompt keeps the existing rule: judge what the document
  communicates, and never give credit for evidence that is not on the page.
- **Deterministic inputs reused, not re-asked:** parsing and file checks, keyword presence, the fact guard and layout
  metrics are computed before the call and passed in `<checks>`/`<layout>`, as today.
- **Persistence:** the raw response is written to `document_checks` (`intel:critique:<requestHash>`) on receipt, before
  validation. A retry replays it, so a failed validation or render never pays twice.
- **Not merged:** there is no blended quality score. See §3.5 for the existing Overall score.

### 3.2 ATS assessment: separate compatibility from suitability

Same categories and weights as `ats-context-v1`, regrouped for display and for the headline. This is not a new scoring
architecture:

| Shown as | Categories (existing weights, renormalised within the group) | Answers |
|---|---|---|
| **Qualification match** | mandatory 30, skills 20, preferred 10, terminology 15 | Mandatory and preferred qualifications, demonstrated technical capabilities, supported keywords, partial and transferable evidence (per requirement: direct / contextual / transferable / mention only / not demonstrated) |
| **File compatibility** | parsing 20, structure 5 | Whether a parser can read the document. It never stands in for suitability |
| Missing qualifications | `genuineGaps` + requirements `not_demonstrated` | Listed with "evidence exists in the record but not on the page" or "no evidence in the record" |

**Rules:**
- When no requirement was interpreted (no contextual ATS, or zero requirements parsed), Qualification match is shown as
  **"not assessed"** and there is no headline ATS number. This removes the "90 with no bullets" case.
- `ats-compat-v1` is then shown only as File compatibility.
- Rubric id becomes `ats-context-v2`, and `compare.ts` already marks v1/v2 as not comparable.

**Known limitation (unchanged):** matches are fixed per evidence unit. Two documents showing the same units get the same
Qualification match, so writing quality is judged only by the HM review. The UI says so.

### 3.3 Hiring-manager assessment: `hiring-review-v3`

- **Role relevance anchors** gain transferable engineering capability: "relevant capabilities shown through different
  domains are credited when the document makes the transfer explicit".
- **New unscored field `verdict`:** `ready` | `ready_after_fixes` | `not_ready`, with a one-sentence reason and the
  blocking recommendation ids. This is the "suitable for submission?" answer and the persuasiveness judgment. It feeds
  `readiness()` and is not averaged into anything.
- **Existing categories already cover the rest:**
  - engineering sophistication: `technical_depth`;
  - credibility: `credibility`;
  - accomplishments and outcomes: `impact`;
  - prioritization: `prioritization`;
  - writing: `writing_quality`;
  - information density: `information_density`;
  - differentiation: `differentiation`.
- **Independence:** add a unit test asserting that the critique prompt never contains the generation strategy, the
  `reason` fields or the generator's gaps.
- Scores are not comparable with v2, and the existing `not_comparable` handling covers it.

### 3.4 Recommendations

Model output adds `locators` (where) and splits `explanation` into `problem` and `why`. Code derives the rest, so nothing
depends on model honesty:

| Field | Source |
|---|---|
| What is wrong / why it matters | `problem`, `why` (model) |
| Where | `locators` (model), validated against `resumeForReview` locators; else `section` from operations |
| How | `operations` (exact edits) or `action` |
| Evidence exists in the master record? | **Code:** each cited alias resolved, then `on_page` / `in_record_not_on_page` / `none` |
| Applicable by AI editing? | `autoApplicable` (existing: valid operations, guard clean, not locked) |
| Class | **Code:** mapped from `issueType`, plus two new issue types |

**Classes:**

| Class | Mapped from `issueType` |
|---|---|
| Writing deficiency | `weak_bullet`, `missing_context`, `repetition`, `inauthentic_writing`, `ambiguous_contribution` |
| Missing existing evidence | `underrepresented_achievement`, `missing_supported_qualification` (requires `in_record_not_on_page`) |
| Poor accomplishment selection | `project_selection`, `section_order`, `space_efficiency`, `strategy` |
| Formatting | `formatting`, plus deterministic file-compatibility findings |
| Genuine skill gap | **new** `skill_gap`, plus each ATS `genuineGap` |
| Unsupported qualification | `unsupported_statement`, **new** `unsupported_qualification` (a claim on the page the record does not support) |

**Hard rules, enforced in code:**
- `skill_gap` items never carry operations. They are labelled "not fixable by résumé wording".
- A recommendation whose new text cites no resolvable evidence is dropped, which is the existing guard.
- "Add metrics / keywords"-style advice is dropped, which is the existing `SUPERFICIAL` filter.

**Order:** class priority (unsupported qualification > missing existing evidence > selection > writing > formatting;
gaps listed separately), then priority, then estimated impact.

### 3.5 Overall score

`overall-v1` (0.4·ATS + 0.6·HM) is the blended number this correction rules out.

**Proposal:** stop showing it as a headline. The panel leads with the verdict, then Qualification match, File
compatibility and the HM score side by side. Overall stays in stored results only, for history. **Owner decision D1.**

### 3.6 Generation path changes

- **S1:** on the direct path, `fresh_generate` stops calling `ensureAtsContext`. A cached context may still be read at
  no cost; it is used only for the generation-time ATS diagnostic.
- **S2:** persist the raw generation response at receipt and replay it by request hash; record `requestHash` with
  `promptVersion` (audit §3 items 1–3).
- **S3:** per-task attempt and token ceilings (audit §3 item 5), applied to generation and critique separately.

## 4. Controlled test: combined vs separate critique (not authorized; for approval)

**Principle:** no new generation calls. The critique runs on documents that already exist or that the planned
generation-only cross-role experiment (V1–V3) produces. The V-runs stay generation-only.

**Documents:**
- Affirm direct C (existing);
- V1 Affirm-v2, V2 embedded, V3 ML/data (from the planned runs).

The minimum is 3 documents on 3 postings.

**Calls:**

| Arm | Calls | Each (estimate) | Note |
|---|---|---|---|
| Separate: ATS context per posting | 2–3 | 18.5k / 4.6k | Affirm's context is reused if its journaled or stored context matches the evidence hash |
| Separate: HM review per document | 3 | 20k / 5.2k | Existing prompt |
| Combined per document | 3 | ~23k / ~8.5k | Estimate: shared evidence and posting sent once, ATS block added |
| Noise repeats (Affirm doc: 1 combined + 1 HM) | 2 | as above | Establishes the sampling band |
| **Total** | **10–11** | **≈ 210k in / ≈ 62k out** | Ceilings to request: 12 calls, 250k in, 80k out |

**Acceptance for combined:**
1. Schema-valid on the first attempt in every run, with no truncated block.
2. Per-requirement status agrees with the separate arm on ≥ 85% of requirements, and no mandatory requirement moves to
   satisfied without a validated match.
3. HM levels are within ±1 on ≥ 9 of 10 categories, and the HM score difference is within the measured noise band.
4. Owner blind rating of the two recommendation lists per document (useful, correct location, correct class, applicable):
   combined is not worse on any document.
5. Zero recommendations that imply inventing evidence (guard drops are counted).
6. Output ≤ 12k tokens and latency ≤ 180 s per combined call.

**If combined fails 2–4:** keep two calls, but move the ATS call to after generation and run it before the HM call. The
cost is shown in §5. This trade-off goes back to the owner; review quality is not reduced to save a call.

## 5. Token budget per workflow (Sol medium; estimates from the Affirm measurements)

| Workflow | Calls | Input | Output | Time to résumé | Time to critique |
|---|---|---|---|---|---|
| **Today** (ATS → generate → review) | 3 | ~58k | ~13.6k | ~146 s | ~235 s |
| Target, separate critique (generate → ATS → HM) | 3 | ~58k | ~13.6k | **~58 s** | ~235 s |
| **Target, combined critique** | **2** | **~42.5k** | **~12.3k** | **~58 s** | ~200 s (estimate) |
| Refresh after an applied edit (either design; ATS cached) | 1 | ~20k | ~5.2k | — | ~90 s |
| Unchanged document, same job/evidence/model/rubric | 0 | 0 | 0 | — | cached |

Combined vs today on the first generation: −1 call, about −27% input, about −10% output. Latency figures other than the
measured ones are hypotheses until §4 runs.

## 6. Implementation order (each step 0-call, testable with the scripted provider)

| Step | Change | Files |
|---|---|---|
| S1 | No ATS call before direct generation | `lib/intelligence/tasks.ts` |
| S2 | Raw generation persistence + replay + `requestHash` | `fresh-generation.ts`, `tasks.ts`, `cache.ts` (move `journaledStep` logic from `lib/benchmark/m16j.ts`) |
| S3 | Per-task attempt/token ceilings | `tasks.ts` (reuse `RunLedger` rules) |
| S4 | ATS display split + "not assessed" gate, `ats-context-v2` id | `ats-context.ts`, `config.ts`, `scoring.ts`, `ats-assistant-panel.tsx` |
| S5 | `hiring-review-v3` anchors + `verdict`; strategy-independence test | `config.ts`, `prompts.ts`, `review.ts`, `scoring.ts` |
| S6 | Recommendation fields, code-derived evidence status and class, `skill_gap` items | `prompts.ts`, `review.ts`, `intelligence-panel.tsx` |
| S7 | Verdict-first panel, Overall demoted (after D1) | `intelligence-panel.tsx` |
| S8 | Combined critique prompt, schema, raw persistence, behind `PROREZ_INTEL_CRITIQUE` (default `separate`) | `prompts.ts`, `pipeline.ts`, `tasks.ts`, `cache.ts` |
| S9 | "Review failed — retry review" state without regeneration | `tasks.ts`, studio UI |

**Tests:**
- **T1 (unit):** combined-schema validation and ATS reuse; the ATS block is omitted when a context is cached.
- **T2 (unit):** class mapping; `skill_gap` never has operations; evidence status.
- **T3 (DB):** generation persisted and visible when the critique fails or times out; the retry makes no generation call.
- **T4 (unit):** the cache key changes with the critique prompt id and is unchanged otherwise.
- **T5 (scripted-provider e2e):** generate → automatic critique shown → select 2 recommendations → refreshed critique
  (HM-only, no ATS call) → custom instruction → compare → approve → export. Assert the call count at each step.

## 7. Validation sequence and approvals needed

1. **Owner:** blind ranking of Affirm A/B/C (pending), the eligibility policy, and the two real postings.
2. **Generation-only cross-role runs V1–V3:** 3 calls, ≤ 30k in / ≤ 10k out each (already planned; unchanged by this
   document).
3. **S1–S9 implementation:** 0 calls.
4. **Combined vs separate critique (§4):** ≤ 12 calls, ≤ 250k in, ≤ 80k out. This needs its own approval.
5. **Final Studio acceptance (live, one real posting, synthetic-safe settings):** generation + automatic critique + one
   applied-recommendation refresh, so 3 calls, about 62k in / 18k out, plus the T5 e2e green.

   Acceptance requires all of the following:
   - the résumé is visible before the critique finishes;
   - the critique appears without being requested;
   - the refresh makes no ATS call;
   - an unchanged document makes no call;
   - 0 fact-guard blocks;
   - the export matches the approved version.

**Decisions for the owner:**
- **D1:** demote the Overall score (recommended: yes).
- **D2:** approve the `ats-context-v2` display split and the "not assessed" gate.
- **D3:** approve `hiring-review-v3` (adds the verdict; history becomes not comparable with v2).
- **D4:** approve the §4 call budget, when V1–V3 are done.

**Not authorized by this document:** any model call, production activation, or flag default change.
