# ProRez: current context for AI agents

Read this first; keep it ~5 KB, current state only. History: `apps/web/docs/HISTORY.md`. Resume Intelligence contracts: `apps/web/docs/RESUME_INTELLIGENCE.md`. Design system: `DESIGN.md`. Update this file when status, commands, env, architecture or rules change.

Last updated: 2026-12-05. `main` has Resume Intelligence 2.0, M12–M13 and **M14A/M14B (committed `4ec462b`, `c4f2455`)**. **M15 Resume Composition Intelligence (`lib/composition/`) is committed (`478cb6a`) behind `PROREZ_INTEL_COMPOSER` (default `m14` = unchanged behaviour).** Restart `worker:cloud` (one worker) to pick it up. **M16 (Master Profile and GitHub Evidence) in progress, uncommitted. Infrastructure verification run 2026-12-05: the M16C migration (14 tables) is EXECUTED and VERIFIED on a disposable local PostgreSQL 19 on 5433 (runbook in `docs/m16/DB_TEST_SETUP.md`). M16H pilot preparation (same day) added the owner subsystem map (explicit globs, per-repository, regroups an existing snapshot), explicit subsystem selection for analysis, per-file transmission caps, a real browser + DB e2e of the whole repository/evidence workflow (fake GitHub reader and scripted model only), and a labelled pilot gold set. Current results: unit 994, `npm run test:db` 29 files / 277 passed / 5 skipped / 0 failed, e2e fixtures 124 passed, e2e DB 155 passed (incl. `e2e/m16-master-profile.spec.ts`), tsc and eslint clean; the build ran inside the DB e2e. Live read-only GitHub and deterministic indexing of `alymasani/ProRez` are VERIFIED. Production role probe (`scripts/db/prod-role-probe.cjs`, verified TLS only) is NOT run: needs the Supabase CA file. Flags unchanged (`PROREZ_INTEL_EVIDENCE=legacy`, composer `m14`); no commit, push, production migration, repository write or AI call. **The live pilot (amended: existing `codex` provider with `gpt-6.2-sol`, Medium effort, ChatGPT-plan billing, 2 subsystems, 3 planned calls, 6 attempts, 80,000 input / 30,000 output+reasoning tokens, isolated local DB `prorez_pilot`) has PASSED preflight (`scripts/m16-pilot-preflight.ts`, 25/25, no model call) but is NOT run: it awaits the owner's go (`docs/m16/PILOT.md`). On Windows set `PROREZ_CODEX_BIN` to the native `codex.exe`: the PATH shim is not spawnable.** Do not start M16I/M16J before that. Start at `apps/web/docs/m16/HANDOFF.md`.**

## Roadmap (owner priorities)
1. Reliable résumé and cover-letter generation, editing and critique (M12 + M13 done; awaiting owner review, human blind comparison and the deferred Luna/Sol benchmark).
2. GitHub Evidence & Skills Intelligence (evidence from repositories into the master record); optional LinkedIn integration.
3. Auto Apply and application tracking.
4. Dashboard, recommendations and projects.
5. Frontend overhaul (not started; no broad visual redesign before it).
6. Deployment on the owner's PC.

## What it is
Personal career platform for one owner: discovers Canadian entry-level software jobs, matches them to the owner's skills, prepares tailored résumés/cover letters, tracks applications, Telegram alerts. App in `apps/web`. Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TS, Prisma 7 + `pg`, PostgreSQL 17, Vitest, Playwright. Next 16 notes: `apps/web/AGENTS.md`.

