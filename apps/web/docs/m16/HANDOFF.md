# M16 handoff

Last updated: 2026-12-05. Read with `01-current-state-audit.md`, `02-evidence-architecture.md` (section 14 = as built), `DB_TEST_SETUP.md`, `DB_ROLES_AND_RLS.md`, `GITHUB_SETUP.md`.

## Current phase
Owner approved M16A/M16B. M16C-M16H are implemented. **Infrastructure verification ran 2026-12-05** (see the next section): the migration and all DB-backed M16 behaviour are now VERIFIED on a disposable local PostgreSQL; live GitHub read access and deterministic indexing are VERIFIED. **Still not done:** production role probe (blocked), identity confirmation (owner), live AI extraction (not authorised), M16I-M16J (not started).

## Infrastructure verification (2026-12-05)
Environment: installed server is PostgreSQL **19** (not 17; the migration needs 15+) on 5432, and its `postgres`/`prorez` passwords were not available to the agent. The agent did NOT alter its auth. It ran a separate disposable instance (`initdb`, trust auth, loopback only, port 5433, timezone UTC) in the session scratchpad, with `prorez_dev`, `prorez_test`, `prorez_e2e`. The `.env` URLs already point at 127.0.0.1:5433, so tests ran unchanged. The guard in `tests/db/test-database.ts` (loopback, name ends `_test`) was the only target; production Supabase env (`.env.supabase.local`) is never loaded by DB tests. To reproduce: start any local PG on 5433 with those databases (or `npm run db:up`), then `npm run test:db`.

| Area | Result |
|---|---|
| Migrations (all, incl. M16) | applied; `migrate status` up to date; reapply is a no-op |
| 14 M16 tables, constraints, indexes, FKs | VERIFIED (13 listed + `repository_analyses`; catalogue seed = `competencyCatalog.length`; 4 column-list `ON DELETE SET NULL` FKs asserted) |
| `npm run test:db` (final run) | **29 files, 277 passed, 5 skipped (pre-existing), 0 failed** |
| Legacy backfill (idempotent, no re-approval) | VERIFIED (unit and DB) |
| Cross-user isolation (composite FKs, scoped queries, RLS policies) | VERIFIED (`tests/db/m16-master-profile.db.test.ts`). RLS binding the production app role: still HYPOTHESIS (probe not run) |
| Sync SKIP LOCKED concurrency, lease recovery and fencing, cancel | VERIFIED |
| Evidence approval (DB CHECK verifier), optimistic concurrency, events, source-change flagging, cache invalidation on consent revocation | VERIFIED |
| Attribution / confidentiality / retrieval eligibility | VERIFIED in PostgreSQL: `tests/db/m16-eligibility.db.test.ts` (17 tests: confidential, redacted, repository denied or undecided, ownership, planned, removed sources, revoked, rejected, cross-user) plus the browser e2e |
| `preserve-m16-evidence.sql` -> `rollback-m16.sql` -> reapply, with legacy + M16 data | VERIFIED: 13 tables + 2 column snapshots preserved with matching row counts; legacy rows byte-identical (hash); public schema identical after reapply (pg_dump diff) |
| e2e | fixtures 124 passed; DB mode 155 passed / 71 skipped (includes `e2e/m16-master-profile.spec.ts`, desktop and mobile) |
| unit / tsc / eslint / build | 994 passed / exit 0 / exit 0 / built by the DB e2e web server |

