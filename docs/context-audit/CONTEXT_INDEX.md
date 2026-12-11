# ProRez Context Audit — Navigation & Context-Loading Index

**Audit Metadata**
- **Date:** 2026-12-10
- **Branch:** `main`
- **Checked-out Commit:** `1a2a326` (`Merge pull request #2: Resume Studio (M17)`) `[V]`
- **Working Tree State:** **DIRTY** `[V]` — Contains uncommitted modifications and untracked files for:
  - Cover Letter Studio CL1–CL4 (`apps/web/docs/cl/`, `lib/studio/letter-claims.ts`, `letter-settings.ts`, `package-readiness.ts`, `voice-profile.ts`, `lib/intelligence/letter-style.ts`, `skills/cover-letter-writer-v2/`, `components/studio/letter-settings-section.tsx`, etc.)
  - Telegram technical-internship alerts (`lib/telegram/technical.ts`, migration `20270110000000_telegram_technical_internships`, `lib/recommend/engine.ts` v4, `app/notifications/*`)
  - `apps/web/docs/m17/PRODUCTION_ROLLOUT_RESULTS.md`, `CONTEXT.md`, `apps/web/prisma/schema.prisma`, and several `lib/intelligence/*` & `lib/studio/*` files.
- **Runtime Verification Status:**
  - Local processes: No `node`, `pwsh`, `docker`, or `python` worker/web processes running during audit `[V]`.
  - Production `.env.supabase.local` non-secret flags verified `[V]`.
  - Live Supabase DB queries & Kepler production PDFs: **`[B]` Blocked** in sandboxed audit environment (no outbound network; `EPERM` reading `D:\Side Projects\ProRez\prod-ca-2021.crt` outside workspace). Historical 2026-12-10 rollout records are cited as `[R]`.

## Evidence Labels Used Across This Audit
- **`[V]`** Independently verified through source inspection, safe local execution, or reproducible evidence.
- **`[I]`** Implemented in inspected source, not independently verified end-to-end.
- **`[R]`** Reported in historical documentation (`CONTEXT.md`, `HISTORY.md`, `docs/m17/*`, etc.), not independently re-verified.
- **`[H]`** Hypothesis.
- **`[P]`** Proposed functionality.
- **`[B]`** Blocked or unavailable in this audit environment.
- **`[D]`** Disabled, deprecated, frozen, or superseded.

---

## How to Load Context Efficiently (Do Not Load Everything)

| If you are working on… | Read First | Then Load Only | Authoritative Source Paths |
|---|---|---|---|
| **Any new session (triage)** | `00_EXECUTIVE_SUMMARY.md` | `CONTEXT.md` (repo root) | `apps/web/lib/intelligence/config.ts` |
| **Resume Studio (P0/P1 work)** | `03_RESUME_STUDIO.md` | `13_RESUME_STUDIO_STABILIZATION_PLAN.md` | `apps/web/lib/intelligence/`, `apps/web/lib/studio/` |
| **Cover Letter Studio (CL)** | `04_COVER_LETTER_STUDIO.md` | `apps/web/docs/cl/CL2_IMPLEMENTATION.md` | `apps/web/lib/intelligence/letter.ts`, `lib/studio/letter-*.ts` |
| **Database, Master Profile, M16** | `02_DATABASE_AND_EVIDENCE.md` | `apps/web/docs/m16/HANDOFF.md` | `apps/web/prisma/schema.prisma`, `lib/profile/`, `lib/repo-index/`, `lib/repo-ai/` |
| **Kepler Regression** | `05_KEPLER_REGRESSION.md` | `03_RESUME_STUDIO.md` | `apps/web/lib/intelligence/fresh-generation.ts`, `lib/studio/facts.ts` |
| **Discovery, Recs, Telegram, Apps** | `06_JOB_DISCOVERY_AND_APPLICATIONS.md` | — | `lib/ats/`, `lib/discovery/`, `lib/recommend/`, `lib/telegram/`, `lib/applications/` |
| **Gmail, Gemini, Interviews** | `07_GMAIL_GEMINI_AND_INTERVIEWS.md` | — | `lib/studio/gemini.ts`, `lib/applications/service.ts` |
| **Dashboards & Master Skills** | `08_ANALYTICS_AND_MASTER_SKILLS.md` | — | `app/page.tsx`, `lib/skills/`, `lib/recommend/` |
| **Autonomous Project Builder (M5)** | `09_PROJECT_BUILDER.md` | `apps/web/docs/MILESTONE_5_ARCHITECTURE.md` | `apps/web/lib/projects/` |
| **Providers, Prompts, Flags, Tests** | `10_PROVIDERS_FLAGS_AND_TESTS.md` | `feature-inventory.json` | `lib/studio/providers.ts`, `lib/intelligence/config.ts` |
| **Architecture & Worker Runtime** | `01_REPOSITORY_ARCHITECTURE.md` | — | `scripts/sync-worker.ts`, `lib/studio/worker.ts`, `proxy.ts` |
| **History & Superseded Systems** | `11_MILESTONE_HISTORY.md` | `apps/web/docs/HISTORY.md` | `apps/web/docs/` |
| **Roadmap & Readiness** | `12_FEATURE_READINESS_MATRIX.md` | `14_OPEN_QUESTIONS_AND_BLOCKERS.md` | `docs/context-audit/feature-inventory.json` |

