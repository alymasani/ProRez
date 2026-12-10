# Critique corrections after Stage 1: results (2026-12-09; 0 model calls)

Stage 1 stopped because requirements were misclassified, which produced wrong blockers. The reviewer was also anchored by the ATS statuses, and several recommendations had defects. This document records the corrections, the regression results, a replay of the saved Stage 1 responses through the corrected code, and the plan for a targeted two-call validation (Stage 1b). Separate critique stays the default. Combined critique stays experimental and deferred. No flags changed. Nothing is committed.

## 1. What changed

### Requirement interpretation

The prompt and rubric for the ATS context are now `ats-context-v2.1`.

- **Categories.** Each requirement has one category:
  - eligibility
  - mandatory qualification
  - core (technical) responsibility
  - professional behaviour
  - preferred qualification
  - background

  Code maps the category to importance. The model no longer sets importance or `derivedFrom`.
- **No job-title requirements.** Code drops any requirement whose text equals the job title (`validation.droppedTitle`).
- **Grouping.**
  - Each expectation is one requirement. Compound parts become facets, never separate requirements.
  - Alternatives ("like", "such as", "or") form one requirement.
- **Behaviours.**
  - Professional behaviours are assessed in the preferred group. They never count as mandatory, and they never block.
  - Code drops any behaviour or responsibility match that comes from an education, certification or training record, or from a skills-list name (`validation.droppedInference`). This removes the Stage 1 inference from the AWS certification.
- **Legacy lists.** Stage 1 requirement lists are mapped by `categoryOf` so they can be replayed. A behavioural phrase with no technical words becomes a behaviour.

### Statuses and readiness

The schema and scoring code are unchanged (`ats-engine` statuses), with two additions:

- **Assessments.** Each requirement now also gets one of six assessments:
  - demonstrated
  - partial
  - transferable
  - supported but omitted
  - unknown ("no evidence found", which is never proof of absence)
  - confirmed unmet
- **Confirmed unmet.** Only an eligibility requirement can be confirmed unmet, and only when a quote from a record that resolves contradicts it.
- **Blockers.** Three conditions block readiness. Each is an independent safeguard:
  - fact-guard blocking findings
  - a text-extraction failure
  - confirmed unmet eligibility
- **Risks.** Mandatory qualifications and core duties that are omitted, transferable, partial or unknown become non-blocking **qualification risks**, worded by what is known. Unresolved eligibility is also a risk. The panel shows risks as an amber list.
- **Score weights.** No rubric weight changed.

### Hiring-manager independence

The prompt is now `hiring-review-v3.1`.

- **What the reviewer receives.** It gets:
  - the full posting
  - the résumé
  - the evidence
  - layout metrics
  - document-level file findings only (parsing, structure, integrity)
  - the fact guard
- **What it no longer receives.** Requirement statuses, the file-compatibility score, the keyword list and readiness. Checks are built from the deterministic report, so the request is byte-identical with or without an ATS context. This was verified on real data (§4).
- **Verdict rule.** The verdict never blocks on behaviours or on qualifications that have no record evidence; those go into `uncertainty`. The reviewer also never infers behaviours from credentials.
- **Unification.** Findings are unified after both assessments.

### Recommendations

The engine is the same (`unifyRecommendations`):

- **Clarifications.** A recommendation with no edit counts as a clarification, not a writing fix, if it does any of these:
  - asks the owner something
  - has the issue type `missing_context`
  - is a check, verify or confirm request
- **Bundles.** A reviewer bundle that touches several targets is split into one recommendation per target: an entry, the skills list, the summary or the section order. Each part can be selected alone, and the trade-off text names its sibling parts. Blocking indexes map to every part.
  - The prompt also asks for one change in one place.
  - It asks for an omitted accomplishment only when that beats what it would displace.
- **Duplicate gaps.** Gaps that the ATS and the reviewer both raise are merged when they share stemmed tokens: at least two, or at least half of the shorter gap's.
- **Lost in rewrite.** A facet is flagged as lost in the rewrite only when no other unit on the page shows it.
- **Unchanged.** Provenance, evidence references, operation validation and conflict detection all stay as they were.

### Evaluation harness

`lib/benchmark/critique-compare.ts`:

