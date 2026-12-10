# Qualification scoring correction (qualification-v2) — results

0 live calls. The saved Stage 1 and Stage 1b responses were replayed through the corrected deterministic code. Frozen: Direct V2.1, the hiring-review-v3.1 prompt and rubric, the ats-context-v2.1 interpretation prompt, the independent HM review, the readiness separation, and the fact guard. Separate critique stays the default; combined is deferred.

## Formula (rubric `qualification-v2`, `lib/intelligence/qualification.ts`, constants in `QUALIFICATION_RUBRIC`)

```
qualification = Σ_g  W_g / Σ_live W  ×  mean(unit credit in g)  × 100
W: mandatory 30 (mandatory qualifications + core duties) · skills 20 (preferred technologies) · preferred 10 (other preferred qualifications + professional behaviours)
unit credit (best on-page evidence): direct 1 · contextual 0.75 · transferable 0.4 · mention_only 0.35 · named on page without validated work ("term") 0.35 · none 0
```

**Units.** A unit is one distinct capability:
- the facets of a compound requirement; otherwise
- one unit per alternative group and per strong technical term (two or more); otherwise
- the whole requirement.

Behaviours are never split by their wording. Because of this, one requirement with two facets, two separate requirements, and one requirement with two terms all score the same.

**Constraints.** A requirement-level constraint ("at scale") that no facet carries becomes one context unit. It is met only when the same role or project that shows another unit also shows the constraint. The capability keeps its own credit, so nothing is penalised twice.

**Status.**
- `satisfied` requires every unit at direct or contextual level and one piece of work showing all the capability units.
- If the parts are shown only in separate pieces of work, the status is `partially_satisfied`, with the note "no single piece of work shows them together".
- A name with no validated work never counts toward status.

**Duplicates.**
- Units with the same terms, or wording that overlaps by 80% or more (with the same constraints), count once, in the most important group, at the best credit either copy earned.
- Two facets of the same requirement merge only when their wording is redundant, never because they share a technology.
- The decomposition shows a duplicate at 0 points, with `duplicateOf`.

**Unknown** (no evidence anywhere):
- It is credited 0 for demonstrated coverage. It is not confirmed unmet, and it is never dropped.
- It is reported as `unknownShare`, the share of the headline weight resting on unknown units.
- Eligibility is never part of the score. Only a confirmed-unmet eligibility item can block.

**Not in the headline:**
- Generic wording similarity has been removed. Keyword discoverability is a separate diagnostic (category weight 0) covering only searchable terms: a taxonomy technology or domain concept, or a short term from a technology, domain or credential requirement. Alternatives count once.
- File compatibility stays independent.
- The overall score is still overall-v2 (0.4 × qualification + 0.6 × HM). It is withheld when qualification is unavailable.
- `QUALIFICATION_RUBRIC.id` is in the v3 review cache key, so reviews scored under the old rubric show as outdated. "Re-run review" replays the saved raw HM response by exact request hash. That request does not contain the rubric, so the re-run makes 0 provider calls.

### Why these numbers (not calibrated to any résumé)
- The credit levels are the existing evidence levels, now explicit: a named but undemonstrated item, or a mention only, earns about a third. Transferable evidence counts for less than half; it is recognised but is not a direct qualification.
- The old blanket 0.4 compound cap is removed. Incompleteness is now carried by the missing units and the context unit, which avoids a second multiplier.
- Group weights keep the existing ATS v2 proportions for mandatory, skills and preferred. Terminology's 27% weight is removed, not redistributed.

### Worked examples (all in `qualification.test.ts`)
1. Mandatory units [1, 0.75, 0] and preferred [0.4], skills empty: (58.3 × 30 + 40 × 10) / 40 = **54**. `unknownShare` 0.25.
2. "Python ETL at scale", with Python ETL shown but no scale: 2 units, Python ETL at 1 and the scale context at 0, giving 50. Status is partial; the capability is not "rewritten away".
3. "Python and PostgreSQL" as one compound requirement, as two requirements, or as one requirement with two terms: identical scores.

## Invariants (`lib/intelligence/qualification.test.ts`, 20 tests, synthetic fixtures)

