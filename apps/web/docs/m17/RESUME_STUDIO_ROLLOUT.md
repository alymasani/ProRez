# Resume Studio production rollout package (prepared 2026-12-10, NOT executed)

Everything here was prepared offline or verified with read-only access to production. Nothing in production has been written or activated. One consolidated owner authorization covers §8: merge, evidence backfill, configuration and smoke test.

**Accepted for rollout:**
- Direct V2.1 generation (Direct V1 remains selectable).
- Expanded structured evidence.
- `hiring-review-v3.1` (frozen).
- `qualification-v3` (provisional calibration).
- Separate critique.
- Automatic review and reassessment.
- ATS interpretation caching.
- Raw-response persistence.
- Version comparison, approval and export.

M15 stays frozen and combined critique stays deferred.

**Evidence:**
- `STUDIO_LIVE_ACCEPTANCE_RESULTS.md`
- `QUALIFICATION_V3_RESULTS.md`
- `PRODUCTION_EVIDENCE_BACKFILL.md`

## 1. Code

- **Branch:** `feat/resume-studio-m17`, at https://github.com/alymasani/ProRez/tree/feat/resume-studio-m17
- **Open a PR:** https://github.com/alymasani/ProRez/pull/new/feat/resume-studio-m17 (description drafted; `gh` is not installed).
- **Commits:**
  - `cd26cb9`: Resume Studio, critique v3 and qualification-v3.
  - The rollout-preparation commit on top: evidence backfill tool, worker coordination, this package.
- **Not merged.** No schema migration: production already has all 19 migrations.
- **Never committed:** private artifacts (`docs/m16/m16j/private/`: raw responses, journals, manifests with record text, scratch stores), the deliverables folder outside the repo, and `.env*`. I checked the commit for credentials, keys, connection strings and personal contact data before pushing. The only matches were test fixtures (`sam@example.com`, `555` numbers).

## 2. Production evidence backfill

Detail: `PRODUCTION_EVIDENCE_BACKFILL.md`.

- **Manifest approval hash `240e705f19ad795c`:** 311 operations, all additive inserts plus guarded updates, no deletes.
  - Experiences: 16 updates.
  - Accomplishments: 10 inserts and 38 updates.
  - Inserts: 68 contributions, 68 claims, 5 metrics, 68 events, 38 skill links.
- **Static fire:** the owner-agreed conservative wording is inserted with its original text kept in the note. The implementation accomplishment stays a separate record.
- **Graduation:** the education entry changes from May 2027 to **Jan. 2028**, the owner's 2026-12-06 answer. The 7 approved production résumés still say May 2027 and are not changed. Regenerate before reusing any of them.
- **Dry run on a production clone:**
  - The same hash as production.
  - Apply, idempotent second run, verify, revert and refusal of a conflicting edit all pass.
  - The Studio evidence equals the validated inventory except two listed provenance texts.

## 3. Worker coordination (verified; two gaps fixed)