### Defects found and fixed
1. `tests/db/test-database.ts`: Node refuses to spawn `prisma.cmd` on Windows (EINVAL); now uses a shell with the path quoted. The same fix in `scripts/reset-e2e-db.ts`; e2e helpers (`db-reset.ts`, `board-sync`, `discovery`, `m14a/m14b` specs) now run `node .../tsx/dist/cli.mjs` (no shell, paths with spaces work).
2. `truncateAll` (`tests/db/helpers.ts`) and `reset-e2e-db.ts` wiped the migration-seeded `competencies` catalogue between tests; both now keep it.
3. M16 DB tests were stale against the evolved schema (missing `experienceId`, `kind`, `idempotencyKey`) and several "rejects" assertions passed for the wrong reason; fixed and tightened to `/foreign key/` or `/unique/`. The RLS test lacked `GRANT USAGE ON SCHEMA public`. The "13 tables" test now checks 14 tables and the catalogue seed.
4. `tests/db/migrations.db.test.ts` drift test: schema.prisma cannot express PostgreSQL 15 `ON DELETE SET NULL (col)`, so `migrate diff` always reports the 4 hand-written M16 FKs. The test now allows exactly those four and fails on anything else. **Never run `prisma migrate dev` and accept its generated migration**: it would reset those four FKs to NO ACTION.
5. `preserve-m16-evidence.sql` failed on `master_resumes` (no `id` column). Fixed; the original aborted atomically with nothing preserved, which is the intended safety behaviour.
6. Not a code bug: a local PostgreSQL whose timezone is not UTC makes the app write `started_at` hours ahead of DB `now()` (one M14A e2e then violated `workflow_runs_finish_after_start`). Docker and Supabase use UTC; use `timezone='UTC'` locally.

### Live GitHub (read-only; token `PROREZ_GITHUB_PERSONAL_TOKEN`, found in `.env.supabase.local`, never printed)
- Fine-grained PAT, authenticated as `alymasani`, expires **2027-03-06**. Only GET to api.github.com (79 calls). `GITHUB_TOKEN`/`GH_TOKEN` are not set, so the M5 publishing credential is not reused (loader refuses a shared value).
- Lists **130** repositories (own, UCSOAR / StudentOrganisationForAerospaceResearch orgs, and public repos of collaborators), including 3 private own repos. Metadata, default-branch head, 100-commit histories, trees (e.g. 815 blobs, not truncated), blobs, PRs and PR reviewers all returned.
- Boundaries: `/user/emails` and `/user/keys` -> 403; nonexistent repo -> 404; no write was attempted (not authorised). **The token covers far more than the "only selected repositories" guidance in GITHUB_SETUP.md**; consider narrowing it. The worker env file (`.env.worker.local`) does not hold the token; only `.env.supabase.local` does.
- Deterministic indexing of `alymasani/ProRez` @ `478cb6a` (public HEAD, without uncommitted M16 work): complete, 815 files / 557 analysed / 68 excluded / 2136 observations / 4.9 MB fetched in ~119 s; two builds byte-identical; incremental re-run on the same commit = `reuse_all`, 0 fetches; branch head stable across two reads; 214 sampled source refs all valid (pinned blob matches tree, line range inside file); 0 sensitive-path files fetched (this repo has none, so live exclusion was not exercised; unit tests cover it); no secret-like text in observations; token value absent from the index. Weakness: everything under `apps/web` becomes one subsystem (736 files); an owner subsystem map is advisable before analysis.

### Candidate identities (NOT approved; owner must confirm)
From local git config, the authenticated account and author history of `alymasani/ProRez` and 12 sampled repos:
- GitHub login: `alymasani` (authenticated)
- Names: `Aly Masani`, `alymasani`
- Emails: `alymohammed.masani@ucalgary.ca` (git config, 23 local commits), `144935442+alymasani@users.noreply.github.com` (GitHub web commits)
Other authors seen in shared repos (teammates, NOT candidates): Jad-Dina19, AndreyDiDev, SpiroDouvis, cjchanx, b-atteryacid, harryj135, shivamdesai04, Byte-Entropy, wallem0o, ChristyGuirguis and others.

### Production role probe: NOT RUN
The documented two-query probe was verified read-only and run in a `BEGIN READ ONLY` transaction script, but the production URLs carry `sslrootcert=D:\Users\alymasani\.prorez\supabase-ca.crt`, which does not exist on this PC, and the fallback to unverified TLS was refused by the permission classifier. Nothing connected to production. To proceed the owner must either supply the Supabase CA file or approve one encrypted-but-unverified connection, or run the two SQL statements in the Supabase SQL editor. The app and worker both use `DATABASE_URL` (pooler) and the migrations use `DIRECT_URL`; both log in as the same Supabase `postgres.<ref>` user. Role attributes, ownership and RLS-bypass remain HYPOTHESIS (the documented probe does not report table ownership).

