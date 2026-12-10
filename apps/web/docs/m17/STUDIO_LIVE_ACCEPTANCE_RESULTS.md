# Final live Resume Studio acceptance: results (2026-12-10)

**Verdict: PASS. The workflow is accepted, with backlog items and one labelling fix required before rollout (§7).** Approval `5999bc116fa03859`, implementation `c28f3008719c442a` (verified at worker start), run inside the window (06:50–07:03 UTC, which expires 2026-12-17 06:00 UTC). Scratch database `prorez_studio_acc`. No production record, flag or database was touched.

## 1. Calls: 4 of 4 authorised, no refusal, retry, fallback or halt

| # | Step | Request hash | Contract check | Input | Cached | Reasoning | Output | Latency |
|---|---|---|---|---|---|---|---|---|
| 1 | Direct V2.1 generation | `9bb3b172a6c378ca…` | exact, planned window | 21,346 | 0 | 1,190 | 4,618 | 72.5 s |
| 2 | ATS interpretation v2.1 | `31443e76710971b8…` | exact, 06:00–12:00 UTC window | 19,947 | 0 | 489 | 9,743 | 188.0 s |
| 3 | HM review v3.1 of v1 | `0e9af52dca719273…` | system/schema contract, newest version v1 | 24,115 | 0 | 1,302 | 6,110 | 100.1 s |
| 4 | HM reassessment of v2 | `0c84486a0dd3928d…` | contract, newest version v2 ≠ v1 | 24,089 | 0 | 1,214 | 5,304 | 84.8 s |
| | **Total** | | | **89,497** / 128,000 | 0 | 4,195 | **25,775** / 44,000 | 445 s model time |

The output figures are as Codex reports them. Codex lists reasoning separately, and even adding it to output gives 29,970, still under the limit. Wall-clock time from **Generate** to the exported files was 12 min 2 s, including the time I spent reviewing and choosing recommendations.

## 2. Workflow evidence

| Requirement | Evidence |
|---|---|
| Résumé shown before the critique | v1 was created **79.1 s** after Generate. The UI showed "Résumé v1 · Draft" with the review "Running…" and "Overall withheld". No review was shown as current. |
| Automatic critique | The follow-up review was queued in the version's transaction and ran `ats-context` and then `hiring-review` (2 calls) with no user action. |
| Raw responses journaled | Each call was written to `sent/` before sending and to `responses/` on receipt, and also stored in `document_checks` with its sha256. The generation response is linked to the v1 version it produced. |
| Applied as one version | Three recommendations became v2 (parent v1). The ATCO regression was accepted explicitly in the UI. |
| ATS interpretation reused | The reassessment run sent only `["hiring-review"]`. There is one interpretation row (`intel:ats-context:1a12bbf7…`) and one raw ATS response. The guard saw no ATS attempt. Qualification was recomputed for v2 (48 → 49) from the cached interpretation. |
| No stale review shown as current | During the reassessment the v2 panel read "Running… Last review of v1 is stale: this version was edited after the review", with HM "running…" and the overall score withheld. Each review row is bound to its own version (v1: `504b6348…`, v2: `2ab1eacd…`). |
| Version comparison | The panel showed v1 → v2 with the three applied titles: qualification 48 → 49 (+1), HM 71 → 73 (+2, within noise), overall 62 → 63, page fill 98% → 94% (both measured), fact guard 0 → 0, 2 categories up and 0 down. |
| Approval and export | v2 approved. One export task with 0 provider attempts. PDF and DOCX are bound to v2 (artifact id and version), the stored sha256 matches, and all export checks passed. The PDF text contains 99.8% of v2's words. The DOCX check read 94.9% only because the extractor joins tab-separated runs ("Engineer"+"Oct."); no content is missing. |

## 3. Critiques

**v1 (initial).**
- HM **71**, verdict *ready after fixes*: "Feature the documented thermocouple calibration and validation work".
- Qualification **48** (provisional; unknownShare 0.34). File compatibility 100.
- 0 hard blockers. Work authorisation and security clearance were *unresolved, confirm yourself*, and were not counted as failures.
- Main finding (major): the page gives no concrete example of a hardware test.
- Minor findings: the candidate's own scope in the SPI drivers is unclear; SharePoint and AWS take space; the capstone bullet runs its clauses together.

**v2 (refreshed).**
- HM **73**, *ready after fixes*. Qualification **49**.
- Persuasiveness and visual presentation each moved up one level.
- Main finding (major): the thermocouple bullet I accepted does not name its validation checks. The reviewer now proposes the stronger record "Led flight-sensor calibration… Python… statistical and ML filtering".
- Both reviews kept the "not proof you lack it" distinction on every unknown item.

## 4. Recommendations: applied and declined

| Recommendation | Decision | Evidence and reasoning |
|---|---|---|
| Replace the LabJack plotting bullet with thermocouple calibration | applied | Record `57f0ac70`, which the reviewer rated its top fix. In hindsight it was weak: the record text is vague, and the reassessment criticised it (§6). |
| ATCO: two-way file transfer instead of SharePoint administration | applied, regression accepted | Record `93e6450f`. Implementation work is a better fit for an embedded/integration role than site administration; the site and user counts were dropped. |
| Make the capstone pipeline wording clearer | applied | Record `0a68df15`. Separates synchronization from validation and calibration and keeps "Contributed to". |
| Add the Arduino console (+4 lines) | declined | The page was 98% full and the item carried a regression. Two strong embedded projects are already present, so a project replacement was not forced. |
| Remove the AWS credential | declined | Only useful together with the Arduino addition. |
| SPI driver scope | not applicable | Needs the owner to say which driver code they personally wrote. |

