# Production evidence backfill: manifest and dry run (2026-12-10, NOT executed on production)

Production was only read: READ ONLY sessions, plus one advisory-lock probe that wrote no data. The full manifest, including the text of every row, is private and git-ignored at `docs/m16/m16j/private/production-evidence/manifest-production.json`. This document gives counts, hashes and rules only.

**Tool:** `scripts/production-evidence.ts`, run with `node node_modules/tsx/dist/cli.mjs scripts/production-evidence.ts <cmd>`.

| Command | What it does |
|---|---|
| `plan` | Read-only diff of production against the validated source; writes the manifest and the approval hash |
| `clone` | Builds a local migrated `prorez_prodclone` and copies the owner's production rows into it, read-only on production |
| `apply --target clone` | Dry run of the exact production write on the clone |
| `revert --target clone` | Rollback rehearsal |
| `verify --target clone` | Compares the Studio evidence of the clone with that of the validated source, field by field |
| `apply --target production` | Refused unless `PROREZ_EVIDENCE_PRODUCTION=apply` and `PROREZ_EVIDENCE_APPROVED=<hash>` are both set |

## 1. Source of truth

**Target state:** the owner's evidence in `prorez_studio_acc`, the database the live Studio acceptance passed on.
- It is the production record copied on 2026-12-06 with production ids preserved.
- It includes the owner's enrichment (`affirm-enrich-snapshot.ts`, from the owner's 2026-12-06 supplement and session answers).
- It includes the reconciled static-fire wording.

**Production wording overrides.** Only two values differ from the validated copy. Both are provenance text that said "scratch copy", and both are listed in the manifest:
- The static-fire accomplishment note: "(acceptance scratch copy only; production unchanged pending the owner)" becomes "(owner-agreed conservative wording; applied to production by the M17 evidence backfill)".
- The static-fire contribution's ownership basis: the suffix " (scratch copy)" is removed.

## 2. Production inventory (read-only, 2026-12-10)

| Table (owner rows) | Production now | After backfill |
|---|---|---|
| experiences | 20 | 20 (16 updated) |
| resume_accomplishments | 58 | 68 (10 inserted, 38 updated) |
| contributions | 0 | 68 |
| evidence_claims | 0 | 68 |
| evidence_metrics | 0 | 5 |
| evidence_events | 0 | 68 (`backfilled`, actor `system`) |
| contribution_skills | 0 | 38 |
| user_skills, master_resumes | 73, 1 | unchanged |
| Rows only in production | — | 0, so nothing is left behind and nothing is deleted |

- **Drift since the snapshot:** none. The newest owner evidence row in production is from 2026-11-30, before the 2026-12-06 copy.
- **Skills:** every skill that a new link references exists in the production catalogue.

## 3. Change manifest: approval hash `240e705f19ad795c` (311 operations)

- **Experiences (16 updates):**
  - `achievements` mirrors on 15 entries.
  - Descriptions on 5 entries:
    - education: "Expected Jan. 2028";
    - Alternative Agency: Nissan and Ford engagements;
    - Eleet: solo, in progress;
    - WeSave: Nov. 2024, owner's part;
    - Fridge: Feb.–Apr. 2025, owner's part.
  - Dates: education end date 2027-05-31 → **2028-01-31**; WeSave 2024-11-01 → 2024-11-30; Fridge 2025-02-01 → 2025-04-30.
  - Completion set on WeSave and Fridge; team context on Eleet, WeSave and Fridge.
- **Accomplishments (38 updates):**
  - 36 text updates: the owner's supplement wording, and the master file's fuller wording where the stored bullet was a shorter restatement.
  - 14 note updates.
  - 4 verification changes, all `needs_verification` → `verified`, on the owner's confirmation.
  - 3 source labels.
- **Accomplishments (10 inserts):**
  - Sources: 8 `owner_supplement`, 1 `master_file`, 1 `github_commit`.
  - Verification: 9 verified, 1 `needs_verification`. The data-analysis tooling bullet is held out until the owner confirms it is distinct.
  - **Static fire** is one of these inserts: "Designed a static-fire data-processing and visualization pipeline for approximately one million measurement points, using scale-aware averaging and full-history access to manage large datasets."
    - Its note keeps the original wording verbatim (provenance) and the limits: design scale, no measured throughput, no speedup.
    - Its contribution: involvement `designed`, status implemented, approved.
    - The implementation accomplishment (on-demand retrieval, chunk loading and unloading) remains a separate record.