## Status by item
| Item | Status |
|---|---|
| Audit, architecture (A, B docs) | IMPLEMENTED, owner-approved |
| Migration `20270105000000_milestone16_master_profile` (14 tables, additive) | EXECUTED and VERIFIED (disposable PG 19; apply, reapply, drift allowance, 257 DB tests) |
| Rollback `rollback-m16.sql` | EXECUTED and VERIFIED (empty and populated) |
| Structured evidence flow (`lib/profile/*`, `loadEvidence`, fact guard, M15 units/bank/prompts) | IMPLEMENTED; unit-VERIFIED (45 tests) |
| Hash stability / semantic invalidation / reuse | unit-VERIFIED |
| Legacy backfill (idempotent, no re-approval) | planner unit-VERIFIED; DB run BLOCKED |
| Cross-user isolation (composite FKs, scoped queries, RLS policies) | tests written (`tests/db/m16-master-profile.db.test.ts`), **BLOCKED** |
| RLS role analysis | HYPOTHESIS: app role bypasses RLS; owner runs probe in DB_ROLES_AND_RLS.md |
| GitHub client/credentials/consent/secrets/identity | IMPLEMENTED; 14 mock tests and live read-only run VERIFIED |
| `preserve-m16-evidence.sql` then `rollback-m16.sql` | EXECUTED and VERIFIED on disposable data (preserve script had a defect, fixed). Rollback still discards post-migration M16 data: run the preserve script first on any real database |
| M16E indexer (classification, extraction, subsystems, incremental, selection) | IMPLEMENTED; 28 unit tests VERIFIED on 6 synthetic fixtures |
| M16E sync lane (state machine) | IMPLEMENTED; 18 in-memory tests VERIFIED (auth at execution, partial never advances, lease loss, cancel, rate limit, retries, secrets) |
| M16E PostgreSQL adapter, SKIP LOCKED claim, lease recovery | VERIFIED (`tests/db/m16-repo-sync.db.test.ts`) |
| M16F extraction, validation, consent/budget guards, cache, analysis lane | IMPLEMENTED; 35 analyze tests + 3 evaluation tests VERIFIED with a scripted model (**not** evidence of real extraction quality) |
| M16G attribution, lifecycle, questions, source-change handling | IMPLEMENTED; 38 tests VERIFIED |
| M16F/G PostgreSQL adapters (`lib/repo-ai/store.ts`, `service.ts`) | VERIFIED (`tests/db/m16-ai-evidence.db.test.ts`) |
| Live AI extraction | NOT RUN: needs owner authorisation, per-provider repository grant and an explicit budget |
| Scheduled polling | IMPLEMENTED, **disabled by default** (needs env + per-repo interval) |
| M15 model-judge preferences | not human acceptance; **human review PENDING**; M15 activation unchanged (default `m14`) |

## Flags
`PROREZ_INTEL_EVIDENCE=legacy|structured` (default `legacy`; nothing enabled). `PROREZ_INTEL_COMPOSER` unchanged and unset.

## Files changed (uncommitted)
Added: `lib/profile/*` (types, competencies, attribution, projection, load, backfill, prompt, 2 test files), `lib/github/*` (client, credentials, consent, identity, secrets, test), `prisma/migrations/20270105000000_milestone16_master_profile/`, `tests/db/m16-master-profile.db.test.ts`, `docs/m16/*`.
Edited: `prisma/schema.prisma`, `lib/studio/master.ts`, `lib/studio/facts.ts`, `lib/composition/{evidence,bank,writer}.ts`, `lib/intelligence/evidence.ts`, `lib/projects/qa.ts` (exported `SECRET_RULES`, `PLACEHOLDER`), `CONTEXT.md`.
Not M16 (preserved): `.gitignore` env rules; Windows test fixes in `luna.test.ts`, `gemini.test.ts`, `m14a.test.ts`.

