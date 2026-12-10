# qualification-v2.1: final deterministic critique corrections (2026-12-10)

0 live calls. Every result below comes from replaying saved responses:
- Affirm Stage 1 and Stage 1b;
- the cross-role acceptance run for GDMSI embedded and Rivian–VW data.

Unchanged and frozen: Direct V2.1, hiring-review-v3.1 (accepted as passing cross-role qualitative validation), the ats-context-v2.1 prompt, separate critique as the default, and every production flag. Combined critique stays deferred. No database was written.

## Formula (`lib/intelligence/qualification.ts`, `QUALIFICATION_RUBRIC` = `qualification-v2.1`)

```
score = 100 × Σ_u w_u × credit_u / Σ_u w_u            (distinct units u)
w_u   = group weight × share
        group weight: mandatory 3 (mandatory qualifications + core duties) · skills 2 (preferred technologies) · preferred 1 (other preferred + behaviours)
        share: 1 for a named capability (technology / alternative group) or a context unit;
               1/k for each of the k term-less parts of one requirement (they share that requirement's weight)
credit_u = best on-page evidence, shared across duplicates: direct 1 · contextual 0.75 · transferable 0.4 · named only 0.35 · none 0
unknownShare = Σ w of units with no evidence anywhere / Σ w   (reported; unknown ≠ unmet)
```

**Weight rationale**
- **Same ratios as before.** The importance ratios (3 : 2 : 1) are the 30/20/10 used before, now applied per unit instead of as fixed group totals. A group's influence is the weight of what it actually contains, so a lone preferred tool cannot hold a third of the score (C1).
- **No tuning to a target.** No weight was tuned toward a target score; the ratios are unchanged.

**Identity and duplicates (C2)**
- Units are the same capability only when all of these hold:
  - they carry the same constraints;
  - they name the same engineering activities (design, develop, integrate, test, debug, deploy, maintain, document, review, analyse, monitor);
  - either their canonical term sets are equal (taxonomy concepts, so Postgres ≡ PostgreSQL; an alternative group is never equal to one of its members), or neither names a term and one's wording appears as a contiguous phrase inside the other's.
- The broad 80% word-overlap rule is removed.

**Status and risk messages (C3)**
- Duplicates share their best evidence before status is computed, so a requirement's status agrees with the score.
- Compound requirements list shown and missing parts separately, each with its reason:
  - named, no described work;
  - your record supports it but this page does not show it;
  - transferable experience only;
  - no supporting evidence in your record (not proof you lack it);
  - no bullet connects it to the same work.

**Context constraints (C4)**
- A constraint ("at scale") is met only by a page bullet that both shows the constraint and cites the same accomplishment as the capability's validated evidence, or a record unit of the same structured contribution (an explicitly recorded relationship).
- A shared role, project or employer is not enough.

**Limitations**
1. Facet granularity still matters for named technologies, by design: grouping invariance holds per capability.
2. Completing a compound qualification (as opposed to its constraints) still accepts parts shown anywhere in one role or project, per the earlier instruction. Duties such as "support system-level test and integration" are therefore marked "each part shown, not together" when they come from different roles.
3. Verb alternatives produced by the interpreter ("design or build or maintain") remain a unit.
4. `unknownShare` is high (0.36–0.51) on all four documents. See the proposal at the end.

## Invariants and regression tests (`lib/intelligence/qualification.test.ts`, 31 tests; all pass)

| Area | Tests |
|---|---|
| Original invariants | grouping equivalence · alternatives as one unit · duplicate requirements add 0 · synonyms keep coverage · removing a demonstrated capability lowers the score · a missing constraint prevents `satisfied` · background has no effect · a behaviour never blocks · repetition never inflates · transferable evidence at 0.4 · unknown reported |
| C1 | a lone preferred tool among 10 mandatory units → 94 (qualification-v2 gave 75) · four Scrum ceremonies weigh exactly one Scrum requirement |
| C2 | design / development / integration / testing / debugging never merge · system-level testing ≠ integration · "document design" ≠ "derive from design documents" · hardware-based ≠ embedded design · Postgres ≡ PostgreSQL · redundant wording merges · Python ≠ "Python or Kotlin" · a cross-requirement duplicate is counted once |
| C3 | "Python and PostgreSQL": Python shown, PostgreSQL "named, no described work"; the risk text names both parts · single-reason and "shown but not together" wording |
| C4 | scale shown by another accomplishment of the same role: not met · same bullet: met · two record units of one structured contribution: met |
| Workflow | BSc / B.Eng. ≡ Bachelor's, MSc ≡ Master's, never across levels or from "BSD" · enrolment and process wording excluded from discoverability · add-project + remove-project do not conflict; an insertion anchored to the removed entry, and a section reorder, still do |
| Unchanged | attribution (Fridge, period/semicolon adversarial) and recommendation-class tests |

