# Critique Stage 1b results: corrected separate critique, Affirm Direct V2.1 (2026-12-09)

**Approval.** Owner-approved under `fc65b24b3468f02d`, implementation `4669c7cfdcb62a43`. Before the run I re-planned with 0 calls: the approval hash, the fingerprint and both request hashes were identical to the approved plan, and the plan checks passed (snapshot and eligible evidence identical; 63 units).

**Execution.**
- 2 of 2 calls succeeded. There were no retries, no fallback and no refusals.
- Run folder: `docs/m16/m16j/private/affirm/critique/2026-12-09T22-12-10-292Z/` (gitignored). The raw responses are stored there and their sha256 hashes match.
- Flags are unchanged. Nothing is committed. Stage 2 was not run.

## 1. Consumption

| Call | Request hash | Input | Cached | Output | of which reasoning | Latency |
|---|---|---|---|---|---|---|
| s1b_ats (`ats-context-v2.1`) | `2bd7f218…49ad6b` | 19,630 | 0 | 7,419 | 1,034 | 130.4 s |
| s1b_hm (`hiring-review-v3.1`) | `99ba6068…110a80` | 23,957 | 0 | 5,562 | 1,493 | 83.6 s |
| **Total** | | **43,587** (ceiling 64,000) | 0 | **12,981** (ceiling 22,000) | 2,527 | wall time 3 min 38 s |

- **Estimate accuracy.** The calibrated input estimate was 43,199; the actual was 43,587, 0.9 % higher.
- **Per-call caps.** Both calls stayed within their caps (ATS 30k / 12k; HM 34k / 10k).
- **Billing.** The calls ran through the Codex plan, so there is no per-call charge. Ephemeral exec does not expose the plan-allowance percentage.

## 2. Validation of the run

- **What the HM request contained.** The sent HM request hash equals the planned one, and its full text was inspected. It contains:
  - the résumé, the full posting, role context, measured layout, the rubric and the evidence;
  - `<checks>`, which holds only "Fact guard: 0 blocking finding(s)". There are no requirement statuses, ATS or file scores, keyword lists or readiness conclusions.
- **Context independence.** Before the run, the HM request hash was shown to be identical with and without a real ATS context.
- **Measured layout.** The `<layout>` block reads "Rendered pages: 1 (measured on the rendered PDF) … 96 % … (measured from text positions)", and the reviewer's rationale cites the measured page. The shared-renderer fix held.
- **Evidence.** Both calls used the expanded-eligibility snapshot, which is identical to the cross-role run (63 units). The ATS pack is posting-ranked; the HM pack is job-text-ranked with the current document. Validation found:
  - 0 dropped or ungrounded matches;
  - 8 matches downgraded by code;
  - 0 job-title requirements;
  - 0 inferences from credentials or skills.

## 3. Requirement interpretation (call 1)

22 requirements:

| Category | Count | Requirements |
|---|---|---|
| Mandatory qualification | 4 | R6, R7, R8, R9 (the four "What we look for" technical bullets) |
| Core responsibility | 1 | R5 (operations, metrics and on-call) |
| Professional behaviour | 6 | R1, R2, R3, R4, R10, R11 |
| Eligibility | 1 | R12 (province of residence) |
| Background | 10 | R13–R22 (mission, pay, benefits, legal) |

Compared with the posting:

- **Correct.**
  - The job title is not a requirement.
  - "one of Python or Kotlin" and "AWS, MySQL and Kubernetes" are kept as alternative groups.
  - Background is not scored.
  - Residence is eligibility and unresolved, not a fault.
  - "Take ownership of your growth, seeking feedback" is a behaviour, although the posting lists it under "What we look for". That is a defensible reading.
  - No behaviour was credited from the AWS certification.
- **Debatable.**
  - R6 merges "backend systems at scale" and "Python or Kotlin" into one 4-facet requirement. The posting does put them in one sentence, but they are two qualifications.
  - R3 ("balance speed and quality … protecting systems from downtime") is classed as a behaviour although part of it is technical.
  - The model segmented more coarsely than in Stage 1 (R6 4 facets, R7 2, R8 4, R9 3). §4 shows how much this matters to the score.

## 4. Qualification score decomposition (13 / 100)

**Aggregation.** The qualification score is the weighted average of the live qualification categories:

