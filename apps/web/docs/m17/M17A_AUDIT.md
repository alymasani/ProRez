# M17A: audit (Affirm résumé generation, ATS claims, retrieval and composition, performance, GitHub sync, skills)

Read-only. Evidence: the production Affirm "Software Engineer I, Backend" résumé (`res-cd9eb175…`, 2026-12-06 20:25 UTC, M14B composer, `gpt-6.2-sol` medium via Codex), its stored review and ATS checks, 60 recent workflow runs, the production master record, and the code. No AI call was made, nothing was written. Professional-experience findings are in `PROFESSIONAL_EXPERIENCE_INTELLIGENCE.md` (accepted) and are folded in below. Facts are marked **confirmed** (observed in data or code) or **hypothesis**.

## 1. Affirm résumé: root causes (ranked)

| # | Root cause | Evidence | Plan |
|---|---|---|---|
| 1 | Condensed master bullets (importer never upgrades text, drops context) | RECONCILIATION.md: production 91 chars vs file 160 for employment; 270 KB, "2 days versus 2 weeks", SharePoint bullet lost | M17B |
| 2 | Owner verification flags remove SOAR's and ATCO's strongest bullets | UKF, apogee predictor, visualizations, ATCO dashboard are `needs_verification` | owner review (no code) |
| 3 | The guard allows only restatement (numbers verbatim, unstated concepts blocked) | `facts.ts`; section 2 of the professional audit | M17C |
| 4 | **The generator picks entries the guard then blocks.** The résumé shipped with 4 blocking issues: Alternative Agency (employer and start month to verify), WeSave and Fridge (status and personal scope to confirm), Eleet (solo to confirm). M14B receives no list of unconfirmed entries; `guardResume` runs after. | Re-ran `guardResume` on the artifact against production evidence: 4 `needs_verification` blockers, 0 warnings | M17C (pre-filter and surface) |
| 5 | Relevance is technology-and-wording; entry choice differs from the AI review | Same run's review recommends replacing Eleet (C#/WinUI) with the DynamoDB stock project (the posting names AWS); retention: 50 inventory bullets, 16 planned, 11 included, 20 omitted for relevance, 13 for space | M17D |
| 6 | Quality and composition do not value professional experience | professional audit F5, F7 | M17D |
| 7 | Seniority possibly misread (**hypothesis**) | The stored interpretation says seniority `intern`, and the hiring reviewer states it "used the supplied intern rubric for the Software Engineer I posting". "Software Engineer I" is normally an entry-level (non-intern) title. Check the interpretation prompt and seniority mapping on this posting. | M17C/E |

Honest limits: an early-career candidate with 16 months of low-code and analytics work will not fully satisfy "launching backend systems at scale" (the ATS marks R2 unsupported, correctly). The goal is accuracy and the best defensible framing, not a higher score by assertion.

## 2. Unsupported ATS claims and provenance

The contextual ATS (score 65; hiring review also 65) is mostly well grounded: validation downgraded 6 model claims and left 0 ungrounded, and it reports genuine gaps honestly. Defects found:

1. **Internal evidence aliases leak into user-facing advice (confirmed).** Findings and actions read "Lead the ATCO experience entry with A27…", "Show A32 under Projects…", "List E10 under Experience…", "Use A47 under SOAR…". The aliases (A27, E10) are prompt-internal and meaningless to the owner. Fix: resolve aliases to entry and bullet text before storing or displaying (M17C).
2. **A preferred requirement is marked `satisfied` at confidence 0.99 while its own note says Kubernetes familiarity is unverified (confirmed).** R5 ("technologies like AWS, MySQL and Kubernetes") is satisfied by the *master* DynamoDB project (not on the résumé) and by MySQL on the résumé; Kubernetes has no evidence. "Like" examples were treated as an alternatives group, and the confidence number does not reflect the uncertainty text. Fix: separate `masterEvidence` (available) from `resumeEvidence` (shown) in the status, cap confidence by the weakest required element, and expose the uncertainty.
3. **Credit from master evidence not on the document (confirmed).** The category "skills 100 (1 of 1 preferred demonstrated)" counts a project that is not in the résumé; the panel says "scored only on evidence in this résumé". Reconcile the wording or the logic.
4. **Generic words listed as missing keywords (confirmed):** "building blocks", "business scenario", "clear", "well tested", "verbal". They are posting prose, not keywords; they add noise and invite keyword stuffing. Filter by the requirement-term extractor.
5. **No provenance on each claim to the owner's record (confirmed gap).** A status of `satisfied` carries evidence text but not the accomplishment id, its verification state, or whether the owner confirmed it. M17C adds `provenance: {unitId, verification, level}` per assertion.
6. **Eligibility check ignores header data (hypothesis).** R19 (residence province) says "candidate's current province of residence is unverified" although the master header shows "Calgary, AB". Confirm whether the eligibility check reads the header.
7. **Formatting risk "repetition of python, firebase"** is computed on the résumé; worth confirming it is not counted against evidence that must stay.
8. **Hiring score equals ATS score (65 and 65)** on this run; probably coincidence, test on other runs before trusting either as independent.

