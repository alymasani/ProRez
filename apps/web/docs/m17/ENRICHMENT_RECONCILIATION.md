# Enrichment reconciliation: ATCO, SOAR, Alternative Agency (supplement to `RECONCILIATION.md`)

Source: `ProRez_Professional_Experience_ATCO_SOAR_Alternative_Agency.md` (owner supplement, 2026-12-06) read against the **production** record (read-only query of `experiences` and `resume_accomplishments`). **Nothing is written to production.** Everything below is a proposal to be applied only to a scratch copy for the benchmark; production changes need a separate approval.

Rules applied (from your instructions): professional experience is direct evidence without GitHub (level 1); professional reframing and mathematically valid derived metrics are accepted (level 2); archived metrics, hypothetical fixes and unresolved details are not imported as facts; verification states and existing record ids are preserved; a core accomplishment stays eligible when only its specifics are unknown; SOAR stays an employment-kind Experience (never Education) and is not merged with ParaGuardian; alternates are wording variants of one accomplishment, never extra accomplishments.

Classification recap: **L1** owner-reported fact; **L2** professional wording or derived figure; **L3** plausible expansion, kept as a pending note (not printed); **L4** blocked.

## 1. Production today (read-only)

| Entry | Bullets in production | Flagged `needs_verification` | Source |
|---|---|---|---|
| ATCO (Software Developer Intern) | 3 | 1 (dashboards, "2 weeks") | `experience_backfill` |
| SOAR (Avionics Software Engineer) | 9 | 3 (UKF, apogee predictor, visualisations) | 8 `experience_backfill`, 1 `master_import` |
| Alternative Agency (Data Analytics Intern) | 3 | 0 (entry note: employer/start month) | `experience_backfill` |

## 2. Field-by-field delta

### ATCO

| # | Supplement | Production | Action | Level |
|---|---|---|---|---|
| A1 | Power Automate: 2–3 GB to under 600 MB; about 2 min to 15 s | Same text | Keep text. Add derived metrics as separate fields: runtime about 87.5% shorter (about 8×); memory at least about 70% lower on the reported baseline (approximate, 600 MB as upper bound). **Do not import** the Dec. 2025 "nearly 4 GB to 400 MB" figure (archived, scope unknown) | L1 + L2 |
| A2 | Production Power Apps app in three weeks, recursive Power Automate | Same | Keep. Users, hours saved: pending note | L1 |
| A3 | Recursive algorithms for a two-way file-transfer system between websites | **Absent** | Add as its own accomplishment (not merged with A2 until you confirm the relationship). No claim of conflict resolution or synchronisation guarantees | L1 (owner-described) |
| A4 | Lifecycle tracking: reconstructs historical item states from version histories; time between transitions and per stage | Merged into one flagged bullet with the dashboards | **Split** into A4 (lifecycle reconstruction) and A5. A4 is eligible: it needs no comparison. Algorithm, repeated states, missing versions: pending note | L1 |
| A5 | Power BI dashboards: item histories, costs, deliverable volumes, turnaround times | (same flagged bullet) | Own bullet, eligible | L1 + L2 |
| A6 | Power BI dashboard for another team in two days | (same flagged bullet, with "2 days versus 2 weeks") | Own bullet "in two days". **The comparison is removed from printed text**; "2 weeks" stays a pending note. Because the unknown is a comparison, not the delivery, the flag does not need to block the core | L1 |
| A7 | SharePoint administration (7–8 sites created, 11–12 maintained, 50 to 200+ users per site) | Absent from production; present in your master file with a "Confirmed" line, **not mentioned in the supplement** | Restore from the master file as legacy text; ask only whether it stays in (see section 4). Not needed for the Affirm candidate | L1 |
| — | Shapefile attachment validation; SharePoint update conflict troubleshooting; ArcGIS | Absent | **Not imported.** Stored as context notes only (L3/L4). No claim of working extraction, root cause, fix or ArcGIS use | L3/L4 |

### SOAR