| Property | Finding | Evidence |
|---|---|---|
| Exclusive task ownership | Already correct: an atomic claim (`UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`) | DB test: 8 concurrent claimers on one task, exactly 1 claim |
| No duplicate model calls | Correct for concurrent workers | DB test: two worker loops on one task make 1 provider call and record 1 outcome |
| Lease expiry and recovery | Already correct: 15-minute lease renewed every 2 s; an expired lease is reclaimable; at most 3 attempts | DB test: a crashed worker's task is reclaimed (attempt 2) and succeeds; the crashed worker can no longer write the outcome |
| Interrupted tasks | Already correct: the 4th attempt is refused and the task is marked failed with a reason | DB test |
| **Lease loss (gap, fixed)** | A worker that stalled past its lease (for example a sleeping laptop) kept running the task after another worker reclaimed it, so two provider calls were possible. It now detects the loss at its next heartbeat, aborts the provider call, and writes nothing (no status, no preparation state). | `lib/studio/worker.ts`; DB test: the stalled worker's call is aborted, the reclaimer's ownership is untouched, the application is unchanged |
| **Duplicate worker processes (gap, fixed)** | Nothing prevented two worker processes, possibly with different flags, from running Studio tasks. Studio now runs in **one process per database**, behind a session advisory lock (`lib/studio/singleton.ts`). Other processes keep their board, Telegram and Project Builder lanes and stand by for Studio; one takes over when the holder stops or its connection dies. | DB test: standby, clean handover, and takeover after the holder's backend is terminated |
| Production pooler | **Verified on production, read-only:** session advisory locks hold through the session pooler (`DIRECT_URL`, port 5432). Through the transaction pooler (6543) a second session acquired a lock already held, so locking there excludes nothing. The worker uses `DIRECT_URL` and logs `studio_lane_lock_unreliable` if only a transaction-pooler URL is available. | Lock probe with a throwaway lock name; no data written |
| Worker restart | Clean stop releases the lock and the lease; a crash releases the lock when the connection closes, and the lease expires after 15 minutes. | — |

The Studio lane can be switched off for development with `PROREZ_STUDIO_SINGLETON=off`; production keeps the default.

## 4. Production configuration

Add to `.env.supabase.local`, which `web:cloud` and `worker:cloud` both read. None of these keys is set today.

```
PROREZ_INTEL_GENERATOR=direct-v2.1      # currently unset → m14
PROREZ_INTEL_REVIEW_ENGINE=v3           # currently unset → v2 (v3 uses qualification-v3 and hiring-review-v3.1)
PROREZ_INTEL_CRITIQUE=separate
PROREZ_INTEL_EVIDENCE=structured        # currently unset → legacy (requires the backfill, §2)
PROREZ_INTEL_ELIGIBILITY=expanded
PROREZ_INTEL_CORRECTIVE_PASSES=0        # currently unset → 1
PROREZ_INTEL_DEFAULT_MODE=professional  # GPT-6.2 Sol, medium reasoning
PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol
PROREZ_STUDIO_FALLBACK=none             # explicit: no provider fallback (unset → codex)
```

- `qualification-v3` and the single Studio lane need no setting.
- `DIRECT_URL` must stay set to the session pooler (it is today).
- **Rollback to the current production configuration:** remove these lines and restart both processes. v3 rows remain readable history; they show as stale under v2.

## 5. Backup and rollback

1. **Backup before any write:** `pg_dump -Fc --schema=public` over `DIRECT_URL` with `PGSSLROOTCERT`, to `D:\Side Projects\ProRez\backups\prorez-pre-studio-<date>.dump`. Verify that `pg_restore -l` lists 79 tables and that it restores into a scratch database.
2. **Configuration rollback:** remove the §4 lines and restart.
3. **Evidence rollback:** `revert --target production` gives an exact inverse that refuses rows changed since the apply. Restoring the dump is the full alternative.
4. **Code rollback:** check out `main` at `7e2f6d1` and restart. The schema is unchanged, so no migration rollback is needed.
5. **Rollback triggers:**
   - Generation or critique failure in the smoke test.
   - A fact-guard block on content from the owner's record.
   - Any approved version altered.
   - An export bound to the wrong version.
   - Duplicate Studio processing.

## 6. Rollout procedure

1. **[owner]** Review and merge the PR into `main`.
2. Stop `web:cloud` and every `worker:cloud`.
3. Take the backup and verify it (§5.1).
4. Evidence:
   1. `plan` must print `240e705f19ad795c`.
   2. Apply with `PROREZ_EVIDENCE_PRODUCTION=apply PROREZ_EVIDENCE_APPROVED=240e705f19ad795c`.
   3. A re-plan must show 0 operations.
