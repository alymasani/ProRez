# Resume Intelligence 2.0 (with M12 quality loop and M13 contextual ATS)

Generation, critique and optimization of résumés and cover letters for one job
application. Code: `lib/intelligence/` (engines, client-safe where noted),
`components/studio/intelligence-panel.tsx` and `letter-intelligence-panel.tsx`
(functional UI only), intents in `app/jobs/[jobId]/apply/actions.ts`.

Every score here is an internal assessment indicator for one document and one
posting. None is a probability of an interview, an offer or passing an
employer's ATS (`SCORE_NOTE` in `scoring.ts`).

## 1. Pipeline

| Step | Calls | Module |
|---|---|---|
| Job interpretation (requirements, OR-groups, years, degree level, negation, role family, seniority) | 0 | `job.ts` |
| Evidence ranking and evidence pack (aliases `E#` entries, `A#` accomplishments; unverified and Project Builder drafts excluded) | 0 | `evidence.ts` |
| Contextual ATS interpretation (M13A): requirements, alternatives, unknown tech, evidence relationships; validated by code; cached per job + evidence | ≤1 | `ats-context.ts`, prompt `ats-context-v1` |
| Plan (M13B): inventory → rank → template capacity → allocation (advice, not quotas) | 0 | `plan.ts` |
| Generation: strategy + selection + writing, with the space budget and the plan | 1 | `pipeline.ts runGeneration`, prompt `resume-generate-v3` |
| Fact guard on every proposed change (`guardResume`) | 0 | `lib/studio/facts.ts` |
| Page measurement: Chromium PDF, PDF/DOCX text extraction, rendered utilization (`pdf-layout.ts`) and DOM line geometry (M13C, `layout-tools.ts`); estimate only as fallback | 0 | `pipeline.ts renderAndMeasure` |
| One corrective pass: condense (redundancy and wording first, measured short last lines) if over the page target, expand if underfilled and verified evidence is unused (never both, never padding) | ≤1 | prompts `resume-condense-v3`, `resume-expand-v3`; `judgeCorrection` |
| Retention ledger (planned / included / omitted / lost in revision or rendering) | 0 | `plan.ts retentionLedger` |
| ATS Compatibility: contextual (`ats-context-v1`) when an interpretation exists, else deterministic `ats-compat-v1` | 0 | `ats-context.ts`, `ats-engine.ts` |
| Predicted impact per recommendation, and a batched check before applying (M13E) | 0 | `impact.ts` |
| Hiring Manager Review | 1 | `pipeline.ts runResumeReview`, prompt and rubric `hiring-review-v2` |
| Unified recommendations (hiring + ATS + page length), validated, fact-guarded, de-duplicated, conflicts marked | 0 | `review.ts unifyRecommendations` |
| Cover letter: generate 1, review 1 (+ deterministic cross-document checks) | 1 + 1 | `letter.ts`, `pipeline.ts` |

Nothing runs on page load or keystrokes. Every model call is a queued worker
task started by a button, or the single automatic review that follows an AI
change the owner requested (§9).

## 2. Models and quality modes

`config.ts modelFor(mode, config, op)`:

| Mode | Provider | Model | Effort |
|---|---|---|---|
| Quick | Gemini router (`auto`, free tier, owner consent) or, with `PROREZ_INTEL_QUICK_PROVIDER=codex`, Codex `PROREZ_INTEL_QUICK_CODEX_MODEL` (default `gpt-6-luna`) | — | low |
| Professional (default) | Codex CLI on the ChatGPT plan | `PROREZ_INTEL_SOL_MODEL` (default `gpt-6.2-sol`) | medium |
| Deep | Codex CLI | same | high |

`gpt-6.2-sol` is the id listed in `~/.codex/models_cache.json`; no OpenAI API
key is used or assumed. Every result stores the model and effort that
actually ran (`ModelChoice` + `IntelUsage`), and a mode never falls back
silently: if Codex is unavailable the button is disabled with the reason.
`PROREZ_INTEL_DEFAULT_MODE` sets the preselected mode. Professional mode can
split roles: `PROREZ_INTEL_WRITER_MODEL` (generate, condense/expand, letters)
and `PROREZ_INTEL_CRITIC_MODEL` (reviews); both default to the Sol model.
M13 adds `PROREZ_INTEL_ATS_MODEL` (contextual ATS interpretation; default: the
critic model) and reserves `PROREZ_INTEL_PLANNER_MODEL` (planning is
deterministic in M13 and makes no call). Quick mode uses Gemini for every
operation, Deep uses effort high for every operation.