| # | Supplement | Production | Action | Level |
|---|---|---|---|---|
| S1 | UKF for flight-state estimation supporting apogee prediction | Flagged | The owner statement says UKF development belongs to SOAR. Core bullet becomes eligible; platform, rate, error, test method and flight use stay pending notes; no claim of flight deployment or autonomous recovery | L1 |
| S2 | Re-architected apogee predictor: about 270 KB heap structure replaced with scenario matching designed around a 64 KB heap | Flagged | Core eligible as a **design** claim ("designed around"); no measured footprint or flight-test claim | L1 |
| S3 | C++ ADC/AFE drivers over SPI | Same | Keep; archived "universal ADC" and "20/30/60%" not imported | L1 |
| S4 | Calibration: Python, statistical and ML filtering; thermocouples (May 2024) with extra tests | Python bullet only | Keep; add thermocouples as a separate pending-detail line (relationship to the other sensors unconfirmed). Archived "integrity of information" not imported | L1 |
| S5 | LabJack acquisition tool: rolling window, Excel archive | Shorter | Adopt the richer wording (live visualisation, Excel archive); channel count and rate pending | L1 + L2 |
| S6 | Flask load-cell state-machine backend with GUI exchange and charts | Shorter | Adopt richer wording; archived "30%" not imported | L1 + L2 |
| S7 | Locally hosted simulation pipeline (Go, Python, Svelte) for replay of historical flight data | Shorter | Adopt richer wording | L1 + L2 |
| **S8** | Static-fire data pipeline: about one million points (design scale), averaging for global views, moving plot with full-history access | **Absent** | Add. "Design scale" is kept as design scale, not measured throughput | L1 |
| **S9** | Metadata-class data access: on-demand x/y retrieval, chunk loading and unloading | **Absent** | Add. No claim of a cache policy, storage format, protocol or eviction algorithm | L1 |
| **S10** | Analysis tooling: server-side file storage and retrieval, filtering, charts, dashboards | **Absent** | Add as pending-overlap: its relationship to S7/S8 is unconfirmed, so it is not printed alongside them until you say it is distinct | L1, overlap L3 |
| S11 | Real-time location and 3D position visualisation in Svelte and Three.js | Flagged | Svelte and Three.js are confirmed by your statement. Threlte, map libraries, update rate, launch use stay pending. Archived "40%" not imported | L1 |
| S12 | Team result: 1st at the 2024 Spaceport America Cup | Same (team result) | Keep as a team result; the placement wording (overall or category) is a pending note, irrelevant to the Affirm candidate | L1 |

### Alternative Agency

| # | Supplement | Production | Action | Level |
|---|---|---|---|---|
| AA1 | K-means segmentation of Nissan South Africa visitors | Generic wording | Adopt "Nissan South Africa" specificity; archived 15%/25% not imported | L1 + L2 |
| AA2 | Power BI reports on Nissan South Africa Adobe Analytics data | Same | Adopt specificity | L1 |
| AA3 | Market analysis of Ford in Saudi Arabia with growth strategies | Generic ("a market analysis") | Adopt specificity | L1 |
| — | Employer, location, dates | Entry note says employer and start month conflict (Alternative Agency or Head Starter AI; Jun or Jul 2024) | You supplied Alternative Agency, Dubai, Jul–Sep 2024. The guard still blocks this entry until the verification note is cleared | needs your one-click confirmation |

## 3. What changes for the benchmark candidate

The snapshot (scratch copy only) gets, for these three entries: 4 new accomplishments (A3, S8, S9, S10 with S10 held back as overlap-pending), the flagged dashboards bullet split into three (A4 to A6), richer wording on S5 to S7 and AA1 to AA3, the 4 production flags (1 ATCO, 3 SOAR) cleared on their core accomplishments with specifics kept as pending notes (only after your Q6 approval), and derived metrics stored as derived. Employment bullets would move from the production average of about 91 characters toward the roughly 160 in your file; the static-fire bullets (S8, S9) are the strongest backend-relevant additions for the Affirm posting.