---

## Document Manifest

- `00_EXECUTIVE_SUMMARY.md` — High-level product state, key discoveries, blockers, immediate Resume Studio priorities, owner decisions.
- `01_REPOSITORY_ARCHITECTURE.md` — Repo map, Next.js 16 + worker architecture, Mermaid diagrams, runtime & deployment.
- `02_DATABASE_AND_EVIDENCE.md` — 55-model Prisma inventory, ERD, M16 structured evidence (15 Q&A), GitHub pipeline, experience classification, production counts.
- `03_RESUME_STUDIO.md` — Complete Resume Studio lifecycle, generator matrix, exact model call inventory, ATS/HM engines, renderer/layout/editing.
- `04_COVER_LETTER_STUDIO.md` — CL1–CL4 audit, CL-A vs CL-B, Voice Profile, résumé binding, guard, critique, package readiness.
- `05_KEPLER_REGRESSION.md` — Kepler Communications regression analysis, confirmed causes vs hypotheses, read-only DB query for owner execution.
- `06_JOB_DISCOVERY_AND_APPLICATIONS.md` — ATS board sync, discovery, recommendations, Telegram, Auto Apply, Answer Bank, application tracking.
- `07_GMAIL_GEMINI_AND_INTERVIEWS.md` — Gmail (planned), Gemini (active Quick/router provider), Interview Intelligence (manual logging only).
- `08_ANALYTICS_AND_MASTER_SKILLS.md` — Dashboard inventory (real vs placeholder), analytics readiness, Master Skills & convergence.
- `09_PROJECT_BUILDER.md` — M5 Project Builder, execution history, Docker/GitHub isolation, M16 `project_builder` exclusions.
- `10_PROVIDERS_FLAGS_AND_TESTS.md` — AI providers, prompt inventory, `PROREZ_*` feature flags, test suite, benchmarks, operational reliability.
- `11_MILESTONE_HISTORY.md` — Verified M1–M17 + CL + Telegram timeline; implemented vs disabled vs superseded.
- `12_FEATURE_READINESS_MATRIX.md` — Cross-application readiness matrix + external research alignment (Section 57).
- `13_RESUME_STUDIO_STABILIZATION_PLAN.md` — Prioritized corrective plan (P0–P3 + Deferred) for Resume Studio.
- `14_OPEN_QUESTIONS_AND_BLOCKERS.md` — Unresolved production questions, missing artifacts, security/reliability risks, owner decisions.
- `feature-inventory.json` — Compact machine-readable feature & subsystem inventory.

---

## Context Maintenance Strategy

1. **Historical milestone reports remain immutable:** Never rewrite `apps/web/docs/HISTORY.md`, `apps/web/docs/m16/*`, `apps/web/docs/m17/*`, or `apps/web/docs/cl/*`.
2. **Keep `docs/context-audit/` current:** After any merged milestone or production flag change, update only the affected subsystem doc(s), `12_FEATURE_READINESS_MATRIX.md`, `feature-inventory.json`, and the commit/date header in `CONTEXT_INDEX.md`.
3. **Separate implementation from production activation:** Always record both code default and effective `.env.supabase.local` runtime value.
4. **Governance file references (not modified during this audit):** Existing governance files are `CLAUDE.md`, `CONTEXT.md`, `DESIGN.md`, `README.md`, and `apps/web/AGENTS.md`. Once approved by the owner, add a single pointer line in `CONTEXT.md` and `CLAUDE.md` directing agents to `docs/context-audit/CONTEXT_INDEX.md` for subsystem deep dives.
