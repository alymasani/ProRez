# Cross-role critique acceptance — results (2026-12-10)

Approved run: hash `d03bd27536e960b2`, implementation `06b04a3cc01eb542`. The fingerprint and all four request hashes were re-verified before sending. The run used separate critique with the corrected ATS interpretation (ats-context-v2.1) and the independent HM review (hiring-review-v3.1), on gpt-6.2-sol at medium effort. Raw responses are kept in `docs/m16/m16j/private/affirm/critique/2026-12-10T05-08-41-122Z/responses/`, and the outcomes are in `separate-{embedded,mldata}_lean.json` in the same folder. Production flags are unchanged and nothing is committed.

## Consumption

| Call | Input (estimated) | Input (actual) | Cached | Output | Reasoning | Latency |
|---|---|---|---|---|---|---|
| acc_embedded_ats | 23,052 | 19,962 | 0 | 9,212 | 325 | 181 s |
| acc_embedded_hm | 27,006 | 24,192 | 0 | 5,160 | 907 | 87 s |
| acc_mldata_ats | 23,874 | 20,566 | 0 | 8,441 | 719 | 157 s |
| acc_mldata_hm | 27,799 | 24,732 | 0 | 6,486 | 1,090 | 111 s |
| **Total** | 101,731 (calibrated 90,541) | **89,452** of 128,000 | 0 | **29,299** of 44,000 | 3,041 | 9 min 09 s wall |

There were 4 attempts, with no retries, refusals or fallback. Every call stayed under its own cap.

## Verdict

