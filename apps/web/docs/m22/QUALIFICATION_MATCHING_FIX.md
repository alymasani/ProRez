# Qualification matching fix (`qualification-v3.2`) and governance fixes

2026-12-24. 0 model calls. No saved score, résumé or letter was changed. The replay with real evidence is kept private.

## 1. Cause

The AI matched requirements to verified evidence correctly. Code then cut each requirement into keywords, scored every keyword as its own requirement, and dropped a match when the evidence used other words. "Actively enrolled as an undergraduate or graduate student" became three keyword checks, none of which appears in a degree record.

## 2. What changed

| Rule | Where |
|---|---|
| A general term and its examples are one capability ("a testing framework such as Jest") | `lib/intelligence/requirement-structure.ts` |
| A quoted match counts for a capability described in other words, unless the reviewer reported a gap | `ats-context.ts` |
| A **named** technology must be named by the evidence or by a curated equivalent. A related one is transferable (half credit). Otherwise it needs checking and earns nothing | `ats-context.ts`, `lib/ats/taxonomy.ts` |
| Enrolment, level and degree completion come from education dates. Finished, future and undated programmes never count as enrolled. The year of study is never guessed | `lib/profile/standing.ts` |
| Required years need that much dated work (before, one bullet earned full credit) | `ats-context.ts` |
| New result **Needs checking**: evidence was matched but not confirmed. It is not counted as a gap | `ats-context.ts`, `coverage.ts` |
| The quality gate says "missing" only when the record contradicts the requirement; otherwise "Mandatory requirement not confirmed" | `resume-quality.ts` |
| Analysing is its own kind of work, allowed for work you implemented, designed or tested. "Audited", "led" and "designed" stay blocked without support | `lib/profile/attribution.ts` |

Weights and credits are unchanged. Deterministic ATS, qualification match, evidence utilization and hiring-manager scores are still computed separately; only the qualification match, and utilization (which is derived from it), can move.

## 3. Replay: 13 reviews, 231 requirements, 162 supported by the AI

"v3.1" is the previous code run today on the same saved AI output. Some stored scores used the older v3 rubric.

| Review | Stored | v3.1 | v3.2 | Record ceiling v3.1 → v3.2 | No-evidence share v3.1 → v3.2 |
|---|---:|---:|---:|---:|---:|
| 1 | 41 (v3) | 41 | 41 | 52 → 52 | 43% → 43% |
| 2 | 41 (v3) | 41 | 41 | 52 → 52 | 43% → 43% |
| 3 | 29 (v3) | 37 | 35 | 47 → 45 | 47% → 50% |
| 4 | 48 (v3) | 52 | 52 | 69 → 69 | 13% → 13% |
| 5 | 47 (v3) | 49 | 51 | 64 → 66 | 24% → 23% |
| 6 | 46 (v3) | 46 | 49 | 61 → 63 | 24% → 23% |
| 7 | 37 | 37 | 42 | 42 → 46 | 41% → 35% |
| 8 | 28 | 28 | 28 | 45 → 45 | 48% → 48% |
| 9 | 36 | 36 | 40 | 48 → 52 | 33% → 28% |
| 10 | 70 | 70 | 70 | 70 → 70 | 23% → 16% |
| 11 | 22 | 22 | 24 | 34 → 37 | 57% → 53% |
| 12 | 48 | 48 | 50 | 57 → 60 | 33% → 19% |
| 13 | 45 | 45 | 48 | 52 → 56 | 32% → 26% |

Change against v3.1: −2 to +5 points, average +1.5. Review 3 fell because one language had been counted twice.

**The 20 discarded matches:** 9 rejections were wrong and are now credited in full; 1 more was wrong and v3.1 had already fixed it. 10 stay partly or fully uncredited because the page does not show the evidence. In one of those, the enrolment part was wrong and is now credited.

## 4. Governance fixes

| Rule | Fix |
|---|---|
| No unrequested Summary | A reviewer's Summary edit is dropped before it is shown and refused when applied, unless the résumé already has a Summary. Reordering cannot add one |
| Letters 350–400 words | Writer, length checks and the v4 reviewer rubric use the same range (`letter-generate-v4.3`, `letter-review-v4.3`); the prompt says to stop short rather than pad |
| Targeted edits stay targeted | An edit to an older-format résumé keeps that format; a current-format résumé stays in it (`applyTargetedPresentationRules`) |

## 5. Tests

- Unit: 1,887 passed. Database: 435 passed, 5 skipped. Rendering (browser): 3 passed. Type check and lint are clean.
- New: `requirement-meaning.test.ts` and `document-governance.test.ts`. Negative cases: unnamed and related technologies, skills-list names, short experience for required years, finished, future and undated study, another field or level, unfinished degrees, and overstated verbs.

## 6. Limits

- For a capability without a product name ("product thinking"), code checks that the quote is real and on the page; whether it proves the point is the AI's judgement.
- Requirements the AI did not match at all stay "no evidence found", apart from enrolment and the taxonomy fallback. Finding more would need new AI calls.
- The year of study cannot be derived: co-op terms make the dates ambiguous.
- Saved letter reviews (v4.2) now show as made with an older rubric. Nothing is re-reviewed automatically.
- Letters under 280 words now show a length warning.
- The new letter length has not been tried in a live generation.