**Allocation after the M12H benchmark** (`docs/benchmarks/intel-m12-2026-12-04/summary.md`,
synthetic data, one run per cell; hypothesis pending human blind review):
writer = Sol medium, critic = Sol medium, Sol high only on request (Deep).
Sol wrote fuller pages more consistently (mean measured fill 0.94 vs 0.85 for Luna, whose one underfilled page was fixed afterwards;
fewer verified accomplishments left unused; fewer claims flagged by blinded
judges, 5 vs 10). Blinded first places were split evenly, and Hiring Manager
differences were within review noise. Sol as critic was steadier on repeats
(0-point moves vs one 4-point move for Luna) and gave more recommendations;
Luna is about 2× faster on both roles and is a reasonable Quick-Codex choice.
Sol high moved scores by +3/−2 against medium (within noise) at 1.6× the
time, so it is not used routinely. On four held-out postings (Sol judge only)
the Sol writer won 4/4 blinded comparisons with no unsupported claims (Luna 3).

## 3. Scores

All aggregation is deterministic code over versioned rubrics in `config.ts`.

- **ATS Compatibility** (`ats-compat-v1`): mandatory 30, skills/terminology 20,
  parsing 20, structure 10, preferred 10, experience/education 10. Credit per
  requirement: satisfied 1, partially 0.5, ambiguous 0.5, not demonstrated 0,
  unsupported 0. OR-groups ("Python, Java, or Kotlin") are one slot. A higher
  degree satisfies a lower requirement. Skills that are listed but not shown in
  experience get 0.75 credit; claimed skills with no evidence are deducted.
  Without a rendered file the parsing category is marked "estimate". Employer
  ATS products were not tested.
- **Hiring Manager Review** (`hiring-review-v2`, M12G): the model assigns an
  anchored level 1–5 per category (anchors in `HIRING_RUBRIC.anchors`); code
  converts each to `level × 20` and weights technical depth 15, ownership and
  judgement 10 (new), impact 15, role relevance 15, specificity and writing 10,
  prioritization 10, credibility 10, information density 5 (replaces
  conciseness: penalizes padding *and* relevant evidence left out of unused
  space), differentiation 5, visual 5. Visual presentation is judged from
  layout metrics (measured on the rendered PDF when available), never from a
  page image; the result says which. v1 and v2 results are never compared as
  if equal (§9). A multimodal page-image check was considered and not added:
  the measured layout metrics (fill, free lines, clipping, overlap, orphaned
  headings) cover the defects seen so far at no model cost.
- **Overall Resume Score** (`overall-v1`): 0.40 × ATS + 0.60 × Hiring. Shown
  only when both are current for the same version; otherwise withheld with the reason.
- **Cover Letter Score** (`letter-review-v1`): alignment 20, persuasiveness 20,
  evidence 15, authenticity 15, writing 10, complements résumé 10, structure 10.
- **Readiness** (`scoring.ts readiness`) is separate from scores: structure,
  parsing, page target, export checks, unsupported claims, contradictions,
  pending confirmations and analysis currency. Mandatory qualifications the
  records do not support are listed as genuine gaps, never as fixes.

The weights are initial design hypotheses, not validated against hiring outcomes.

**Page fill** (`config.ts pageFillFromEnv`, M12C): target 85–97% of the last
page (`PROREZ_INTEL_FILL_MIN`, `PROREZ_INTEL_FILL_MAX`), at most
`PROREZ_INTEL_CORRECTIVE_PASSES` (default 1) corrective passes. `fillStatus`:
`overflow`, `underfilled`, `within_target`, `full`. Fill is measured from pdf.js
text positions on the rendered PDF (`fillBasis: measured`) and only estimated
(`fit.ts`) when rendering fails; the UI labels which.

## 4. Data, caching and states

No schema migration. Results live in existing tables:

- **Generation** → `workflow_runs` (`task = tailor_resume`, payload
  `engine: "intel"`, `mode`), result `{ proposal, baseVersionId, intel: GenerationIntelMeta, usage }`.
  The proposal box shows the strategy, measured pages and fill, and the
  corrective pass (`correction: { kind, status, reasons, before, after }`).
