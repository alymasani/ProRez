# Resume Intelligence 2.0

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
| Generation: strategy + selection + writing | 1 | `pipeline.ts runGeneration`, prompt `resume-generate-v1` |
| Fact guard on every proposed change (`guardResume`) | 0 | `lib/studio/facts.ts` |
| Page measurement: Chromium PDF, then PDF/DOCX text extraction; estimate only as fallback | 0 | `pipeline.ts renderAndMeasure` |
| Condense, only if the measured draft is over its page target | ≤1 | prompt `resume-condense-v1` |
| ATS Compatibility | 0 | `ats-engine.ts` |
| Hiring Manager Review | 1 | `pipeline.ts runResumeReview`, prompt `hiring-review-v1` |
| Unified recommendations (hiring + ATS + page length), validated, fact-guarded, de-duplicated, conflicts marked | 0 | `review.ts unifyRecommendations` |
| Cover letter: generate 1, review 1 (+ deterministic cross-document checks) | 1 + 1 | `letter.ts`, `pipeline.ts` |

Nothing runs on page load or keystrokes. Every model call is a queued worker
task started by a button.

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
`PROREZ_INTEL_DEFAULT_MODE` sets the preselected mode.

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
- **Hiring Manager Review** (`hiring-review-v1`): the model assigns an anchored
  level 1–5 per category (anchors in `HIRING_RUBRIC.anchors`); code converts
  each to `level × 20` and weights technical depth 20, impact 20, role
  relevance 15, writing 10, prioritization 10, credibility 10, visual 5,
  conciseness 5, differentiation 5. Visual presentation is judged from layout
  metrics (measured when rendered), never from a page image; the result says which.
- **Overall Resume Score** (`overall-v1`): 0.40 × ATS + 0.60 × Hiring. Shown
  only when both are current for the same version; otherwise withheld with the reason.
- **Cover Letter Score** (`letter-review-v1`): alignment 20, persuasiveness 20,
  evidence 15, authenticity 15, writing 10, complements résumé 10, structure 10.
- **Readiness** (`scoring.ts readiness`) is separate from scores: structure,
  parsing, page target, export checks, unsupported claims, contradictions,
  pending confirmations and analysis currency. Mandatory qualifications the
  records do not support are listed as genuine gaps, never as fixes.

The weights are initial design hypotheses, not validated against hiring outcomes.

## 4. Data, caching and states

No schema migration. Results live in existing tables:

- **Generation** → `workflow_runs` (`task = tailor_resume`, payload
  `engine: "intel"`, `mode`), result `{ proposal, baseVersionId, intel: GenerationIntelMeta, usage }`.
  The proposal box shows the strategy and measured pages.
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
matches, every selected recommendation is auto-applicable, and the selection
has no conflicts. It then creates a new immutable version (`source =
ai_proposal`) and records `intel:applied:<checkId>`. Undo restores the
previous version as a new version. Otherwise the action fails with
`version_conflict` and changes nothing.

## 6. Server intents (`studioAction`)

| Intent | Fields | Effect |
|---|---|---|
| `intel_generate` | `applicationId`, `baseVersionId`, `mode`, optional `instruction` | queue generation |
| `intel_review` | `applicationId`, `artifactId`, `mode` | queue résumé review (cache hit = no call) |
| `intel_apply` | `checkId`, `rec` (repeated) | new résumé version |
| `intel_letter` / `letter` with `mode` ∈ quick, professional, deep | tone, length, instructions, `resumeVersionId` | queue letter generation |
| `intel_letter_review` | `applicationId`, `artifactId`, `resumeVersionId`, `mode` | queue letter review |
| `intel_letter_apply` | `checkId`, `rec` | new letter version |

## 7. Frontend contract (for the redesign)

`loadWorkspace(...).resume.intel: ResumeIntelView` =
`{ checkId, state, review: ResumeIntelResult | null, stale, ats, overall, readiness, pages: { count, target, basis }, error, applied, defaultMode }`.
`ats` is always present (deterministic, computed on load from the stored
document with no model call). `review` is null unless current.
`loadWorkspace(...).letter.intel: LetterIntelView` =
`{ checkId, state, review: LetterIntelResult | null, stale, error, defaultMode }`.
The panels are presentation only and can be replaced without touching `lib/intelligence`.

## 8. Tests and benchmark

- Unit: `lib/intelligence/intelligence.test.ts` (job interpretation, OR-groups,
  ATS engine, evidence pack, operations and conflicts, aggregation, unify, fact
  guard, readiness, cache keys, model allocation, letter checks, pipeline with
  fake providers, including call counts and malformed output).
- DB: `tests/db/intelligence.db.test.ts` (queued review → cache hit with no
  call → view → apply → `version_conflict` → stale view → cross-user refusal).
- Benchmark: `scripts/intel-benchmark.mts` (synthetic fixtures; legacy one-call
  tailoring vs. the 2.0 pipeline; optional reviews, stability, letter, Deep, and
  external reference résumés as `ResumeContent` JSON; writes `results.json`,
  `summary.md` and a blind A/B folder). Results are in `docs/benchmarks/`.
