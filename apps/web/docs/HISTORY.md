# ProRez history (moved from CONTEXT.md on 2026-12-04)

Full milestone, deployment and acceptance log. The current summary is in the repo-root `CONTEXT.md`. Append new history here, not there.

## What ProRez is
A personal career platform: discovers Canadian entry-level software jobs (co-op, intern, new grad), matches them to the owner's skills, tracks applications, and alerts via Telegram. Single owner, run from a desktop. The app lives in `apps/web` (run all commands from there).

Stack: Next.js 16 (App Router, Cache Components, `proxy.ts` instead of middleware), React 19, TypeScript, Prisma 7 + `pg` adapter, PostgreSQL 17, Vitest, Playwright. Next 16 differs from older versions: see `apps/web/AGENTS.md` and `node_modules/next/dist/docs/`.

## Milestones
| Milestone | What | State |
|---|---|---|
| 1-2 | Dashboard, Postgres persistence, search profiles, matching, applications | Done |
| 3A | ATS APIs: Greenhouse, Lever (US/EU), Ashby, SmartRecruiters | Done |
| 3B | Background worker, PostgreSQL leases, safe job expiry | Done |
| 3C | Board discovery (Tavily search), ownership checks, review queue | Done |
| 3D | Workday + generic careers pages (JSON-LD, sitemap, HTML, Playwright fallback), URL importer | Done |
| 3E | BambooHR, Taleo, SuccessFactors, Avature (+iCIMS, mostly robots-blocked); job freshness/revalidation; source-health panel | Done |
| (Codex) | Canadian career-source manifest: `docs/canadian-career-manifest.md`, `lib/discovery/career-manifest.ts`, `scripts/career-manifest.ts` | Done by Codex, uncommitted |
| 4A-4C | Accounts/Supabase Auth, private documents, Master Skills, recommendations, Telegram | **Done and deployed to Supabase (2026-11-24)** |
| 5A-5F | AI Portfolio Project Builder: gap analysis → proposals → blueprint → sandboxed agent build → QA gate → GitHub publication + portfolio + Telegram | **Implemented and live-accepted end to end (4/4 milestones, AI planner, independent review). Stopped at the GitHub publication approval checkpoint (not published).** |
| 6A-6C | Application Preparation Studio: master résumé, tailored résumé + cover letter, fact guard, ATS/alignment checks, PDF/DOCX export, manual submission with pinned versions | **Implemented, migrated (2026-11-30) and live-accepted on Lumentum; GPT path not live-verified (no key)** |