## Status
- M1–M4 (jobs, ATS sync, worker, discovery, auth, documents, skills, recommendations, Telegram): live on Supabase.
- M5 Project Builder: live-accepted; scanner publication awaits approval (repair security defects first).
- M6 Application Studio (`lib/studio`, `components/studio`, `app/jobs/[jobId]/apply`): live.
- Resume Intelligence (`lib/intelligence/`): Quick (Gemini router), Professional (Codex `gpt-6.2-sol` medium, default), Deep (Sol high). Scores: ATS Compatibility (deterministic), Hiring Manager Review (rubric `hiring-review-v2`), Overall = 0.4·ATS + 0.6·HM, Cover Letter Score, Readiness.
- **M12:** one automatic, version-bound review after each requested AI change; before/after comparison with noise bands; single-change revert; rendered-PDF utilization (target 85–97%); one corrective pass (never pad); semantic fact guard; apply-time revalidation. Writer and critic Sol medium; Luna ~2× faster (Quick option); Sol high only for Deep.
- **M13:** contextual ATS (`ats-context.ts`: one validated AI interpretation per job + evidence, cached; rubric `ats-context-v1`, not comparable with v1; credit only for evidence readable in the rendered file); deterministic plan + retention ledger (`plan.ts`); Chromium DOM layout measurement (`layout-tools.ts`); shared template specs and per-application formats with approval snapshots (`lib/studio/format.ts`; no silent tech truncation or compact fallback); predicted impact + batched pre-apply check (`impact.ts`); writing proxies and reference loader (`quality.ts`, none ship). Benchmark (0 calls): `apps/web/docs/benchmarks/intel-m13-2026-12-04/`.
- **M14A/B:** reliable review loop (protocol/contract handshake, newest compatible review), independent job-specific fresh generation (`fresh_generate`, no starter draft). Open M14C–E items: `apps/web/docs/RESUME_GENERATION_AUDIT.md`.
- **M15 (flag-gated):** requirement matrix → protected retrieval → validated candidate bank (one batched writer call, or verified master sentences) → deterministic scoring F = 60C+35A+5B−P → packages + beam search → batched DOM measurement + renderer local search → PDF check. Diagnostics persisted with the version and shown as an internal utility (not a score). Synthetic benchmark: dev E fill 0.926 / essential recall 1.0; sealed holdout fill 0.957, 0 blocking/overflow. Human blind review PENDING; constants are HYPOTHESIS. Summary: `apps/web/docs/benchmarks/intel-m15-2026-12-05/summary.md`.
- **Do not use résumé v3 or cover letter v6** (approved before guard fixes).
- Latest checks (M15, 2026-12-05): unit 788/788, DB 229/229 (+2 new M15G DB tests pass in `m14b-fresh-generation.db.test.ts`), fixture e2e 124 passed / 100 skipped, DB e2e studio specs 4/4 (desktop), lint 0, tsc 0, isolated build pass. M15 live pilot (synthetic): 15 Sol-medium calls, 0 failures, 222k in / 50k out tokens.

## Commands (from `apps/web`)
- Run: `npm run web:cloud` + `npm run worker:cloud` (one worker; restart after studio/worker/intelligence changes). Never `dev:all` for real work (local DB is rollback-only).
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:e2e` (`:db`, `:render`), `npm run build`. DB suites one at a time. Local DB runs need `TEST_DATABASE_URL`/`E2E_DATABASE_URL` pointing at the 5433 instance. Offline pilot preview: `node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-preview.ts <rev> <map.json> <subsystems>`.
- Benchmarks (synthetic only): M15 `npx tsx scripts/intel-benchmark-m15.mts [--holdout]` (0 calls, ~15 min), M15 live pilot `npx tsx --env-file-if-exists=.env.worker.local scripts/intel-live-m15.mts [--budget 20]`; `npx tsx scripts/intel-benchmark-m13.mts` (0 calls); live smoke `npx tsx scripts/intel-smoke-m13.mts [--budget 8]`; M12 live benchmark `scripts/intel-benchmark-m12.mts` (+ `-report.mts`).
- `npm run gemini:smoke`, `npm run board-audit`, `npm run discovery -- run|status|import`, `npm run -s db:maintenance -- …` (`docs/SUPABASE_SETUP.md`).

## Environment
- `.env.supabase.local` = cloud settings (authoritative). `.env.worker.local` = worker secrets (Telegram, `GEMINI_API_KEY`). `.env` = frozen local DB. Never merge, print or commit secrets.
- `PROREZ_DATA_SOURCE` = `fixtures` | `database`; `PROREZ_AUTH_MODE` = `local` | `supabase`.
- Intelligence: `PROREZ_INTEL_SOL_MODEL`, `_WRITER_MODEL`, `_CRITIC_MODEL`, `_ATS_MODEL`, `_PLANNER_MODEL` (reserved), `_DEFAULT_MODE`, `_AUTO_REVIEW=off`, `_CONTEXTUAL_ATS=0` (v1 only), `_FILL_MIN`/`_FILL_MAX` (0.85/0.97), `_CORRECTIVE_PASSES` (1), `_VISUAL_REVIEW` (off), `_REFERENCES` (path), `PROREZ_INTEL_COMPOSER` = `m14` (default) | `m15` (writer bank) | `m15-master` (no writer call); an owner instruction always uses M14B.
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` + owner approval; test DBs end in `_test`/`_e2e`. Open item: rotate the Supabase DB password.