## Offline replay (0 calls)

| Document | Qualification v2 → v2.1 | unknownShare | Overall-v2 | HM / verdict | Hard blockers | Recommendations safely applicable |
|---|---|---|---|---|---|---|
| Affirm Direct V2.1 (Stage 1b interpretation) | 32 → **32** | 0.45 | 56 | 72 / ready_after_fixes | 0 | 2/2 alone and together |
| Affirm Direct V2.1 (Stage 1 interpretation) | 30 → **31** | 0.51 | 55 | 71 / not_ready (anchored review) | 0 | 4/4 alone, the pair, and all together |
| GDMSI embedded (M15 Lean) | 24 → **39** | 0.36 | 56 | 67 / not_ready | 0 | **5/5** (Skills now applicable), the Eleet↔Cinema pair, and all five together |
| Rivian–VW data (M15 Lean) | 17 → **20** | 0.41 | 49 | 68 / not_ready | 1 (static-fire, F5) | 8/8, both replacement pairs, and all eight together |

- **Segmentation stability:** two independent interpretations of the same Affirm page give 31 and 32.
- **Singleton distortion:**
  - embedded skills now carries 4 of 113 weight (was 33% of the headline);
  - data skills carries 6 of 75 (was 33%).
- **Merges:**
  - embedded has none (previously 7 false merges, including R1's four activities and R23 → R1);
  - data has three genuine merges (Python, SQL, data quality across R3/R5 and R9/R10).
- **Risk messages:**
  - R3 now reads "shown: Python proficiency; not established on this page: SQL proficiency (your record supports it but this page does not show it; it is only named)";
  - "Participate in code reviews" reads "no supporting evidence in your record; not proof you lack it".
- **Constraints:** no unconnected context was credited. No context unit arose in the three postings, so C4 is covered by the regression tests.
- **Degree:** embedded R14 ("Bachelor's degree") is now shown through "BSc Software Engineering"; completion is not assessed.
- **Attribution:** no new fact-guard blocks in any application trial. Every trial uses the Studio apply path (`applyRecommendations`, then `guardResume`).

**Embedded Skills recommendation:**
- The unsupported "integration testing" is dropped, with the note "Left out, not in your records: 'integration testing'".
- Git and the embedded stack remain.
- The guard was re-run on the result and is never bypassed.

**Replacement transactions:**
- "Show applied C# design patterns with Eleet" now pairs with "Remove the Cinema Ticketing entry" (`dependsOn`; the panel shows "Pairs with …"). They apply as one version through the existing multi-select apply, which is re-guarded and runs in a single transaction.
- ATCO pairs with removing WeSave, and Art Museum with removing Boardly.

## Static-fire reconciliation (no record changed)
The scratch record copy was checked in memory only:
- **Design unit `71f5e16f`** (owner-confirmed): involvement `designed`; text "Designed and optimized …"; note "Design scale, not a measured throughput; no averaging window, sampling frequency or speedup is established".
- **Implementation unit `fd18a9a5`** (owner-confirmed, implemented, separate contribution `d99b8fa7`): "Developed a metadata-class data-access mechanism that retrieves x/y measurement values on demand, loading data in chunks and unloading chunks …". It is kept as is.
- **No contradicting evidence:** no unit records an optimization result.

Your proposed wording, "Designed a static-fire data-processing and visualization pipeline for approximately one million measurement points, using scale-aware averaging and full-history access to manage large datasets.":
- passes the fact guard as the page bullet: 1 block → 0;
- passes as the record text: 0 blocks.

The production record is unchanged. Applying the reconciliation to the master record is your action. Until then the data page keeps its blocker, and the reviewer's "Scope the static-fire bullet to design" recommendation clears it.

## Proposal on the headline percentage
- The requirement-level findings, part-level risks and recommendations are reliable on all four documents. The percentage is now explainable and stable under segmentation, but its calibration is unvalidated, and 36–51% of its weight rests on unknown evidence.
- Proposal: show it as **"Qualification match (provisional)"** with the unknown share beside it, and keep overall-v2 labelled provisional too.
- An unvalidated percentage should not hold back acceptance of generation, critique, editing and export.

## Tests
**Passing:**
- tsc clean.
- Lint: only the 6 pre-existing errors in `scripts/affirm-*.cjs`.
- Unit: 1,216 of 1,217 (the failure is the frozen M15 `m16i` timeout under load; it passes on its own).
- DB: 287 passed, 5 skipped.
- M17 Studio browser test (v3 flags): passed.
- Fixture browser suite: 124 passed.

**DB browser suite: 155 passed, 1 failed per run.** A different, unrelated test failed in each of two full runs: a `toHaveValue` check, then the focus check in `persistence.spec.ts` (duplicate-name form). `persistence.spec.ts` passes 10 of 10 on its own, twice. This is load-related flakiness, recorded alongside the known intermittent board-concurrency test.