## 3. Evidence retrieval and composition
- Default composer is M14B (one model call chooses and writes). The M15 composer (retrieval, candidate bank, objective, search) is flag-gated and was the subject of M16J; M16J compares them on a real job once the owner review is done.
- M14B has no deterministic eligibility filter for entries or bullets flagged by the owner (root cause 4). M15 has one (`eligibility`).
- M15's objective treats projects and experience symmetrically and rates technical depth from literal text; see the professional audit and section 6 below.
- Retrieval relevance is technology-and-wording based (the M16J finding): capability-level relevance is the M17D item.

## 4. Latency
Measured from `workflow_runs` (production, Codex `gpt-6.2-sol` medium):

| Step | Wall time | Model time | Notes |
|---|---|---|---|
| `tailor_resume` (the Affirm run) | 170 s | 64 s | 106 s unaccounted: queue, lease and startup. The worker had just been restarted and was syncing the 320 newly approved boards at the same time (**hypothesis**: shared event loop). Earlier runs: 55 s (median of three runs: 63 s). |
| ATS context interpretation | (not recorded separately) | ≈ 60 to 90 s expected | A third sequential model call |
| Review `alignment` (hiring plus ATS) | 91 s | 89 s | 124 s and 188 s on earlier runs |
| `alignment` cache hits | median 3 s (56 runs) | n/a | caching works for repeated review |

End to end a fresh generation is three sequential Codex CLI calls, roughly 4 to 6 minutes. Each call pays a fixed ≈9.7 k-token CLI overhead (measured in M16).

## 5. Token consumption
Affirm run: generation 17,467 in / 4,072 out (1,053 reasoning); review 19,874 in / 5,182 out (904 reasoning); ATS interpretation call additional (not stored). **Cached input tokens: 0 on every run.** Estimated total about 55 k in and 12 k out per fresh generation, of which about 30 k input is the same evidence block serialised three times. Plan cost is zero dollars (ChatGPT plan), but input volume bounds speed and the plan's usage allowance.

## 6. Caching and repeated computation
- Present: `document_checks` keyed by artifact, kind, provider, job-description hash and schema version; interpretation reuse (`reusedInterpretation`); evidence-hash-keyed contexts; layout measurement caching.
- Gaps: no prompt-prefix reuse across the three calls (evidence block resent, `cachedInputTokens` always 0, expected because the Codex CLI provides no cache control); job interpretation recomputed per artifact unless the same job hash; no cross-job reuse of the evidence-side work (unit extraction, competency tagging, bank candidates). The M15 bank cache (keyed by evidence hash, matrix key, unit ids) is the right shape but is off by default.
- Opportunity (M17F): one shared "evidence pack" per evidence hash, a combined interpretation-plus-review call or a narrower review prompt, and incremental regeneration when only the posting changes.

## 7. Continuous daily GitHub synchronization
- Present: `lib/repo-index` worker with manual and scheduled jobs (`PROREZ_REPO_SYNC_ENABLED=true`, `PROREZ_REPO_SYNC_SCHEDULE=on`, per-repository `syncIntervalMinutes`; due jobs enqueued every 5 minutes), rate-limit and revocation handling, snapshot/subsystem model, stale detection. Nothing is linked yet (0 repositories), so none of it has run in production.
- Needed for daily sync: a default 24 h interval and jitter; conditional requests (compare head SHA first, skip if unchanged) so an idle repository costs one request; a per-day request budget; analysis never auto-runs (consent per M16: re-analysis only when the owner authorised it and a subsystem hash changed, otherwise only mark proposals `stale`); visible sync health in the UI.