- **Contributions (68 inserts):**

  | State | Kind | Ownership | Count |
  |---|---|---|---|
  | approved | enriched | owner_confirmed | 25 |
  | approved | legacy | unverified_inferred | 40 |
  | needs_review | legacy | unverified_inferred | 3 |

  Unenriched legacy contributions are skipped by the projection, exactly as in the accepted run.
- **Claims (68):** each claim's statement is the original bullet text, kept as provenance. A legacy-linked contribution takes its text from the accomplishment, so the claim statement is not résumé text.
- **Metrics (5):**
  - ATCO time, about 2 minutes → 15 seconds;
  - ATCO memory, 2–3 GB → under 600 MB;
  - Power Apps delivery, 3 weeks;
  - Power BI dashboard, 2 days;
  - static-fire design scale, labelled "design scale, not measured throughput".
- **Contribution skills (38).**

### Graduation date
- The validated record says "Co-op program … Expected Jan. 2028", with end date 2028-01-31 (owner answer, 2026-12-06).
- Production currently says "Expected May 2027", end date 2027-05-31.
- The master header mentions neither date.
- **Approved documents:** all 7 approved production résumés say "May 2027" and stay as they are (immutable). Do not reuse them for new applications; regenerate instead. The 9 unapproved drafts that also say "May 2027" are untouched.

## 4. Safety rules

- **One transaction**, with `lock_timeout` 5 s and `statement_timeout` 60 s.
- **Idempotency:**
  - Inserts keep their ids and use the validated content. A matching row is skipped; a row that differs aborts the transaction.
  - An update is skipped if the row already has the target value.
  - A second run reports "nothing to do".
- **Newer owner edits are never overwritten:**
  - Every update compares the row, locked `FOR UPDATE`, with the value the plan saw. Any difference aborts the whole transaction.
  - The plan hash covers every operation, so an owner edit after approval changes the hash and the apply refuses.
- **No deletes.** Rows that exist only in production would be reported and kept; today there are none.
- **Protected tables:** these owner tables are fingerprinted before and after the apply inside the transaction, and any change aborts:
  - `resume_artifacts` (16 rows, including the approved documents and exports);
  - `cover_letter_artifacts` (9);
  - `career_documents` (2);
  - `applications` (5);
  - `document_checks` (16 reviews);
  - `workflow_runs` (106);
  - `skill_evidence` (64);
  - `notification_preferences` (1).
- **Post-check inside the transaction:** a re-plan must find 0 pending operations.

## 5. Dry run on a production clone (`prorez_prodclone`: migrated schema plus production's owner rows, copied read-only)

| Step | Result |
|---|---|
| Plan against the clone | approval hash **`240e705f19ad795c`**, identical to production (same starting state), 311 operations |
| Wrong approval hash | refused |
| `apply --target production` without authorization | refused |
| Apply | 311 operations in 380 ms; protected tables unchanged; counts 68 / 68 / 68 / 5 / 68 / 38 |
| Second apply | "nothing to do (already applied)"; re-plan: 0 operations |
| Verify (Studio evidence, structured, expanded eligibility) | 64 / 64 accomplishments, identical to the validated source except the two listed provenance texts |
| Revert | 311 operations reversed in 317 ms; re-plan returns to `240e705f19ad795c`, the exact production state |
| Owner edit after the plan (one accomplishment note changed) | apply refused (plan hash changed), nothing written; revert also refused to touch the edited row and wrote nothing |

## 6. Procedure (only after authorization)

1. Stop `web:cloud` and every `worker:cloud`.
2. Back up and verify:
   - `pg_dump -Fc --schema=public` over `DIRECT_URL` with `PGSSLROOTCERT`, to `D:\Side Projects\ProRez\backups\prorez-pre-studio-<date>.dump`.
   - Check `pg_restore -l` lists 79 tables.
   - Restore into a scratch database.
3. Run `plan` again. It must print `240e705f19ad795c`. If the hash differs, production changed: stop and review the new manifest.
4. Run `PROREZ_EVIDENCE_PRODUCTION=apply PROREZ_EVIDENCE_APPROVED=240e705f19ad795c node node_modules/tsx/dist/cli.mjs scripts/production-evidence.ts apply --target production`.
5. Run `plan` again. It must report 0 operations. Then compare against `verify` on the clone, which matches the validated inventory.

**Rollback** has two options:
- **Exact:** `PROREZ_EVIDENCE_PRODUCTION=apply node … production-evidence.ts revert --target production`. It uses the saved `applied-production.json` and refuses any row changed since the apply.
- **Full:** restore the dump from step 2.