- **Alignment.** `alignRequirements` replaces exact-text matching, which paired only 5 of 19 requirements in Stage 1:
  - It matches many to many by containment of stemmed tokens (text, terms, alternatives, facets).
  - It labels each aligned group as one of: same, a **status difference**, or an **interpretation difference** (different segmentation or category). Interpretation differences are left out of the status-agreement rate.
- **Check fixed.** `mandatorySatisfiedWithoutEvidence` replaces a check that read a field that does not exist.
- **Reference for Affirm.** The Affirm reference now holds observations, not a target verdict.
- **Fixture.** `lib/benchmark/fixtures/stage1-affirm-requirements.json` stores both Stage 1 requirement lists, sanitized to posting text and the statuses code assigned.
- **Manual alignment.** None. Every aligned pair comes from the code.

### Cache invalidation

The prompt and rubric ids are part of the cache keys:

- `hiring-review-v3.1`
- `ats-context-v2.1`
- `resume-critique-v1.1`

An interpretation stored as `ats-context-v2` is no longer treated as current, so its qualification shows as unavailable until it is re-interpreted.

### Harness defect found and fixed: shared renderer

The critique CLI shared one Chromium renderer, and `measurePages` closes the renderer after each use. Every render after the first therefore fell back to the layout estimate. The CLI now hands out a handle whose close does nothing.

Consequence for Stage 1: the live HM and combined requests carried *estimated* rather than measured layout lines. Their text was still consistent with their planned hashes. Production creates one renderer per call and is not affected.

## 2. Regression results

| Suite | Result |
|---|---|
| `tsc --noEmit` | clean |
| eslint | 6 errors, all pre-existing, in committed `scripts/affirm-*.cjs`, which were not touched |
| Unit (`npm test`) | 1,182 of 1,183 pass. The one failure is the frozen M15 `m16i.test.ts` composing case, which times out at 5 s under full-suite load and passes on its own (14 of 14). |
| New: `critique-corrections.test.ts` | 25 pass |
| Updated: `critique-compare.test.ts` | 19 pass |
| Updated: `critique-v3.test.ts` | 21 pass |
| DB (`test:db`, 5433) | 286 pass, 5 skipped, 1 load flake (`board-reliability` concurrent registration, an area not touched), which passes on its own twice. `m17-studio-critique.db.test.ts` passes 5 of 5. |
| e2e, DB (default flags) | 156 pass, 74 skipped |
| e2e, M17 Studio spec (flags `direct-v2.1` + `v3`, desktop) | 1 pass, covering generate → critique failure → retry → panel → apply → reassessment → compare → approve → export |
| e2e, fixtures | 124 pass, 106 skipped |

The §6 items map to tests:

| §6 item | Test |
|---|---|
| Unknown vs confirmed-unmet eligibility | 3 tests (unknown, grounded, ungrounded) |
| Missing behavioural evidence | 1 test (preferred group, no gap, no risk, no blocker) |
| Credential inference dropped | 1 test |
| Compound backend-at-scale | 1 test |
| Technology alternatives | 1 test |
| Independent hiring manager | 3 tests (no statuses, scores or keywords; requirement-specific findings excluded; identical hash with a context) |
| Recommendation classification | 2 tests |
| Independent selection (split, and no split within one entry) | 2 tests |
| Cross-review dedup | 2 tests |
| Whole-document evidence preservation | 1 test |
| Readiness blockers and risks | 3 tests |
| Cache invalidation | 3 tests |
| Stage 1b orchestration | 3 tests (two calls; ATS failure still sends HM; hash refusal) |
| Replay provider | 1 test |
| Fixture alignment and legacy mapping | 6 tests |

## 3. Replay of the saved Stage 1 responses (0 calls)

Command: `node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts replay-corrections <Stage 1 dir>`. Output: `<dir>/replay-corrections.json`.

The saved reviews were written *with* ATS statuses, so the reviewer's own verdict (`not_ready`) is still anchored. Replay measures the deterministic corrections only. The ATS blocks predate the v2.1 schema and are mapped by `categoryOf`.

