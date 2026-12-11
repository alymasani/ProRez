# Cover Letter Studio — CL2–CL4 offline implementation (0 model calls)

Date: 2026-12-10. Uncommitted. Production flags unchanged: CL-A (`letter-generate-v1`, `letter-review-v1`) stays the default; CL-B is selected only by `PROREZ_LETTER_WRITER=v2` / `PROREZ_LETTER_REVIEW=v2`. No Prisma schema change (new data lives in `master_resumes.letter_preferences`, which is excluded from the evidence hash).

## What changed

| Area | Change | Files |
|---|---|---|
| Fact guard (§2) | Clause classes: applicant accomplishment / qualification / motivation, employer activity, job requirement, role title, learning objective, future contribution. Role and employer names become placeholders before classification, so titles and team descriptions are never read as skill claims. New semantic checks: count/group scope ("two teams" vs "propulsion and simulation teams"), technology scope ("Python-based" vs Go/Python/Svelte), individual vs team attribution, implementation status, numeric bounds ("under 600 MB"), personal vs organisation-wide scope, unsupported motivation, unverified employer claims. Uncertain findings are `review: "semantic"` ("needs confirming"), never silent. Generator classifications are not trusted: every class is derived from the text. | `lib/studio/letter-claims.ts`, `lib/studio/facts.ts` |
| Evidence (§3) | Owner-confirmed reconciliation on the scratch copy `prorez_cl_b` only: ATCO is one redesign with three outcomes + mechanism (new personal bug-fix metric); ParaGuardian contributions record the owner as sole software developer with statuses from the records' wording. Javier's DMA / notification / KDTree-allocation work appears in no record (full-text scan), so nothing moves. STM32H745 is not in any record; evidence keeps STM32H7. Proposed production manifest (not applied): 7 operations, hash `f559438a03b4609d`, matched by current text with expected-before values. | `scripts/letter-cl-b-evidence.ts manifest\|apply` |
| Voice Profile (§4, §6) | Optional profile in `letterPreferences.voiceProfile`: identity, interests, motivations, stories, goals (each owner-confirmed or not, scoped reusable / company / role / application), style preferences, disliked phrases, AI-mention policy, samples (summarised, never pasted). Only confirmed applicable items reach the writer and the guard. Motivation questions are filtered against the profile, scoped from their text, capped at 2, never blocking; answers are saved only when the owner submits them, to this application unless they choose a wider scope. | `lib/studio/voice-profile.ts`, `lib/studio/letter-settings.ts`, `components/studio/letter-settings-section.tsx` |
| Writer v2 (§1, §7) | Still one call. Receives every eligible item (no ranking cut), the posting, the accompanying résumé, the voice block, employer notes and the display name. Skill `cover-letter-writer-v2`: no "For the <role> at <company>, I bring…" frame, no stock closings, no invented motivation, flexible AI policy. | `lib/intelligence/prompts.ts`, `lib/intelligence/pipeline.ts`, `lib/studio/skills/cover-letter-writer-v2/SKILL.md` |
| Repetition (§5) | Deterministic cross-letter warnings: similar openings/closings after normalising names, recurring stock phrases, repeated sentence starts, company-substituted (interchangeable) letters. Verified metrics are never flagged. Shown to the owner only; not sent to the reviewer, so one letter's review does not depend on another letter. | `lib/intelligence/letter-style.ts`, `lib/intelligence/letter.ts` |
| Rubric v2 (§8) | Audit kept the seven categories and weights (no headline change). Anchors rewritten: persuasiveness judged on the argument; motivation must be supported and meaningful, never required; factual validity reported separately (`factualReview` verdicts on each "needs confirming" item); recommendation classes, with owner clarifications never auto-applicable. | `lib/intelligence/config.ts` (`LETTER_RUBRIC_V2`), `prompts.ts` |
| Versioning (§9) | Letters carry an immutable `basis` (résumé version id + content hash); edits inherit it. Review freshness compares résumé *content*, so an identical résumé under another version id is not a change. v2 review cache keys bind the review version, rubric and profile hash; v1 keys are byte-identical to before. Factual validity is recomputed live for the exact letter, separate from critique freshness. | `content.ts`, `service.ts`, `intelligence/service.ts`, `cache.ts`, `tasks.ts` |
| Readiness (§9) | `letterPackageState`: omitted, missing, awaiting review, blocked (fact-guard blocking), needs confirmation (unresolved semantic items; confirming them at approval resolves them), draft, approved, approved with suggestions. An optional letter the owner skips never blocks; a required or included letter with unresolved factual items does. Approval never replaces the reviewer's verdict or hides staleness. | `lib/studio/package-readiness.ts`, `lib/studio/load.ts` |
| Display name (§10) | Per-company display name used on the recipient line, file title and the guard's employer names. Canonical `job.company` (and therefore `jobHash`, dedupe, application links) is never changed. | `letter-settings.ts`, `letterScaffold`, letter panel |

## Offline validation (CL-A letters, `docs/cl/LETTER_VALIDATION_REPLAY.md`)

| Letter | Old guard | New guard |
|---|---|---|
| Affirm | clean | clean |
| GDMSI | **blocked** "networking" (from the team description) | clean |
| Rivian–VW | **blocked** "Data engineering" (the job title) | clean of blocks; 2 "needs confirming": "two student rocketry teams" (record: propulsion and simulation teams of one team) and "Python-based" (record: Go, Python, Svelte) |

Repetition: similar openings across all three letters, the Affirm/Rivian–VW closing, recurring stock phrases. Recipient line: "gdmsi" → "General Dynamics Mission Systems–Canada"; "Rivianvw" → "Rivian and Volkswagen Group Technologies". The CL-A writer requests still hash to the approved `437ca31c…`, `83d2f885…`, `941b5790…` (`scripts/letter-cl-b.ts verify-a`).

## Prompt measurements (0 calls)

| Posting | CL-A writer (units / est. tokens) | CL-B writer (units / est. tokens) | Review v2 of the CL-A letter |
|---|---|---|---|
| Affirm | 56 / 23,735 | 64 / 24,552 | 24,750 |
| GDMSI | 48 / 24,748 | 64 / 25,624 | 25,723 |
| Rivian–VW | 52 / 25,472 | 64 / 26,149 | 26,600 |

Full eligible evidence costs about 800–900 tokens per request. Per-call caps were set from these measurements (writer 32k / 10k, reviewer 34k / 10k).

## Remaining uncertainties
- **Voice Profile material is not stored anywhere** the implementation can read. CL-B is planned with an empty profile (it tests the no-profile path); importing the owner's material changes the CL-B hashes and approval hash.
- ParaGuardian device status is `unknown` (the record says "Developing… will estimate"); the fusion pipeline is `planned` (the record says "Designing"). Both need owner confirmation before any letter may describe them as working.
- Semantic checks are lexical. They catch the observed scope and technology slips; paraphrased misstatements without shared wording still depend on the reviewer's factual-review verdicts.
- Repetition thresholds (prefix lengths, Dice 0.45–0.5, Jaccard 0.6) are heuristics checked on three letters only.
- The display name is stored per canonical company string; a board that renames a company needs the name set again.
