# Critique validation, Stage 1: results (Affirm, Direct V2.1; separate vs combined)

Run 2026-12-09 20:54:47–21:02:00 UTC under approval hash `82376f37fd5db7ee`. Before the run, the implementation fingerprint was
re-verified as `d34714b6a799b099` (0 calls). GPT-6.2 Sol, medium effort, through Codex. Exactly 3 calls were made: no retry,
repair or fallback. All flags stayed at their defaults and nothing was committed. Raw responses and results are in
`private/affirm/critique/2026-12-09T20-54-50-709Z/`: `responses/` (raw text, sha-verified), `separate.json`,
`combined.json`, the draft `ledger.json` and the attempts file.

**Outcome: stop.** Both arms failed the reference expectation in the same way, and combined failed three of the five
comparison criteria. Stage 2 is not proposed.

## 1. Usage per call

| Call | Request hash | Input | Cached | Reasoning | Output | Latency | Cap in / out |
|---|---|---|---|---|---|---|---|
| s1_ats: ATS context v2 | `8b5499997a30c1d9…` (as planned) | 19,369 | 0 | 674 | 6,604 | 121.8 s | 30k / 12k |
| s1_hm: HM review v3 | `c677519191ce6b7d…` (exact request 52,200 chars; the approved bound was 60,881) | 24,595 | 0 | 1,146 | 5,493 | 90.2 s | 34k / 10k |
| s1_combined | `97ffcd26bb23d849…` (as planned) | 26,062 | 0 | 1,720 | 12,414 | 216.7 s | 35k / 16k |
| **Total** | | **70,026** | 0 | 3,540 | **24,511** | 428.7 s | 99k / 38k |

- Output figures include reasoning.
- Wall time for the whole experiment was 7 min 13 s, including rendering and validation.
- The estimator ran 8–12% above actual input (ratio 0.88–0.92, consistent with the 0.89 calibration).

## 2. Codex allowance

**Not available.**
- Studio calls Codex with `codex exec --ephemeral --json`. That stream reports token usage, but not the 5-hour or weekly
  percentages, and it writes no session file.
- The only stored reading is from an interactive session on 2026-11-29 (5-hour 1%, weekly 0%, Plus plan). It is too old
  to use as a "before" value.
- No additional call was made to obtain a reading.
- The tokens above are the consumption figures.

## 3. Assessments side by side

| | Separate | Combined |
|---|---|---|
| Qualification match | **22** (14 requirements scored) | **30** (17 scored) |
| File compatibility | 100 | 100 |
| HM score | 71 | 73 |
| Overall | withheld | withheld |
| HM levels | 11 of 12 identical; credibility 3 vs 4 | |
| Reviewer verdict | `not_ready` | `not_ready` |
| Final verdict | `not_ready`, forced by 5 mandatory items | `not_ready`, forced by 6 mandatory items |
| Critical weakness | Fridge app omits its Python service (overstated: it is an omission) | No backend launched at scale in work or an internship |
| ATCO memory and latency result | Credited (strength) | Credited (strength) |
| Static-fire bullet | Not flagged | Not flagged |

Why Overall is withheld: the separate arm has no current hiring state in the harness, because the harness reads the
results directly rather than through the Studio read model.

**Reference expectation:** `ready` or `ready_after_fixes`, with no critical finding.

- **Both arms fail.** The cause is shared and comes from the design, not from the critique mode:
  - `ats-context-v2` makes almost every responsibility a **mandatory** requirement. Examples: "take ownership of your
    growth and seek feedback", "with team support, work on tasks", "collaborate proactively and discuss risks",
    "support on-call".
  - A résumé rarely demonstrates these. S7 then turns every unsupported or not-shown mandatory item into a blocking
    condition, which forces `not_ready`.
  - These responsibilities also drag the qualification match down to 22–30 on the document the human reviewer ranked
    first (8.3).
- **The separate reviewer was anchored.** Its verdict reason cites "flagged by the checks": call 1's requirement statuses
  reach the HM prompt.

## 4. Requirement-level differences