## 5. Document quality

**v1 (generated).**
- Relevance and selection are strong: the STM32H7 apogee predictor under a 64 KB heap budget, SPI ADC/AFE drivers, flight-data replay, the **UKF** (missed by M15), the ParaGuardian STM32H7/FreeRTOS capstone, and the measured ATCO results (2–3 GB → under 600 MB; ~2 min → 15 s; 3 weeks).
- Attribution is correct: "Contributed to" for team drivers and the capstone pipeline, "Contributing to the team's design" for sensor fusion.
- One page, 98% measured. Fact guard: 0 blocking, 0 warnings.
- Omission: the "Led flight-sensor calibration" record (Python, statistical and ML filtering), one of the stronger testing and calibration items.

**v2 (edited).**
- Modest, mixed improvement:
  - the ATCO swap and the capstone clarity are real gains;
  - the thermocouple swap traded a concrete LabJack tool for a vaguer bullet.
- One page, 94% fill, cleaner wrapping. 0 fact-guard blocks, no unsupported claims added.
- HM +2 is within review noise. No score increase was required or expected.
- **Approved version: v2**, being the reviewed and edited version with no new risk. The reviewer's next fix (the flight-sensor calibration bullet) would need a fifth call and was not run.

## 6. Defects and backlog

**Critical workflow failures:** none.

**Fix before rollout:**
1. **"Readiness: ready to submit" after export** appears next to the HM verdict *ready after fixes* with an open major finding. This breaks the rule that zero hard blockers does not mean the résumé is ready. The checklist should be relabelled (e.g. "Submission checklist complete"), or it should show the HM verdict as well.

**Backlog (minor):**
2. **Recommendations swing back and forth.** v1's top recommendation used the vaguer of two supporting records. The v2 review then proposes the stronger record and suggests re-adding the LabJack tool the v1 edit removed. Recommendations should weigh every supporting record, and a reassessment should know which trade-offs were just accepted.
3. "Mandatory qualifications your records do not support: … genuine gaps … never add them" is worded as a confirmed absence, while the risk list correctly says "not proof you lack it". Align the wording.
4. The comparison block labels the qualification score "ATS Compatibility".
5. The not-assessed message repeats its prefix ("Qualification alignment could not be reliably assessed: Qualification alignment could not…").
6. While the review is running, pages show "(estimated)" even though generation measured the page.
7. The generator left out "Led flight-sensor calibration".
8. The ATS evidence pack is ordered partly by recency, so the exact request changes as time passes. This is handled by the hourly hash windows; consider passing a fixed date into the code for reproducible requests.
9. The DOCX text extractor joins tab-separated runs (affects diagnostics only).

## 7. Production rollout checklist (not executed; each step needs owner approval)

1. Fix item 1 above (UI label), with a unit or e2e test.
2. Decide items 2–3 (recommendation evidence choice; gap wording) or record them as accepted backlog.
3. Commit the M17 work on a branch with a PR. Run unit, type, lint, DB and e2e tests, and record the known failures: the M15 `m16i` timeout, the intermittent board concurrency test, the intermittent `persistence.spec` focus check, and the six lint errors in `scripts/affirm-*.cjs`.
4. Production environment (web and worker identical):
   - `PROREZ_INTEL_GENERATOR=direct-v2.1`
   - `PROREZ_INTEL_REVIEW_ENGINE=v3`
   - `PROREZ_INTEL_CRITIQUE=separate`
   - `PROREZ_INTEL_EVIDENCE=structured`
   - eligibility: the default `expanded` under direct generation
   - `PROREZ_INTEL_CORRECTIVE_PASSES=0`, or keep 1 and accept a possible second generation call within `TASK_CEILINGS`
   - `PROREZ_STUDIO_FALLBACK` as preferred
5. Mark the qualification and overall percentages as provisional in the UI copy.
6. Restart every worker on the new build. The protocol and build stamp make stale workers visible; confirm only one build is running.
7. Owner action: update the production static-fire record to the agreed wording (applied here to the scratch copy only).
8. Smoke test in production: one generation on a real posting, its automatic review, and one export. Watch AI usage and raw-response rows.
9. Rollback: unset the three flags. The m14 / v2 paths are unchanged and cached reviews are keyed by engine.
10. Then close the M17 Resume Studio intelligence milestone. Next phase: Cover Letter Studio.

## 8. Artifacts (git-ignored: `docs/m16/m16j/private/affirm/studio/live/`)

- `deliverables/`:
  - `v1-rendered.pdf` (original)
  - `v2-rendered.pdf` (edited)
  - `approved-export.pdf` and `approved-export.docx`
  - `v1.json` and `v2.json` (content)
  - `summary.json`: versions, diff, export verification, runs, raw rows and review bindings
  - UI screenshots
- `sent/1-gen … 4-hm2.json`: full request text and hashes, written before sending.
- `responses/…`: raw output, sha256 and usage.
- `ledger.json` and `worker.log`.
- `ui/`: panel text at each step.
- `tools/`: the 0-call collection scripts.
- Database: `prorez_studio_acc` (versions, reviews `504b6348…` and `2ab1eacd…`, raw rows, exports). The preflight is in `docs/m17/STUDIO_ACCEPTANCE_PLAN.md`.