## Verification run (this machine)
See "Infrastructure verification" above. Not run: live AI, live GitHub linking through the UI, production probe. The M16H pages HAVE now been exercised against PostgreSQL in Chromium.

## Owner actions
1. Confirm identities (candidates above); decide per-repository analysis consent and disclosure.
2. Production role probe: supply the Supabase CA file or approve one unverified-TLS read-only connection, or run the two statements in `DB_ROLES_AND_RLS.md` yourself and share the result.
3. Consider narrowing the GitHub token to selected repositories (it sees 130).
4. Production PostgreSQL version is unverified (the old '17 matches production' note was an assumption); the probe reports it once the CA is available. Local 19 satisfies the 15+ requirement.
5. Review and approve before any commit, push, production migration or flag change; none was made.
6. M15 human blind review remains pending.

## Flags and env (all default off)
`PROREZ_INTEL_EVIDENCE` (legacy), `PROREZ_REPO_SYNC_ENABLED`, `PROREZ_REPO_SYNC_SCHEDULE`, `PROREZ_REPO_SYNC_POLL_MS`, `PROREZ_REPO_AI_ENABLED` (M16F lane, default off), `PROREZ_REPO_AI_POLL_MS`, `PROREZ_GITHUB_<NAME>_TOKEN`. Per-repository: provider grants in `ai_authorization`; per-job: pinned commit, provider names, explicit budget.

## Schema note
M16E added columns inside the still-unapplied M16 migration (no separate migration): repositories (`sync_interval_minutes`, `last_attempt_at`, `subsystem_map`), repository_snapshots (`branch`, `status`, `limitations`, `stats`, `index`), repository_sync_jobs (`trigger`, `branch`, `run_after`, `progress`). Migration re-parsed OK (118 statements). M16F/G then added (still inside the unapplied migration): table `repository_analyses`, `repository_sync_jobs.params`, `contributions.proposal_key|source_status|owner_edited_at`, and the active-job unique index became `(repository_id, kind)` (127 statements).

## M16H (implemented; DB paths covered by M16C-G tests, UI never exercised against data)
- Pages under the master résumé nav (`components/master-nav.tsx`): `/resumes/master/profile` (experiences, contributions, claims/sources, skills, competencies, quantified results, repositories, awaiting review, history), `/evidence` (review queue, filters, 13 review actions, questions saved as owner_statement, historical banners, quality labels, bulk limited to claim approve/reject and labels), `/repositories` (discover, link, branch/excludes/disclosure/status, per-provider consent with acknowledgement, explicit-budget analyse, independent indexing and analysis progress, cancel, retry, disconnect).
- Logic: `lib/repo-ai/workflow.ts`, `forms.ts`, `pilot.ts`; server actions in `app/resumes/master/{evidence,repositories}/actions.ts`. Tokens stay server-side; link re-reads the repo from GitHub; re-link never restores consent.
- Historical rule: approved + sources `changed` stays eligible but flagged; approved + all sources `removed` is NOT eligible until the owner resolves it (keep_historical, re-review or supersede).
- Quality labels are `evidence_events` (`quality_label`), calibration only; nothing adjusts prompts or scoring.
- Pilot prep (nothing live): `docs/m16/PILOT.md` (proposed configuration), `docs/m16/pilot/prorez-pilot-gold-set.json` (labelled before any live call, unconfirmed), `docs/m16/pilot/prorez-subsystem-map.json`, `scripts/m16-pilot-preview.ts`, `scorePilot`.
- Done this session: e2e spec (`e2e/m16-master-profile.spec.ts` + `e2e/m16-worker-step.ts`) and DB tests `m16-eligibility`, `m16-subsystem-map`. Not done: live GitHub, live AI, linking through the Discover UI (needs live GitHub; the e2e seeds the repository).