| Component | Result |
|---|---|
| Independent HM critique | **Pass**, with one notable miss (UKF, embedded) |
| Restoring omitted experience or projects | **Pass**: Eleet (embedded), ATCO and Art Museum (data); all applicable |
| Requirement interpretation | **Pass**: alternatives kept as one group (Databricks/Snowflake/BigQuery; C/C++/C#/Java); eligibility unresolved, never confirmed unmet; background excluded |
| Readiness separation | **Pass**: embedded has 0 blockers, and the reviewer chose `not_ready` on its own. Data has 1 fact-guard blocker (see F5). |
| Measured layout | **Pass**: both measured, 1 page; fill 0.98 embedded, 0.96 data |
| **qualification-v2 aggregation** | **Fail**: four deterministic defects (C1–C4) make the score and some risk text unreliable |

Because qualification-v2 fails, the final Studio workflow plan is **not** prepared. All four defects are deterministic. They can be fixed and checked by replaying these four saved responses (0 calls).

## Critical acceptance failures (qualification-v2, deterministic)

**C1. A one-unit group takes the whole group weight.**
- Group weight is shared by however many units the group has. In embedded, the skills group holds one unit, the development-tools requirement (Visual Studio / Code Collaborator / RTC). It is unknown and scores 0, yet it carries 20/60 = **33% of the headline**.
- In data, three unknown units (cloud platform, "cloud data platforms", dbt/Terraform) carry the same 33%.
- So a single obscure preferred requirement moves the score by a third, and unknown preferred tools act like confirmed gaps. This breaks "segmentation must not determine influence" and "unknown ≠ unmet".

**C2. Distinct facets merge as duplicates.**
- The 80% word-overlap rule treats differences of one word as the same capability.
- In embedded R1, "embedded and ARM-based software design / development / integration / testing" collapsed into one unit. The testing facet, which was only named on the page (0.35), was counted at design's 0.75.
- R8 (system-level testing vs integration) merged the same way.
- R23 ("hardware-based systems or embedded Linux") merged into R1 design, and R12 "derive from design documents" merged into R4 "document design".
- Result: wrong credit transfers, and the decomposition explains the score incorrectly.

**C3. Requirement status ignores evidence counted under a sibling requirement.**
- Data R3, "Proficient in Python and SQL", is reported as "your record supports it but this page does not show it".
- But the page demonstrates Python directly (flight-sensor calibration, Flask backend, OpenCV service), and R5's Python unit was merged into R3 at credit 1.
- The headline credits Python, while the risk list tells the user a mandatory qualification isn't shown. This is false user-facing text.

**C4. Context constraints are satisfied at the role/project level.**
- A constraint unit ("at scale") is met when any bullet of the same role or project shows it, which is the shared-project-identifier basis your criteria rule out.
- No context unit arose in these two postings, so this wasn't observed. The rule still fails the stated criterion by design.
- Proposed fix: require the same bullet, or bullets citing the same accomplishment or structured contribution.

## Hiring-manager findings against the references (not hints; not sent to the model)

### GDMSI embedded (HM 67, `not_ready`, 0 hard blockers)

**References:**

| Reference | Found? |
|---|---|
| Omitted embedded accomplishments | **Partly.** It restores flight-sensor calibration (replacing the LabJack plotting bullet; supported by record, owner-confirmed "Led"). It does **not** raise the Unscented Kalman Filter, even though A42 was in its evidence pack (owner-confirmed, implemented) and the page has no state-estimation evidence. |
| Weak skills selection | **Yes.** Git is missing, and the embedded stack should be regrouped while Linux, data analysis, TypeScript and JPA are de-emphasised. |
| Too much space on less relevant projects | **Yes.** Remove Cinema Ticketing, which frees 6 lines for Eleet (applied C# design patterns, mandatory qualification R17). |

**Other findings:**
- Thin evidence of a defect diagnosed and fixed (major); the reviewer logged "firmware debugging example" as a record gap, not an edit.
- Capstone scope is ambiguous (minor).
- Reorder the capstone bullets so the implemented FreeRTOS acquisition leads.

**Severity calibration:** the missing Git and design-pattern example is rated "critical" and drives `not_ready`. That's defensible for a mandatory qualification, but it's severe for a Skills edit plus one project swap. This is reported, not tuned.

**Recommendations (5):**

| Recommendation | Applicable? |
|---|---|
| Eleet include | yes |
| Remove Cinema | yes |
| Calibration replace | yes |
| Capstone reorder | yes |
| Skills update | **no**: the fact guard refuses the added "integration testing", which has no record. That also holds back the supported Git addition, and no partial apply is offered. |

### Rivian–VW data engineering (HM 68, `not_ready`; blocked by the fact guard)

**References:**

| Reference | Found? |
|---|---|
| ATCO omitted | **Yes**: "Add the ATCO internship with two data workflow accomplishments" (include_entry, applicable, space from removing WeSave) |
| K-means missing | **Yes**: rewrite the Nissan bullet as "Segmented … with K-means in Python and built Power BI dashboards" (2 cited units, applicable) |
| Stronger SQL / ML projects | **SQL yes**: add the Art Museum project (custom SQL queries) in Boardly's place. **ML no**: the Random Forest / Logistic Regression / KNN comparison (A7) was in the pack and not raised. |

**Other findings:**
- Two attribution problems, rated critical: the static-fire bullet ("Designed and optimized") and "Implemented" PostgreSQL inventory tracking on a team feature.
- SQL is listed but never shown being written (major).
- The Skills order buries Python and SQL.
- Cloud-platform experience goes to owner clarification, not to a résumé claim. Databricks/Snowflake/BigQuery is one preferred group with no record evidence, and is not a confirmed gap.

**Recommendations (8, all applicable):** scope the static-fire bullet, ATCO, Art Museum, K-means, remove WeSave, remove Boardly, Skills, and re-attribute inventory.
- Weak: the inventory rewrite is third person ("The project team used PostgreSQL …"). That is honest but poor résumé phrasing; removing the bullet or a scoped first-person bullet would be better.

### F5. Static-fire blocker (owner data question, not an engine failure)
- The page bullet is the verbatim verified record text: "Designed and optimized …".
- The same unit's owner-confirmed structured involvement is `designed`, and its note says no speedup is established.
- The attribution check tightened in this milestone, and the independent reviewer, both side with the structured involvement. The Affirm page, which says only "Designed …", is unaffected, consistent with your Affirm observation.
- The M15 page was generated before the tightened check, which is why it now fails.
- **Owner decision needed:** keep "optimized" (and set the involvement to match) or drop it from the record text.

## Score decompositions (qualification-v2, as run; not reliable until C1–C4 are fixed)

| | Embedded | Data |
|---|---|---|
| Qualification | 24 | 17 |
| Mandatory (weight 30) | 34 units, mean 0.38 → 19.1 points | 21 units, mean 0.39 → 11.8 points |
| Skills (weight 20) | 1 unit (dev tools, unknown) → 0 | 3 units (cloud platform, "cloud data platforms", dbt/Terraform), all unknown → 0 |
| Preferred (weight 10) | 21 units, mean 0.32 → 5.4 points | 9 units, mean 0.48 → 4.8 points |
| unknownShare | 0.60 | 0.58 |
| Overall-v2 (0.4 × qualification + 0.6 × HM) | 50 | 48 |
| Discoverability (diagnostic) | 6 of 17 | 4 of 17 |

**Evidence quality (as interpreted):**
- **Direct:** C/C++/C#/Java (embedded), Python data processing (data).
- **Contextual:** embedded/ARM, design and analysis, integration and verification.
- **Transferable, not credited as direct:**
  - data R8: fleet/manufacturing software via ATCO lifecycle tracking.
  - data R17: vehicle/fleet interest.
- **Unknown, not unmet:**
  - code review, Scrum, Definition of Done, writing software requirements.
  - Visual Studio/RTC; dbt/Terraform; Databricks family.
- **Eligibility:** security clearance, work eligibility and availability dates are all unresolved and never blocking.

**Smaller problems seen in the decompositions:**
- **Facet granularity sets influence.** "Participate in Scrum events" became 4 units, and other duties were split into 3–4 facets, inflating the unknown share.
- **Coverage synonyms:** "BSc Software Engineering" does not satisfy "Bachelor's degree" (embedded R14), and "current enrollment" is reported lost (data R2).
- **Double units:** an alternative group can sit beside an abstract facet as a second unit (R15, "cloud data platforms"). Verbs became an alternative group (data R4: design/build/maintain).
- **Discoverability noise:** it still counts education and duty phrases ("Bachelor's / Master's", "Currently enrolled", "software engineering principles", "automated testing").

## Minor improvements (can wait)
- **Conflict detection:** every include/remove pair in a section shares an `entry-order:<section>` key, so complementary pairs show as "conflicts" (Eleet ↔ remove Cinema; Art Museum ↔ remove WeSave/Boardly; the two removals ↔ each other). The space dependency described in the trade-off text is not recorded in `dependsOn`. The UI shows a badge only and doesn't block applying both.
- **Partial apply:** a Skills update with one unsupported item is refused whole.
- **Severity calibration:** embedded "critical" for an omitted qualification that the record supports.
- **Reviewer coverage:** the UKF and the ML classifier comparison were not raised, though both were in the evidence packs.

## Proposed next step (not started; needs your go-ahead)
1. Make the C1–C4 deterministic corrections, then replay these four responses plus Affirm Stage 1/1b with 0 calls:
   - the group weight follows its share of distinct requirements, not one unit;
   - word-level duplicates need full containment, and term duplicates need equal term sets;
   - status and risks use merged evidence;
   - constraints need the same accomplishment.
2. Resolve F5 in the record.
3. Then prepare the final live Studio workflow acceptance plan.

## Known unresolved test issues
- Frozen M15 `m16i` timeout under full-suite load; passes on its own.
- Intermittent board-reliability concurrency test (passed in the last run).
- 6 pre-existing lint errors in `scripts/affirm-*.cjs`.
