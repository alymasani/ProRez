# Resume Studio M17: production rollout record (2026-12-10)

Authorization `7edf568545df0c14`. Verdict: **PASSED**. Resume Studio intelligence development is closed. Next milestone: Cover Letter Studio.

## 1. Merge
- PR #2 (https://github.com/alymasani/ProRez/pull/2) was merged with a merge commit, **`1a2a326`**, on top of `ff22e7d` and `cd26cb9`. History is preserved and nothing was force-pushed.
- main had no branch protection, no required checks and no CI workflows. The PR was mergeable and clean, and its head was exactly `ff22e7d`.

## 2. Backup (before any write)
- **File:** `D:\Side Projects\ProRez\backups\prorez-pre-studio-20261210-114645.dump`
  - Taken 11:46:45 UTC with `pg_dump -Fc --schema=public` over `DIRECT_URL` with TLS `verify-full`.
  - Size 5,176,892 bytes; sha256 `dfcfefc6c52168f18e13c1c833a8cbddcb52e888fa5e9a653ebac79b578c1740`.
- **Contents:** 79 tables with data, 145 indexes, 196 constraints, 117 foreign keys, 41 types, 6 functions and 10 triggers.
- **Restore test** into the scratch database `prorez_backupcheck` (PostgreSQL 19), compared with production:

| | Production | Restored |
|---|---|---|
| Tables | 79 | 79 |
| Rows | 10,047 | 10,047, no per-table difference |
| Indexes | 224 | 224 |
| Triggers | 10 | 10 |
| Check constraints | 197 | 197 |
| Foreign keys | 117 | 117 |
| Primary keys | 79 | 79 |

  The only restore error was "schema public already exists", which is harmless. PostgreSQL 19 also lists 688 NOT NULL rules as constraints; that is not a difference.
- **Env backup:** `D:\Side Projects\ProRez\backups\env.supabase.local.pre-studio-*.bak`.

## 3. Evidence backfill (manifest `240e705f19ad795c`)
- **Re-plan before applying:** hash `240e705f19ad795c`, 311 operations, so the plan was unchanged and production had no owner edits after the snapshot.
- **Apply:** one transaction, 311 operations in 41.7 s. The protected tables (résumé and cover-letter artifacts, documents, applications, document checks, workflow runs, skill evidence, notification preferences) were unchanged.
- **Counts after:**

| Table | Before | After |
|---|---|---|
| experiences | 20 | 20 (16 updated) |
| resume_accomplishments | 58 | 68 (+10 new, 38 updated) |
| contributions | 0 | 68 |
| evidence_claims | 0 | 68 |
| evidence_metrics | 0 | 5 |
| evidence_events | 0 | 68 |
| contribution_skills | 0 | 38 |

  Nothing was deleted.
- **Idempotency:** re-planning afterwards gives 0 operations.
- **Projection:** the structured, expanded evidence production now serves matches the validated `prorez_studio_acc` field by field. Both have 25 structured items and 64 eligible accomplishments. The only differences are the two approved provenance-note overrides (static fire).
- **Spot checks:**
  - The static-fire accomplishment reads "Designed a static-fire data-processing and visualization pipeline for approximately one million measurement points, using scale-aware averaging and full-history access to manage large datasets."
  - The education end date is 2028-01-31.
- **Approved résumés:** the 7 approved before this rollout are unchanged and still say "May 2027". Regenerate rather than reuse them.

## 4. Configuration and processes
- **Settings:** the nine settings in `RESUME_STUDIO_ROLLOUT.md` §4 were appended to `.env.supabase.local`, with a rollback comment. Resolved under the worker's env loading, they give:
  - generator direct-v2.1, review engine v3, critique separate;
  - evidence structured, eligibility expanded, corrective passes 0;
  - qualification-v3, mode professional, model gpt-6.2-sol for writer, critic and ATS;
  - fallback chain empty.
- **`DIRECT_URL`:** the session pooler on port 5432.
- **Processes:** started from main `1a2a326`.
  - `web:cloud` on 127.0.0.1:3000.
  - One `worker:cloud`, PID 11444, which logged `studio_lane_acquired`. Exactly one advisory-lock holder; no other ProRez processes.