## Architecture
- Pages read via `lib/data.ts` → `lib/repositories/` (`requireOwner()`); writes are Server Actions starting with `requireMutationAccess()`.
- Worker `scripts/sync-worker.ts`: board sync, discovery, revalidation, Telegram, Project Builder, studio AI tasks; PostgreSQL leases.
- Studio: `workflow_runs` = task queue (open-run dedupe index); `resume_artifacts`/`cover_letter_artifacts` = immutable versions (`approval.format` = format snapshot); `document_checks` caches results (`intel:review|letter-review|applied|ats-context|bank:*`). Formats: global `letterPreferences.template` → `letterPreferences.applicationFormats[appId]` → approval snapshot. Templates `render.ts` + `format.ts`, fit `fit.ts`, layout `pdf-layout.ts`/`layout-tools.ts`, comparison `lib/intelligence/compare.ts`.
- Rules: AI runs only on explicit request or as the one follow-up review of a requested AI change, never on page load. The fact guard blocks claims the master résumé does not support.

## Gotchas
- tsx runs `.ts` as CJS: use `.mts` for top-level `await`. Scratch scripts: scratchpad or `scripts/.tmp/`, then delete.
- Pipeline functions own their renderer: pass a factory (`createChromiumRenderer`).
- Gemini rejects schemas with size limits (`geminiSchema` strips them). DB check constraints limit task/check kinds: reuse values with payload tags.
- Codex calls run in `$TMPDIR/prorez-codex-work`; measured prompt-cache share stayed low (5–7%).
- In a git worktree Turbopack needs a real `node_modules` (not a symlink).
- Cutover tooling rejects port 6543; use 5432. Delete a stale `.next/lock` only when no build runs.

## Working rules (owner)
- Don't commit or push unless asked. Don't reset or delete data; destructive or production steps need explicit approval.
- Don't edit the root `README.md`; don't disturb running dev processes. Codex may edit this repo concurrently.
- Report results truthfully; claim only tests/live steps that ran. Live AI tests use synthetic data only.

- M16 pilot run complete 2026-12-06 (Sol Medium via Codex, 3 calls, 6 proposals pending approval). Results: apps/web/docs/m16/HANDOFF.md.

- M16I complete 2026-12-06 (structured evidence integrated into retrieval/ATS/Studio provenance). See apps/web/docs/m16/M16I_INTEGRATION.md and HANDOFF.md.

- M16J0 offline verification and M16J1 single-job benchmark plan prepared 2026-12-06 (0 model calls, nothing approved, nothing committed). 7 primary attempts planned (ceiling 10), plan hash and owner actions in `apps/web/docs/m16/m16j/M16J1_PLAN.md` and `M16J0_REPORT.md`; no real posting available locally. Commands: `scripts/m16j0-verify.ts`, `scripts/m16j-benchmark.ts plan|rehearse|run` (`run` refuses without approval). Details: `apps/web/docs/m16/HANDOFF.md`.

- M16J readiness 2026-12-06: importer misfiling fixed (structural section match), owner review doc and benchmark config (70k output ceiling, whole-plan budget check, arm D needs >=1 GitHub item) prepared; 0 live calls, nothing approved, changes uncommitted (M16 work before this was pushed to main). Real job posting and owner review still needed. See `apps/web/docs/m16/m16j/M16J_FIXES.md` and `OWNER_REVIEW.md`; M17 note: capability-level relevance matching.

