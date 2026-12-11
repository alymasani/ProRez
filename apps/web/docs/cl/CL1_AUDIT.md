# Cover Letter Studio — CL1 audit, research and decisions

Status: CL1 offline work complete. The baseline (3 calls) is planned and not run: see `LETTER_BASELINE_PLAN.md`.
Scope: the existing implementation as it is in the working tree on 2026-12-10, with Resume Studio M17 live in production.

## 1. What exists today

| Area | Where | Status |
|---|---|---|
| Generation, 1 call | `runLetterGeneration` in `lib/intelligence/pipeline.ts`, `LETTER_GENERATE_SYSTEM` and `letterGeneratePrompt` in `prompts.ts`, `cover-letter-writer` skill | Implemented. No live quality check since M14 |
| Evidence given to the writer | `evidencePack(evidence, interpretJob(job), …, { pageLimit: 1 })` | **Defect.** Code ranks and filters the evidence before the writer sees it (see §2) |
| Job interpretation | deterministic `interpretJob`, no model call | Implemented; used only to build the evidence pack and the requirements block |
| Accompanying résumé | résumé text (contact details removed), up to 6,000 characters | Implemented. **The letter version does not record which résumé it was written against**; only the review does |
| Tone, length, instructions | `LetterOptions`, `LETTER_WORD_TARGETS` (short 150–230, standard 250–350, detailed 350–450 words) | Implemented, saved to `letterPreferences` |
| Motivation questions | returned by the writer, shown after generation | Implemented. Answers are not saved anywhere reusable |
| Writing profile | none | **Missing** |
| Employer context | none apart from the posting | **Missing** (optional per brief) |
| Fact guard | `guardLetter` in `lib/studio/facts.ts`: numbers, skills, cited sources, generic phrasing, length | Implemented for numbers and skills. **Motivation claims are not checked; employer claims are only a regex warning (`COMPANY_CLAIM`); team attribution is not checked** |
| Deterministic checks | `letterChecks` in `lib/intelligence/letter.ts`: résumé repetition (Jaccard ≥ 0.55), guard, company-claim warning, résumé contradictions, length, generic opening | Implemented |
| Critique, 1 call | `runLetterReview`, `letter-review-v1` rubric (`config.ts`), measured page count | Implemented. Receives the résumé text, **never its scores** (already matches decision 8) |
| Recommendations | `toLetterReview`: `replace_paragraph`, `replace_sentence`, `remove_paragraph`, `reorder_paragraphs`, conflict detection | Implemented. No add-paragraph operation, no recommendation classes, clarification requests are not separated from writing fixes |
| Versioning, automatic review, cache | `createLetterVersion`, `planFollowUpReview`, review cache key includes the résumé hash, stale detail on résumé mismatch (`service.ts`) | Implemented |
| Render, approval, export | shared renderer; `renderAndMeasure` measures the letter PDF | Implemented |
| Application readiness | résumé only | **Missing** for letters (required, optional, omitted) |
| Tests | unit tests for checks, guard and review mapping (`intelligence.test.ts`, `studio.test.ts`); the M14A review-loop e2e drives a letter with a scripted worker | Partial |

## 2. The evidence pre-filter, measured

The writer receives `evidencePack(…, pageLimit 1)`: at most 7 projects and 55 accomplishments, ranked by code. With the accepted snapshot (64 eligible accomplishments) the baseline requests leave out:

| Posting | Eligible not in request | Whole entries never seen |
|---|---:|---|
| Affirm, backend | 8 | Eleet (C#/MVVM, dependency injection for testability), Hero, DevOps Final Project (Docker), Retro Gaming Console |
| GDMSI, embedded | 16 | Boardly, Student Mental Health Analysis, Hero, Art Museum, MoneyMoves, Stock Market Analyzer |
| Rivian–VW, data | 12 | Eleet, Hero, DevOps Final Project, Retro Gaming Console, ParaGuardian (University of Calgary), Urbanlytics |

Most omissions are weakly relevant, so the measured harm is smaller than M15's. It is still a code decision made before the writer can judge the whole record. For example, Affirm's Eleet testability work is relevant to backend quality, and Rivian–VW loses Urbanlytics' open-data integration. Decision 1 removes the filter.

## 3. Research summary (what the writing standards rest on)

Sources read:
- University career centres: UCalgary Schulich Engineering Career Centre, UMD Clark School guide (SU24), CMU CIT sample letters (2022), UBC APSC engineering toolkit (2023), WMU Haworth, NAU.
- One company study: ResumeGo, "Cover letters" study.
- One academic working paper: Cui, Dias and Ye, "Signaling AI" (arXiv 2509.25054).

| Finding | Strength of evidence | What ProRez does with it |
|---|---|---|
| Structure: an opening that names the role and a reason, one or two evidence paragraphs, a short close. One page | Consistent across every career centre (guidance, not measured outcomes) | Default shape. Not enforced as a template; the paragraph count follows the argument |
| Tailor to the employer and role; generic letters add little | ResumeGo (company-run, not peer reviewed): callback rate 10.7% with no letter, 12.5% generic, 16.4% tailored. Career centres agree | Role-specific argument from the posting is required. Employer facts optional and sourced |
| Explain why an experience matters, not just what it was; don't restate the résumé | Career centres (UMD, UBC, CMU examples) | Complements-the-résumé standard; repetition check stays |
| Engineering students: lead with projects, co-ops and technical work, using specifics | UBC, Schulich, CMU | Narrative selection from full evidence, 2–3 themes as a guideline |
| Hiring professionals say they read letters (87% in ResumeGo's survey) | Self-reported survey | Letters are worth doing well. No claim about hiring probability |
| After AI writing tools spread, a tailored letter became a weaker signal of effort | Academic working paper (not yet peer reviewed) | Credibility comes from specific, checkable substance and a consistent voice, not polish. No AI-detector optimisation |
| Invented enthusiasm and flattery are common failures | Career centres | Unsupported motivation becomes a clarification question, never text |

Not adopted: a universal opening formula, word-count rules stricter than the existing ranges, "passion" language, and detector-based authenticity scoring.

## 4. Writing standards adopted

1. The opening names the role and gives one concrete reason the candidate is relevant. No interchangeable openers.
2. Each body paragraph makes one argument, backed by cited evidence, and says why it matters for this role.
3. Two or three evidence themes is a guideline, not a quota. The writer chooses them from the full record.
4. Résumé items may appear when the letter adds context, reasoning or connection. Copying metrics to fill space is repetition.
5. Motivation is written only from owner-confirmed interests or this application's notes; otherwise the letter stays with the work and the experience.
6. Employer facts come only from the posting or a stored, sourced employer note.
7. Team work stays team work ("on a team of five, I…"), as in the résumé attribution rules.
8. First person, plain professional English, no superlatives, no "perfect fit" claims. One page; whitespace is fine.

## 5. letter-review-v1 rubric audit

| Category (weight) | Finding | Proposed change |
|---|---|---|
| Role and company alignment (20) | The anchors reward company knowledge, which favours flattery when no verified employer facts exist | Split the anchors: role alignment is required; company specificity is credited only when it is sourced |
| Persuasiveness (20) and supporting evidence (15) | They overlap: both reward strong evidence | Persuasiveness judges the argument; evidence judges selection and accuracy |
| Authenticity and voice (15) | "Candidate's own voice" can't be judged without a profile; this penalises everyone equally | Judge consistency with the profile when one exists; otherwise natural, specific and non-generic |
| Writing quality (10) | Adequate | Keep |
| Complements the résumé (10) | The anchors reward a motivation paragraph, which penalises unknown motivation | Reward added context and reasoning; never require motivation |
| Structure and conciseness (10) | Brevity is penalised in the 2–3 band anchors | A short letter that makes its case scores fully |

Net: version to `letter-review-v2` with the same seven-category structure and weights (no weight tuning). Only the anchors change, plus two required outputs: claim-level factual concerns and recommendation classes.

## 6. Decision register

| # | Decision | Source |
|---|---|---|
| D1 | The writer receives the full eligible structured evidence, the complete posting, the selected résumé, the writing profile and owner instructions. `evidencePack` is removed from the letter path (the alias map is kept for citations) | Owner decision B1, §2 measurement |
| D2 | One generation call; no ATS call before generation; cached job interpretation is not required | B2 |
| D3 | The writing profile is optional and stored in the existing `letterPreferences` JSON (no new table). Every item has a `status`: owner_confirmed or unconfirmed, plus a scope | B3 |
| D4 | Career interests (reusable) are kept apart from employer-specific motivation (per application, never reused elsewhere) | B4 |
| D5 | Answers to clarification questions are saved only when the owner confirms, with a chosen scope (this application or all applications) | B5 |
| D6 | The fact guard gains three blocking checks: motivation claims (must match confirmed profile or application notes), employer claims (must appear in the posting or sourced employer notes), and team attribution. Claims fail closed | B6 |
| D7 | Rubric `letter-review-v2`: anchors only, as in §5. v1 reviews stay readable, labelled as v1, and are not compared directly with v2 | B7 |
| D8 | The reviewer sees the résumé content, never its ATS, hiring-manager or overall scores (already true; CL3 adds a test that keeps it so) | B8 |
| D9 | A letter version records the résumé version and its content hash. A review is stale when the letter, the résumé content, the job description or the rubric changes | B9, B10 |
| D10 | The letter score stays separate from the résumé score; there is no combined application score | B11 |
| D11 | Application readiness covers résumé and letter, with the letter required, optional, intentionally omitted, missing, under review or approved. An optional omitted letter never blocks | B12 |
| D12 | Employer research: optional owner-entered or pasted notes with a source URL and date. No automatic web research call and no third-party upload | Brief §11 |
| D13 | A small record of accepted and declined recommendations is used only to avoid re-suggesting reversals. It is never shown to the reviewer as a score or a verdict | Brief §22 |

## 7. Baseline and next steps

- Baseline (needs approval): 3 calls with the unchanged writer, accepted Direct V2.1 résumés and the cross-role snapshot. See `LETTER_BASELINE_PLAN.md`.
- CL2–CL4 offline work (D1–D13): writer evidence, profile, guard, rubric v2, résumé binding, readiness, fixtures and tests. This can proceed before the baseline because every change is versioned. The baseline measures `letter-generate-v1` exactly as it is now; the plan's fingerprint covers those files, so the run refuses if they change. **Order:** the baseline must run before D1 changes `pipeline.ts`, or it must be re-planned.