## Next (not started)
Owner reviews infrastructure status and pilot readiness first. Then M16I integration behind `PROREZ_INTEL_EVIDENCE` (not started: stop here); M16I integration behind `PROREZ_INTEL_EVIDENCE`; M16J sync/benchmark/acceptance. Also needed: the repository-linking service/UI (creates `repositories` rows; M16H) on top of `lib/github` and `lib/repo-index`.

## Rollback
Code: `git checkout`/delete new files. DB (if ever migrated): `rollback-m16.sql` after backup; set `PROREZ_INTEL_EVIDENCE=legacy`.

## M16H pilot-preparation session (2026-12-05)
**Verification findings**
- Production role probe: still NOT RUN. `scripts/db/prod-role-probe.cjs` now reports effective and session roles, attributes and memberships, server version, table owners and RLS enabled/forced (per owner, plus the two M16 tables) and the bypass attributes (superuser, bypassrls). It requires the CA file path as its first argument or in `PROREZ_PG_CA`, verifies TLS, has no unverified fallback, runs in `BEGIN READ ONLY`, always rolls back, and prints no credentials or project ref. The system trust store rejects the Supabase pooler chain (private CA) and the CA path in the env URL does not exist on this PC.
- CONTEXT.md: compared with `git HEAD`; the only difference is the status paragraph (line 5). No other content is missing. The 0-byte truncation earlier was a failed write; it was restored and edits now go through a temp file and rename.
- Preserve script 13 of 14: `competencies` is the seeded catalogue that the migration recreates (not owner data); the other two evidence-bearing items (`master_resumes` and `experiences` columns) are column snapshots. Restore verified end-to-end (`restore-m16-evidence.sql`: identical evidence hash; refuses to run into non-empty tables).
- Local PostgreSQL 19.0 on 5433; start, stop and recovery documented in `DB_TEST_SETUP.md`. Production version unverified.
**Subsystem map (source-grounded, offline, against commit 478cb6a)**
- 815 files; the 736-file `apps/web` lump became 14 owner subsystems with no residual bucket; the `lib/ats` mixed-responsibility split came from import evidence. Precedence is by pattern specificity and independent of jsonb key order. A map change regroups an existing snapshot of the same commit (map hash in `stats`); removed subsystems stay as `removed` rows and cannot be analysed.
- Selection now spreads evidence over distinct subsystems: score adds fan-in inside the subsystem, penalises type-only files, and charges each file at most a per-file cap (maxBytes/3), the same cap payloads use, so the "48 KB" notice is true.
**Browser/DB e2e (real Chromium, real Next server, real PostgreSQL, real out-of-process worker steps; fake GitHub reader and scripted model, no network)**
Covers: isolation (another user's repository is invisible), settings and subsystem map persistence, indexing queued then run, analysis blocked without consent, grant with acknowledgement, analysis queued with explicit subsystem and budget, proposals arrive unapproved with unverified ownership, claim approval does not make evidence eligible, role confirmation does, confidentiality removes eligibility and persists across reload, consent revocation invalidates cached analysis, repository disclosure denial persists, no cross-user writes.
**Limitations**
README is transmitted in all three planned calls; large files are truncated to 16,000 bytes (`providers.ts`, `compose.ts`, `evidence.ts`); `scoring.ts`, `layout.ts`, `quality.ts` are not transmitted; the gold set is unconfirmed; the Discover/Link UI path and real provider behaviour are untested; e2e uses one fixture repository (STM32); 5 DB tests skip by design.
**Stopped here:** no M16I/M16J, commit, push, production migration, flag change, repository write or AI call.

## Pilot amendment: GPT-6.2 Sol, Medium (preflight only; no model call made)
- Provider is the existing `codex` integration (ChatGPT sign-in, plan billing); model `gpt-6.2-sol` is in the account catalogue with medium effort; ProRez passes model and effort explicitly and ignores `~/.codex/config.toml` (which says high). `openai` (API key) is not used.
- Defect: `resolveCodexBinary` returns the extensionless npm shim, unspawnable on Windows; workaround `PROREZ_CODEX_BIN` = native exe (not committed anywhere). Candidate fix for later: prefer `.exe`/`.cmd` on win32.
- Budget enforcement verified by reading `guard.ts`: attempts counted before sending; output includes reasoning; one call may overshoot the output cap; USD cap inert for Codex.
- New: `scripts/m16-pilot-preflight.ts` (25 checks), `m16-pilot-config.ts` (the approval), `m16-pilot-run.ts` (guarded sync/analyze/report, per-attempt records), `m16-pilot-web.mjs` (local web on the pilot DB), local DB `prorez_pilot`. Gold set gained `anchors`; two items were narrowed to what is actually transmitted (`compose.ts` and `providers.ts` are truncated).
- Next: owner says go; then link, index, analyse, review, score. High-effort comparison only with separate approval.

## (superseded, see below) Pilot approved, was BLOCKED on gold-set confirmation (2026-12-06)
Owner approved the live GPT-6.2 Sol Medium pilot (codex provider, ChatGPT plan) conditional on confirming the gold set; confirmation is outstanding, so NO model call, link, index or consent grant has been made. Added: original and narrowed gold sets, structural source-sufficiency tiers (`scripts/m16-pilot-sufficiency.ts`; narrowed: 6 sufficient, 2 partial, 0 insufficient), deterministic-failure halt (`pilot/runs/HALT.json`), pre-call output floor with disclosed overshoot, evaluation pack script, `WINDOWS_CODEX_DEFECT.md`. Run steps and controls: `PILOT.md`.

## Pilot RUN COMPLETE (2026-12-06): GPT-6.2 Sol Medium via Codex (ChatGPT plan), commit 478cb6a
Gold set technically accepted by the owner (`technicalTargetAccepted` per item); personal attribution NOT verified; `confirmedByOwner` stays false. Isolated DB `prorez_pilot`; nothing committed, pushed, migrated or defaulted.
- Calls: 3 planned, 3 succeeded, 0 retries, no HALT. Input 72,843 of 80,000; output+reasoning 11,658 of 30,000 (reasoning 264); latency 235.7 s total (37.2 / 94.5 / 104.0 s). Served model not reported by the Codex CLI (requested gpt-6.2-sol, effort medium, `--ignore-user-config`); not independently verified.
- Cache reuse: re-queued analysis made 0 calls, 3 hits.
- Extracted 6 proposals, all `needs_review`, 0 approved; 143 cited line ranges all valid at the pinned commit; no metrics invented; none of the six negative traps proposed.
- Recall (reviewer judgement; path overlap in parentheses): six fully supported: 4 clear + 1 partial of 6 (path 5/6; miss c-evidence). Eight-item set: 5 clear + 1 partial of 8 (path 7/8). Partially supported items judged on transmitted code only: c-search hit (model states the excerpt ends early); p-provider-abstraction not captured as its own accomplishment.
- Failures: c-evidence = model interpretation (source sufficient). No schema, grounding, persistence or attribution defects seen. Low-value: #3 usage telemetry (vague, cross-file synthesis).
- Evaluation pack: `docs/m16/pilot/runs/evaluation-2026-12-06T09-57-47-769Z.md`; attempts: `attempts-2026-12-06T09-53-30-526Z.json`.
- Known defects: evaluation script's authorship hint shows "no history" (git path handling; manual `git log` shows single-author commits); Windows Codex resolution (see WINDOWS_CODEX_DEFECT.md); served model unreported.
- Added `scripts/m16-pilot-setup.ts` (link/configure/index and consent/queue via the UI's workflow functions).

## M16I COMPLETE (2026-12-06): structured evidence and résumé integration; M16J prepared, NOT run
No live AI call, commit, push, production change or default-flag change. All six pilot proposals remain `needs_review`; personal ownership unverified (owner has not reviewed).
- Fixes: Windows Codex resolution (`resolveCodexBinary`, `codexChildEnv`; verified on this machine without `PROREZ_CODEX_BIN`), evaluation authorship (`:(top)` pathspec; `lib/repo-ai/git-authors.ts`), token-estimate investigation (`TOKEN_ESTIMATE.md`: actual input = about 9,700 + chars/2.95, 2.2x the chars/4 estimate; not applied).
- Integration audit and changes: `M16I_INTEGRATION.md` (retrieval, quality, redundancy, trace, ATS grounding, M14B scoring, Studio provenance). Scoring constants and the M15 objective untouched.
- Verification: unit 1019 pass; DB 282 pass (5 skipped); e2e fixtures 124 pass; e2e DB 156 pass (the DB server now runs with `PROREZ_INTEL_EVIDENCE=structured`, so legacy behaviour is also checked under the flag); tsc and eslint clean; production build ran inside the DB e2e server.
- m15 and m15-master: unchanged semantics (existing M15 tests pass; structured paths only engage when approved structured units exist).
- Limitations: see section 6 of `M16I_INTEGRATION.md` (competency complementarity not scored; bound not binding on small records; AI technologies are exposure not skill claims).
- M16J: superseded by `docs/m16/m16j/M16J0_REPORT.md` and `M16J1_PLAN.md` (see the last section of this file). The 20/60-call proposal was not approved.
- Preserved: pilot artifacts, original and narrowed gold sets, evaluation pack.

## M16J0 + M16J1 prepared (2026-12-06): NO live call, NO commit, NO production access
Read `docs/m16/m16j/M16J0_REPORT.md` (offline verification) and `docs/m16/m16j/M16J1_PLAN.md` (the plan to approve). The earlier 20–60 call proposal is superseded.
- **Record used:** the owner's `Downloads/master_resume.md`, imported with the app's own importer into a scratch local DB `prorez_m16j` (disposable PG 19 on 5433, data dir in an earlier session scratchpad). NOT the production record. No real job posting exists locally (local DBs hold only synthetic e2e/demo data), so the 12 postings analysed are synthetic proxies and **no real posting could be selected** (owner action O1).
- **Findings:** (1) importer misfiles the SOAR role under Education (substring match on "University of Calgary"); 9 strongest embedded bullets would be invisible to every arm (repaired in memory only; verify production). (2) Eligibility, not retrieval, is the constraint: 33 of 57 units eligible (6 entries blocked by "Date to confirm", ⚠ Verify bullets ineligible); the 40-unit bound never binds on the record as it stands. (3) The six pilot items score relevance 0 on 69 of 72 (posting, item) pairs: deterministic matching sees only named technologies; the extracted technologies never reach the structured record unless they are catalogue skills (1 of 4 names would link, 0 linked in the pilot DB). (4) Rankings are posting-specific (top-10 overlap 0.46 vs 0.18 random; lift over the owner's own tags on 10 of 12 postings). (5) Redundancy suppression removed nothing (max source overlap 0.4 among the six, 0 among 8 gold items); it compares file paths only. (6) Arm C equals B until the owner approves structured enrichment of legacy bullets.
- **Code added (no existing behaviour changed):** `lib/benchmark/m16j.ts` (arms with C/D invariant, run ledger and guarded single-provider step, rubric and gates, blind packets with leak check, diagnostics), `lib/benchmark/m16j0.ts` (offline analysis), `scripts/m16j0-verify.ts`, `scripts/m16j-benchmark.ts plan|rehearse|run`, `lib/benchmark/m16j.test.ts` (13 tests). `run` refuses without the plan hash, a real posting, approved enrichment (arm C), at least 5 approved GitHub items (arm D), a valid invariant, local snapshot DB, and exact codex/gpt-6.2-sol/medium with no `OPENAI_API_KEY`; only the refusal paths and the ledger were exercised (no live call). `.gitignore` now ignores `docs/m16/m16j/private/` (packets contain contact details).
- **Plan:** 7 primary attempts (3 ATS interpretations, A generate, B/C/D writers), about 110k input and 47k output tokens typical (64k at the schema maximum; ceilings 300k/60k, 10 attempts). Repairs are deferred, not sent automatically. Plan hash for the provisional proxy job: `75933faf1bf4f374` (changes with the real job). Rehearsal (arms B, C, D with the master-sentence bank, real renderer, 0 calls) works: `docs/m16/m16j/REHEARSAL.md`.
- **Verification:** unit 1032 passed (80 files), tsc and eslint clean on the new files. DB/e2e suites not re-run (no app code changed).
- **Owner actions O1–O7:** `M16J0_REPORT.md` section 8. Not done by design: approvals, any live call, additional jobs, M17, production changes, commits, pushes.
- **Reproduce:** start the local PG on 5433, then `M16J_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_m16j PILOT_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_pilot node node_modules/tsx/dist/cli.mjs scripts/m16j0-verify.ts` (and `scripts/m16j-benchmark.ts plan|rehearse`).

## M16J readiness (2026-12-06): importer fixed, owner review prepared, benchmark configured. NO live call; changes uncommitted
Read `docs/m16/m16j/M16J_FIXES.md` (what changed), `docs/m16/m16j/OWNER_REVIEW.md` (the one owner document; nothing approved on your behalf) and `M16J1_PLAN.md` (provisional plan, proxy job).
- Importer: structural section context replaces substring matching (`matchExperience`); regression tests in `lib/studio/master-import-match.test.ts`. Existing records: `scripts/m16j-fix-misfiled-roles.ts` (dry-run default, non-local apply needs `FIX_APPROVED_FOR`); applied only to the local scratch snapshot, NOT production.
- Catalogue: Zod, Gemini Developer API, Claude Code CLI added as vocabulary (no `user_skills`); materialisation resolves aliases and links at level `exposure`; `scripts/m16j-link-technologies.ts` for existing items (dry-run default; not run). Competency mapping documented, catalogue unchanged.
- Benchmark: 4 arms, 7 primary calls, codex/gpt-6.2-sol/medium, 10 attempts, 300k input, 70k output; ledger checks the whole remaining plan before every call; arm D needs at least 1 approved GitHub item. Plan hash (proxy, provisional) is in `M16J1_PLAN.md`; it changes with the real job and the approved evidence.
- Offline on the corrected snapshot: 33 of 57 legacy units eligible; 24 excluded (18 by six "Date to confirm" entries, 6 flagged bullets). GitHub items: 0 eligible until approved.
- M17 note: capability-level semantic relevance (zero-relevance GitHub items under technology-only matching); scoring unchanged for the benchmark.
- Verification: unit 1043 pass (81 files); `tsc --noEmit` clean; eslint clean on touched files; DB studio and intelligence suites pass. Full DB and e2e suites not re-run.
- Open: real job posting (none locally); owner review; then regenerate snapshot (`m16j0-verify.ts`), `plan --job <file>`, explicit approval of the hash.
- Local scratch PostgreSQL 19 for `prorez_m16j` / `prorez_pilot` runs from the scratchpad data dir on port 5433 (may be gone after cleanup).

## M17 audit (2026-12-06): see `docs/m17/` and CONTEXT.md. Production: M16 migration applied (backup D:/Side Projects/ProRez/backups, restore verified), 320 board candidates approved, backfill NOT run. Web (3000) and worker were started with `npm run web:cloud` / `worker:cloud` (`with-env.mjs` fixed for Windows; CA path in `.env.supabase.local` fixed).

## M17 production rollout (2026-12-10): PASSED, Resume Studio closed
Read `docs/m17/PRODUCTION_ROLLOUT_RESULTS.md`.
- Merge: PR #2, merge commit `1a2a326` (`cd26cb9`, `ff22e7d`).
- Backup: `D:/Side Projects/ProRez/backups/prorez-pre-studio-20261210-114645.dump`, sha256 `dfcfefc6…b578c1740`, restore verified.
- Evidence: manifest `240e705f19ad795c` applied (311 ops); re-plan 0.
- Flags: the nine M17 settings in `.env.supabase.local` (rollback: delete that block and restart).
- Smoke test: job `job-7b749c76…`, versions v3 `res-e6c6acaf…` (generated) and v4 `res-de1074ea…` (approved, exported); 4 calls, 91,870 in / 25,278 out.
- Next: Cover Letter Studio.
