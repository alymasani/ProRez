# Consolidated owner review: SOAR, ATCO and the items that block them

Supersedes the SOAR and ATCO parts of `../m16/m16j/OWNER_REVIEW.md` (Groups B and C); the rest of that document (dates, GitHub items, ProRez entry) still applies. Nothing is approved for you. Answers go in the Master Résumé page (verify and note) and, for detail, the Evidence tab (Correct, Add context). Production has no evidence rows yet (the backfill is pending approval); until then record answers on the bullet note, and they will carry over.

## A. ATCO Software Developer Intern (May 2025 to Aug. 2026, about 16 months)

| # | Question | Why it matters | Your answer |
|---|---|---|---|
| A1 | The SharePoint bullet is **missing from production**: "Created 7–8 SharePoint sites for the team and maintained 11–12 others serving 50 to 200+ users each, managing permissions and document libraries and setting up SharePoint lists as data sources for Power Apps, Power Automate and Power BI". Add it back as written? | It is a third verified-quality bullet; the file marks the numbers "Confirmed". | yes / no / edit |
| A2 | Dashboard bullet: what does "2 weeks" compare with (original estimate, previous turnaround)? Number of teams? Data sources (SharePoint lists, SQL)? | Flagged `needs_verification`; blocked until answered. The "2 days versus 2 weeks" wording is also missing from production. | |
| A3 | Power Automate re-engineering (2–3 GB to under 600 MB; about 2 minutes to 15 seconds): **what caused the cost and what did you change** (batching, filtering at the source, removing nested loops)? Which process? | The only fact missing from your strongest bullet; it is what an interviewer asks first. | |
| A4 | Power Apps solution delivered in 3 weeks: which process did it replace, how many users, hours saved? | Turns an activity into impact. | |
| A5 | Derived ratios. Your file's "about 8x runtime" (120 s to 15 s) is exact arithmetic. Its "about 4–5x memory" is **not** derivable from "2–3 GB to under 600 MB" (that is at least about 3.3x, up to 5x or more, and "under" is a bound). Use "about 8x faster" and "roughly 3–5x less memory"? | Derived metrics are now allowed, but only when the arithmetic holds. | |
| A6 | ArcGIS: older headings listed it, no bullet supports it. Add a bullet or drop it? | Avoids an unsupported skill claim. | |
Optional strengthening, only if true: team size, whether the work was in production use, who used it.

## B. SOAR Avionics Software Engineer (Oct. 2023 to present)

| # | Bullet (production text) | Question | Your answer |
|---|---|---|---|
| B1 | Unscented Kalman Filter for altitude, velocity, acceleration and apogee | Runs on the STM32 in C++, or offline in Python? Estimation or apogee-prediction error? Update rate? Tested on replayed flight data or HIL? Then mark Verified. | |
| B2 | Re-architected embedded apogee predictor (270 KB heap search replaced by scenario matching to fit the 64 KB RTOS heap) | Was the final footprint measured? Bench, HIL or flight tested? "270 KB" is missing from production; restore it? | |
| B3 | Real-time visualizations of location, 3D position and flight data | Which libraries (Threlte/Three.js, Leaflet, Mapbox)? Update rate? Used during a launch? | |
| B4 | ADC and analog front-end drivers over SPI ("Contributed to") | Which parts, sample rate, **which parts you wrote** (register configuration, SPI transactions, DMA, tests)? | |
| B5 | Sensor calibration (Python) | Which techniques (regression fits, outlier rejection), sensors, error before and after? | |
| B6 | Simulation pipeline (Go, Python, Svelte) | Which part you built; what the validation tests check; how many flights replayed? | |
| B7 | Flask load-cell backend with a state machine | The states, data rate, accuracy? | |
| B8 | 1st at the 2024 Spaceport America Cup | Overall or in a category? (Also decides the Awards line.) | |
| B9 | Production keeps technologies "Flask, Go, LabJack, Pandas, Pocketbase, Svelte" on the entry. Confirm each is yours. | Skills shown follow these. | |

## C. Alternative Agency Data Analytics Intern (Jul. to Sep. 2024)
| # | Question | Your answer |
|---|---|---|
| C1 | Employer: Alternative Agency (Dubai) or Head Starter AI (remote)? Start month June or July 2024? (Blocks the entry in every résumé.) | |
| C2 | K-means segmentation: number of segments, dataset size, features, how segments were used? (The file's 15% and 25% figures conflict; they will not be used.) | |

## D. Other items that block résumés today
- **Graduation date conflict:** production says expected **May 2027**, your file says **Jan. 2028**. Which is current? The Affirm résumé printed May 2027.
- **Entries the guard blocks** ("to confirm"): WeSave and Fridge Scanning App (status and your personal scope), Eleet (solo?), ParaGuardian (team size; whether you implemented the pipeline end to end). These are the four blockers on the Affirm résumé. Dates for the six undated projects remain in `OWNER_REVIEW.md` Group A.
- **Awards:** Dean's List year(s); Spaceport (B8).

## E. What I will do with your answers (and will not)
- Answers become verified bullets, notes and structured context; nothing is invented to fill a blank.
- Anything you leave blank stays excluded or stays as it is. Confirmed context is saved once and reused.
- I will not run the production backfill, change production data or generate with live AI without a separate approval from you.
