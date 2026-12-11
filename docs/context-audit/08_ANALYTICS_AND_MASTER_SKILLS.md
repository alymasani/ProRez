# 08 — Dashboards, Application Analytics & Master Skills

## 1. Existing Dashboard Inventory (`apps/web/app/`) `[V]`

| Route | Data Source | Status | Gaps / Placeholders |
|---|---|---|---|
| `/` (Overview) | `lib/data` + `lib/metrics` | **Real** (DB or fixture) | Basic KPIs & activity feed; contains some `FutureAction` buttons. No funnel/response-rate analytics. |
| `/recommendations` | `lib/recommend/service.ts` (DB) | **Real** | Ranked jobs, category/geo filters, weight editor, feedback. |
| `/applications` | `lib/data` + `lib/applications/rows.ts` | **Real** | Submission tracker, interview log, document lineage. No aggregate outcome charts. |
| `/skills` | `lib/skills/service.ts` (DB) | **Real** | Master Skills (`user_skills`) & `experiences` editor. No market-demand convergence charts. |
| `/projects` | `lib/data` (`getProjects`) | **Placeholder / Legacy Demo** | Explicit `PreviewNotice`: *"Demo records — nothing has been built or published."* |
| `/projects/builder` | `lib/projects/` (DB) | **Real (M5)** | Full Project Builder UI, gap analysis, blueprints, logs, QA, publish. |
| `/boards` | `lib/data` + `loadSourceDirectory` | **Real** | Board registry, sync runs, provider health, discovery queue, Canadian source directory. |
| `/notifications` | `lib/telegram/` (DB) | **Real** | Telegram linking, quiet hours, regions, roles, uncommitted `technicalInternships` toggle. |
| `/settings` | `getAppSettings`, `getJobSources` | **Real** | Defaults, sources, sign-out. |
| `/profiles` | `getSearchProfiles` | **Real** | Search profile targeting & dedupe rules. |

---

## 2. Application Analytics Readiness (Phase 5) `[V]`

- **Already supported by existing schema:** Application counts, submission dates (`submittedAt`), status transitions with timestamps (`application_events`), interview stages (`application_interviews`), pinned submitted résumé & cover letter versions (`submitted_resume_id`, `submitted_cover_letter_id`), and cached ATS/HM scores (`document_checks`).
- **Missing data / views needed for Phase 5:**
  1. Standardized employer response events & timestamps (Phase 3 Gmail) to compute time-to-response, rejection rates, and positive progression rates reliably.
  2. Consistent sector/role taxonomy persisted on `JobPosting` (currently inferred on the fly in `recommend/engine.ts`).
  3. Generator, template, and evidence-allocation metadata rollup queries joining `applications → resume_artifacts → document_checks`.
  4. Frontend analytics dashboard views (none exist yet).

---

## 3. Master Skills & Convergence Readiness (Phase 6) `[V]`

- **What exists:**
  - 102-skill canonical catalog (`skills`, `skill_aliases`, `skill_relationships`: `equivalent`, `closely_related`, `transferable_foundation`).
  - `user_skills` (`selfProficiency`, `evidenceProficiency`, `verification`, `interest`, `learningGoal`) + `skill_evidence` linked to `experiences`.
  - M16 `ContributionSkill` (`direct|exposure`) and `Competency` / `ContributionCompetency` (`direct|transferable|exposure|inferred`).
  - M5 `lib/projects/gap.ts` computes basic missing-skill gaps for a target job.
- **What is missing:**
  - Market-wide skill demand aggregation across collected `job_postings` (required vs preferred coverage, sector-level coverage, experience-to-sector contribution).
  - Fixed-cohort vs rolling-market convergence time-series snapshots.
  - Forecast project coverage impact and verified personal development tracking over time (distinct from autonomous `project_builder` drafts, which are already excluded from verified proficiency `[V]`).