| | Separate, before → after | Combined, before → after |
|---|---|---|
| Blocking conditions | 5 → **0** | 6 → **0** |
| Qualification risks (not blocking) | n/a → 7 | n/a → 8 |
| Job title as a requirement | yes → removed | yes → removed |
| "Lost in rewrite" flags | 1 → 0 | 2 → 0 |
| Gaps listed | 5 → 3 | 8 → 6 |
| Recommendations | 3 → 5 | 2 → 3 |
| Qualification match | 22 → 26 | 30 → 25 |
| Reviewer verdict (saved, anchored) | not_ready | not_ready |

- **Lost in rewrite.** All 3 removed flags were facets that the same requirement shows on the page through another unit. This was checked against the saved coverage.
- **Gaps.** Duplicates merged (for example "Check for a documented codebase, debugging and review example" and "Comfortable navigating a large code base…"). Behaviours were removed from the gap list.
- **Recommendations.**
  - Separate: one 3-operation bundle split into 3 parts by entry, and "Verify a specific feedback … example" is now a clarification.
  - Combined: one 3-operation bundle split into 2.
- **Qualification match.** It changed because behaviours left the mandatory group, the job title was dropped, and the AWS-certification credit for behaviour was removed from combined R10.
- **Requirement alignment** (separate vs combined, new method, both times):
  - Status agreement went from 8 of 12 to 9 of 12, with 14 aligned groups and none unmatched.
  - Two interpretation differences remain: combined split "navigating a large code base, debugging others' code, and providing feedback" into three, and split "turn a simple problem into a solution…" into two.
  - Three status differences remain: the ownership/feedback behaviour, "work on tasks…" and "support operations…".

Remaining limitations, to be judged in Stage 1b:

- The legacy mapping is a heuristic. In v2.1 the model sets categories directly.
- One reviewer gap ("concrete codebase, debugging and review work") is still not merged with the three split ATS items, because the word overlap is below the threshold.
- The reviewer's anchored `not_ready` can only be tested with a new call.

## 4. Stage 1b: targeted validation plan (NOT approved; 0 calls made)

Two separate-critique calls on the same Affirm Direct V2.1 document, inputs and evidence as Stage 1. The plan checks pass: snapshot and eligible evidence identical, 63 units.

- **Approval hash:** `fc65b24b3468f02d`
- **Implementation fingerprint:** `4669c7cfdcb62a43` (git `7e2f6d1` plus uncommitted changes; 20 files)
- **Model:** codex gpt-6.2-sol, medium effort

| Step | Request | Request hash | Chars | Estimated input | Cap in / out | Output reserve |
|---|---|---|---|---|---|---|
| s1b_ats | Corrected ATS interpretation (`ats-context-v2.1`) | `2bd7f2187f1f678351b83694741d8e8459231b4f2b797a512ffde8c0d949ad6b` | 36,907 | 22,211 | 30,000 / 12,000 | 7,000 |
| s1b_hm | Independent HM review (`hiring-review-v3.1`, no ATS statuses) | `99ba6068ac150f71a5842d35b927f0888140c75c69286c55f5d4e28e29110a80` | 49,047 | 26,327 | 34,000 / 10,000 | 6,000 |

- **Budget.** 2 calls, 1 attempt each, with no retry, repair or fallback.
  - Ceilings: 64,000 input and 22,000 output, including reasoning.
  - Estimated input: 48,538 (about 43,200 after the ×0.89 calibration). Output reserved: 13,000.
  - Latency: about 3–5 minutes.
- **HM independence.** Using the replayed Stage 1 ATS output as a real context, the HM request hash is identical to the planned hash. At run time the request is recomputed and refused if it differs.
- **Run, only after approval:** `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=fc65b24b3468f02d node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run stage1b`
- **Evaluation**, against the posting, the document and the owner's human-review observations, with nothing hard-coded into prompts:
  - Are the categories correct, and is the job title absent?
  - Are behaviours non-blocking?
  - Is province residence unresolved?
  - Are the alternatives one requirement?
  - Is backend-at-scale judged as a single compound requirement?
  - Is the HM verdict and rationale independent, and does it credit the ATCO memory/latency result without flagging the static-fire bullet?
  - Is each recommendation selectable on its own, classified correctly, without duplicates and grounded in evidence?
  - What did each call cost in tokens and latency?

  There is no target score or verdict.
- **If any fingerprinted file changes, the approval hash changes.** Re-run `plan stage1b`.