- M17 Professional Experience Intelligence audit (read-only, no pipeline change) 2026-12-06: `apps/web/docs/m17/PROFESSIONAL_EXPERIENCE_INTELLIGENCE.md`. Production now has the M16 migration applied (backup `D:/Side Projects/ProRez/backups/`), 0 legacy contributions (backfill not run). `.env.supabase.local` CA path fixed to `D:/Side%20Projects/ProRez/prod-ca-2021.crt`; `scripts/with-env.mjs` now starts Next via node on Windows.
- M17 audit complete 2026-12-06 (read-only; no AI calls, no production writes, nothing committed): `apps/web/docs/m17/` has M17A_AUDIT, M17_PLAN (A to H with acceptance criteria), RECONCILIATION (production vs master file), PRODUCTION_BACKFILL_PREP (dry run: 58 contributions/claims/events, NOT executed), OWNER_REVIEW_SOAR_ATCO, PROFESSIONAL_EXPERIENCE_INTELLIGENCE. Pre-M16 backup restore verified. Approved inference levels 1 to 4. Next: owner review, then separate approvals for the backfill and the M16J run.

## 2026-12-06 M15/M16 accountability (docs only, no calls, no production writes)
The Affirm résumé was pure M14B on legacy evidence (`composer m14`, `composition null`, 0 contributions, 0 repositories): M15/M16 never ran for a real posting. M17B–H paused until the comparison in `apps/web/docs/m17/COMPARISON_PLAN.md` (A stored artifact, B M15+corrected legacy, C M15+structured; about 4 primary calls, 59k in / 27k out). Evidence and the Q1–Q6 owner questions: `ENRICHMENT_RECONCILIATION.md`; audit: `M15_M16_ACCOUNTABILITY.md`. Awaiting owner answers and plan-hash approval.
Affirm comparison prepared (no model call yet): scratch `prorez_affirm` (copy of the production record + enrichment; built by `apps/web/scripts/affirm-snapshot-copy.cjs` then `affirm-enrich-snapshot.ts`), `scripts/affirm-compare.ts plan|rehearse|run`; final plan `apps/web/docs/m17/COMPARISON_PLAN_FINAL.md` (hash 0b72fcd037537b13, 4 calls, ~71.8k in / ~32k out). Rehearsal résumés and findings: `docs/m17/AFFIRM_REHEARSAL.md`.