- **Reviews** → `document_checks` with `kind = "alignment"`,
  `provider = intel:review:<key32>` (or `intel:letter-review:`),
  `schemaVersion = INTEL_SCHEMA_VERSION`, result `ResumeIntelResult` /
  `LetterIntelResult` plus `mode` and `cacheKey`.
- **Cache key** (`cache.ts`): SHA-256 over user id, kind, document content
  hash, job hash, evidence hash, template, page target, model + effort, related
  résumé hash (letters), prompt, rubric and parser versions. The user id is in
  the key and every lookup is also filtered by `userId`, so a cached result
  cannot cross users. A repeat request with identical inputs returns the stored
  result with no model call.
- **State** (`AnalysisState`): `current` (stored key equals the recomputed
  key), `stale` (any input changed; the parent version's review is shown
  read-only with the reason, no overall score, no applicable recommendations),
  `running`, `failed`, `missing`.

## 5. Recommendations and edits

`Recommendation` (`review.ts`): `id` (`rec-` + 14 hex), document id/version,
job hash, `engines`, `title`, `issueType`, `priority`, `explanation`,
`section`, `operations: ResumeOp[]`, `preview`, `action`, `evidence`,
`improves`, `tradeoffs`, `spaceImpactLines` (estimate), `confirmations`,
`guardIssues`, `autoApplicable`, `dependsOn`, `conflictsWith`.

Operations (`operations.ts`, client-safe) target stable ids, never text
positions: `replace_bullet`, `add_bullet`, `remove_bullet`, `merge_bullets`,
`reorder_bullets`, `include_entry`, `remove_entry`, `reorder_entries`,
`reorder_sections`, `update_skills`, `replace_summary`. Letters:
`replace_paragraph`, `replace_sentence` (with the expected sentence),
`remove_paragraph`, `reorder_paragraphs`.

A recommendation is auto-applicable only if all its operations validate, cite
evidence from the entry they change, respect locks, and add no new blocking
fact-guard issue. Others are shown with "needs your confirmation" or "manual"
and can be sent back to the writer as a single instruction.

Applying (`service.ts applyResumeRecommendationsAction`) checks: the review
belongs to the user, its version is still the newest, its document hash still
matches, the master records and job have not changed since the review
(M12F), every selected recommendation is auto-applicable and still passes the
fact guard against the current records, and the selection has no conflicts.
Inside one transaction it locks the review row (`SELECT … FOR UPDATE`),
re-checks the newest version, creates a new immutable version (`source =
ai_proposal`), records `intel:applied:<checkId>` (`fromVersionId`,
`recommendationIds`, `titles`) and schedules the follow-up review (§9). A
double submit of the same selection returns the first version
(`existing: true`); a different selection gets `version_conflict`. Undo
restores the previous version as a new version. `intel_revert` rebuilds the
version without one applied recommendation (only while it is the newest).