| Invariant | Result |
|---|---|
| Equivalent groupings give equal scores (compound, split, terms) | pass |
| Alternatives form one unit | pass |
| A duplicate requirement adds 0 points (`duplicateOf`) | pass |
| Synonyms keep coverage (Postgres ↔ PostgreSQL via taxonomy) | pass |
| Removing a demonstrated capability lowers the score | pass |
| A missing context constraint prevents `satisfied` and keeps the parts' credit | pass |
| Background never changes the score | pass |
| A missing behaviour is `unknown`, never an eligibility failure or blocker | pass |
| Repeating a keyword does not inflate the score; a name alone is not a demonstration | pass |
| Transferable evidence gets 0.4 and `transferable`, never `satisfied` | pass |
| Unknown is reported (`unknownShare`), never dropped | pass |
| Python satisfies "Python or Kotlin" on a reworded bullet; a visible MySQL-type technology is never "absent"; a paraphrased bullet keeps its evidence | pass |
| Facets of one requirement never merge on shared terms; "backend" ≠ "backend at scale"; a cross-requirement duplicate keeps the best credit; redundant facet wording counts once | pass |
| Discoverability ignores duty and behaviour phrasing | pass |

## Defects found during replay (fixed)
1. **Double penalty:** a whole-requirement unit carried its own "at scale" constraint, so a visible Python ETL bullet counted as "rewritten away". Constraints now sit only on facets or in the context unit.
2. **Overcredit:** a facet took on the Python/Kotlin term group because its quote mentions Flask (a taxonomy synonym), then merged with the Python facet and inherited direct credit. A facet now owns a technology only by a literal name; parts of one requirement merge only on redundant wording.
3. **False "lost in rewrite" (R8, Stripe checkout):** the bullet was reworded but still names Spring Boot, PaymentIntents and React. Evidence now also survives when the citing bullet still names the technologies the quote named (at least 2 and 60% of them). This applies to validated matches only.
4. **Misclassification:** a removal-only piece of a split bundle was labelled "omitted evidence". It is now labelled "Selection and allocation".

## Replay results (Affirm Direct V2.1, same page)

| | Stage 1 interpretation | Stage 1b interpretation |
|---|---|---|
| Qualification, old scorer | 22 | 13 |
| **Qualification, qualification-v2** | **30** | **32** |
| unknownShare | 0.46 | 0.44 |
| HM (saved) / verdict | 71 / not_ready (anchored review) | 72 / ready_after_fixes |
| Overall-v2 | 55 | 56 |
| Lost in rewrite | none | none (previously Python/Kotlin, MySQL-type technology, multi-component) |
| Hard blockers | 0 | 0 |
| Discoverability | 2 of 3 (missing: distributed systems) | 2 of 2 (Python/Kotlin, AWS/MySQL/Kubernetes) |

**Grouping invariance on real data:** the gap between the two interpretations fell from 9 points to 2. The remaining 2 points are an interpretation difference, not aggregation: Stage 1 classifies "balance speed and quality / protect from downtime" as a core duty (mandatory group), while Stage 1b classifies it as a professional behaviour (preferred group).

**Remaining qualification risks (Stage 1b), not blockers:**
- Operations, metrics, on-call and KTLO: only partly shown.
- Backend launch at scale: only named; no single piece of work shows scale.
- Distributed-systems building blocks: not shown.
- Clear and extensible code: not shown.
- Large codebase, debugging others' code, code review: no record evidence. This is not proof the candidate lacks it.
- Province of residence: unresolved; the owner must confirm it.

**Recommendation application (Stage 1b):**
- Fridge ("Built a Python/OpenCV ingredient scanner… Tested the backend with unit and integration tests."): **applicable**, previously refused by the attribution parser.
- WeSave/Prophet: applicable, now classed as omitted evidence.
- No duplicates.

**Stage 1 (anchored review, reported only):** the Fridge recommendation can now be applied. The space-freeing removal is classed as selection.

### Requirement-by-requirement decomposition (Stage 1b, qualification-v2)
Group means: mandatory 17 units, mean 0.359, giving 26.9 points. Preferred 15 units, mean 0.20, giving 5.0 points. Skills has no units. Total **32**. Background (R13–R22) and eligibility (R12) are excluded by design.