## 2026-12-07 Affirm reliability recovery (0 model calls, nothing committed) — START HERE for M15/M16
Full report: `apps/web/docs/m17/AFFIRM_RELIABILITY_RECOVERY.md` (supersedes causes in `AFFIRM_RUN1_INCIDENT.md`).
- Run 1 (`docs/m16/m16j/private/affirm/runs/2026-12-07T05-23-03-964Z/`, preserved) is NOT recoverable: Codex `--ephemeral`, `-o` file deleted, stdout discarded; `~/.codex` logs/rollouts hold no response content (verified).
- Fixed: raw provider output on `GenerateResult.raw`; `GenerateRequest.normalize` (lossless ATS alternatives re-chunking; writer `why` clipping only); `runComposition({ repair: false })` (default true, production unchanged); benchmark `ResponseJournal`/`journaledStep` (atomic raw journal keyed by exact request hash; offline replay); evidence-aware `packetLeaks`; per-arm persistence and non-destructive packets in `scripts/affirm-compare.ts` (`PROREZ_AFFIRM_ARMS`, `run --resume <dir>`, `replay <dir>`). Tests: `lib/benchmark/m16j-reliability.test.ts`; unit 1,060 pass, tsc/eslint clean on changed files (6 pre-existing lint errors in `scripts/affirm-*.cjs`). DB/e2e suites not run.
- Known defects (unchanged): writer prompt says `seniority intern` for Software Engineer I (`lib/intelligence/job.ts:83`, "internship experience"); skills line limited to 8 (SQL/PostgreSQL/Docker absent); ATS output estimate too low (2.1k vs 5.4k measured); writer output ~2/3 self-rating text (see report §D).
- Next (needs owner approval): one arm-C run, plan hash `13825e8ee0bf5471`, 2 calls, ceilings 2 / 45,000 in / 24,000 out (`docs/m17/AFFIRM_PLAN_C.md`). Output: `<run>/arms/C/resume.pdf`. Do NOT run B, M17B–H, writer prompt changes or production steps without approval.
- `prorez_affirm` lives in a TEMP cluster: `C:\Users\amrm2\AppData\Local\Temp\claude\s\606191077296\scratchpad\pgdata` (start: `pg_ctl -D <that> -o "-p 5433 -c listen_addresses=127.0.0.1" -l <that>\pg.log -w start`, PostgreSQL 19 bin). Durable dump: `apps/web/docs/m16/m16j/private/affirm/prorez_affirm-2026-12-07.dump` (sha256 28bcff5c…; restore with `pg_restore -C`).
- Commands (from `apps/web`): `PROREZ_AFFIRM_ARMS=C node node_modules/tsx/dist/cli.mjs scripts/affirm-compare.ts plan` (0 calls); `… replay <run dir>` (0 calls).
- 2026-12-07 run 2 (arm C, approved): COMPLETE. Seniority fix (`job.ts`, uncommitted). Résumé `apps/web/docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/arms/C/resume.pdf` (+ `.md`, selection, guard, timings, journaled raw responses); blind packets with A in `blind-run-…/`. 2 calls, 35,822 in / 13,880 out, 270 s model time. Writer output: ratings 67% (why 43%), bullet text 22%; 9 of 43 generated candidates used. Results in `docs/m17/AFFIRM_RELIABILITY_RECOVERY.md` §Run 2. Awaiting owner's read of C vs A; do not run B or optimize the writer before that. Known flake: `lib/profile/m16i.test.ts` composition test times out (5 s) under full-suite load, passes alone.
- 2026-12-07 M15 quality remediation (0 model calls, uncommitted, production untouched). Report: `apps/web/docs/m17/M15_QUALITY_REMEDIATION.md`.
  - Revised policy is `POLICY_V3` (`score-m15-v3`, EXPERIMENTAL, selectable via `SCORING_POLICIES`): metric `preservation` 0.3, employment `professionalCredit` 0.35, relevance-gated `skillValue` 0.05.
  - `DEFAULT_POLICY` = `POLICY_V2` again (production isolation, 2026-12-07); `POLICY_V2` replays run-2 scoring.
  - Other fixes: IMPL verb forms (`quality.ts`), enumeration-safe `compactOf` (`bank.ts`), `rankSkills` catalog aliases, skills shortlist dedupe by content.
  - Lab, 0 calls (from `apps/web`): `node node_modules/tsx/dist/cli.mjs scripts/affirm-lab.ts trace|variant <run> [baseline|v1-heuristic|v2-preserve|v3-professional|v4-skills]`. Needs the `prorez_affirm` DB up.
  - PDFs: `<run>/lab/<preset>/resume.pdf`. v3 and v4 restore the full ATCO runtime metric plus the UKF and static-fire bullets.
  - Lean writer contract: see below (executed).
  - Unit 1,067 pass; tsc clean.
- 2026-12-07 lean writer experiment (1 approved call, uncommitted, production untouched). Report: `apps/web/docs/m17/LEAN_WRITER_EXPERIMENT.md`.
  - Run dir: `<run2>/lean/2026-12-07T06-45-38-338Z/` (PDFs in `comparison/`). Plan hash `85c4ba30e5e0de37`.
  - Lean contract `writerContract: "lean"` (default `"full"`): output 9,289 → 3,997 tokens, writer 182 s → 79 s, same input, same rating semantics.
  - Composed lean page weaker on SOAR (lost UKF) via a near-tie plus a confirmed defect: generic verbs ("developing") as requirement terms earn full direct credit. Fixed 2026-12-07 (next entry).
  - Commands (from `apps/web`, 0 calls): `node node_modules/tsx/dist/cli.mjs scripts/affirm-lean.ts plan|replay|compare <run2> [<lean dir>]`.
