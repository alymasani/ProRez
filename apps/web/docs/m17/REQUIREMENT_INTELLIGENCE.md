# Requirement intelligence and final composition corrections (M17, 2026-12-07)

Scope: correct requirement matching end to end, replay the full and lean writer outputs offline (0 model calls), investigate
capability-level relevance, make the smallest defensible skills correction, prepare (not run) a consolidating writer
instruction, diagnose the ATS-96 plateau, and ground the efficiency recommendations. No model call, no production change,
no commit. POLICY_V2 (production default) and POLICY_V3 (experimental) stay separate.

## 1. Rendered documents (offline replays, POLICY_V3, corrected matching)

Run directory: `docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/lean/2026-12-07T06-45-38-338Z/rematch/`

| Document | PDF / text | Pages | Fill | Fact-guard blocking |
|---|---|---|---|---|
| Full writer (run 2 output), corrected | `matching-skills/full-ref/resume.pdf`, `resume.md` | 1 | 0.970 | 0 |
| Lean writer (lean run output), corrected | `matching-skills/lean/resume.pdf`, `resume.md` | 1 | 0.990 | 0 |
| Same, skills revision off (ablation) | `matching-no-skills/{full-ref,lean}/` | 1 | identical documents | 0 |

`rematch.json` in each directory holds every before/after figure below. The lean run's own artifacts are untouched.

**Replay method.** The corrected matching changes the writer prompt's `relates="R2:direct"` annotations, so the journaled
requests no longer hash-match. The replay therefore pins run 2's 40 units in run 2's order (aliases U1..U40 stay valid) and
feeds each journaled writer output through `staleReplayStep`, recording both hashes (`identical: false` for both, as
expected). Corrected retrieval, run unpinned, selects **the same 40 units**, so pinning hides no retrieval change.

## 2. Confirmed root causes

1. **Requirement terms mixed four roles and any one of them was treated as a direct match.** The interpretation for R2
   ("designing, developing, and launching backend systems at scale") lists terms `internship experience, designing,
   developing, launching, backend systems, at scale`. `mapText` gave full direct credit to any single literal term, so the
   Eleet bullet "**Developing** a C# desktop app…" was a *direct, satisfied* match for an essential backend-at-scale
   requirement (U 0.50 against UKF's 0.26). Other requirements carry evaluative words as terms ("clear", "easily
   understood", "well tested", "speed and quality").
2. **The same defect reached upstream and the ATS.** Retrieval relevance, R/U, objective discoverability, the contextual
   ATS literal check (`validateContext`, `contextualAts`) and its terminology score all used the raw terms.
3. **Requirement constraints were invisible.** "At scale" was only a term; nothing distinguished "a REST API" from "a backend
   at production scale", and nothing could credit evidence that shows scale in other work (the static-fire million-point
   pipeline).
4. **Found while testing the fix:** treating a token equal to a taxonomy concept id as that concept made "systems" in
   "backend systems" / "distributed systems" the systems-programming concept, which would have matched a C++ SPI driver to R2
   and R4. A scale signal that accepted any count ("over 1,000 records") would have credited trivial numbers. Both are fixed
   before the replays below.

ATS-1 (`atsCompatibility`) is concept-based and was not affected by generic verbs.

## 3. Corrections (one rule shared by composition and the contextual ATS)

`lib/intelligence/requirement-terms.ts`: English-level vocabulary, no per-posting list.

| Term role | Examples | Can establish a match? |
|---|---|---|
| substantive, strong | `backend systems` (core `backend` is a concept), `distributed systems` (two content words), `AWS` / `Amazon Web Services` (taxonomy aliases), `REST APIs` | yes: direct |
| substantive, weak | one unknown word: `downtime`, `well tested` → `tested` | at most contextual |
| constraint | `at scale`, `production`, `low latency`, `real time`, `high availability` | never as a term; becomes a requirement constraint |
| activity / generic / evaluative | `developing`, `internship experience`, `clear`, `easily understood` | never |

- **Matrix v2** (`req-matrix-v2`): `terms` holds substantive terms only; `sourceTerms` keeps the posting's terms for display
  and for the writer prompt (unchanged wording); `constraints` lists the constraint families; `kind` is carried through.
- **`mapText`** keeps direct / accepted_alternative / contextual / transferable / mention_only:
  - a strong literal match that does not show the requirement's constraint is **contextual**, with `unmet: ["scale"]`;
  - a weak literal match is contextual;
  - evidence that shows a constraint in other work (≥100k magnitudes, millions, GB/TB volumes, "large datasets") is
    **transferable** with basis `constraint`;
  - transferable evidence is dropped for essential `technology`, `certification`, `education`, `experience_years` and
    `eligibility` requirements.
