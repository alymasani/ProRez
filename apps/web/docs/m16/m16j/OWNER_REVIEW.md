# M16J owner review: one document, five groups of questions

Nothing here is approved, rejected or edited for you. Every "proposed" line is built only from facts already in your master résumé file or in the six pilot proposals; blanks are left blank. Do the groups in order; each says what it unlocks. Work in the app (Master Résumé page `/resumes/master`, Evidence tab `/resumes/master/evidence`). Reviewed against the file `Downloads/master_resume.md` as imported into a scratch database, so check that production matches (the SOAR role was misfiled under Education by the old importer; see `M16J_FIXES.md`).

**Effect on the record (offline, deterministic):** 33 of 57 legacy accomplishment units are eligible today. Resolving Group A lifts that to about 51, Group B to up to 57; approving GitHub items adds up to 5 or 6 more. Retrieval has room for 40 (one page), so nothing you answer can crowd the page; selection happens later, in composition.

---

## Group A. Dates (6 project entries; unlocks 18 bullets)

An entry whose date reads "Date to confirm" makes **all** of its bullets ineligible. Enter start and end (month and year is enough, "Present" if ongoing). If you cannot recall, leave the entry out of the benchmark; it stays excluded.

| Entry | Bullets unlocked | Your dates |
|---|---|---|
| Boardly | 5 | |
| WeSave | 4 | |
| Student Mental Health Analysis (ENSF 444) | 3 | |
| Fridge Scanning App | 3 | |
| Retro Gaming Console | 2 | |
| DevOps Final Project (ENSF 400) | 1 | |

Not blocking, but also on your own list: Dean's List year(s) (education, never retrieved); Aga Khan Scouts and Guides dates (volunteering); Eleet reads "In progress" (fine).
**How:** Master Résumé page, open the entry, edit its dates, save.

## Group B. Bullets flagged "Verify" (6; each is ineligible until you mark it Verified)

Answer in your own words in the note, then set the bullet to **Verified** (or leave it flagged to keep it out). If you cannot answer, do not verify.

| # | Bullet (start) | Question | Notes already in your file |
|---|---|---|---|
| B1 | ATCO: lifecycle tracking and Power BI dashboards… "2 days versus 2 weeks" | What is "2 weeks": the original estimate or the previous turnaround? | Also wanted: number of teams, data sources (SharePoint lists? SQL?) |
| B2 | SOAR: Unscented Kalman Filter for altitude, velocity, acceleration, apogee | Platform/language (STM32 C++ or Python offline)? Error or update rate, if known? How tested (replayed flight data? HIL?) | Strongest embedded bullet. |
| B3 | SOAR: re-architected the embedded apogee predictor (270 KB heap search to a scenario-matching design for the 64 KB RTOS heap) | Was the final footprint measured, and was it tested on the bench, HIL or in flight? | "designed to fit" is what the bullet claims today; keep it unless measured. |
| B4 | SOAR: real-time visualizations of rocket location, 3D position and flight information | Which libraries (Threlte/Three.js, Leaflet, Mapbox)? Used during a launch? | |
| B5 | SOAR: member of the team whose 10,000 ft hybrid rocket placed 1st, 2024 Spaceport America Cup | 1st overall or in a category? (Same fact as the Awards line.) | |
| B6 | Eleet: focus modes built on Windows APIs | What do the focus modes actually do, and are they built or planned? | Entry status "In progress". |

Also unresolved in your file but not blocking eligibility: employer and start month of the data internship (Alternative Agency vs Head Starter AI); your personal role on ParaGuardian (team size, whether you implemented the pipeline end to end); every `?` in the Skills Inventory.
**How:** Master Résumé page, bullet, set verification and write the note.

## Group C. Structured enrichment of existing bullets (arm C)

Arm C differs from B only if you approve structured detail for existing bullets. Below is what your file already states, arranged in the fields the Evidence page uses. **Blank = I will not guess.** Approve by editing each bullet's linked item on the Evidence tab: *Review actions → 3. Correct or add detail* (fields) and *Add context or measured result* (metrics with qualifiers). One or more is enough to run arm C; I suggest C1 to C4.

| # | Bullet | Proposed outcome / metric (qualifier kept) | Still needed from you |
|---|---|---|---|
| C1 | ATCO Power Automate re-engineering | Memory use 2–3 GB to under 600 MB; processing time "about 2 minutes" to 15 seconds (workflow runtime) | Mechanism: what caused the cost and what you changed (batching, filtering at source, removing nested loops?) |
| C2 | ATCO Power Apps production solution | Delivered in 3 weeks; backed by recursive Power Automate workflows | Process replaced, users, hours saved |
| C3 | ATCO SharePoint administration | Created 7–8 sites; maintained 11–12 others; 50 to 200+ users per site (your "Confirmed" line) | Which apps or dashboards used the lists |
| C4 | ParaGuardian acquisition pipeline | Status: implemented (acquisition); fusion pipeline is in design, not implemented. Dual IMUs, dual barometers, magnetometer, GPS over publish-subscribe with timestamping, validation, calibration | Your own part; sample rates; team size |
| C5 | SOAR flight-sensor calibration (Python) | Techniques: statistical and machine-learning filtering | Which techniques, which sensors, error before/after |
| C6 | SOAR simulation pipeline (Go, Python, Svelte) | Replays historical flight data for validation tests | Which part you built; how many flights |

