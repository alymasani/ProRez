# Owner rules: gap report

> **Update 2026-12-24:** the matching defect (§1), C1, C3 and the ProRez part of C2 are fixed: `QUALIFICATION_MATCHING_FIX.md`. Shared Bridge enforcement and one-tap approval remain open. The rest of this report describes the state before those fixes.

2026-12-24 · Compares `context/RESUME_AND_LETTER_RULES.md` with the code. Read-only: no generation logic, document, flag or worker was changed, and no model was called. Paths are relative to `apps/web/`.

## 1. Main finding: evidence is understood, then discarded

The owner reports that résumés keep showing qualifications as missing that the record contains, and that each fix returns under different wording. **This is confirmed. The cause is in the scoring code, not the model.**

**Example.** A posting required an "actively enrolled … university student". The model matched it to the degree record (contextual, 0.95 confidence) and noted that the programme dates span today. The review still reported "no evidence in your record" and "Mandatory qualification missing".

**Cause** (`lib/intelligence/ats-context.ts`, `contextualAtsV2`):

1. When the model returns a requirement without separate parts, code splits it into its keywords: "Actively Enrolled", "undergraduate or graduate", "university student".
2. Each keyword becomes its own qualification. The model's match counts only where the evidence contains that keyword (`routed`, `looseShows`).
3. A degree record says "BSc", not "enrolled", so every part scores zero. The model's validated match and quote are dropped without a trace.

In the same review, "pursuing a Bachelor's or Master's degree" got full credit from the same record, because there the model did return parts.

**How often.** Latest review of each of 13 recent applications, 231 requirements:

| | Count |
|---|---:|
| Requirements the model supported with a direct or contextual match and a quote | 162 |
| Of those, partly or fully discarded by code | **20 (12%)** |
| Enrolment or student requirements the model supported | 7, in 6 applications |
| Of those, partly or fully discarded | **3, in 3 applications** |

Not all 20 are mistakes: a posting that asks for Linux *and* Git isn't fully met by Git. Clear mistakes include "at least one programming language" (Python shown), "GoLang" (Go shown), "a testing framework such as…" (Playwright shown) and "animation frameworks" (Three.js shown). The count excludes requirements the model itself failed to match, such as "3rd or 4th year student", which needs the year of study worked out from dates.

**Why earlier fixes didn't last.** They added phrases: a Bachelor's/BSc alias, a special case for "software development", a concept list. The next posting used a phrase that wasn't listed.

**The same pattern in the fact check.** `lib/profile/attribution.ts:24` files "analyzed" under *audited* work. A bullet starting "Analyzed" was blocked although the verified record uses that same verb.

**Recommended fix**
- Treat a validated requirement-level match (known evidence, grounded quote, still on the page) as evidence for the whole requirement. Keywords then affect only keyword coverage.
- Keep partial credit where the posting lists things that must *all* be met.
- Derive standing facts once from the record's dates: currently enrolled, degree level, year of study, expected graduation, co-op status. Use them for every wording.
- Never block a verb the cited record itself uses.
- When code overrules the model, show it as "needs checking", never as "missing".

## 2. Policy changes and enforcement

| Area | Added or clarified | Already satisfied by | Missing |
|---|---|---|---|
| Evidence choice | Priority order; use all eligible evidence; Projects fill gaps | Generation from the master record; writer prompt | Mandatory-first planning runs only in `optimize` (off); coursework line is off |
| Scores | 75/80% as a goal; four separate scores | `resume-quality.ts` in `report` mode; separate labels | Scoring defect in §1 makes qualification match unreliable |
| Bullets | Distinct points; no forced metrics; keep mechanisms | Prompt; near-duplicate removal; number check | Same point in different words isn't detected |
| Résumé format | Structure fixed, content adapts | `presentation.ts`, `skill-rows.ts`, `add-project.ts` | 2026-12-24 changes are uncommitted and not live |
| Letter content | 1–2 experiences; don't repeat the résumé; specific opening | v4 prompt; `companySubstitution` test | No stated limit on experiences |
| Letter length | 350–400 words | – | Setting is 250–350; the last six saved letters have 287–329 words |
| Reviewers | Four finding types; may pass unchanged; respect format | Locators; versioned rubrics; page and record scored separately | Finding types; owner rules in reviewer prompts; Summary not blocked |
| Editing | Targeted edits; manual content wins | Operations, locks, immutable versions, export checks | Whole-document reformatting of older résumés |
| Routes | One standard for every route | ProRez Studio pipeline, also used by Bridge | Bridge with ChatGPT has no enforcement |
| Approval | One decision covering documents and answers | Document hashes; invalidation on document change | Answers, single tap, exceptions (`docs/m21/AUTO_APPLY_AUDIT.md`) |