**Fact guard levels** (`lib/studio/facts.ts`, M12F): a concept in the text is
`direct` (named in the records), `semantic` (implied by a recorded concept
through `taxonomy.ts SATISFIES` ≥ 0.85, e.g. pytest → automated testing),
`uncertain`, or unsupported. Semantic support passes in prose; in the skills
list it blocks as `uncertain_claim`, so broad disciplines ("Backend
engineering") are never added as skills automatically. Specific techniques
such as hardware-in-the-loop need a direct mention. Limitation: technologies
outside the skill catalogue and `taxonomy.ts` are not recognised at all.

## 6. Server intents (`studioAction`)

| Intent | Fields | Effect |
|---|---|---|
| `intel_generate` | `applicationId`, `baseVersionId`, `mode`, optional `instruction` | queue generation |
| `intel_review` | `applicationId`, `artifactId`, `mode` | queue résumé review (cache hit = no call) |
| `intel_apply` | `checkId`, `rec` (repeated) | new résumé version (+ one automatic review) |
| `intel_letter` / `letter` with `mode` ∈ quick, professional, deep | tone, length, instructions, `resumeVersionId` | queue letter generation |
| `intel_letter_review` | `applicationId`, `artifactId`, `resumeVersionId`, `mode` | queue letter review |
| `intel_letter_apply` | `checkId`, `rec` | new letter version (+ one automatic letter review) |
| `intel_revert` | `versionId`, `rec` | new résumé version without that applied recommendation (no automatic review) |

## 7. Frontend contract (for the redesign)

`loadWorkspace(...).resume.intel: ResumeIntelView` =
`{ checkId, state, review: ResumeIntelResult | null, stale, ats, overall, readiness, pages: { count, target, basis, fill, fillBasis, fillStatus }, error, applied, comparison: VersionComparison | null, autoReview, defaultMode }`.
`ats` is always present (deterministic, computed on load from the stored
document with no model call). `review` is null unless current.
`loadWorkspace(...).letter.intel: LetterIntelView` =
`{ checkId, state, review: LetterIntelResult | null, stale, error, applied, comparison, autoReview, defaultMode }`.
`VersionComparison` (`compare.ts`, client-safe) is rendered by
`components/studio/version-comparison.tsx`.
The panels are presentation only and can be replaced without touching `lib/intelligence`.

## 8. Tests and benchmark

- Unit: `lib/intelligence/intelligence.test.ts` (job interpretation, OR-groups,
  ATS engine, evidence pack, operations and conflicts, aggregation, unify, fact
  guard, readiness, cache keys, model allocation, letter checks, pipeline with
  fake providers, including call counts and malformed output).
- DB: `tests/db/intelligence.db.test.ts` (queued review → cache hit with no
  call → view → apply → `version_conflict` → stale view → cross-user refusal).
- M12: `lib/intelligence/m12.test.ts` (comparison, fill status, corrective
  pass judging/merging, semantic guard, ATS recognition), `lib/studio/pdf-layout.test.ts`
  (all templates in Chromium), `tests/db/m12-review-loop.db.test.ts` (auto
  review, idempotency, superseded skip, failure/retry, revalidation, revert,
  restore reuse, isolation, and two end-to-end acceptance chains through an
  exported PDF).
- M12H benchmark: `scripts/intel-benchmark-m12.mts` + `scripts/intel-benchmark-m12-report.mts`
  (writers × critics, pre-M12 baseline from a worktree at 4d2482c, blinded A/B/C
  judging, repeatability, apply loop, letters, Sol high, call budget).
- Benchmark: `scripts/intel-benchmark.mts` (synthetic fixtures; legacy one-call
  tailoring vs. the 2.0 pipeline; optional reviews, stability, letter, Deep, and
  external reference résumés as `ResumeContent` JSON; writes `results.json`,
  `summary.md` and a blind A/B folder). Results are in `docs/benchmarks/`.

## 9. Automatic review after AI changes, and version comparison (M12A/B)

**Which actions schedule a review.** Exactly one review of the version they
create, inside the same database transaction as the version:

| Trigger (`payload.trigger`) | Path |
|---|---|
| `applied_recommendation(s)` | `intel_apply`, `intel_letter_apply` (`lib/intelligence/service.ts`) |
| `proposal_accepted` / `section_revision` | accepting an AI proposal (`lib/studio/service.ts applyProposal`) |
| `letter_generation` | intel and legacy cover-letter generation (`tasks.ts`, `worker.ts`) |
| `paragraph_revision` | `regenerate_paragraph` (`worker.ts`) |

Manual edits, restores, undo and `intel_revert` schedule nothing: the
deterministic ATS analysis recomputes on load and model reviews show as stale.

**Mechanics** (`lib/studio/service.ts planFollowUpReview` /
`scheduleFollowUpReview`): an `alignment` run with payload `{ kind, artifactId,
mode, auto: true, trigger, previousCheckId }`. Mode = the mode of the run that
produced the change, else `PROREZ_INTEL_DEFAULT_MODE`. Dedupe key
`intel_review:<versionId>:<mode>` (letters add the résumé version), protected by
the open-run unique index, so retries and double submits queue one review.
Bound to the version id: when the worker picks it up and a newer version
exists, it finishes as `skipped: superseded` with no model call. A review
result never triggers another review (no recursion). Identical content already
reviewed (undo/restore) reuses that result with no call. Preflight failures
(Codex unavailable, no Gemini consent) skip scheduling and say why.
`PROREZ_INTEL_AUTO_REVIEW=off` disables it. A failed review leaves the version
saved; the panel says so and offers a manual retry.

**UI.** Apply/accept messages say whether a review was queued (or why not);
the panel shows "Automatic review after …" while queued or running, and a
standing note that reviews run on request and once after each requested AI change.

**Comparison** (`compare.ts`). Baseline = the review whose recommendations
produced this version, else the nearest reviewed ancestor (≤ 8 back). Shows
ATS, Hiring Manager and Overall (Cover Letter score and deterministic checks
passed for letters) before → after with delta and a verdict: `improved`,
`regressed`, `unchanged`, `within_noise`, `not_comparable`, `pending`. Nothing
is claimed while the new review is pending or failed. Not comparable (numbers
still shown, with reasons) when job, master records, template, page target,
reviewer model/effort, rubric or prompt differ. Noise bands
(`REVIEW_NOISE`, provisional, from repeat reviews): Hiring ±4, Overall ±3,
Letter ±4; ATS is deterministic (±0). Also shown: pages and fill (with basis),
fact-guard blocking count, the applied titles, and category level changes.
Regressions are reported like improvements; a lower score never undoes
anything.

## 10. M13: contextual ATS, planning, layout tools, formats, pre-apply checks

Status labels: **implemented** (code + tests), **verified** (measured here),
**hypothesis** (plausible, not shown), **pending human evaluation**.

### 10.1 Contextual ATS (`ats-context.ts`) — implemented, verified on fixtures and a live smoke
- One model call interprets the posting (R# requirements: importance mandatory/preferred/context, kind,
  exact terms, alternative groups, years, `known=false` for unrecognized or internal tools) and relates
  each requirement to verified evidence (`direct` / `contextual` / `transferable` / `mention_only`), with
  gap, uncertainty and an evidence-backed action. Requirements are not limited to the taxonomy.
- Code validates every claim: unknown aliases dropped; terms not in the posting dropped; requirements not
  grounded in the posting are shown but never scored; a `direct` match without the posting term in the
  evidence is downgraded to `contextual`; a claimed skill alone is `mention_only`; transferable evidence
  is refused for credentials (degree, certification, years, authorization).
- Scoring (deterministic, rubric `ats-context-v1`, provisional weights): mandatory 30, technical skills
  (semantic) 20, preferred + transferable 10, parsing 20, exact posting terminology 15, structure and
  recognition 5. Partitioned so nothing counts twice (every mandatory requirement once; non-mandatory
  technology under skills; other preferred under preferred). Credit: direct 1, contextual 0.75,
  transferable 0.4 (never for mandatory), mention 0.35.
- Evidence boundary: master records → recommendations only (no credit); structured résumé content →
  "in the document"; rendered extractable text → the only credit when a file was rendered. Matched
  evidence in the data but not in the file text is a high-severity finding (e.g. truncated technology lines).
- Cache (document_checks, kind `alignment`, provider `intel:ats-context:<key>`, artifact `job:<jobId>`):
  interpretation key = user + job hash + model/effort + prompt + rubric; relationship key = interpretation
  + evidence hash. Evidence change → stored requirements reused, one relationships-only call. Review cache
  keys include the context key. Failure or `PROREZ_INTEL_CONTEXTUAL_ATS=0` → `ats-compat-v1`, stated in the result.
- v1 and contextual scores are never compared: `compare.ts` marks an ATS rubric change as not comparable.

### 10.2 Template-aware planning and retention (`plan.ts`) — implemented
inventory (verified accomplishments: relevance from validated matches × importance, else job ranking;
strength from measured results, technical specifics) → capacity (`bulletLineCapacity`, entries already
on the résumé reserved) → greedy allocation by marginal value (each further bullet from the same entry
×0.85: diminishing returns, not a quota; projects compete with jobs) → `<evidence_plan>` in the
generate prompt (advice; deviations explained in `spacePlan`). The ledger records each accomplishment
as included, not planned but included, omitted (space), omitted (relevance), lost in revision (in the
first draft, not the final) or lost in rendering (not readable in the rendered text), and lists planned
measured results that are not shown. Shown in the proposal box.

### 10.3 Layout tools (`layout-tools.ts`, `PdfRenderer.measure`) — implemented, verified
Chromium DOM measurement with the inlined fonts (JavaScript stays disabled; the script runs in the
isolated evaluate world): per-bullet line count and last-line fill, section heights, wrapped entry
rows, content height; combined with the PDF measurement (pages, orphans, clipping, overlap). Each
result is labelled measured or estimated. Conceptual tools map to functions (`templateCapacity`,
`evidenceInventory`, `measureBullet`, `inspectLayout`, `renderAndMeasure`, the corrective pass); there
is no agent loop and still at most one corrective call. Condense gets bullets with a nearly empty last
line (cheapest line savings) and 3+ line bullets; expand gets measured free lines and line cost.
`visual-review.ts` is an interface only (`PROREZ_INTEL_VISUAL_REVIEW=1` plus an implementation; none ships).

### 10.4 Formats and export (`lib/studio/format.ts`) — implemented, verified
- One numeric spec per template (`TEMPLATE_SPECS`) drives the DOCX writer (per-template margins, sizes,
  spacing, indents) and the estimator; `format.test.ts` checks the browser CSS literals agree. Chromium
  and Word still differ (font substitution, line breaking): same parameters, not pixel-identical.
- Format settings: template, density (standard | compact = ×0.94), bounded font/line/section/bullet/margin
  scales (no UI yet beyond template + density), technologies `full` (default) | `fit` (legacy).
- Hierarchy: global default (`letterPreferences.template`) → application format
  (`letterPreferences.applicationFormats[appId]`, no schema change) → approval snapshot (`approval.format`).
  Pre-M13 approvals export with the legacy single-line technologies (`tech=fit`) so they reproduce.
- Switching template or density changes no content, makes no AI call and marks layout-dependent reviews stale
  ("the template or format changed"); `formatKey` is in cache keys and export dedupe.
- Export uses the approved snapshot; another format only with the explicit "Export with the current format"
  choice, recorded on the files (`formatKey`, `formatSettings`, `formatOverride`). The former silent
  compact-text retry is gone: over the page limit, export fails and says to choose Compact density.
- `fitTech()` truncation (pre-M13 silently dropped 1–3 trailing technologies on 17 of 20 benchmark drafts) is no
  longer the default; `hiddenTechnologies()` reports what legacy mode hides.

### 10.5 Pre-apply validation (`impact.ts`) — implemented
On a temporary copy, deterministically: fact guard, ATS before/after (contextual when available), posting
terms removed, accomplishments with measured results removed, numbers dropped from rewritten bullets,
estimated pages and fill, and Hiring-vs-ATS trade-offs. Stored per recommendation at review time (chips);
the whole selection is re-checked at apply. Material regressions (new unsupported claim, ATS −3 or more,
a mandatory requirement no longer shown, a measured result removed, overflow) need "Apply despite these
regressions"; smaller ones are reported in the success message. All values are predictions from structured
content; the automatic review measures the rendered result.

### 10.6 Reference standards (`quality.ts`) — implemented framework, pending human evaluation
Deterministic proxies for specificity, accomplishments, ownership, judgement, outcomes, depth, density,
natural style, prioritization and readability (`basis: deterministic_proxy`; never a quality claim).
Reference sets load only from `PROREZ_INTEL_REFERENCES` and must declare `curated` provenance or
`owner_approved` with a date; none ship and none are generated. Writers would receive criteria and
curator notes, never reference text. Live judging is deferred.

### 10.7 Benchmarks
`scripts/intel-benchmark-m13.mts` (0 model calls) re-measures the 20 stored M12 drafts:
`docs/benchmarks/intel-m13-2026-12-04/summary.md`. `scripts/intel-smoke-m13.mts` is the bounded live
smoke (default cap 8 calls): `docs/benchmarks/intel-m13-2026-12-04/smoke/`.

**Live smoke, verified on 2026-12-04 with synthetic data.**
- **Calls:** 5 of the 8-call cap, all on Sol medium, with no failures. That was 2 interpretations, 2 generations and 1 review.
- **Cost:** 75k input tokens and 15k output tokens. Each call took 28–76 s, and the run took 264 s in all. Nothing was served from the prompt cache.
- **Pages:** both drafts measured at one page (fill 0.87 and 0.91). No corrective pass was needed, and there was no clipping or wrapped entry row.
- **Validation:** the validator downgraded 6 and 1 "direct" matches to contextual.
- **Review:** 3 auto-applicable recommendations, with no material predicted regressions.

The smoke is not a quality comparison. Interpretation reuse and the corrective pass were not exercised live. Details are in `smoke/summary.md`.