- **Queue:** no claimable Studio tasks before the test. `run-003` and `run-005` are seed rows with `task = null`.
- **Note:** the worker's startup line `worker_ready` prints the fixed contract constant (`hiring-review-v2`, `composer=m14`), not the active settings. Treat it as cosmetic and use the resolved settings above.

## 5. Smoke test
- **Target:** Rivian–VW "Data Engineering Intern - AI & Analytics (May – December 2027)", job `job-7b749c76…`, application `app-7abf24b5…`, using the saved posting and the normal Studio UI. The existing approved v1 and draft v2 were not touched.
- **Sign-in:** the owner signed in once in a visible browser. The saved session was deleted after the UI steps.

| # | Call | Input | Output | Reasoning | Cached input | Model time | Ceiling (in / out) |
|---|---|---|---|---|---|---|---|
| 1 | Direct V2.1 generation (v3) | 21,828 | 4,607 | 1,241 | 0 | 73.4 s | 30k / 12k |
| 2 | ATS interpretation (ats-context-v2.1) | 20,551 | 7,323 | 336 | 0 | ≈144 s | 30k / 12k |
| 3 | Hiring-manager review v3.1 (v3) | 24,748 | 7,327 | 1,782 | 0 | 117.2 s | 34k / 10k |
| 4 | Hiring-manager reassessment (v4), ATS reused | 24,743 | 6,021 | 1,266 | 0 | 101.0 s | 34k / 10k |
| | **Total** | **91,870** | **25,278** | 4,625 | | ≈7.3 min | 128k / 44k |

- **Calls:** 4 provider attempts, 0 retries, 0 fallback, all GPT-6.2 Sol at medium effort.
- **Timing:**
  - The résumé was available 82 s after the click.
  - The first critique took 4.4 min.
  - The reassessment took 1.7 min.
  - About 9 minutes passed from the click to the current v4 review, including the selection time.
- **Raw responses:** journaled with their sha256 and request hash in `document_checks`:
  - `intel:generation-raw:9e12b37b…`
  - `intel:ats-context-raw:06130387…`
  - `intel:critique-raw:741170bf…`
  - `intel:critique-raw:b84e08af…`

### Results
- **v3 (generated):**
  - 1 page, 94% fill (measured).
  - Qualification 41% (provisional); the whole record would score 49%, and 48% of the weight has no evidence either way (unknown).
  - Hiring-manager review 72%, overall 60%.
  - Verdict **not ready**: the fact guard blocked one claim.
- **The blocked claim:** the static-fire bullet "Designed static-fire plots … averaging points for broad views and building on-demand chunk loading …".
  - It cites both the design accomplishment `71f5e16f` and the implementation accomplishment `fd18a9a5`.
  - The guard requires the lead verb to fit every cited source and does not treat "and building …" as a separate clause.
  - Each part has a source in the record; the guard erred toward blocking (backlog item 1). The reviewer independently recommended the same split.
- **Recommendations applied** as one version, v4. Each targets a different bullet, and none needed the regression override:
  1. Split the static-fire bullet into "Designed … for overview plots. Implemented on-demand chunk loading and unloading for full-history access." (writing).
  2. Replace the LabJack acquisition bullet with the calibration bullet: Python statistical and ML filtering (omitted evidence).
  3. ENSF 444: "Contributed to a course team that evaluated … classifiers and served model predictions through FastAPI." (omitted evidence; team attribution kept).
- **Not applied:** the ATCO reporting swap (predicted regression) and two clarification items (fact-guard resolution; which SQL queries the owner personally wrote).
- **v4 (approved):**
  - 0 guard blocks; 1 page.
  - Qualification 44% (recomputed with no call), hiring-manager review 71%.
  - Verdict **ready after fixes**.
  - Its 5 recommendations include restoring the acquisition bullet that v4 replaced. That is the known oscillation (backlog item 2).