> 13.0 = (mandatory **8** × 30 + preferred **7** × 10 + terminology **27** × 15) / 55

The skills category (weight 20) had no requirements: every technology sits inside a mandatory compound. Its weight therefore drops out of the denominator.

**Credit per requirement.** Each category is the mean credit of its requirements. Code gives credit as follows:

| Situation | Credit |
|---|---|
| One unit shows **all** facets | direct 1.0 / contextual 0.75 |
| Facets shown only partly, or only by different units | 0.4 × (facets shown ÷ facets) |
| Mandatory requirement shown only by transferable evidence | 0 |

So one requirement in the mandatory group can add at most 30/55/5 = 10.9 points, and one in the preferred group at most 10/55/6 = 3.0 points.

| Req | Text (shortened) | Category | Status / assessment | Shown on page | Record only | Credit | Points | Uncertainty (model) |
|---|---|---|---|---|---|---|---|---|
| R5 | Support operations/availability: metrics, escalation, on-call | core responsibility | partial | 1 of 4 facets (X1.4 SharePoint maintenance, contextual) | metrics (SOAR visualization) | 0.10 | 1.09 | metrics, escalation, on-call unconfirmed |
| R6 | Work/internship designing, developing, launching backend at scale; Python or Kotlin | mandatory | partial | 2 of 4: internship (ATCO, direct); backend design (X1.2, transferable, 0 for mandatory) | Python facet: Fridge app service (omitted) | 0.20 | 2.18 | no backend launch at scale in work; Power Apps scale unconfirmed |
| R7 | Distributed-systems building blocks; AWS, MySQL, Kubernetes | mandatory | omitted | 0 of 2 | Fridge app integration, publish-subscribe, MySQL (X4.1), DynamoDB | 0 | 0 | breadth of distributed-systems knowledge unconfirmed |
| R8 | Problem → multi-component solution; clear, tested, extensible code | mandatory | partial | 1 of 4 (X6.1 tests, direct) | multi-component (Fridge app; Stripe checkout) | 0.10 | 1.09 | readability, extensibility not established |
| R9 | Large code base, debugging others' code, code reviews | mandatory | unknown | 0 of 3 | none | 0 | 0 | no evidence (not proof of absence) |
| R1 | With team support, work on team tasks | behaviour | omitted | none | ParaGuardian capstone | 0 | 0 | individual scope unconfirmed |
| R2 | Collaborate proactively; visibility of risks and trade-offs | behaviour | omitted | 0 of 3 | capstone, SOAR | 0 | 0 | stakeholder updates not established |
| R3 | Balance speed and quality; business goals; no downtime | behaviour | partial | 3 of 4 (X1.2, X1.1, contextual) | none | 0.30 | 0.91 | no downtime protection shown |
| R4 | Team community, growth activities | behaviour | unknown | none | none | 0 | 0 | none given |
| R10 | Ownership of growth; seek feedback | behaviour | unknown | none | none | 0 | 0 | none given |
| R11 | Verbal and written communication | behaviour | partial | 1 of 3 (X6.1 documented test plan, contextual) | none | 0.13 | 0.40 | verbal and global collaboration not shown |
| R12 | Reside in a listed province | eligibility | unknown (unresolved) | not scored | none | not scored | 0 | residency not established |
| R13–R22 | Mission, team, pay, benefits, legal notices | background | not scored | none | none | not scored | 0 | none |
| Terminology | Exact posting wording: 3 of 11 requirements | file text | none | Python, AWS, MySQL found | none | 27/100 | 7.36 | none |

Points total 13.03. Mandatory 8 contributes 4.36, preferred 7 contributes 1.27 and terminology 27 contributes 7.36.

### Where the questionable results come from

1. **Document coverage defect (confirmed). This is the cause of the wrong user-facing text.**
   - **R6, Python facet.** The model cited A36 (K-means in Python, on the page as X3.1) as direct evidence. The retention check compared the facet's words ("experience using Python or Kotlin") with the page bullet and found only "python", 1 word in 4, so it marked the facet "rewritten away". The check ignores the requirement's terms and alternatives. The page shows Python in 4 bullets and the skills list.
   - **R7, technology facet.** The abstract facet "familiarity with an example technology" shares no words with X4.1 "JPA/MySQL-backed Spring Boot API", so MySQL counts as lost. As a result the panel's risk text says "your record supports it but this page does not show it", which is false: MySQL appears in X4.1 and the skills list, and AWS appears in the skills list and the certification.
   - **A52 (Flask backend, X2.2).** The model's contextual citation was also discarded, because the quote was paraphrased in the rewrite.
   - **Counterfactual** (honouring terms and alternatives in the retention check, computed by hand from the stored matches): R6 becomes 0.30, R7 0.20, mandatory 14, qualification 16. That is about 3 points, which is small. The *wrong explanation shown to the user* matters more than the number.
