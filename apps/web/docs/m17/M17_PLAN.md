# M17 implementation plan (A to H)

Proposal for review. Letters are assigned here; where an earlier requirement named a milestone (A, C, D, E) the mapping follows `PROFESSIONAL_EXPERIENCE_INTELLIGENCE.md` section 7. **Nothing below is implemented, and no step runs against production or makes a live AI call without its own approval.** Each milestone is gated by the acceptance criteria listed; "measured" means on the M16J benchmark job set and the Affirm posting, comparing before and after.

Standing requirements carried into every milestone:
- **Professional Experience Intelligence** (accepted): owner-provided internship experience is legitimate evidence without a repository; levels 1 and 2 are automatic, level 3 is a draft with confirmation slots, level 4 is blocked; the writer may interpret, combine, derive metrics and tailor terminology; confirmed context persists in the Master Profile; adaptive allocation, no quotas, no manufactured accomplishments; professional and project sections are evaluated independently (ATCO, SOAR, Alternative Agency).
- No feature flag changes, commits, pushes or production writes without separate approval (the same rule as M16).
- Scoring stays unchanged for the M16J benchmark; M17 scoring changes are measured against that baseline, never applied to it.

## Dependency graph
```
M17A audit (done) ─► M17B reconcile + backfill ─► M17C validation + writing ─► M17D scoring + composition ─► M17E evaluation
                         │                               │                                                   ▲
                         └──────────► M17H skills ◄──────┘                                                   │
M17F performance (needs A's baseline; independent of B..D, but measured by E)  ───────────────────────────────┘
M17G GitHub sync + webhooks (needs M16 repository linking; independent of B..F)
```
Owner review of SOAR and ATCO evidence (`OWNER_REVIEW_SOAR_ATCO.md`) is a prerequisite for the first real measurement, not for the code.

## M17A. Audit and measurement baseline (this deliverable; complete except the items listed)
Scope: Affirm root causes, ATS claim provenance, retrieval and composition, latency, tokens, caching, GitHub sync, webhooks, skills; professional-experience findings; inference policy; scoring architecture; priors.
Remaining work: add the measurement instruments the other milestones need (no behaviour change): per-step wall-clock and queue-wait capture in `workflow_runs.result`, token and `cachedInputTokens` capture for the ATS interpretation call (currently unrecorded), and a stored `retention` summary for every generation.
Acceptance:
- A1 every generation records queue wait, per-call model time, input, output and reasoning tokens, including the ATS interpretation call.
- A2 a baseline table (latency, tokens, blocking issues, retention counts) exists for at least five real postings, produced by the existing pipeline, before any change.
- A3 the Affirm findings in `M17A_AUDIT.md` are each reproduced or refuted with an automated check (seniority interpretation, alias leakage, header eligibility).
Dependencies: none.

## M17B. Master record reconciliation and import fidelity
Scope: `RECONCILIATION.md` plan; importer fix; production legacy backfill (`PRODUCTION_BACKFILL_PREP.md`); structured sub-line import (status, team context, confirmed facts, alternates, archived metrics); expansion proposals.
Acceptance:
- B1 the dry-run reconciler reproduces the findings (ATCO SharePoint missing, 270 KB and "2 days versus 2 weeks" lost, graduation-date conflict) on a restored copy of the production dump.
- B2 applying accepted proposals changes no verification state and no owner-edited text without an explicit accept; every change is reversible from the correction history; re-running is a no-op.
- B3 importer regression tests cover ATCO, SOAR, Alternative Agency cases: a richer file bullet is proposed, never dropped; sub-lines land in the M16 columns or `add_context`.
- B4 production backfill creates exactly the 58/58/58 rows listed in the dry-run report and résumé output is unchanged (content-hash comparison) with `enriched = false`.
Dependencies: owner approval for the production backfill; verified second backup.

## M17C. Fact validation and professional writing
Scope: assertion-level guard (levels 1 to 4, wording versus factual), derived metrics with formulas and bounds, provenance and uncertainty per assertion, pre-filtering of owner-flagged entries before generation, resolved aliases in advice, professional writing prompt with draft-then-ask confirmation slots, confirmed-context persistence through `correct` and `add_context`, the ATS fixes of `M17A_AUDIT.md` section 2.
Acceptance:
- C1 on a corpus of at least 60 labelled bullets (stated, interpreted, expanded, fabricated, contradicted), the guard classifies level 4 with zero false negatives and level 1 or 2 with at most 5% false positives; wording-only problems never block.
- C2 derived numbers: every derived figure shows its formula and source numbers; a bound is never presented as exact (the "under 600 MB" case is a regression test).
- C3 zero résumés shipped with a blocking guard issue for entries the owner has flagged (the Affirm 4-blocker case), without removing relevant confirmed entries.
- C4 ATS findings contain no internal aliases; every `satisfied` status carries unit id, verification state and a confidence capped by its weakest element.
- C5 for ATCO, SOAR and Alternative Agency the pipeline yields level 1 and 2 bullets plus level 3 drafts with explicit confirmation slots; no level 3 assertion reaches an approved document unconfirmed.
- C6 confirmed context is stored once and reused on the next generation without a repeated question (integration test).
Dependencies: M17B (richer, reconciled text and the backfill for storage).