- **Stale handling:** while the v4 review ran, the panel said "Last review of v3 is stale: this version was edited after the review", and the hiring-manager score showed "running…". The v3 review was never shown as current for v4.
- **ATS reuse:** both reviews carry the ATS context key `0171d6173d69ff90dea82baadced86f3`. The v4 review made 1 call.
- **Approval and export:**
  - v4 was approved at 21:14:31 UTC. The export task ran once and produced a PDF (65,138 bytes, sha256 `8d191dbc…`) and a DOCX (4,876 bytes, sha256 `296bbd61…`), both bound to `res-de1074ea…` (v4).
  - All 9 extraction checks passed, including the independent pdf.js and native-parser cross-check and the OOXML and mammoth cross-check.
  - The downloaded files match the stored hashes, and the exported PDF's text equals a fresh v4 render and differs from v3.
  - Readiness after approval and export stays at "ready after fixes", with Approved: yes, Exported: yes and 0 hard blockers, so approval did not override the reviewer.
- **One worker:** all 4 tasks (generation, review, review, export) ran once, with attempts = 1, and every start appears in the log of the single worker, PID 11444.
- **Records:** v1 and v2 of the application keep their fingerprints (`b8c134e1…`, `82240a2e…`). The approved count is 8: the 7 earlier ones plus v4.
- **Quality (v4):**
  - The ATCO metrics are kept: memory 2–3 GB → under 600 MB, 2 min → 15 s, a production app in 3 weeks, and 7–8 + 11–12 SharePoint sites.
  - Also kept: the K-means segmentation (Alternative Agency), the SQL relational-database project with over 1,000 records, the Fridge app with tests, and the SOAR simulation pipeline.
  - Graduation shows Jan. 2028.
  - Weaknesses: the LabJack and Pandas acquisition bullet and the ENSF metric names were dropped by the edits. There is no Databricks, ELT or CI/CD evidence in the record ("unknown, not missing").
- **Deliverables (git-ignored):** `docs/m16/m16j/private/production-smoke/`
  - `deliverables/` holds `v3-rendered.pdf`, `v4-rendered.pdf`, `approved-export.pdf`, `approved-export.docx`, `v3.json`, `v4.json` and `summary.json`.
  - `ui/` holds the panel screenshots and panel text for each step.

## 6. Rollback (not needed; still available)
- **Settings:** delete the M17 block in `.env.supabase.local` and restart both processes.
- **Evidence:** `revert --target production`, an exact guarded inverse, or restore the dump above.
- **Code:** check out `7e2f6d1`. There is no schema change.

## 7. Maintenance backlog (ordinary work)
1. **Attribution guard and participle clauses:** a two-source sentence with "Designed … and building …" is blocked. Split clauses on participles as well as on full stops and "and"; keep the per-clause evidence check.
2. **Recommendation oscillation:** the v4 review recommends restoring the bullet an accepted v3 recommendation replaced. Remember accepted recommendations per application.
3. **Qualification variability:** interpretations can vary by up to 7 points. Qualification-v3 and overall percentages stay provisional; empirical calibration needs application outcomes.
4. **Distributed-systems semantic overcredit** (from the v3 audit).
5. **Reviewer severity calibration.**
6. **`worker_ready` startup line:** it prints fixed constants (`hiring-review-v2`, `composer=m14`). It should print the resolved generator, engine and critique.
7. **Job list "Not scored" label:** it reads the old demo-only `job_matches` table. Use the recommendation score.
8. **Recommender role classifier:** `lib/recommend/engine.ts` uses a narrow `technicalTitle` pattern, so "Data Scientist", "Data Analytics Engineering", "FPGA Digital Design" and "Systems Engineering" get no role and are always `not_relevant`. As a result they never alert on Telegram (reported by the owner on 2026-12-10).
9. **Existing test issues:**
   - the frozen M15 `m16i` timeout (and sometimes `composition.test`) under full-suite load;
   - the intermittent board-concurrency and `persistence.spec` failures;
   - 6 lint errors in `scripts/affirm-*.cjs`.