- **Objective:** a match with unmet constraints is reported as `partial`, never `satisfied`.
- **Contextual ATS:** the literal-downgrade checks and the terminology score use substantive terms only.

## 4. Regression tests (`lib/composition/requirement-matching.test.ts`, 17 tests; full suite 1,094 pass, tsc and eslint clean)

All six requested cases pass:
- **desktop app vs scalable backend:** developing a desktop app is no match for "scalable backend";
- **Python vs distributed systems:** Python alone is no match for "distributed systems";
- **REST API:** a REST/Flask backend matches R2 as contextual, with `unmet: ["scale"]`;
- **large datasets:** 2 million IMU measurements are transferable evidence (basis `constraint`);
- **mentoring interns:** this is not internship seniority;
- **mandatory technologies and credentials:** transferable evidence never satisfies a mandatory Kotlin requirement or a
  certification, while the same evidence still transfers to a responsibility.

Added tests:
- a C++ driver is neither backend nor distributed-systems evidence;
- a real "backend services handling 5 million requests" bullet stays **direct**;
- term roles keep aliases and multi-word concepts;
- the scale signal ignores "over 1,000 records" and "2 m" (minutes).

## 5. Offline replay results (0 calls, POLICY_V3)

| | Full before | Full after | Lean before | Lean after |
|---|---|---|---|---|
| R2 (backend at scale) | satisfied 0.8 | **partial 0.8** (scale unmet) | satisfied **1.0** (Eleet, direct) | **partial 0.8** |
| F / C / A | 46.30 / .524 / .413 | 45.74 / .524 / .392 | 45.64 / .528 / .404 | 45.40 / .514 / .411 |
| Bullets (exp + proj) | 14 (10+4) | 13 (9+4) | 14 (8+6) | 14 (9+5) |
| Entries | SOAR 5, ATCO 5, Cinema 2, Fridge 2 | SOAR 5, ATCO 4, Fridge 2, Cinema 2, +Awards | SOAR 4, ATCO 4, Cinema 2, Fridge 3, **Eleet 1** | SOAR **5**, ATCO 4, Cinema 2, Fridge 3 |
| UKF / apogee on page | yes | yes | **no** | **yes** |
| Static-fire on page | no | no | no | no |
| Skills | 4 rows / 16 | unchanged | 4 / 16 | unchanged |
| Skills repeated on tech lines | 12 | 12 | 14 | 12 |
| Fill | 0.954 | 0.970 | 0.978 | 0.990 |
| Fact-guard blocking | 0 | 0 | 0 | 0 |
| ATS-1 | 96 | 96 | 96 | 96 |