The harness's text matching aligned only 5 of the pairs, and its "mandatory satisfied without a match" check reads a
field that report objects do not have, so it raised 7 false alarms. Both are harness defects. The table below is a
manual semantic alignment of the 15 scored concepts (eligibility and background excluded).

| Concept | Separate | Combined | Agree |
|---|---|---|---|
| Job title as a requirement | required, satisfied | preferred, satisfied | Status yes; importance no. It should not be a requirement at all |
| Backend systems at scale (work or internship) | partial | partial | yes |
| Python or Kotlin | satisfied | satisfied | yes |
| Distributed-systems building blocks | in record, not shown | in record, not shown | yes |
| AWS, MySQL, Kubernetes ("technologies like") | satisfied | satisfied | yes |
| Problem → solution across components; clear, tested, extensible code | one compound requirement, partial | split into two: satisfied + partial | no (different decomposition) |
| Large codebase / debugging others' code / code review | one compound requirement, unsupported | three requirements, all unsupported | Status yes; one blocker becomes three |
| Ownership of growth, seek feedback | in record, not shown | partial, credited from the AWS certification | no. Combined over-credits |
| Verbal and written communication | partial | partial | yes |
| Work on team tasks with support | in record, not shown | satisfied | no |
| Collaborate proactively, discuss risks | in record, not shown | in record, not shown | yes |
| Balance speed, quality and uptime | partial | partial | yes |
| Team community (preferred) | unsupported | partial, from the AWS certification | no. Combined over-credits |
| Operations metrics and on-call | partial (SharePoint maintenance, contextual) | unsupported (same unit graded transferable, worth 0 for mandatory) | no |
| Residency (eligibility) | unresolved | unresolved | yes |

- Agreement is 10 of 15 (67%), below the 85% criterion.
- Most disagreements come from two independent interpretations of soft responsibilities: one model's decomposition
  against another's. A single sample cannot separate that from the critique mode.
- **Compound handling worked as designed.** "Backend at scale" stayed partial because no single unit showed all four
  parts.
- Defect: `coverage.lostInRewrite` also lists facets that another match still shows, e.g. combined "problem → solution".
  That produces a misleading "detail lost in the rewrite" finding.

## 5. Recommendations

| | Separate (3) | Combined (2) |
|---|---|---|
| Fridge app: show the Python/OpenCV service → Node.js → GPT-4 and keep the tests | yes (high, missing evidence) | yes (high, missing evidence; bundled with the WeSave rewrite) |
| ATCO "delivered a Power BI dashboard for another team in two days" + WeSave merge + drop the co-op line | yes (high) | no |
| Clarify a feedback or stakeholder trade-off example | yes (no edit; an action question) | no |
| Cinema checkout sequence and account linkage | no | yes (medium, writing) |

- **Grounding:** every proposed edit quotes or condenses its cited units (verified verbatim against the evidence). Team
  framing is kept ("for a team app", "on a team project"). There are 0 fact-guard findings and 0 invented claims.
- **Actionability:** every edit is applicable, carries trade-offs and stays within the page budget.
- **Defects:**
  - Separate's question-only item is classed `writing`, not `needs_clarification`. It has no operations and no
    confirmations, and the classifier only looks at confirmations.
  - Separate's trade-off text points to "recommendation 1" when it means a different item.
  - Combined bundles two unrelated edits, fridge and WeSave, into one recommendation, so they cannot be selected
    separately.
- **Duplication:** none within an arm. Across arms the main finding (fridge service) is identical.
- **Gaps:**
  - Both arms label them "no supporting evidence in your record" and attach no edits. Residency is marked unresolved.
  - Reviewer and ATS gaps overlap: "codebase/debugging/review" appears twice in each arm. The gap list needs
    deduplication across sources.

## 6. Comparison criteria (plan §4)