## 4. The remaining material questions (minimum set for the Affirm candidate)

Only what changes what the Affirm résumé may print. Everything else is a pending note and does not block.

| # | Question | Why it blocks |
|---|---|---|
| Q1 | Graduation: May 2027 (production) or Jan. 2028 (your master file)? | Printed in Education; the two sources conflict |
| Q2 | Alternative Agency, Dubai, Jul–Sep 2024: confirm and clear the employer/start-month note? | Guard blocker today |
| Q3 | WeSave: start and end dates, whether it is complete, and your personal scope (which parts you built) | "Date to confirm" removes all four bullets; guard blocker today |
| Q4 | Fridge Scanning App: dates, status, personal scope | Same; the Node backend, PostgreSQL and OpenCV service bullets are backend-relevant |
| Q5 | Eleet: solo or team, and status ("In progress" is fine if true) | Guard blocker today |
| Q6 | Approve the verification changes for A4 to A6, S1, S2, S11 (core eligible, specifics pending) | You asked that existing verification states be preserved, so I will not flip them myself |

Not needed for this benchmark: Group A dates for Boardly, Retro Gaming Console, ENSF 444, ENSF 400; the six GitHub items; SOAR placement wording; ParaGuardian role; ATCO SharePoint admin (A7); Skills Inventory question marks.

## 5. Building the evidence snapshot (after your answers, scratch only)

1. Read-only `pg_dump` of the production résumé tables into a new local database (`prorez_affirm`); production is not touched.
2. Apply the enrichment above (text, splits, flags, pending notes, derived metrics, richer wording) to the copy, preserving record ids, `source`, owner edits and history; record each change as a `master_events` row in the copy.
3. **Legacy-corrected evidence (arm B):** the copy with enrichment, evidence mode `legacy`.
4. **Structured evidence (arm C):** run the existing backfill on the copy and set the approved metrics and roles from the supplement (mechanism, derived-metric fields, pending notes). Evidence mode `structured`. No new architecture.
5. Freeze both evidence hashes and the job text (`docs/m16/m16j/private/affirm-job.md`, exported read-only from production, 4,900 characters).

## 6. Owner answers received (2026-12-06)

| Q | Answer | Effect (scratch copy only; production unchanged) |
|---|---|---|
| Q1 | Graduation **January 2028** | Education end date becomes Jan. 2028 (the original Affirm résumé printed May 2027, which was wrong). Production still reads May 2027 until you approve a production edit |
| Q2 | Alternative Agency, Jul–Sep 2024 confirmed | Employer/start-month note cleared; guard blocker removed |
| Q5 | Eleet: solo, in progress | Solo and status recorded; guard blocker removed |
| Q4 | Fridge Scanning App: Feb–Apr 2025. Your part: the scanning side (ingredient recognition), feeding it into recipe generation, calorie calculation, frontend optimisation, other work | Dates and status set; personal scope recorded as owner-reported (L1). **New fact:** calorie calculation is not in any current bullet |
| Q3 | WeSave: Nov 2024. Your part: model integration, bank integration to scan and budget finances, a large share of the backend | Dates set; scope recorded. Existing bullets (Flask API, Salt Edge, donation cap) are consistent |

## 7. Still open

1. **Q6** (verification flips for A4 to A6, S1, S2, S11, core eligible with specifics as pending notes): not yet answered, so nothing is flipped. Without it those bullets stay excluded and the comparison would again lose SOAR's and ATCO's strongest content.
2. **WeSave "model integration":** which model (an LLM, an ML model, or the Salt Edge data model)? One sentence decides whether it can be printed and how.
3. **Fridge:** is it complete or still in progress? "Frontend optimisation": what was optimised (a number or a technique would let me keep it specific)? Not blocking; anything unknown stays a pending note.
4. **Approval of the enrichment text** in section 2 (applied to a scratch copy only).
5. Not blocking: whether WeSave and Fridge were team projects (assumed team from "worked on"; the bullets will say "Built" only for what you list).

After items 1, 2 and 4, I build the scratch snapshots and regenerate the plan hash. No model call before you approve that hash.