2. **Score aggregation (the dominant driver).**
   - Any compound requirement whose facets are not **all** shown by one unit is capped at 0.4 × the fraction shown, even when every facet shown is direct evidence. Coarse compounds therefore score very low.
   - The same document scored **26** in the replay (Stage 1 segmentation, where "Python or Kotlin" was its own satisfied requirement) and **13** here. Segmentation alone halves the score: the metric is not stable.
   - **Terminology** is 27 % of the score (15/55). It counts the posting's exact wording of behaviours and duties ("support of your team", "speed and quality", "business scenario") as missing terms.
   - Behaviours make up the whole preferred group, and a résumé can rarely show them.
3. **Requirement interpretation (secondary).** The coarse 4-facet compounds (R6, R8) feed the cap above. Merging Python/Kotlin into the backend-at-scale requirement is defensible on the posting's wording but costly under this aggregation.
4. **Evidence matching (minor).** The matches are mostly reasonable and grounded. The model cited A23 (Fridge Python service, not on the page) rather than SOAR X2.1 ("pipeline in Go, Python, and Svelte") for the backend and Python facets.

**Conclusion.** 13 does not reflect how well this page meets Affirm's technical bar; the hiring manager scored it 72 for this role. The low number comes from aggregation rules and one coverage defect, not from the evidence. I have not tuned anything toward a higher number. Possible changes are listed in §8, for a decision.

## 5. Hiring-manager review (call 2; independent): 72 / 100

| Category | Level | Category | Level |
|---|---|---|---|
| Direct relevance | 3 | Writing quality | 3 |
| Transferable significance | 4 | Persuasiveness | 3 |
| Engineering depth | 4 | Ownership and judgment | 4 |
| Accomplishment strength | 4 | Content prioritization | 3 |
| Differentiation | 4 | Information density | 3 |
| Credibility | 4 | Visual presentation | 4 |

- **Assessment.** "A credible early-career backend candidate with measured performance gains, Python service work, and a Java/MySQL project … The page undersells the strongest example of personally building across backend components and writing tests for the same app."
- **Strengths.**
  - ATCO X1.1 memory and latency figures.
  - SOAR stateful backend, replay and large-dataset strategy (X2.1–X2.3).
  - The cinema API and payment flow.
- **Weaknesses.**
  - Major: no single example of designing, developing and launching a backend at scale in work.
  - Major: the Fridge Scanning entry reads as test-only.
  - Minor: the WeSave bullets repeat spending summaries.
- **Uncertainty.**
  - It saw no page image.
  - Launch scale and large-codebase or code-review experience are unresolved.
  - On-call, collaboration and feedback are interview topics.
  - Availability given the Jan. 2028 graduation date is unresolved.
  - Eligibility is unresolved.
- **Verdict.** `ready_after_fixes`, blocked by recommendation 1. The reviewer gave this verdict; code did not force it.

**Against the posting, the résumé and the human observations.**
- It credits the ATCO memory and latency result, as the human review did.
- It does not flag the static-fire bullet; it praises it as differentiating.
- It treats behaviours as interview topics and residence as unresolved.
- Its main gap, professional backend launch at scale, is real against the posting.
- It differs from the human ranking, which put this document first, by not calling it ready outright. Its stated reason (the test-only Fridge entry undersells verified Python service work) is supported by the record (A23) and the page (X6.1). This difference is not an error.
- The graduation-date availability point is new and legitimate. It is a screening fact, not a résumé defect.

## 6. Recommendations (after unification)