## Milestone 6: Application Preparation Studio (2026-11-30)
Docs: `apps/web/docs/MILESTONE_6.md`. Code: `lib/studio/`, `app/jobs/[jobId]/apply`, `app/resumes/master`, `components/studio/`. Migration `20261230000000_milestone6_application_studio` (additive).
- **Before:** Resumes/Cover letters pages were demo-only; no generation, export or GPT integration. Reusable: M4 experiences/skills/evidence (17 experiences, 73 skills), private document store, M5 Claude Code runner + AI ledger, applications/events, job description snapshots.
- **Model reuse:** `applications` = workspace (+ URL, requisition ID, pinned `submitted_*_id`, trigger-protected); `resume_artifacts`/`cover_letter_artifacts` = immutable versions (+ content JSON, approval set once); `workflow_runs` = studio task queue (lease, dedupe, cancel); `application_events` + `source`/`stage`/`metadata` (Gmail-ready); exports = `career_documents` versions. New: `master_resumes`, `resume_accomplishments` (backfilled from `experiences.achievements`, mirrored back), `document_checks` (cache). RLS on, no anon/authenticated grants.
- **Rules:** a fact guard blocks unsupported numbers/skills, AI text without (own-experience) evidence, unverified or "verify/to confirm" facts; approval needs each flagged claim fixed or individually confirmed (recorded). Deterministic ATS failures block approval. Export checks the real PDF/DOCX (text recall, reading order, contact, page count, metadata); one automatic compact-text retry if over the page limit. AI only on request, in the worker; GPT only with `OPENAI_API_KEY`; nothing auto-submits.
- **Run it:** `npm run worker:cloud` (studio lane is on; `PROREZ_STUDIO_ENABLED=false` to disable) + `npm run web:cloud`. Needs the Claude Code login and Playwright Chromium on the worker machine. Settings in `.env.example` (Milestone 6 block).
- **Tests:** unit 534 (studio incl. Luna/templates; mocked providers + real Chromium PDF), DB 197 (6 studio; fake AI), e2e 118 fixture / 144 DB (incl. studio browser flow) / 3 render, lint, tsc, build: all pass (2026-11-30).
- **Live (Supabase, 2026-11-30):**
  - Backups: `~/ProRezBackups/supabase-pre-m6-2026-11-30/` and `~/ProRezBackups/supabase-post-m6-acceptance-2026-11-30/`, both restore-verified. Migration applied, 37/37 achievements backfilled, existing counts unchanged.
  - `~/Downloads/master-resume.md` imported: 17 entries matched, 3 created (Hero, DevOps ENSF 400, Retro Gaming Console), 21 bullets added, 13 flags updated → 20 entries, 58 accomplishments (52 verified, 6 "verify").
  - Job **Lumentum, Embedded Software Engineer Co-op/Intern** (`job-9c57341b-…`, workspace `app-bb7439ca-…`, URL + requisition ID from the Workday source). Claude Code (sonnet) tailoring: 30 s, 10 changes, 0 discarded, 8 honest evidence gaps. Cover letter: 13–20 s; 4 paragraph regenerations ~10 s each; AI alignment: 48 s. 8 studio calls, **$0.51 API-equivalent** recorded (subscription, not billed per call).
  - Résumé **v2** = all AI changes accepted (draft; 9 items need your confirmation: UKF, apogee predictor, ParaGuardian/Eleet/Retro scope, Alternative Agency employer, Dean's List/GPA). **v4** = verified-only, approved with 0 confirmations, exported (1 page; all export checks pass). Cover letter **v8** approved with 0 confirmations, exported (1 page, all checks pass).
  - **Do not use résumé v3 or cover letter v6:** approved during acceptance before the guard fixes below (v3: unconfirmed entries; v6 says "placed 1st at the 2024 Spaceport America Cup", which your master marks as "overall vs category: verify"). They are immutable in history; v6 files are also in Documents.
  - GPT correctly reported unavailable. Not submitted (status Not applied). Letter preferences reset to empty.
  - UI rendered against a restored copy of the live data (local auth is refused on a remote DB by design); not clicked through with your Supabase sign-in.
  - Fixed during acceptance: degree before certifications; entry-level "to confirm" facts; awards' "verify" flag inherited by matching bullets; letter citations of unconfirmed entries; stale citations pruned on manual edits; compact-text export retry; "[verify]" marked in prompts; letter prompts discourage repetition (not re-verified live).
- **Follow-up (2026-11-30, owner feedback):** documents now use the owner's Jake's-Résumé (LaTeX) layout in CMU Serif (OFL, `public/fonts/cmu-serif/`, inlined into PDFs by the worker; DOCX uses Times New Roman); headings use real-character small caps (synthesized small caps extracted as one letter); tech lists trimmed to fit one line. The résumé/letter tabs are a two-pane workbench with a scaled page preview (`components/studio/page-preview.tsx`). Sign-in loop fixed: session cookies no longer get `Secure` on plain-http loopback (`cookieSecure` in `lib/auth/mode.ts`; Safari dropped them). Exports made before this keep the old layout (versions are immutable).
- **Follow-up 2 (2026-11-30, owner feedback):** default AI worker is now **GPT-6 Luna** via headless Codex (`codex exec -m gpt-6-luna`, ChatGPT plan, all tools disabled, read-only, ephemeral, minimal env); Claude Code / GPT API still selectable. Editable writing skills `apps/web/lib/studio/skills/{resume-writer,cover-letter-writer}/SKILL.md` are appended to every tailoring/letter prompt (fact rules win). Three templates (Jake's Résumé, Modern, Classic) picked on top of the Résumé tab; choice stored in `master_resumes.letter_preferences.template` (no migration); exports are per version + template. Preview = separate sheets with gaps in a one-page scrolling window, warns past the page limit. Tabs switch client-side; `loadWorkspace` parallelized. Restart `worker:cloud` to pick this up. Details: `apps/web/docs/MILESTONE_6.md`.
- **Follow-up 3 (2026-11-30, Resume Studio & ATS Verification):**
  - **Locks & integrity gate:** `lib/studio/integrity.ts` (`enforceLocks`, `lockViolations`, `protectedFieldViolations`), `facts.ts` (protected `dates` vs master `formatDates`, R06 simulated/lab vs real-world, R07 WIP vs completed, R18/R19 first-person & buzzword warnings), `proposals.ts` (`selectRelevantEvidence`, lock annotations, `validateResumePatch`), `worker.ts` (restored user-controlled proposal review without auto-applying + bounded targeted repair up to `PROREZ_STUDIO_MAX_REPAIRS=2`), `service.ts` (stale-proposal rejection + `saveResumePreferences`). No DB migrations added (`locks` inside `resume_artifacts.content`, `resumePreferences` inside `master_resumes.letter_preferences`).
  - **Independent PDF/DOCX cross-validation:** pure TS + `node:zlib` native PDF parser (`lib/studio/pdf-native.ts`) paired with `unpdf`/`pdfjs-dist` (`crossValidatePdf`), and OOXML `word/document.xml` paired with `mammoth` (`crossValidateDocx`); results stored in `document_checks`. Both PDF parsers and both DOCX parsers achieved 100% text recall across all 3 templates (`jakes`, `modern`, `classic`).
  - **Separated 5-part Assessments (`lib/ats/` + Checks UI):** (E) Evidence Integrity Gate (pass/fail, overrides all scores), (A) ATS Readability (`analyze.ts` + `@veriworkly/ats-engine` + export cross-checks), (B) Job Alignment (`analyze.ts`), (C) Writing Quality (`lib/ats/quality.ts`), and (D) Candidate Fit (`lib/ats/fit.ts`, computed purely from master evidence, invariant to résumé edits).
  - **Telemetry & Editor:** `Usage` tracks `cachedInputTokens`, `reasoningTokens`, `latencyMs`; `PROREZ_OPENAI_BASE_URL` enables OpenAI-compatible endpoints; optional `PROREZ_AI_DAILY_TOKEN_BUDGET` enforced in `checkBudget`. Editor adds per-section/entry/bullet locks, custom AI `instruction` inputs, quick Undo button, and tailoring preferences on `/resumes/master`.
  - **Research & Benchmark (`docs/RESUME_STUDIO_RESEARCH.md`, `lib/studio/benchmark*.ts`, `adversarial.test.ts`):** Audited Teal, Rezi, Jobscan, Huntr, Reactive Resume (commit `ee033f02f652ce4b8cee544de7968c51e89a07e8`, MIT, no code copied), and Greenhouse/Lever/Workday/UCalgary guidance. Evaluated 40 synthetic postings (8 categories × 5) + 4 holdout postings across Arms A–D (0 fabricated claims/numbers/lock/protected violations in Arms C–D; Arm D alignment 82.7% vs Arm A 80.1% and Arm B 78.3% with 55 fabricated claims) + 15 adversarial tests.
  - **Tests (2026-11-30):** unit 586/586 (52 files, incl. 5 templates in Chromium PDF + native PDF/DOCX cross-check, benchmark + 15 adversarial, safe skill fix), DB 197/197 (19 files), e2e 118 fixture passed (92 skipped) + 1 studio DB desktop e2e passed, lint 0, tsc 0, isolated build (`PROREZ_NEXT_DIST_DIR=.next-check`) pass.
- **Follow-up 4 (2026-11-30, 3-panel Résumé Studio UI/UX redesign):**
  - **3-panel workspace (`components/studio/resume-studio.tsx`, `app-shell.tsx`, `desktop-sidebar.tsx`):** desktop ProRez sidebar now has a persistent minimize/expand toggle (`w-60` ↔ `w-16` icon rail via `localStorage`); LEFT independent scrollable editor (accordions for contact, summary, work experience, projects, education, skills, awards, page limit & locks, 5 template styles, revision history, export), CENTER sticky live paginated preview (`page-preview.tsx`: fixed blank-iframe race on hidden-tab hydration, added Zoom controls `-/+/Fit`, `Saved`/`Unsaved edits` indicator), RIGHT independent scrollable ATS & AI panel (`ats-assistant-panel.tsx`, `ats-donut.tsx`). Responsive `Editor | Preview | ATS & AI` tabs on `< xl`.
  - **ATS Donut, Safe Fixes & AI Assistant:** zero-dependency SVG donut showing real `ProRez ATS Alignment` + 4 dimension bars (ATS Readability, Writing Quality, Candidate Fit, Keyword Matching); Evidence Integrity Gate separated at top with direct "Edit section"/"Confirm" links; actionable "Areas for Improvement" cards with deterministic **Apply Fix** / **Apply N safe fixes** (`applySafeMasterSkillFix` in `service.ts` + `apply_safe_fix` action — verified master skills only), **Improve with AI** (preloads prompt & section), and **Edit Section**; AI Assistant with 6 quick chips, section scope selector, run log, inline proposal diff/approval, and client-safe `lib/studio/provider-meta.ts` / `components/studio/export-section.tsx`.
  - **2 additional ATS-safe templates (`lib/studio/render.ts`, `docx.ts`):** `minimal` (**Modern Minimal**, monochrome `Source Sans 3` / Arial, left-accent headings) and `compact` (**Compact Technical**, dense `Source Sans 3` / Calibri, uppercase bordered headings for tight 1-page fits). Both verified ≥99% (100%) recall across `unpdf`, `pdf-native.ts`, `docxText`, and `mammoth`.
- **Follow-up 5 (2026-11-30, owner bug report: "résumés always 2 pages", "AI buttons change nothing"):**
  - **2 pages, root cause:** `baseResume` used fixed caps (every job × 4 bullets, 3 projects × 3, 5 skill groups) with no fit check; the owner's record came out ~20 px past one Letter page in Jake's/Modern/Classic. New `lib/studio/fit.ts`: per-template height estimator over the render block model (calibrated against Chromium on all stored résumés: within ~10 px, never under-estimates PDF pages) + `fitResumeToPages` (drops last = least relevant bullets, jobs keep ≥2, projects ≥1, then extra projects; locked bullets/entries untouched). `baseResume` now fits to the page limit in the owner's chosen template. Preview shows a **Fit to N page(s)** button (`fit_page` action → new version) when the live layout overflows (covers AI/manual versions; nothing is trimmed silently).
  - **"Buttons do nothing", root cause:** AI buttons only queue a *proposal*; the résumé changes only after "Apply accepted changes" in the right panel. The buttons said "Saved.", the proposal sat unnoticed (hidden behind the ATS & AI tab below `xl`), and in the live workspace none of 3 successful proposals was ever applied (one went stale after a later save). Now: enqueue buttons explain what happens next (`ActionForm successText`), a "AI proposal ready: N changes — Review changes" banner tops the studio and scrolls to the proposal, the apply button reads "Apply accepted changes to résumé", and a stale proposal (newer version saved) is labelled with a **Regenerate from vN** button instead of failing on apply (`proposal.stale` in `load.ts`). The older failed runs ("Claude Code ended with success", Luna `summary.sources <= 8`) came from a worker that predated current code; restart `worker:cloud` if it has been running since before Follow-up 2.
  - **Tests:** unit 602/602 (new `fit.test.ts`; `pdf.test.ts` proves a large master record prints on 1 page in all 5 templates), studio DB 6/6, studio desktop e2e pass, lint 0, tsc 0, isolated build pass (`tsconfig.isolated.json` is missing from the tree; created temporarily for the build).
- **Follow-up 6 (2026-11-30, Gemini primary + routed fallback; owner request):**
  - **Provider:** `lib/studio/gemini.ts`: Gemini Developer API via the Interactions API (REST, `store:false`, JSON-schema output, `thinking_level`, token/thought/cached usage, error classes rate_limit/quota/unavailable/auth/payment/bad_request/malformed). Defaults `gemini-3.8-flash` (stable) → secondary `gemini-3.5-flash-lite`; all configurable (`.env.example` Gemini block). Doc audit in `docs/RESUME_STUDIO_RESEARCH.md` (Gemini section).
  - **Router:** `lib/studio/router.ts`. New provider choices `auto` ("Gemini → GPT-6 Luna", the default once configured + consented) and `gemini` (Gemini models only). One attempt cap across the chain (`PROREZ_STUDIO_MAX_ATTEMPTS`=4), 1 retry per link with exponential backoff + jitter (honours retry delays), quota error parks a model until midnight Pacific, 3 outages open a 2-min circuit, auth errors skip 10 min, cancel stops at once. Free-only mode (default) drops billed fallbacks (OpenAI, paid-tier Gemini); `PROREZ_STUDIO_FALLBACK` (default `codex`). Optional local daily cap per model counted from the usage ledger.
  - **Privacy/consent:** Gemini needs owner consent (versioned, stored in `master_resumes.letter_preferences.aiConsent`; no migration); enqueue refuses without it and the worker re-checks before sending. Employer/school/project names and the owner's name → `ORG_x` placeholders in Gemini requests, restored locally. AI alignment no longer sends contact details (affected every provider before).
  - **Telemetry/UI:** every routed attempt is a `project_ai_usage` row (provider, model, tokens incl. thoughts, cost); run summaries say which provider answered and why it fell back. Studio "AI provider" card (résumé right panel + letter rail): status, consent, today's usage per model (Pacific day; observed, not Google's quota).
  - **Verification:** unit 628/628 (26 new Gemini/router tests on mocked HTTP), DB 198/198 (consent + routed ledger), e2e 119 fixture + studio DB desktop, lint 0, tsc 0, isolated build pass. **Live smoke verified 2026-11-30** (`npm run gemini:smoke`, synthetic data): key valid, Interactions API request/response shapes and structured output correct, placeholders kept; `gemini-3.8-flash` returned HTTP 503 "high demand" on both runs, router retried once then `gemini-3.5-flash-lite` answered (~1 s, 76 in / 30–48 out tokens). Key lives in `apps/web/.env.worker.local`; `scripts/with-env.mjs` copies only `GEMINI_API_KEY` from it into the web app, so one file is enough. No Gemini-vs-Luna quality benchmark, no measured tokens per résumé, no live fallback run. After adding the key: `npm run gemini:smoke` (one synthetic request), restart `worker:cloud` and `web:cloud`, accept the notice in the studio.
  - **Not done from the spec:** queueing until quota resets (tasks fail with a clear message instead), automatic Luna fallback on persistent evidence-check failures (bounded repair only), preference editor UI, external scanner benchmarks.
- **Follow-up 7 (2026-11-30, owner: "Luna the brain, Gemini the hand"):**
  - New provider choice `plan` = **"GPT-6 Luna plans, Gemini writes"**, the default for résumé proposals (`resumeProvider` in `provider-meta.ts`; cover letters/alignment keep `auto`). Worker tailor branch: Luna gets `PLAN_SYSTEM` + `tailorPrompt(mode:"plan")` → `planOutputSchema` (edits: target/action/directive/evidence, order, gaps; no final text); then the `auto` router (Gemini → Flash-Lite → Luna) writes from `<edit_plan>` with the same evidence aliases; fact guard + bounded repair unchanged. Planner gaps are authoritative. The plan is stored on the run (`result.plan`, aliases → entry titles) and shown above the proposal ("GPT-6 Luna's plan"). Planning failure fails the run without calling the writer.
  - **Live bug found and fixed:** Gemini rejected the résumé schema with HTTP 400 "too many states for serving" (array maxItems are enforced by Gemini's constrained decoding). `geminiSchema` now strips size keywords (kept as description text; zod still enforces). Live after fix (synthetic data): tailor/letter/alignment all OK on `gemini-3.5-flash-lite` in 0.9–1.6 s (~1.0k in / 0.15–0.5k out tokens). Live plan on synthetic data: Luna 10 s, ~10.1k in / 0.5k out. `gemini-3.8-flash` and `gemini-3.6-flash` returned 503 "high demand" on every live call today.
  - Only the clicked fix card says "AI running…"; others stay labelled and their buttons are disabled (fields stay editable) until the run finishes.
  - The one "auto" run the owner saw before this was actually written by Luna (Gemini 503 + the schema bug).
  - Tests: unit 632, DB 200, lint/tsc clean.
- **Follow-up 8 (2026-11-30, owner: Luna generates the Recommended Fixes):**
  - "2. Recommended Fixes" now shows **GPT-6 Luna's review** of the version on screen: button "Get GPT-6 Luna's fixes for vN" (explicit click, per the "AI only on request" rule; nothing runs on page load). Luna gets the evidence, job, résumé and the rule-based findings (`RECOMMEND_SYSTEM`, `tailorPrompt(mode:"recommend")`, `recommendOutputSchema`) and returns ranked cards (severity, target, problem, fix, evidence) + gaps. Prompt aliases in the text are replaced with entry titles / short quotes (`dealias`). Rule-based cards and one-click verified-skill fixes stay under "Automatic checks".
  - Storage without a migration (task and kind are DB-constrained): runs as task `alignment` with `payload.kind="recommendations"` (label "GPT-6 Luna's recommended fixes"); results in `document_checks` kind `alignment`, provider `luna-review` (`REVIEW_PROVIDER`), cached per version + job hash; AI-alignment reads exclude that provider. Code: `lib/studio/recommendations.ts`.
  - "Improve with AI" on a Luna card with provider `plan` passes the fix as a ready-made plan item (ids, re-aliased by `planFromItems`), so Gemini writes it directly without a second Luna planning call.
  - Live (synthetic data): Luna review 17 s, ~10.1k in / 1.1k out tokens, 5 specific fixes + Kubernetes gap. Tests: unit 637, DB 201 (studio 10), studio desktop e2e pass, lint/tsc clean.
- **Limits / next:** Live model execution against the 40-posting benchmark and external scanner uploads (Jobscan, Rezi, Teal, Reactive Resume ATS Checker) remain unexecuted/pending manual workflow; GPT API (`OPENAI_API_KEY`) not live-run; exported DOCX uses Times New Roman/Calibri/Garamond with right tab stops (verified by OOXML + mammoth extraction, not opened in Microsoft Word).

## Milestone 5: AI Project Builder (2026-11-25)
Docs: `apps/web/docs/MILESTONE_5_ARCHITECTURE.md` (design and security), `apps/web/docs/MILESTONE_5_PROGRESS.md` (resume log). Code: `lib/projects/`, `app/projects/builder/`, migration `20261220000000_milestone5_project_builder` (11 additive tables with RLS, an immutable-approved-blueprint trigger, one active execution per build, and an outbox type `project_published`).
- **5A** `gap.ts`: reuses the recommendation engine's deterministic extraction. Evidence classes: direct, strong transfer, partial, missing from evidence (not recorded ≠ gap), confirmed gap, unknown. Non-project-remediable items (degree, years, certification, clearance, authorization, seniority). Gap priorities. Cached by (job hash, profile version, evidence hash, schema version). No model calls.
- **5B** `archetypes.ts` (10 curated substantial projects, no CRUD or to-do apps) plus `ideation.ts`: rubric 25/25/20/15/10/5 (configurable); novelty against your experiences and projects with a near-duplicate flag and an override; feasibility (paid services, hardware, avoided tech); diverse top-N. Planner `local` (default, free) or `claude-code` (headless, zod-validated, queued to the worker).
- **5C** blueprint schema and validation (dependency order and cycles, tests and acceptance criteria per milestone, requirement trace); versions; approval records scope, technologies, network permission and repository destination, then makes the blueprint immutable.
- **5D** `runner.ts` in the desktop worker: leased claim (one execution at a time), heartbeat, cancel and pause, recovery from the last verified commit, per-milestone author → commit → sandbox install/build/test → bounded repairs (`PROREZ_PROJECT_MAX_REPAIRS`=2).
  - **Agent:** Claude Code headless, file tools only (Read/Write/Edit/Glob/Grep), `dontAsk` with a `./**` allowlist, no settings or MCP, stripped environment (HOME/PATH/USER/LANG only), per-call budget and timeout. Verified: a read outside the workspace was denied.
  - **Generated code runs only in Docker:** `--network none` (registry only for an approved install step), no capabilities, no-new-privileges, non-root, read-only root, memory/CPU/PID limits, workspace-only mount, `docker kill` on timeout. Verified empirically. Without Docker it fails closed.
  - Workspaces live in `~/ProRezWorkspaces/<build>/<execution>` (git, hooks off).
- **5E** `qa.ts`: test-summary parsers (vitest/jest/pytest/go/cargo/node:test); a secret scan, including the literal values of ProRez's own secrets; unsafe-code patterns; hygiene; requirement trace. Gate: passed / with warnings / needs repair / failed / awaiting human review. Failing tests never pass; zero detected tests require a human.
- **5F** `publish.ts` + `github.ts`: `gh` CLI with your OAuth login (no tokens in URLs; `gh auth git-credential` helper). Approval is a typed `owner/name` bound to the reviewed commit; secrets are re-scanned before push; private by default; owner or org-admin checked; pre-existing repositories not created by ProRez are refused; idempotent and resumable. Accepting a project records an `experiences` row (`source=project_builder`) and **unverified** skill evidence; proficiency is never changed. Telegram: `project_*` outbox events (deduped) and a read-only `/projects` command; no approvals from Telegram.
- UI: `/projects/builder` and `/projects/builder/[id]`; "Build project for this job" on job pages.
- Cost: `project_ai_usage` ledger with `PROREZ_AI_DAILY_BUDGET_USD` (5) and `PROREZ_AI_MONTHLY_BUDGET_USD` (40); nothing AI runs on page load.
- **Live acceptance (2026-11-25, Supabase):**
  - Rivianvw "Software Engineering Intern – Embedded Platforms" job; gap: Security engineering; the local planner chose the dependency/secret scanner (Node); standard tier; milestone 1 only.
  - Claude Code (sonnet) wrote 31 files. The first sandbox build failed (U+2028 in a regex), one repair fixed it, and the sandbox ran 34/34 tests passing. Quality gate passed (bounded run noted). Cost $1.13; 6 Telegram updates delivered; 0 permission denials.
  - The build awaits your review: build `bb188a7b-…`, workspace under `~/ProRezWorkspaces/bb188a7b-605b-4ca0-9c67-8865999a1a34/`. **Not published** (repository destination approved as alymasani/prorez-live-acceptance-scanner, private, pending your publication approval).
- **Final acceptance (2026-11-25):**
  - **Execution:** the scanner project completed all 4 milestones via `continueBuild` (milestone 1 was not regenerated), then a final-gate repair. Every milestone passed in the sandbox on its first attempt. A real sleep crash mid-milestone 4 was recovered from the verified m3 commit. Final repository: 67 files, HEAD `2fb8233` = verified commit, **142/142 tests**.
  - **Independent check (mine):** a fresh `npm install`, clean build and 142/142 tests on a copy; CLI checks with real OSV data (lodash HIGH and django MODERATE found, out-of-range left-pad not flagged, secrets masked, valid SARIF 2.1.0 with no key leak, `--fail-on` thresholds, exit 2 on a bad database).
  - **Independent AI review** (read-only claude-code, $0.64): 5/5 acceptance criteria met; outcome downgraded to *passed with warnings*. It found **security defects in the generated scanner**:
    - an unmasked secret echo via the requirements parser;
    - `--output` and a single-file target follow symlinks;
    - fail-open exit-0 paths;
    - a NUL-byte bypass;
    - the CI allowlist comes from the PR branch, and Actions are tag-pinned.

    It also flagged weak workflow and long-line tests, a hand-written SARIF schema subset, and three inconsistent directory walkers. **Not fixed: recommend a targeted repair before publishing.**
  - **AI planner, live** (Acceldata co-op: Kubernetes/Spark gaps): ideation $0.08 / 41 s; rubric 84.6 / 82.1 / 82.1 versus local 59.4 / 46.6 / 45.4; all three AI proposals target both gaps (5–6 requirements each). Blueprint $0.21 / 117 s: 9 milestones, 9 decisions, 39 test-plan items, a full trace. But the proposals depend on Spark/Kafka/kind/Ollama, and the blueprint mixed Java/Gradle into a `python` runtime, which is unbuildable.
  - **Cost:** agent $4.30 recorded (m1 1.13, m2 0.98, m3 1.02, m4 0.98, final repair 0.20); planner $0.29; review $0.64; total **$5.23 recorded**. Unrecorded: the m4 call interrupted by sleep and the first timed-out review (killed calls report no usage).
  - **Publication checkpoint:** `alymasani/prorez-live-acceptance-scanner`, private, commit `2fb8233`, `awaiting_approval`. The name is free on GitHub, `gh` is logged in as alymasani, there is no LICENSE, and the secret scan is clean. A Telegram notice naming the commit was sent. **Not published.**
  - **Defects fixed this pass:**
    - `continueBuild` (partial builds could not resume), which discards a stale publication review and blocks continuing while a publication is approved;
    - failure paths outside the repair loop now notify Telegram;
    - the CLI JSON Schema (zod's draft-2020-12 header was rejected by Claude Code, so the AI planner never worked);
    - unrelated local proposals (zero matched requirements) are filtered out;
    - a heavy-infrastructure feasibility penalty;
    - `sandboxCompatibility`: multi-runtime blueprints are flagged and approval is blocked; the AI prompt now limits it to one toolchain;
    - a final-gate bounded repair loop;
    - a `preparing_workspace → testing` transition, so final-gate-only runs no longer leave the build stuck;
    - accurate resume and "re-running final gate" messages using the effective milestone count;
    - the publication notice dedupe key now includes the commit;
    - an independent review module, task and UI (`lib/projects/review.ts`);
    - a configurable review timeout.
  - **Remaining limits:**
    - Inaccurate "milestone 5 of 4" message delivered once, before its fix.
    - Usage of killed AI calls is unrecorded.
    - The local archetype library cannot cover JVM/Spark-style jobs.
    - Reviews take 2+ minutes and need a 20-minute timeout on this machine.
- Supabase backup before the M5 migration: `~/ProRezBackups/supabase-pre-m5-2026-11-24/` (restore-verified).
- Fixed this session: the worker DB pool now sets `maxLifetimeSeconds: 300` (`lib/db/client.ts`) after the cloud worker reused dead pooler connections for about 12 h; `turbopackIgnore` hints; lockfile committed into the verified state.
- Known limits:
  - Codex is not installed, so there is no adapter.
  - The AI planner (`claude-code`) was live-run on 2026-11-25 (see Final acceptance); its proposals tend to need heavy infrastructure.
  - GitHub publication is tested with a fake client only.
  - No ProRez link in Telegram while `PROREZ_PUBLIC_URL` is unset.
  - The agent cannot run code itself (by design); all execution is ProRez-side.
  - Docker Desktop must be running on the desktop.
  - A stale `.next/lock` from a killed build stalls later builds: delete it when no build is running.

## Cloud deployment state (2026-11-24, after cutover)
**Supabase is now authoritative.** Cutover approved by the owner and run with the guarded tooling:
- Final backup `~/ProRezBackups/prorez-2026-11-24-final/` (taken with 0 sessions on the source; verified by isolated restore `prorez_final_restore`), Storage backup `~/ProRezBackups/prorez-storage-2026-11-24-final/` (0 documents). Pre-cutover cloud env copy: `~/ProRezBackups/env.supabase.local.pre-cutover.bak`.
- `db:maintenance cutover --confirm` (write freeze) restored `public` and verified it against the inventory; `migrate deploy`: nothing pending (16 migrations); `harden --confirm`: RLS on all tables, no anon/authenticated grants (anon previously had default grants on every table); storage-restore verified.
- Independent reconciliation: 51/51 tables identical (3,036 rows; row counts + per-row content digests, UTC).
- Owner sign-in verified (Playwright Chromium; Safari rejects Secure cookies on http). `PROREZ_ADOPT_LOCAL_OWNER` adopted the local owner UUID `…0001` and is now **false**. Unauthenticated requests redirect to /login. Cross-session persistence verified by the owner.
- **Local `prorez_dev` is frozen/stale (rollback source only)**: do not run `npm run dev:all` against it for real work, or writes will diverge. Rollback = stop web:cloud/worker:cloud, then `npm run dev:all`; reconcile cloud writes made since 09:13 UTC 2026-11-24.
- Run the cloud stack with `npm run web:cloud` + `npm run worker:cloud` (one worker only). `web:cloud` now uses `scripts/with-env.mjs` (Next rejects `--env-file` in NODE_OPTIONS).
- `.env.supabase.local` now sets `PROREZ_TELEGRAM_ENABLED=true` and **`PROREZ_DISCOVERY_ENABLED=false`**: the worker's `dotenv/config` would otherwise inherit discovery + the Tavily key from the local `.env`. Enable deliberately if scheduled discovery is wanted.
- Telegram: chat link carried over; the cloud worker polls; live on Supabase: a real best-match alert + a test alert were delivered and persisted (sent, delivery attempts ok); Dismiss (live tap) persisted as recommendation feedback; Why-this-matches replies delivered; Save verified live earlier and via the same code path on Supabase. `PROREZ_PUBLIC_URL` still unset (View job opens the employer page).
- PolicyMe, PointClickCare, Magnet Forensics registered on Supabase via `registerCandidate` (automatic, ownership-verified; companies linked by verified domain); first syncs succeeded.
- Master Skills imported from the owner's master resume (73 skills: 67 user_confirmed, 6 limited-exposure unverified; `?` skills skipped; 17 experiences; 64 evidence links, 29 confirmed). Catalogue extended 60 → 102 skills (`lib/skills/catalog.ts`, sync now additive), `ANALYSIS_VERSION` 3. Recommendations refreshed: 1 best, 1 transferable, 24 growth. Work authorization / clearance preferences are NOT set (owner to choose in Recommendation preferences).
- Secrets: the DB password was pasted in chat earlier: **rotate it** (then update both URLs in `.env.supabase.local`).

## Board reliability pass (2026-11-24)
Details: `apps/web/docs/BOARD_RELIABILITY_AUDIT.md`. (Superseded: cutover has since run, see above.) Private Storage verified live. Telegram is linked to the owner's chat **on the local DB** (alerts now have Save/Dismiss/Why/View/Apply buttons); the regular worker still has Telegram off (`.env` has no `PROREZ_TELEGRAM_ENABLED`). Boards page: 10-per-page server pagination (`?boardsPage`, `?runsPage`), overlap checker `lib/boards/overlaps.ts`, board editing (name/interval only), `npm run board-audit` (read-only queue classification). Gate: lint, tsc, 436 unit, 182 DB, build, e2e 118 fixture / 140 DB / 3 render all pass.

## Milestone 4 deployment history (pre-cutover notes; cutover now done, see above)
Goal: move data to Supabase, run worker against it, enable the real Telegram bot (`@ProR3zbot`, long polling).

Done and verified (2026-11-24):
- Local DB inventory, backup (`~/ProRezBackups/prorez-2026-11-24/`, mode 700), and an isolated restore (`prorez_20261124_restore`) that matches the inventory exactly. Prisma status on the restored copy: 16 migrations, nothing pending. App-layer reads match the source (77 jobs, 9 applications, 37 boards, 18 companies).
- Storage backup (`~/ProRezBackups/prorez-storage-2026-11-24/`) ok (no documents exist yet). PostgreSQL 17.12 client installed via Homebrew (`/opt/homebrew/opt/postgresql@17/bin`; set `PROREZ_PG_BIN_DIR`).
- Tooling added: `cutover`/`harden` refuse remote URLs without verified TLS; `db:maintenance harden` (Data API hardening); `npm run web:cloud` / `worker:cloud` (load `.env.supabase.local` + worker-only `.env.worker.local`; fail closed if empty). Gate on 2026-11-24: lint, tsc, 423 unit, 164 DB tests pass; e2e not re-run after these script-only changes.
- Supabase network: DNS ok, pooler ports 6543/5432 open, TLS 1.3 works. **TLS needs Supabase's CA file** (system CAs fail with `SELF_SIGNED_CERT_IN_CHAIN`). Use `sslmode=verify-full&sslrootcert=/path/ca.crt` in the URLs (supported by installed `pg-connection-string`).

Live check 2026-11-24: DB URLs filled; verified-TLS connect to Supabase OK (PostgreSQL 17.12, `public` empty, role `postgres`). CA saved at `~/.prorez/supabase-ca.crt`. The DB password was pasted in chat, so rotate it after cutover.

Keys + owner email filled and verified live (publishable 200; secret key admin API ok). Private bucket `prorez-documents` created. Owner Auth user alymohammed.masani@ucalgary.ca exists and is confirmed. Telegram token stored in .env.worker.local (getMe not yet verified; Telegram returned 429).

Still blocked on the owner: `.env.supabase.local` still has `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `PROREZ_OWNER_EMAILS` empty, and `.env.worker.local` has `TELEGRAM_BOT_TOKEN` empty. Also needed: a confirmed Supabase Auth user, a private `prorez-documents` bucket, the Supabase CA cert, rotated (not previously disclosed) secrets.

Next steps, in order: fill the secrets → connectivity + destination checks (empty `public`, PG version vs 17) → Data API hardening (see Gotchas) → **owner approval checkpoint** → cutover (`db:maintenance cutover`, write freeze, storage restore) → worker on Supabase → Telegram link + live test.
Details: `docs/SUPABASE_SETUP.md`, `docs/MILESTONE_4_PROGRESS.md`, `docs/MILESTONE_4_REPORT.md`, `docs/MILESTONE_4_ARCHITECTURE.md`.

## Commands (from `apps/web`)
- `npm run dev:all`: web (127.0.0.1:3000) + worker together. `npm run dev` / `npm run worker` separately. `npm run worker -- --once | --revalidate`.
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run build`, `npm run test:e2e`, `npm run test:e2e:db`, `npm run test:e2e:render`, `git diff --check`.
- DB: `npm run db:up` (Docker; Docker Desktop must be running), `db:deploy`, `db:status`. Discovery: `npm run discovery -- run|status|import`.
- Ops tooling: `npm run -s db:maintenance -- inventory|backup <dir>|restore-verify <dump>|cutover <dump> --confirm|storage-backup <dir>|storage-restore <dir> --confirm`. Use `npm run -s` (plain `--silent` is passed to the script). With Docker Postgres set `PROREZ_PG_DOCKER_CONTAINER=prorez-postgres-1` (no local `pg_dump`). `restore-verify` needs `RESTORE_DATABASE_URL` pointing to an empty loopback DB whose name **ends in `_restore`**.
- Cloud: `npm run web:cloud`, `npm run worker:cloud` (never `dev:all`, which is local). `npm run -s db:maintenance -- harden DIRECT_URL [--confirm]`. Runbook: `docs/SUPABASE_SETUP.md`.
- `npm run board-audit [-- --rows|--json]`: read-only Needs Attention / duplicate classification.
- Project Builder runs inside `npm run worker:cloud` (disable with `PROREZ_PROJECT_BUILDER_ENABLED=false`). Settings:
  - providers and models: `PROREZ_PLANNER_PROVIDER=local|claude-code`, `PROREZ_AGENT_MODEL` (sonnet), `PROREZ_CLAUDE_BIN` (auto-detected from the VS Code extension);
  - workspace: `PROREZ_WORKSPACE_ROOT`;
  - limits: `PROREZ_PROJECT_MAX_REPAIRS`, `PROREZ_AGENT_CALL_BUDGET_USD`, `PROREZ_SANDBOX_*`.

  Tests never call real AI or GitHub: there is a fixture agent (test databases only) and a fake GitHub client; Docker is required for the DB end-to-end tests.
- Live site evaluation is opt-in: `PROREZ_LIVE_EVAL=1 npx tsx scripts/compat-eval.ts`.
- Application Studio (M6) runs in the worker lane; tests use a fake AI provider (`tests/db/studio.db.test.ts`) and real headless Chromium for PDFs.

## Environments and config
- `.env.worker.local` holds only `TELEGRAM_BOT_TOKEN` (worker-only, gitignored).
- `.env` = **local** dev DB (`prorez_dev` on 127.0.0.1:5433). `.env.supabase.local` = cloud settings (gitignored, mode 600). Nothing loads the cloud file automatically. `dotenv` never overrides variables already in the environment, so launching with cloud vars set wins over `.env`. Never merge the two files.
- Test DBs must end in `_test`/`_e2e` (guards in `lib/ats/http.ts` `isTestDatabase`). Fixtures transport and live search are blocked on test DBs.
- `PROREZ_AUTH_MODE`: `local` (default; implicit owner, loopback-only writes) or `supabase` (sessions, owner email allow-list `PROREZ_OWNER_EMAILS`, same-origin writes). `PROREZ_WRITE_FREEZE=true` makes all writes read-only (cutover).
- `prisma.config.ts` prefers `DIRECT_URL` over `DATABASE_URL`, and `db:maintenance backup` also prefers `DIRECT_URL`. Setting a cloud `DIRECT_URL` in the shell retargets both. Remote `migrate deploy` needs `PROREZ_ALLOW_REMOTE_MIGRATIONS=true`; `migrate dev/reset` and seeds are loopback-only.
- Never print or commit secrets. Never run reset/seed/`migrate dev` against anything but loopback.

## Architecture in one screen
- Pages read through `lib/data.ts` (`repository()`, which calls `requireOwner()` in supabase mode). Writes are Server Actions that start with `requireMutationAccess()` (`lib/auth/`).
- One table of "career sources": `employer_boards` (provider + canonical token), synced by one pipeline `lib/ats/sync.ts` using adapters in `lib/ats/providers/`. New sources go through discovery (`lib/discovery/`) → verify → register, or the URL importer (`lib/careers/importer.ts`).
- Worker (`scripts/sync-worker.ts`) has independent lanes: board syncs, discovery, job revalidation, Telegram polling/outbox. All coordination is PostgreSQL (`FOR UPDATE SKIP LOCKED`, leases).
- Completeness rule: a source may expire jobs by absence **only** from a provably complete snapshot; otherwise job-level revalidation (two strong closure signals ≥24 h apart) decides.
- Personal Milestone 4 tables carry `user_id`; legacy personal tables belong to the single instance owner.
- Documents: immutable versions (DB trigger), private storage (`local` dir or private Supabase bucket).
- Recommendations: deterministic requirement extraction + explainable heuristic (no probabilities). Telegram: single-use link tokens, durable outbox with dedupe keys.

## Gotchas
- Use `.mts` for throwaway scripts that use top-level `await` (tsx runs `.ts` as CJS). Put scratch scripts in `apps/web/scripts/.tmp/` and delete them.
- `_prisma_migrations` has one `rolled_back` row (the failed first attempt of `20261120000001_career_sources`, re-applied cleanly). Benign.
- Supabase Data API: `public._prisma_migrations` has no RLS and anon/authenticated roles may hold default privileges. Plan: a hardening step after restore (enable RLS there; revoke anon/authenticated grants), then verify with `has_table_privilege`.
- `cutover` rejects port 6543 (transaction pooler); use the 5432 session pooler/direct URL. `pgTool` in `scripts/db/maintenance.ts` uses libpq `sslmode=require` (encrypted, **not verified**) unless the URL says otherwise; pass the CA for verification.
- Four old `prorez_*_restore` scratch DBs exist in local Docker from earlier sessions; harmless, not mine to delete unasked.
- Test suites rebuild their own DBs; run `npm run test:db` and the Playwright DB suites one at a time (they share databases).
- Web search results from Tavily cost credits (1 per query); default budgets are in `.env.example`. Tests never spend them.

## Working rules (set by the owner)
- Do not commit or push unless asked. Do not reset or delete existing data. Destructive or production steps need explicit approval (the Supabase cutover has a mandatory approval checkpoint).
- Don't edit the root `README.md` unless asked. Don't disturb other running dev processes. Codex edits this repo concurrently: don't overwrite its files; `git status` shows uncommitted work from both.
- Report results truthfully: don't claim tests passed or live steps succeeded unless run.
- Update this file when you finish meaningful work.

## Where things are
`apps/web/docs/` has the detail: `MILESTONE_6.md`, `career-sources.md`, `discovery.md`, `ats-sync.md`, `matching.md`, `database.md`, `SUPABASE_SETUP.md`, `MILESTONE_4_*.md`, `canadian-career-manifest.md`. Code map: `lib/studio` (M6 application studio), `lib/ats` (sync, adapters), `lib/careers` (generic extraction, revalidation), `lib/discovery`, `lib/auth`, `lib/documents`, `lib/skills`, `lib/recommend`, `lib/telegram`, `lib/supabase`, `lib/monitoring`, `scripts/` (worker, discovery, db tooling), `prisma/migrations/`.