{"preferred":{"n":15,"mean":0.2},"mandatory":{"n":17,"mean":0.3588235294117647}}
| Req | Category | Status (old → new) | Unit | Evidence level | Credit | Points |
|---|---|---|---|---|---|---|
| R1 | professional behaviour | not_demonstrated → not_demonstrated | With the support of your team, work on tasks that contribute | unknown (in record) | 0 | 0.00 |
| R2 | professional behaviour | not_demonstrated → not_demonstrated | collaboration with the team and stakeholders | unknown (in record) | 0 | 0.00 |
|  |  |  | proactively keeping teammates and stakeholders informed | unknown (in record) | 0 | 0.00 |
|  |  |  | visibility and dialog about risks and trade-offs | unknown | 0 | 0.00 |
| R3 | professional behaviour | partially_satisfied → partially_satisfied | delivery speed | contextual | 0.75 | 1.25 |
|  |  |  | engineering quality | contextual | 0.75 | 1.25 |
|  |  |  | meeting business goals | contextual | 0.75 | 1.25 |
|  |  |  | protecting systems from downtime | unknown | 0 | 0.00 |
| R4 | professional behaviour | unsupported → unsupported | contributing to team community | unknown | 0 | 0.00 |
|  |  |  | engaging in growth and development activities | unknown | 0 | 0.00 |
| R5 | core responsibility | partially_satisfied → partially_satisfied | supporting operations and availability | contextual | 0.75 | 3.31 |
|  |  |  | creating and monitoring metrics | unknown (in record) | 0 | 0.00 |
|  |  |  | escalating when needed | unknown | 0 | 0.00 |
|  |  |  | keep-the-lights-on and on-call support | unknown | 0 | 0.00 |
| R6 | mandatory qualification | partially_satisfied → partially_satisfied | previous work or internship experience | contextual | 0.75 | 3.31 |
|  |  |  | designing and developing backend systems | contextual (in record) | 0.75 | 3.31 |
|  |  |  | launching backend systems at scale | term | 0.35 | 1.54 |
|  |  |  | experience using Python or Kotlin | direct (in record) | 1 | 4.41 |
| R7 | mandatory qualification | not_demonstrated → partially_satisfied | building blocks of distributed systems | unknown (in record) | 0 | 0.00 |
|  |  |  | familiarity with an example technology | direct (in record) | 1 | 4.41 |
| R8 | mandatory qualification | partially_satisfied → partially_satisfied | translate the problem into a solution across multiple softwa | contextual (in record) | 0.75 | 3.31 |
|  |  |  | clear and easily understood code | unknown | 0 | 0.00 |
|  |  |  | well-tested code | contextual | 0.75 | 3.31 |
|  |  |  | extensible code | unknown | 0 | 0.00 |
| R9 | mandatory qualification | unsupported → unsupported | navigating a large code base | unknown | 0 | 0.00 |
|  |  |  | debugging others' code | unknown | 0 | 0.00 |
|  |  |  | giving engineers feedback through code reviews | unknown | 0 | 0.00 |
| R10 | professional behaviour | unsupported → unsupported | taking ownership of growth | unknown | 0 | 0.00 |
|  |  |  | proactively seeking feedback from team, manager, and stakeho | unknown | 0 | 0.00 |
| R11 | professional behaviour | partially_satisfied → partially_satisfied | verbal communication | unknown | 0 | 0.00 |
|  |  |  | written communication | contextual | 0.75 | 1.25 |
|  |  |  | effective collaboration with a global engineering team | unknown | 0 | 0.00 |

## Affirm acceptance
The Stage 1b responses are enough to accept Affirm, and no new Affirm call is needed:
- The ATS interpretation prompt (ats-context-v2.1) and the HM prompt (hiring-review-v3.1) are unchanged.
- Every correction in this milestone is deterministic and has been replayed above.
- A new call could establish only run-to-run variation, which this milestone does not need.

**Owner judgement needed:**
- Whether the Stage 1b reviewer's `ready_after_fixes` stands.
- Whether the remaining risks above are genuine.

## Cross-role acceptance plan (prepared, NOT approved)
See `docs/m17/CRITIQUE_ACCEPTANCE_PLAN.{md,json}`:
- 4 calls: the corrected ATS interpretation and the independent HM review, on each of the embedded and ML/data M15 Lean documents.
- Approval hash `d03bd27536e960b2`, implementation fingerprint `06b04a3cc01eb542`.
- The reviewer receives no reference expectations. They are used only afterwards, in the ledger.

## Tests
**Passing:**
- tsc: clean.
- Unit: 1,205 of 1,206. The failure is the known frozen-M15 `m16i` timeout under full-suite load; it passes on its own (14 of 14).
- DB: 287 passed, 5 skipped. The board-reliability concurrency test passed this run, but it is known to be intermittent.
- e2e DB (default flags): 156 passed. M17 Studio critique with v3 flags: 1 passed. Fixture e2e: 124 passed.

**Known unresolved:**
- Lint: the 6 pre-existing errors in `scripts/affirm-*.cjs`.
- The m16i timeout under load.
- The intermittent board-concurrency test.