| # | Class | Selectable | Location | Change | Evidence | Applicable |
|---|---|---|---|---|---|---|
| 1 (blocking) | Omitted evidence | Yes (1 operation, no conflicts) | Fridge Scanning, bullet 1 | "Built a Python/OpenCV ingredient scanner that fed GPT-4 recipe generation via Node.js. Tested the backend with unit and integration tests." Trade-off: drops the test-plan mention | A23 (built the service) + A25 (tests) | **No:** fact guard false positive, see §8 |
| 2 | Writing | Yes | WeSave, bullet 2 | "Pulled transactions via Salt Edge and used Prophet to forecast daily withdrawals 7 days ahead." Same length | Salt Edge + Prophet units | Yes |
| Gap | Skill gap (reviewer) | n/a | n/a | "Check whether a professional backend launch can be documented" (no record evidence) | none | Never an edit |
| Gap | Merged | n/a | n/a | Reviewer's "concrete debugging and code-review example" merged into ATS gap R9 | none | n/a |

- **Specificity and relevance.** Both edits name an exact place, give before and after text, and tie to the posting (Python, multi-component work and testing; financial-data handling).
- **Independence.** Each is one operation and they don't conflict.
- **Evidence.** Both are grounded in record units.
- **Duplication.** None. Cross-review dedup worked (debugging/code review), and no recommendation was bundled.
- **Defects.**
  - #1 is a correct, evidence-supported fix that the user cannot apply automatically, because of the guard false positive.
  - #2 is classed "writing" although it brings an omitted record unit (Prophet) onto the page ("missing evidence" would be more accurate). This is minor.

## 7. Readiness

| Layer | Result |
|---|---|
| Hard blockers (fact guard, text extraction, confirmed-unmet eligibility) | **0** |
| Qualification risks (not blocking) | 6: R5, R6, R8 partly shown; R7 "record supports but page omits" (**wrong**, see §4.1); R9 no evidence; R12 residence unresolved |
| Hiring-manager verdict (independent) | **ready_after_fixes**: apply recommendation 1. The launch-at-scale gap is a screening risk, not a blocker |
| Overall (overall-v2: 0.4 × 13 + 0.6 × 72) | **48**, depressed by the qualification metric (§4) |

Zero hard blockers did not by itself make the document ready: the reviewer's own judgement still asks for one fix, and that is preserved. Nothing was forced.

## 8. Remaining deficiencies (not fixed: the approval did not cover implementation changes)

1. **Coverage retention ignores terms and alternatives** (`contextualAtsV2` → `retained`). This causes false "rewritten away" results for Python and MySQL and a false risk text for R7. Proposed fix: a facet is retained when the citing text shows any of the requirement's terms or alternative members relevant to the facet, or the model's quote. Needs a regression test with this run's R6 and R7.
2. **Score instability from segmentation.** The compound partial cap (0.4 × fraction) plus coarse facets halves the score (26 → 13) for the same page. This needs a design decision, for example credit per facet at each facet's own level, with the "separate contexts" cap applied only to facets that must co-occur ("at scale"), not to independent clauses joined by "and".
3. **Terminology weight** (27 % of qualification) penalises not copying the wording of behaviours and duties. It should count only qualification and technology terms, or carry a smaller weight. This is a rubric decision for the owner.
4. **Skills category vanishes** when technologies sit inside compounds (its 20 weight drops out). This is a consequence of item 2.
5. **Attribution guard sentence boundary** (`lib/profile/attribution.ts` `clauseVerbs`): a second verb after a full stop ("… Node.js. Tested …") is not recognised, so a correct multi-source bullet is blocked. Proposed: also split clauses on sentence boundaries. This blocks the HM's only blocking fix from being applied automatically.
6. **Recommendation class:** a writing-type recommendation that adds an omitted record unit stays "writing" (minor).
7. **Interpretation:** "Python or Kotlin" is merged into the backend-at-scale compound, and R3 is classed as a behaviour. Both are defensible readings. They matter mainly through item 2.

**Known unresolved test issues (recorded, not fixed):**
- The frozen M15 `lib/profile/m16i.test.ts` composing case times out (5 s) under full-suite load and passes alone.
- `tests/db/board-reliability.db.test.ts` "concurrent registrations of one board" fails intermittently under full-suite load and passes alone.
- eslint reports 6 errors in the committed `scripts/affirm-export-job-and-A.cjs` and `scripts/affirm-snapshot-copy.cjs` (`require()` imports).

The suite is therefore **not** fully green: all other tests pass with these three known exceptions.

**Scope.** Stage 2 has not been proposed or run. Combined critique is deferred. No flags were activated, the résumé was not regenerated, and no other calls were made.
