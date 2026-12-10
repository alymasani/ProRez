# Resume Studio production rollout (prepared 2026-12-10, NOT executed)

Nothing here has been run against production. Every step marked **[owner]** needs explicit authorization. Production was only read (read-only session) to prepare this checklist.

Accepted for rollout: Direct V2.1 generation, structured evidence with expanded eligibility, hiring-review-v3.1 (frozen), qualification-v3 (provisional; `QUALIFICATION_V3_RESULTS.md`), separate critique, automatic review and reassessment, ATS-interpretation caching, raw-response persistence, version comparison, approval and export. Evidence: `STUDIO_LIVE_ACCEPTANCE_RESULTS.md`. M15 stays frozen; combined critique stays deferred.

## 1. Read-only production findings (2026-12-10)

| Check | Result |
|---|---|
| Schema migrations | 19 local, 19 applied, none missing, none production-only. **This rollout adds no migration** (`prisma/` is unchanged). |
| Structured evidence | **Not available.** `contributions` has **0 rows** (58 legacy accomplishments, 20 experiences). The accepted run used `prorez_affirm`: a production snapshot plus the legacy backfill plus your enrichment (`affirm-enrich-snapshot.ts`). In production, `PROREZ_INTEL_EVIDENCE=structured` alone would behave like legacy evidence, because unenriched legacy contributions are skipped by the projection. |
| Static-fire record | Not present in production in any form (no accomplishment or contribution mentions static fire, a million points or chunk loading). The reconciled wording exists only in the scratch databases. |
| Existing records | 24 résumé versions, **7 approved**, 14 applications, 16 document checks. Review rows: 3 `hiring-review-v2` and 2 `hiring-review-v1`. |
| Cache and rubric compatibility | v1/v2 review rows are kept but become "stale (older review engine)" under v3. They are read-only history; nothing deletes or rewrites them. The ATS interpretation cache is keyed by job, evidence hash and engine, so v3 never reads a v1 interpretation. The qualification rubric is deterministic and not part of the review key: a v3 review stored under qualification-v2.1 stays current and is rescored by code in the view, labelled with the stored rubric and score (no provider call, nothing stored changes). Comparisons across rubrics show a caveat instead of a qualification delta. |
| Approved documents | Flags only change how new versions are generated and assessed. Approved versions, their approval format snapshots and their exports are not rewritten. The new readiness headline never changes because of approval or export. |
| Worker exclusivity | Tasks are claimed per row (`FOR UPDATE SKIP LOCKED` plus a lease), so two workers never run the same task. **Nothing enforces a single worker process**; the advisory lock exists only in the acceptance worker. Two workers with different flags would mix configurations. |
| Active runs | 2 legacy seed rows (`run-003` running and `run-005` queued, no task, created 2026-11-12). The worker only claims rows with a task, so they are inert. Optional cleanup is a production write. |

## 2. Blockers before the flags can be switched on

1. **[owner] Production evidence backfill and enrichment.** Two writes to production records:
   - The prepared legacy backfill, `PRODUCTION_BACKFILL_PREP.md`: 58 contributions, 58 claims and 58 events, additive and reversible.
   - Applying your enrichment to production, including the static-fire reconciliation: "Designed a static-fire data-processing and visualization pipeline for approximately one million measurement points, using scale-aware averaging and full-history access to manage large datasets", kept separate from the implementation accomplishment for on-demand retrieval and chunk loading, with the original text kept as provenance.
   - `affirm-enrich-snapshot.ts` refuses any non-local database by design. A production variant must be written, dry-run against a fresh snapshot and approved separately.
   - **Alternative:** roll out with `PROREZ_INTEL_EVIDENCE=legacy` first. That configuration was not live-accepted.
2. **[owner] Merge the branch.** This is the PR in §5.

## 3. Proposed configuration (production `.env.supabase.local`, read by both `web:cloud` and `worker:cloud`)

```
PROREZ_INTEL_GENERATOR=direct-v2.1      # currently unset → m14
PROREZ_INTEL_REVIEW_ENGINE=v3           # currently unset → v2
PROREZ_INTEL_CRITIQUE=separate          # default; set explicitly
PROREZ_INTEL_EVIDENCE=structured        # currently unset → legacy (requires blocker 1)
PROREZ_INTEL_ELIGIBILITY=expanded       # default; set explicitly
PROREZ_INTEL_CORRECTIVE_PASSES=0        # currently unset → 1
PROREZ_INTEL_DEFAULT_MODE=professional
PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol
PROREZ_STUDIO_FALLBACK=none
```