## 8. Future webhook integration
- Absent (no webhook code). Design: a signed `push` webhook (HMAC verification, replay and delivery-id dedupe, per-repository secret) that only enqueues the same sync job as the daily poll; the poll remains the safety net. Dependencies: a publicly reachable HTTPS endpoint (today the app runs on `127.0.0.1`, so a hosted deployment or a tunnel is required), secret storage (`lib/github/secrets.ts` exists), and event scope limited to repositories the owner linked.

## 9. Master Skills competency intelligence
- Present: `/skills` with catalogue skills, user skills with verification and evidence; competencies catalogue (about 50 entries) and contribution-to-competency links; proficiency levels (`exposure` … `advanced`) in composition types.
- Gaps: competencies are inferred per contribution but never aggregated into a Master Skills view; no evidence-weighted proficiency suggestion; M16J exposed that capability labels (circuit breaker, constrained optimisation, restricted execution) have no competency of their own.
- Proposal (M17H): derive a **suggested** level per skill and competency from approved evidence (count, recency, ownership role, validation, metrics), shown with the evidence and never self-asserting (the owner confirms or edits); a finer competency catalogue by migration; link skills to requirement-matching so capability evidence earns relevance (also M17D).

## 10. Approved decisions folded in
- Inference levels 1 to 4 (direct, professional interpretation and derived metrics, plausible expansion needing confirmation, fabricated or contradicted). Levels 1 and 2 are automatic; level 3 yields ambitious drafts with explicit confirmation slots; level 4 stays blocked. Owner-provided internship experience is legitimate evidence without GitHub.
- Guard distinguishes unsupported **wording** from unsupported **factual assertions**; derived approximate metrics allowed; provenance, attribution and uncertainty kept.
- Independent scoring dimensions (evidence quality, accomplishment quality, writing quality, job relevance); writing cannot raise factual confidence; sparse source text does not penalise good writing.
- Soft entry-significance priors, no quotas, no blanket multiplier.
- Details and acceptance criteria: `M17_PLAN.md`; design notes below.

## 11. Design notes for the approved architecture

**Fact validation (M17C).** Decompose each bullet into typed assertions (technology, number, scale, ownership, outcome, mechanism, status) and classify each: L1 stated in the cited unit; L2 entailed (a derived number with its formula and "about", a domain label implied by stated facts, a restatement in the posting's term); L3 plausible expansion (mechanism, scale, business value, an unnamed technology), allowed only as a draft with a `confirm` slot; L4 contradicted or unsupported fabrication (a number not derivable, a technology the records do not support, simulation described as production). Blocking: L4, and any L3 assertion in a document being approved without owner confirmation. Warnings only: generic wording, length, filler, cliches (wording issues never block). Each kept assertion stores provenance (unit ids, verification state, derivation) and uncertainty. Derived-metric rules: same unit, computed from cited numbers, ranges propagate (a bound stays a bound: "under 600 MB" gives "at least about 3x", not "4–5x"), rounding stated.

**Scoring (M17D).** E (evidence quality): from provenance and verification only; the writer cannot change it. A (accomplishment quality): rated on the source facts (technical depth, scope, impact, ownership), independently of phrasing. W (writing quality): rated on the text (precision, concision, tailoring, readability); improvements raise W only. R (job relevance): requirement and capability match. Selection utility = R × A × g(W) with E as a gate and a confidence multiplier shown to the owner, never boosted by W. Existing five quality dimensions map into A (technicalDepth, impact, ownership, specificity) and W (new), with `professionalContext` folded into A's scope. The "model rating capped at proxy plus 1" rule applies only to W and A's text-proxy fallback, never to E. Calibrate against the M16J human ratings.

**Entry-significance prior (M17D).** S_e in 0..1 = 0.30 relevance (best requirement credit among the entry's units) + 0.20 technical depth (mean A of the top three units) + 0.15 demonstrated impact (units with metrics or outcomes) + 0.15 professional responsibility (confirmed role kind) + 0.10 ownership (share with owner-confirmed role) + 0.10 duration (log-scaled months). Weights are starting hypotheses for a sweep. It adds a diminishing bonus λ·S_e·γ^(k-1) to the objective for the k-th bullet of entry e **only for candidates with positive utility**; no multiplier by entry type, no quota; projects use the same formula and win when their S_e and units are stronger.