Derived ratios in your file (about 8x runtime, 4–5x memory) are marked "derived"; use them only if you accept them as derived.

## Group D. The GitHub-derived accomplishments (ProRez repository, commit 478cb6a)

All six are `needs_review`; ownership is `unverified_inferred`. **You do not have to approve all of them.** The benchmark needs at least one; I recommend the five marked "approve", which are the ones I judge factually appropriate. The weakest, D4, I recommend leaving unapproved.

**Attribution requirements (apply to each item you approve).**
1. *Facts first:* approve the claims you agree are true of the code. Approving facts does **not** make an item eligible.
2. *Then your role* ("What did you do?"). Choose what is true. Options include authored implementation, architecture design, integration, and others; each limits the verbs a bullet may use. ProRez is built with AI coding assistants (four commits carry `Co-Authored-By` trailers; the repository also contains agent instructions), so choose the role that is true and use the note to say how you directed or reviewed the work. An item whose role is "unknown" stays ineligible.
3. *Disclosure:* ProRez must be something you are willing to describe. If any part is confidential, set that item to Confidential (it then never appears).
4. Git history is advisory only: the Evidence page shows what the commit authors suggest, but there is no screen for confirming git identities yet (the commits show two author names), and nothing is eligible on history alone. Your confirmed role is what counts.

| # | Accomplishment | Safe to claim (from the cited code) | Do not claim | Rec. |
|---|---|---|---|---|
| D1 | Weighted requirement matrix with posting provenance | Normalizes two job-interpretation paths into one weighted matrix, tracks eligibility separately, merges duplicates keeping source wording | Eligibility beyond education and enrolment signals | approve |
| D2 | Entry package generation and constrained beam search | Builds per-entry packages (utility, density, coverage, quality, line count), prunes dominated choices, scores combinations under a height budget with required-entry constraints | Measured search quality or benchmarks (none recorded; the excerpt ends mid-search) | approve |
| D3 | Bounded provider failover and quota-aware retries | Ordered routing, per-link gates, chain-wide attempt cap, jittered exponential backoff using retry hints, quota parking, circuit breaker on repeated outages, cancellation propagation | Distributed or shared breaker state (it is process-local); correct handling across daylight-saving changes; uptime figures | approve |
| D4 | Provider usage telemetry and model attribution | Usage fields, per-attempt aggregation, daily Prisma summaries | "Model attribution" as verified (the flag can reflect the requested model); persistence of attempts (unverified). Vague and cross-file | **leave unapproved** |
| D5 | Gemini structured generation with consent and optional pseudonymization | Interactions REST adapter, storage disabled, outbound schema simplified and the original Zod schema enforced locally, supplied terms pseudonymized and restored | Consent enforcement at the worker entry (unverified); a post-change live result (absent) | approve |
| D6 | Restricted Claude Code execution for Studio generation | Empty temporary directory, minimal environment, empty tool list, flags restricting settings and MCP, no session persistence, per-call budget, timeout and cancellation, output validation, cleanup | "Sandboxed" or "secure" beyond those controls; the outside-workspace refusal is a source comment, not an executed test | approve |

**Technologies in these items:** Prisma (D4), Gemini Developer API and Zod (D5), Claude Code CLI (D6). See Group E.

## Group E. The ProRez project entry, technologies and competencies

**E1. ProRez project entry (the same entry must exist in all four arms, so add it before the snapshot is frozen).**
- Type: project. Title: `ProRez`.
- Technologies (all are in the repository and your inventory): TypeScript, Next.js, Prisma, PostgreSQL, Playwright, Zod.
- Dates: first commit in this repository is 2026-11-11 (a hint, not a decision). Start: ______ End/Present: ______
- Status and your role (individual or team): ______
- Bullets: none required. Arm D attaches approved GitHub items to this entry; arms A to C show it with no GitHub-derived bullets.

**E2. Catalogue technologies** (code added in M16J; vocabulary only, not a claim about you): Zod, Gemini Developer API (alias "Gemini API"), Claude Code CLI. They link to the six items at level *exposure*, not to your skills. Decision for you: whether to add any to your own Skills Inventory, and at which tier (core, working, limited). I suggest none are core; "limited exposure" is the most the evidence supports.

**E3. Competencies** are inferred labels, never proficiency, and they do not change scoring. The catalogue has no finer entries, so:

| Capability | Recorded as | Where the specifics live |
|---|---|---|
| Fault tolerance, circuit breakers | `fault-tolerance`, `reliability-engineering` (D3) | Claim text: "circuit breaker", "quota", "backoff" |
| Constrained optimization | `algorithms-data-structures` (D2) | Claim text: "constrained beam search", "height budget" |
| Secure process execution | `secure-coding` (D6; also D5) | Claim text: temporary directory, minimal environment, tool restrictions |

Nothing is added to the competency list now (it is seeded by a migration). Finer entries are recorded for M17.

---

## Order of work (about 30 to 45 minutes)

1. Group A and B on the Master Résumé page (dates, then verification).
2. Add the ProRez entry (E1).
3. Group C on the Evidence tab for the bullets you choose.
4. Group D on the Evidence tab: approve claims, confirm role, set disclosure, for each item you decide to approve.
5. Tell me "reviewed" and give me the real job posting. I then regenerate the snapshot, rerun the offline checks and print the final plan and its hash. Nothing runs until you set `PROREZ_M16J_APPROVED` to that hash.