Put them in `.env.supabase.local`, not `.env.worker.local`: the web process reads only the former, and it needs `REVIEW_ENGINE` and `EVIDENCE` to render the v3 panel and load the right evidence. **Rollback** is to remove these lines and restart both processes. No schema or data change depends on them, and v3 rows stay readable as history under v2 (shown stale).

## 4. Rollout checklist

1. **Readiness label fix:** done on this branch, with unit, view and browser regression tests.
2. **[owner] Review and merge the PR.**
3. **[owner] Backup:**
   - `pg_dump -Fc --schema=public` over the DIRECT URL with `PGSSLROOTCERT`, saved to `D:\Side Projects\ProRez\backups\prorez-pre-studio-<date>.dump`.
   - Check it with `pg_restore -l` (expect 79 tables) and with a restore into a scratch database.
4. **[owner] Evidence:**
   - Run the legacy backfill (expect 58/58/58).
   - Then run the approved production enrichment, including static fire.
   - Verify the projection: compute the evidence hash and the counts by ownership.
5. **Stop the workers:** stop every `worker:cloud` process and confirm that exactly one will be started.
6. **[owner] Flags:** apply §3 and restart `web:cloud` and a single `worker:cloud`.
7. **Smoke test** (real calls on a real posting, about 90k input and 27k output tokens):
   - Generate a résumé, then watch the automatic critique run.
   - Apply one supported recommendation, then confirm the HM-only reassessment and that the ATS interpretation was reused.
   - Compare the two versions, approve and export.
   - Pass criteria: same as the live acceptance run. The readiness headline must keep the reviewer's verdict after approval and export.
8. **Verify existing records:**
   - The 7 approved versions open unchanged; old reviews show as stale.
   - Earlier exports still download.
   - The legacy-evidence résumé content hashes are unchanged.
9. **Record:** HANDOFF.md and CONTEXT.md, the backup file name, the smoke-test version ids, and the flags applied.
10. **Close Resume Studio.** Cover Letter Studio is next.

**Rollback triggers:**
- Generation or critique failure on the smoke test.
- A fact-guard block on content from your record.
- Any approved version altered.
- An export bound to the wrong version.

**Rollback:** remove the flags and restart both processes. The evidence backfill can stay, because it has no effect under legacy evidence; reverse it only if it is itself faulty (`PRODUCTION_BACKFILL_PREP.md` §4).

## 5. PR scope

- **Code:**
  - Direct generation integration and the v3 critique (qualification-v3 with document and record coverage, eligibility, raw journal, readiness separation, recommendation classes, attribution parser).
  - UI: `intelligence-v3.tsx` and the readiness and labels changes in the panel.
  - The benchmark and acceptance harnesses under `scripts/` and `lib/benchmark/`.
  - Unit, DB and e2e tests.
- **Documentation:** `docs/m17/` plans and results.
- **Not included (git-ignored or outside the repo):**
  - `docs/m16/m16j/private/` (raw responses, journals, scratch stores, database dumps, UI captures).
  - The deliverable copies in `D:\Side Projects\ProRez\deliverables\`.
  - `.env*`.

## 6. Maintenance backlog (ordinary work, not a research milestone)

- **Recommendation selection:**
  - The v1 critique chose the weaker of two supporting records, the thermocouple bullet over "Led flight-sensor calibration".
  - The v2 critique then suggests re-adding the bullet that edit removed.
  - Fix: prefer the stronger record when two support the same point, and remember accepted removals.
- **Reviewer severity:** severity labels run harsh ("major" on points a human reviewer rates minor). This was seen in cross-role and live runs; recalibrate only with new evidence.
- **Calibration limits:**
  - Qualification and overall percentages are provisional, so requirement-level findings and recommendations stay the primary output.
  - Fixed: the ATS interpretation request now uses a month-stable evaluation time (`atsEvaluationTime`), so its hash no longer changes daily.
  - Qualification coverage measures which capabilities are shown, not how strong the evidence is: removing a redundant strong accomplishment (the UKF on GDMSI) does not move it. Depth stays the hiring-manager review's job.
  - Interpretation variance dominates the rubric: the same page scored under two saved interpretations differs by up to 7 points.
  - There is no measured run-to-run variance for v3 yet.
- **Smaller items:**
  - The generator omitted the flight-sensor calibration record.
  - The DOCX extractor joins tab-separated runs (a test artefact).
  - SPI-driver ownership needs your clarification.
  - The two legacy seed workflow rows in production need cleaning up.
  - The production worker should take the same single-process advisory lock as the acceptance worker.