## M17D. Scoring architecture and composition
Scope: independent evidence, accomplishment, writing and relevance dimensions; the gate and confidence rule; capability-level relevance (the M16J zero-relevance finding); entry-significance priors; diagnostics for entries that received fewer bullets than their prior suggests; section independence in reports.
Acceptance:
- D1 writing improvements raise W only: a rewrite of identical facts never changes E or A; persuasive wording without new evidence never raises E (property tests).
- D2 a sparse source with excellent writing is not penalised relative to the same source with plain writing (A and E equal, W higher).
- D3 capability-level relevance gives the six M16J GitHub items relevance above zero for postings that name the capability, with no gain on postings that do not (the measured control).
- D4 priors: no rigid counts and no blanket multiplier (code review check); on the benchmark set relevant professional entries receive more bullets than under the baseline when evidence supports it, and a project with clearly stronger evidence still wins (both cases in tests).
- D5 no regression: the objective's factual-defensibility gate and page fit are unchanged; sweep constants recorded with their human-rating justification.
Dependencies: M17C (assertion provenance), M16J human ratings as calibration data (M17E).

## M17E. Evaluation
Scope: the M16J real-job benchmark (four arms, seven calls, Codex GPT-6.2 Sol medium, caps 10 attempts, 300 k input, 70 k output) executed first as the baseline once the owner review and a real job are available; then professional-versus-project section evaluation (technical depth, specificity, engineering judgment, impact, writing, relevance, factual defensibility) on ATCO, SOAR and Alternative Agency; blinded packets and the leak check reused; gates unchanged.
Acceptance:
- E1 the M16J benchmark ran under its approved plan hash and its report exists before any M17C or M17D change is merged to the benchmark path.
- E2 professional bullets are rated at least equal to project bullets on technical depth, specificity and impact **where the experience supports it**, with zero factual-defensibility gate failures.
- E3 reports list bullets per entry and the reason for any shortfall (no evidence, guard, relevance, space).
Dependencies: owner review, a real posting, per-run approval (live calls need explicit approval).

## M17F. Performance, tokens and caching
Scope: measure then reduce: shared evidence pack per evidence hash; one combined or narrower review call; skip recomputation when only unrelated data changed; incremental regeneration for a new posting with unchanged evidence; keep interpretation reuse; reduce serialisation of the evidence block; separate studio tasks from board-sync load (isolate or yield) after confirming contention.
Acceptance:
- F1 median wall time of a fresh generation falls by at least 30% against the A2 baseline on the same postings, without a change in blocking issues or ATS score beyond noise (±3).
- F2 input tokens per generation fall by at least 25%.
- F3 a repeated request with identical inputs makes zero model calls; a posting change reuses the evidence pack.
- F4 queue wait during a 50-board sync is no more than twice the idle queue wait.
Dependencies: M17A instrumentation.

## M17G. Continuous daily GitHub synchronization and webhooks
Scope: default 24 h incremental sync (head-SHA check first), jitter, daily request budget, health in the UI, re-analysis only on consent and subsystem-hash change; a signed push webhook that enqueues the same job, with HMAC verification, delivery-id dedupe and per-repository secrets; hosted endpoint or tunnel decision.
Acceptance:
- G1 an unchanged repository costs at most one API request per day.
- G2 a push marks affected proposals `stale` within one sync cycle and never starts AI analysis without standing consent.
- G3 webhook: invalid signature, replay and unknown repository are rejected with tests; the poll still converges if a webhook is missed.
- G4 rate-limit exhaustion defers cleanly (existing behaviour kept and tested).
Dependencies: repository linking UI (M16H) in production; a reachable HTTPS endpoint for webhooks only.

## M17H. Master Skills competency intelligence
Scope: aggregate competencies and skills across approved evidence into a suggested level per skill and competency (count, recency, ownership role, validation, metrics), shown with evidence and confirmed by the owner; finer competency catalogue by migration (circuit breakers, constrained optimisation, secure process execution); link capability evidence to requirement matching (with M17D).
Acceptance:
- H1 no level is ever asserted without owner confirmation; the suggestion shows its evidence and can be edited or dismissed.
- H2 a skill with no approved evidence is never suggested above "exposure".
- H3 new competencies ship with a migration, seed-test parity (`competencies.test.ts` style) and a documented mapping from M16 contributions.
- H4 the Master Skills view explains each suggestion in one sentence per evidence item and reports unsupported owner-claimed skills.
Dependencies: M17B (backfill) and M17D (capability matching); the migration needs separate owner approval.

## Cross-cutting risks
- Raising framing latitude increases the chance of an unsupported claim reaching a document; mitigated by C1 to C3 and by confirmation slots, not by the writer's discretion.
- Scoring changes can move results in ways that are hard to attribute; hence E1 (baseline first) and D5.
- Everything that touches production data (B, G, H migration) needs its own approval and backup step.