- 2026-12-07 requirement intelligence (0 calls, uncommitted, production untouched). Report: `apps/web/docs/m17/REQUIREMENT_INTELLIGENCE.md`.
  - `lib/intelligence/requirement-terms.ts`: one term-role rule (substantive / constraint / activity / generic) shared by composition (`mapText`, matrix `req-matrix-v2` with `constraints`, `sourceTerms`, `kind`) and the contextual ATS (literal check, terminology). Unmet constraint → contextual + `unmet`, objective status `partial`; constraint shown in other work → transferable (never for essential technology/credential kinds).
  - V3-only `reviseSkills` (post-selection skills re-rank; posting-named value only; render-verified). Measured on Affirm: no change.
  - Prepared, NOT run: writer contract `lean-merge` (`m15-writer-lean-v2`), plan `docs/m17/AFFIRM_PLAN_LEAN_MERGE.md` (hash `afe7980aff1408c2`). Report advises deciding constraint-aware coverage first.
  - Offline replays: `affirm-lean.ts rematch <run2> <lean dir> <label>` (pinned units + `staleReplayStep`); `plan-merge <run2>`. Outputs in `<lean dir>/rematch/`. Lean page regains UKF; static-fire still off (max-coverage limitation).
  - ATS-1 96 is saturated for Affirm (0 qualifications parsed; a page with no bullets scores 90): not usable to compare documents.
  - Unit 1,094 pass; tsc/eslint clean on changed files. DB/e2e not run.
- 2026-12-07 architecture challenge (0 calls; uncommitted). Report: `apps/web/docs/m17/DIRECT_GENERATION_ARCHITECTURE.md`. Constraint-coverage scoring and the lean-merge run are PAUSED.
  - M14B `runFreshGeneration` already is direct generation; benchmark switches `direct: { allEvidence, plan, relevanceLabels }` (default off) make it the arm-C pathway. No ATS call.
  - Prepared, NOT run: `scripts/affirm-direct.ts plan|run|replay|compare`, plan `docs/m17/AFFIRM_PLAN_DIRECT.md` (hash `5d875e0489ae8bc3`; 1 call, ≤30k in / ≤10k out). Arm C uses B's 41 eligible accomplishments (same eligibility policy).
  - Decision rule fixed in the report: C ≥ B with 0 fact-guard blocks → direct becomes the default path; M15 scoring/search/bank become optional.
- 2026-12-07 direct-generation experiment RUN (1 approved call, plan `5d875e0489ae8bc3`): 19,495 in / 3,789 out / 57.6 s, 1 page, fill 0.941, 0 fact-guard findings, fit removed nothing. Results: `apps/web/docs/m17/DIRECT_GENERATION_RESULTS.md`; run dir `<run2>/direct/2026-12-07T18-54-36-107Z/` (blind packet `report/blind/`, key `report/blind-key.json`). Awaiting the owner's blind ranking; no production activation; no further calls authorized. `affirm-direct.ts report|compare` are 0-call.
- 2026-12-07 DIRECTION: M15 composition is FROZEN (kept, not developed). Preferred path: M14B direct generation + M16 evidence (not activated). Prompt audit, revised prompt and validation plan: `apps/web/docs/m17/DIRECT_GENERATION_PROMPT_AUDIT.md`.
  - `FRESH_GENERATE_SYSTEM_V2` (`resume-fresh-v2`) behind benchmark switch `direct.prompt: "v2"` (also drops the deterministic `<job_requirements>` digest). Default v1 request hash unchanged (`a82e6fe3789ab29e`).
  - Next: owner blind review → 2 real postings (embedded, ML/data) + eligibility-policy choice → 3-call validation plan (not yet requested). Studio integration gaps: ATS call + follow-up review run automatically; raw response not persisted (plan: `document_checks` `intel:generation:<requestHash>` + replay).
  - Unit 1,097 pass.
- 2026-12-08 CORRECTION: generation + automatic ATS/HM critique are ONE Studio workflow (supersedes "follow-up review optional" in the prompt audit §3). Plan (0 calls, nothing implemented or committed): `apps/web/docs/m17/STUDIO_GENERATE_AND_CRITIQUE_PLAN.md`. Findings: auto-review after generation/applied edits already exists; the redundant call is `ensureAtsContext` before generation (ATS model work depends on job+evidence, not the document). Proposed: no ATS call before direct generation; one combined critique call (`PROREZ_INTEL_CRITIQUE`, default `separate` until the §4 comparison passes: ≤12 calls / 250k in / 80k out, on V1–V3 outputs, needs approval); ATS split into Qualification match vs File compatibility with a "not assessed" gate; `hiring-review-v3` verdict; code-derived recommendation class/evidence status; Overall demoted (owner D1–D4). V1–V3 stay generation-only. M15 frozen.