**Requirement matches that changed (both arms, run 2's 40 units):**
- Eleet desktop app: R2 → none.
- Gained R2:
  - Flask REST API, Flask load-cell backend, the Node.js-backed fridge service and the backend tests: contextual, scale
    unmet;
  - Spring Boot checkout: taxonomy, contextual;
  - ATCO memory 2–3 GB and the static-fire million-point pipeline: transferable, constraint.

**Selected and omitted:**
- **Lean:** the Eleet bullet is gone. The UKF/apogee bullet takes its place, and SOAR gets the full calibration and
  load-cell variants.
- **Full:** the calibration bullet becomes its compact variant and the ATCO "Power BI dashboard in two days" bullet drops.
  The freed space goes to the verified Awards row; Cinema and Fridge swap order.
- **Static-fire:** it is on neither page.

The skills revision changed nothing (section 7).

## 6. Capability-level relevance (investigation)

| Source | What it carries | Used today? | Finding |
|---|---|---|---|
| Requirement constraints (new) | scale / production / performance / realtime / reliability | yes, as unmet and transferable | The only signal that finds static-fire for R2 |
| ATS context AI matches | 25 matches (5 direct, 15 contextual, 5 transferable) | yes; direct downgraded unless literal | **No match at all** for UKF or static-fire: its semantics would not rescue them |
| ATS context `roleSummary` | "reliable, performant, scalable systems for its payments business" | no | It names the same constraint families. It is a job-level capability profile that could weight constraints; it is not candidate evidence |
| Writer archetype (`a`) | performance / data / algorithm / … per candidate | no (not read by scoring) | Self-labelled by the writer; not evidence |
| M16 structured facts | metrics with units | prompt only | Could feed `showsConstraint` with units already parsed; the text regex works for now |

**Why static-fire still loses.** Coverage is the maximum per requirement. R2 already has a contextual 0.8 match, from REST
APIs with scale unmet, so a transferable 0.35 match adds 0 to C, even though it is the only evidence of the unmet
constraint. Exact qualification and broader relevance are already separate relationships. What is missing is that
**constraint coverage is not scored separately from object coverage**.

A defensible mechanism keeps one evidence architecture and changes one scoring rule (a hypothesis, not implemented). Score
a requirement with constraints as object coverage combined with constraint coverage, for example
`max(object) × (1 − k) + k × max(constraint shown)`. Then a page that shows both "REST backend" and "million-point data"
covers R2 better than either alone. This replaces the professional-floor workaround for capability relevance, but it is a
scoring change and needs its own controlled evaluation. Weights were not changed here.

## 7. Skills (smallest defensible correction)

Implemented in `reviseSkills` in `pipeline.ts`. It runs only when the policy values skills, so it is V3 only: V2 gives
skills zero value and is untouched. Ablation: the `skillsRevision: false` option.
- **Re-rank against the page:** after the provisional entry selection, skills are re-ranked against the page's bullets and
  tech lines. Skills already on the page are discounted, except evidence-backed skills that an **essential** requirement
  names.
- **Candidates:** every count whose estimated height fits within the original section is tried; the page bounds the count,
  not a fixed n.
- **Acceptance:** a configuration replaces the original only when it adds strictly more **posting-named** value.
- **Render check:** the final render verifies the result and reverts on overflow, before any bullet is dropped.

**Measured on both documents: no revision.** The posting-named skills the record supports (Python, MySQL, AWS) are already
shown, and Kotlin and Kubernetes are unsupported. So no allocation adds value and the section stays as it is.

The first version also counted role-family "affinity" and swapped in MVVM, WinUI 3, Prophet, Salt Edge, Hamcrest and
Adobe Analytics. That was padding that scored higher at equal estimated height, so it was rejected and is now covered by
a test. The 12 skills repeated on technology lines are a redundancy, not lost value; removing them would need a format
decision, not a score.

## 8. Writer consolidation (prepared, not run)

**Contract.** `lean-merge`: prompt `m15-writer-lean-v2`, lean schema, its own cache key.

**Conflict resolved.** The current bank rule "For every unit write one standard candidate" is replaced with: consolidate
first. When units of the same entry are complementary mechanisms of one accomplishment (the system, the method that makes
it work, the result it enabled), write one standard candidate that cites every unit. A single-unit standard is kept only if
the unit also stands alone. The rule forbids merging across entries, merging unrelated work to save space, and dropping a
number to fit a merge.

**Test.** A unit test asserts the change is only this rule.

**Plan.** `affirm-lean.ts plan-merge` (0 calls) writes `docs/m17/AFFIRM_PLAN_LEAN_MERGE.{md,json}`:
- plan hash `afe7980aff1408c2`;
- request hash `e66e849ca63fc7fa`;
- est. input 19,365 tokens (the estimator ran 12% high on the lean run, so about 17.3k is expected);
- reserve 4,500 output tokens (the lean run used 3,997, above its 3,000 reserve).

No run mode exists yet.

**Proposed next experiment (minimum spend).**
- **The call:** one call, GPT-6.2 Sol Medium, 1 attempt, ≤20k in / ≤6k out, no repair, retry, fallback or critique.
- **Inputs:** the same inputs, corrected matching, POLICY_V3.
- **Success criteria:**
  - the static-fire mechanisms (pipeline + averaging + chunked retrieval) arrive as one cited candidate;
  - UKF stays on the page;
  - no fact-guard finding;
  - one page.
- **Comparison:** against the two replays above.

Do not run it until the constraint-coverage question (section 6) is decided. Otherwise a merged static-fire bullet would
still be scored 0 marginal coverage and could lose for the same reason.

## 9. ATS-96 diagnostic (read-only)

| Document | ATS-1 | mandatory | preferred | skills | parsing | structure | exp/edu | Contextual ATS (mandatory, terminology) |
|---|---|---|---|---|---|---|---|---|
| A (M14B) | 96 | – | – | 88 | 100 | 100 | 100 | 54 (35, 17) |
| C run 2, v3, v4, full-ref, lean, both replays | 96 | – | – | 88 | 100 | 100 | 100 | 60 (48, 17) |
| Probe: A with **all bullets removed** | 90 | – | – | 88 | 86 | 93 | 100 | 35 (0, 17) |
| Probe: education + skills only | 78 | – | – | 75 | 66 | 83 | 100 | 29 (0, 17) |

**Cause: a narrow definition, plus saturation.**
- **No qualifications parsed:** ATS-1's deterministic interpreter parsed **zero** mandatory and preferred qualifications
  from Affirm's posting. The posting is written as responsibilities, and ATS-1 counts only `skill`, `experience_years`,
  `education`, `certification` and `coop_enrolment` kinds. The two heaviest categories (40 of 100) drop out.
- **Two skill slots:** what remains is two skill slots (Python, AWS). Every document shows Python in a bullet and AWS only
  in skills and the certification, which gives (1 + 0.75) / 2 = 88. The rest is parsing, structure and recognition, which
  every template passes.
- **Ruled out:** weighting, keyword matching and master-evidence leakage. ATS-1 reads only the document; the master is used
  only to deduct unsupported claims.
- **Compatibility, not suitability:** the score measures compatibility, and it is saturated by layout.

**Not suitable for comparing these documents.** A page with no bullets scores 90. The contextual ATS does discriminate
(54 vs 60; mandatory 35 vs 48), but it gives the same 60 to every C variant. Its matches are fixed per evidence unit, and
all variants show the same key units. Use requirement status (`perRequirement`) and the per-document markers for document
comparison, not either ATS number.

## 10. Efficiency

**Job-only interpretation split.**
- **Current cost:** the ATS context call is one request per job and evidence version: 18,492 in / 4,591 out / 88 s.
- **What needs evidence:** its interpretation part (20 requirements with kinds, terms, alternatives and the role summary)
  needs only the posting. Its matching part (25 matches) needs the ~17k-token evidence pack.
- **Existing reuse:** `interpretationKey` (job + model) already reuses the interpretation, but the evidence pack is still
  sent each time.
- **Recommendation:** interpret once per job hash from the posting alone (about 1.5–2k in), and let code matching do the
  candidate side. Code matching is now term-role and constraint aware, and the AI found no unit that code missed for the
  contested requirements.
- **Benefit:** on regeneration and evidence edits, not on the first run, where it adds one small call. **Hypothesis:**
  measure AI-only matches across the benchmark set before removing AI matching.

**The 40-unit retrieval cap: keep it.**
- **Not binding here:** 41 units are eligible and 40 retrieved; one is excluded by the bound, and 25 others by
  verification status.
- **Low ranks matter:** units used on run 2's page came from ranks 1–16, but UKF, on every V3 page, is **rank 29 with
  retrieval utility 0**. Static-fire is rank 31.
- **Conclusion:** retrieval utility does not predict post-writing value. Cutting at the used ranks would have discarded the
  best SOAR bullet, so lowering the cap would discard valuable evidence early.

**The 55-accomplishment ATS pack cap: binding, and it drops relevant evidence.**
- **What it drops:** 68 accomplishments are eligible and 13 are dropped. They include the JUnit/Hamcrest tests (R8 asks
  for "well tested"), Docker containerization, Spring Security CORS/CSP and the PostgreSQL inventory store.
- **Recommendation:** replace the count cap with a token budget (about 1.3k tokens, +7%, to include all 68 here). Better,
  make the cap unnecessary through the job-only split above.

## 11. Classification

**Confirmed defects (fixed):**
- generic, activity, seniority and evaluative terms established direct matches (composition, retrieval and contextual ATS);
- constraints were not represented, so "satisfied" was overstated (R2);
- token-equals-concept-id treated "systems" as a concept;
- the scale signal accepted trivial counts;
- the skills revision padded with affinity-only tools (caught before acceptance).

**Architectural limitations (not fixed):**
- coverage is a per-requirement maximum, so constraint evidence adds nothing beside a contextual object match (static-fire);
- ATS-1 cannot score postings written as responsibilities;
- the contextual ATS is identical across variants that show the same units;
- the writer's archetype is unused;
- retrieval utility does not predict written value.

**Optimization hypotheses (unmeasured):**
- constraint-aware coverage (section 6);
- the job-only interpretation split;
- a token-budgeted ATS pack;
- the lean-merge contract.

**Future product requirements:**
- a document-comparison measure that is not saturated (requirement status plus markers);
- a format decision on repeating skills on technology lines.

## 12. Effect on production code paths

The matching rules are shared code. Once deployed, they change:
- contextual ATS scores: terminology uses substantive terms, and the literal check uses `mentionsTerm`;
- the M15 composition matrix key: `req-matrix-v2` invalidates cached matrix-keyed results.

M15 remains flag-gated (default off). POLICY_V2 stays the default, and the skills revision is inactive under it. Nothing
was deployed, no database was written, and no model was called.