## 8. GitHub cross-check (read-only, 2026-12-06; advisory only, commit authorship is not ownership)

Method: the owner's personal token, GitHub REST read endpoints only (repository list, commit lists, per-commit file stats). Nothing was written; the token was not printed.

| Entry | What GitHub shows | Verdict |
|---|---|---|
| Fridge Scanning App (`alymasani/FoodDetection`, a fork of a teammate's repo) | Repository history runs 2025-02-26 to 2025-04-23. Commits by `alymasani`: 32, 2025-03-14 to 03-22: Gemini recipe fetching in the backend, recipe-prompt change to add nutritional facts, dynamic ingredient-to-user mapping, database integration for ingredients, favourites, frontend inventory and recipe pages, **backend unit and integration tests with a test plan** | Feb–Apr 2025 **supported** (project span). Your frontend, recipe-generation and backend-testing work **supported**. **Not seen:** the ingredient scanning (OpenCV) side and a calorie calculation (nutrition appears only as a prompt change). **Discrepancy:** the résumé bullet says GPT-4 generates the recipes, the commits say Gemini ("mock ingredient list to make up for not having gpt api key") |
| Cinema Ticketing App (`alymasani/ENSF480FinalProject`) | 7 commits, 2024-11-29 to 12-01: seat map, payment and seat booking, transaction and payments database code | Dates and seat-map and payment work **supported** |
| WeSave (`alymasani/OfficialWeSave`) | Only 3 commits, all 2025-02-18, none by `alymasani` | **Cannot verify** Nov 2024 or your model and bank integration from this repository; the original repository, if any, is not under accessible accounts |
| Eleet | No matching repository found | **Cannot verify** (may be local, private elsewhere, or under another name) |
| SOAR pipeline (`UCSOAR/AvionicsPropulsionPipeline`) | `alymasani` commits 2024-12 to 2025-04, including "Frontend connection", "Svelte sidebar", "Cal row backend"; the repository also holds a static-fire parser (by other authors) | Your **Svelte and backend pipeline work supported**. Static-fire design scale and chunked retrieval **not verifiable** from commits |
| SOAR UKF (`UCSOAR/AltitudePredictionFilter`), static-fire UI | No commits under `alymasani` (other authors) | **Cannot verify** by GitHub; stays on your word |

Effect: GitHub **confirms** the Fridge and Cinema dates and part of the scope, and **adds** one thing worth printing for the Affirm posting's "well-tested code" gap: backend unit and integration tests on Fridge. It **does not** settle WeSave, Eleet, the UKF, the apogee predictor, or the scanning work. Absence of commits is not evidence of absence (other accounts, work done outside the repository). Your statements remain the evidence for those; I will not claim more than you said.

New questions this creates: (a) Fridge recipes: GPT-4 or Gemini, or both at different times? (b) Was the ingredient scanning in the same repository under another account or in a different repository? (c) Where does WeSave live (repository name), if anywhere?

## 9. Applied to the scratch snapshot (2026-12-06, owner approval in session)

Owner answers (WeSave and Fridge in forks because the commits were made via someone else; Eleet not yet in a repository; SOAR work on the owner's branches; recipes used Gemini first and GPT-4 was settled on) and the owner's approval of the core ATCO and SOAR accomplishments (dashboards, UKF, apogee predictor, visualisations) were applied to `prorez_affirm` only: Q1 to Q6 treated as answered; dates, status and personal scope recorded; the four flagged core bullets verified with unknown specifics kept as notes and structured limitations; SOAR static-fire (S8, S9) and ATCO file-transfer (A3) added; S10 held out as overlap-pending; master-file wording restored for shorter bullets; Fridge calorie calculation, frontend optimisation, and GitHub-supported backend tests added; archived metrics, hypothetical fixes and the "2 weeks" comparison not imported. WeSave "model integration" is read as the existing Prophet forecasting and Gemini bullets. Change log: `docs/m16/m16j/private/affirm-snapshot-changes.txt`.