5. Apply the §4 configuration. Start `web:cloud` and **one** `worker:cloud`, and confirm that `studio_lane_acquired` appears in its log.
6. Smoke test (§7).
7. Verify existing records:
   - The 7 approved versions open unchanged and earlier exports still download.
   - Old reviews show as stale.
   - Protected-table fingerprints match those in the manifest.
8. Record in HANDOFF.md and CONTEXT.md: backup file, commit, manifest hash, smoke-test version ids, flags.
9. Close Resume Studio intelligence development. Cover Letter Studio is next.

## 7. Smoke test: the only provider calls

Run on a real posting chosen by the owner, in Professional mode (GPT-6.2 Sol, medium), with no fallback. Expected usage is taken from the live acceptance run:

| Call | Purpose | Live acceptance (input / output) | Ceiling |
|---|---|---|---|
| 1 | Direct V2.1 generation | 21,346 / 4,618 | 30k / 12k |
| 2 | ATS interpretation (ats-context-v2.1) | 19,947 / 9,743 | 30k / 12k |
| 3 | Independent hiring-manager review (v3.1) | 24,115 / 6,110 | 34k / 10k |
| 4 | Hiring-manager reassessment after applying recommendations (ATS interpretation reused) | 24,089 / 5,304 | 34k / 10k |

- **Total:** about 90k input and 26k output, plus about 4k reasoning, with ceilings of 128k input and 44k output.
- **Duration:** about 7.5 minutes of model time.
- **Pass criteria (as in the live acceptance):**
  - The résumé is shown before the critique completes.
  - The automatic critique completes.
  - The selected supported recommendations apply as one new version.
  - The reassessment is current for that version, and no stale review is shown as current.
  - The comparison shows the applied changes.
  - Approve and export PDF and DOCX succeed, bound to the approved version.
  - Fact guard: no new blocks.
  - Readiness keeps the reviewer's verdict after approval and export.
  - Exactly one Studio worker processed the tasks.

## 8. Consolidated authorization requested

One approval covers all four:
- merge `feat/resume-studio-m17`;
- the evidence backfill under manifest hash `240e705f19ad795c`;
- the §4 configuration;
- the 4-call smoke test.

The rollout approval hash is in the final report.

## 9. Remaining risks

- **Qualification and overall percentages are provisional.** The ATS interpretation varies by up to 7 points between runs, and nothing is calibrated against hiring outcomes.
- **Approved documents keep the old graduation date.** The 7 approved résumés say May 2027; regenerate before reusing.
- **Session pooler dependency.** The Supabase session pooler is required for single-Studio-worker enforcement. Without `DIRECT_URL` the worker warns and runs without the lock; task claiming stays exclusive.
- **Unenriched legacy contributions stay out of the projection.** Three legacy `needs_review` contributions and 40 approved unenriched legacy ones are excluded, as in the accepted run. They are used only after the owner enriches them.
- **New posting variance.** The smoke-test posting differs from the acceptance posting, so results will vary; the pass criteria are functional, not score targets.

## 10. Maintenance backlog (ordinary work, not research)

- **Calibration:**
  - Up to 7 points of variation between interpretation runs.
  - Hiring-outcome calibration once real applications exist.
- **Semantic matching:** "building blocks of distributed systems" can be over-credited from integration work (the Affirm Fridge-app bullet).
- **Recommendations:** they oscillate; for example the v2 review re-suggests a bullet the v1 edit removed. Prefer the stronger record and remember accepted removals.
- **Reviewer severity:** labels run harsh, for example "major" on minor points.
- **Smaller items:**
  - The DOCX extractor joins tab-separated runs.
  - SPI-driver ownership needs owner clarification.
  - Two inert legacy seed workflow rows in production.
  - The importer should call the legacy reconcile after each import.
- **Unrelated test and lint issues:**
  - Frozen M15 `m16i` and `composition.test.ts` time out (5 s) under full-suite load and pass alone.
  - The board-concurrency DB test and `persistence.spec` focus check are intermittent.
  - Six lint errors in `scripts/affirm-*.cjs`.