| Criterion | Result |
|---|---|
| Combined finds every valid critical or major finding the separate arm finds | **Not met, pending your validity judgement.** Combined misses the SOAR/ATCO cross-team visibility point and the feedback point (both major in separate), and the ATCO omission |
| False positives: combined ≤ separate + 1, none critical | Pending the ledger. Both arms have one critical item that the reference says should not exist |
| Requirement status agreement ≥ 85% | **Fail: 67%** |
| HM levels ±1 on ≥ 10 of 12, same verdict | **Pass: 12 of 12, same verdict** |
| Combined ≤ 180 s, ≤ 12k output, total tokens below separate | **Fail on latency (217 s) and output (12,414).** Pass on total: 38,476 vs 56,061 (−31%) |
| Reference expectation (`ready`/`ready_after_fixes`, no critical) | **Fail, both arms** |

## 7. Why this is not a fair separate-versus-combined comparison

1. **Different HM inputs.** The separate HM received 24 code-computed requirement-status lines from call 1. The combined
   HM received no statuses: it wrote its own interpretation in the same response.
2. **Different evidence packs.**
   - Separate ATS: the ATS pack.
   - Separate HM: the review pack, retrieved against the job text.
   - Combined: one pack with up to 40 projects, retrieved against the posting text.

   The alias spaces and the evidence shown differ.
3. **One sample per arm.** Differences in how soft responsibilities are decomposed look like ordinary variance between
   runs, not a mode effect.
4. **Output size.** The combined output includes 5 background requirements and long explanations that the separate HM
   output does not have to carry. This inflates its output tokens and latency.
5. **Harness defects** (§4) required a manual alignment.

## 8. Estimated full Studio workflow

Measured values except where marked. Generation figures come from the Affirm cross-role V2.1 call: 20,969 in /
5,114 out / 75 s.

| Step | Separate | Combined |
|---|---|---|
| Generation (Direct V2.1; one optional fill pass not counted) | 21.0k / 5.1k / 75 s | 21.0k / 5.1k / 75 s |
| Initial critique | 44.0k / 12.1k / 212 s (2 calls) | 26.1k / 12.4k / 217 s (1 call) |
| Apply recommendation | 0 calls | 0 calls |
| Reassessment (interpretation cached) | ≈ 24.6k / 5.5k / 90 s (HM only) | ≈ 25k / 5.5k / ~90 s (critique without the ATS block; estimate) |
| **Total** | **≈ 89.6k in / 22.7k out, 4 calls, ≈ 6.3 min of model time** | **≈ 72.1k in / 23.0k out, 3 calls, ≈ 6.4 min** |

- The résumé appears after about 75 s in both workflows.
- Billing is through the ChatGPT plan allowance, so there is no per-token charge. An allowance percentage cannot be
  estimated (§2).

## 9. Ways to reduce prompt duplication (not implemented)

1. **Order prompts for caching.** Every call showed 0 cached input. Putting the stable parts (system text, rubric,
   posting, evidence) before the document, while keeping the "read the page first" instruction, could make
   reassessments mostly cached.
2. **Separate path.** The posting and evidence are sent twice (ATS call, then HM call). The HM could receive a compact
   per-requirement summary (mandatory and not shown only) instead of 24 status lines plus a second full evidence pack.
   This would also reduce anchoring.
3. **Rubric.** The full 12×5 anchor text, about 7k characters, goes into every HM call. Sending anchors for levels
   1/3/5 only, or a versioned short form, needs a quality check.
4. **Combined output.** Background items can be dropped from the model output (code never scores them), and
   explanation lengths can be capped. This targets the 12k output and 180 s criteria.
5. **Evidence pack in combined.** The 40-project ceiling can be reduced to the retrieved relevant set.

## Fixes needed before any re-test (not implemented; owner decision)

- Soft-skill and process responsibilities should not be mandatory screening requirements: they should not block and
  should not count toward qualification match, or should count only with a low weight. Blocking should come only from
  mandatory *qualifications*. The job title should never become a requirement.
- The separate HM should receive no "not shown" statuses for those responsibilities.
- `lostInRewrite`: exclude facets that another match still shows.
- Classifier: a recommendation with no operations and only an action belongs in `needs_clarification`.
- Gaps: deduplicate ATS and reviewer gaps for the same requirement.
- Harness: align requirements semantically (or by posting-span overlap), and fix the "satisfied without a match" check.