## 3. Contradictions

| # | Conflict | Where |
|---|---|---|
| C1 | A reviewer can propose a Summary, and accepting it adds one, although the format forbids it. | `operations.ts:162-165`; `presentation.ts` keeps a populated summary |
| C2 | Letter length: rule 350–400; writer 250–350; the letter rubric rewards "around 200–300 words"; the Bridge's ChatGPT prompt says 250–350. | `content.ts:69`, `config.ts:358`, Bridge `src/shared/prompts.ts` |
| C3 | Accepting one AI edit on an older résumé also reorders roles, regroups skills and removes Awards. This conflicts with "targeted edits preserve formatting". | `applyResumePresentationRules` in `studio/service.ts`, `intelligence/service.ts` |
| C4 | The base résumé prompt allows other section orders, awards and a 90–97% page. The owner block and code override it, but the model receives both. | `fresh-generation.ts` |
| C5 | The Bridge's ChatGPT prompt puts the most relevant experience first; the rule is most recent first. It also asks ChatGPT to make the final files. | Bridge `src/shared/prompts.ts` |
| C6 | Submission authorization requires an earlier document approval, so one tap is impossible. | `quick-apply/m21/snapshot.ts:625` |
| C7 | The review shows a combined "Overall" score beside scores that must stay separate. It is labelled provisional. | Review panel |

## 4. Recommended order

1. **Matching by meaning (§1).** It affects every résumé's scores, reported gaps and quality gate. No extra model calls.
2. **Reviewers and Summary (C1):** block an unrequested Summary in code, give reviewers the owner rules, add the four finding types.
3. **Letter length (C2):** align the writer, rubric and check at 350–400. This changes the letter rubric, so version it.
4. **Targeted edits (C3):** apply format rules to newly generated documents, or only to the parts an edit touches.
5. **Prompt clean-up (C4):** remove the conflicting lines instead of overriding them.
6. **ChatGPT route (C5):** first label its output "unverified"; then have it return content that ProRez checks, formats and renders.
7. **One approval (C6):** Auto Apply milestones A1–A3.

Items 2, 3 and 5 change prompts. Their effect on writing needs a small live check with an approved call budget.

## 5. Regression tests needed

- **Matching:** one record against many wordings of the same fact (enrolled, registered, pursuing, current student, year of study); an example list satisfied by one item; "A and B" still partial; a graduated or future programme never counts as enrolled; a real gap stays a gap.
- **Replay:** the 20 discarded matches above, each labelled correct or incorrect by a person, stored without personal details.
- **Fact check:** a verb used by the cited record is never blocked; a stronger verb still is.
- **Reviewers:** an unrequested Summary is rejected; a clean document can return no findings; every finding has a type and a location.
- **Letters:** word range matches across writer, check and rubric; a short, complete letter is not padded.
- **Editing:** a one-bullet edit on an older résumé changes only that bullet.
- **Routes:** every route's output passes the same validator or is labelled unverified.
- **Approval:** changing a document or an answer cancels approval; an unchanged package needs one decision.

## 6. Limits

- The 20 discarded matches were counted by script. Which ones are mistakes is a reading of the list, not a labelled benchmark.
- The fix in §1 has not been built, so its effect on scores is unknown. Correct matches should raise some scores; genuine gaps must not change.
- The Bridge code was read, not run.
