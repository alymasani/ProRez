# 06 — Job Discovery, Recommendations, Telegram, Auto Apply & Application Tracking

## 1. Job Discovery & Recommendation Architecture `[V]`

```mermaid
flowchart LR
    ATS["Public ATS APIs (Greenhouse, Lever, Ashby, SmartRecruiters, Workday) + Career Pages"] --> Sync["Board Sync Lane (SKIP LOCKED, 2-absence expiry)"]
    Disc["Discovery Lane (Tavily/Brave, Common Crawl, Manifest - OFF in cloud .env)"] --> Boards[("employer_boards / discovery_candidates")]
    Sync --> Jobs[("job_postings + source_observations + job_description_snapshots")]
    Jobs --> Match["Search Profile Matching (lib/matching v2c.1)"]
    Jobs --> Rec["Recommendation Engine (lib/recommend v4: direct 35, transfer 20, geo 20, seniority 15, interests 10)"]
    Match --> TG["Telegram Alerts (lib/telegram/alerts.ts + uncommitted technical.ts)"]
    Rec --> TG
```

- **Active Sources (`lib/ats/providers/*`, `lib/careers/`):** Greenhouse, Lever, Ashby, SmartRecruiters (150 Canadian postings/sync cap), Workday, and generic company career pages (HTML, JSON-LD, sitemap, optional headless Playwright renderer off by default via `PROREZ_RENDER_ENABLED=true`).
- **Deduplication & Expiry:** `UNIQUE(provider, board_token)` on boards; `lib/boards/overlaps.ts` classifies duplicates vs distinct employer boards. Postings require **2 consecutive** absences across *complete* snapshots before inactivation.
- **Recommendation Engine (`lib/recommend/engine.ts`, `ANALYSIS_VERSION = 4`):** Deterministic scoring against confirmed `user_skills` + `skillRelationships` (`equivalent`, `closely_related`, `transferable_foundation`). Categories: `best`, `transferable`, `growth`, `stretch` (capped at 45), `not_relevant`. Geography tiers 1 (Calgary onsite) to 8 (non-Canada).
- **Overlap with ATS:** ATS ingestion filters Canadian entry-level roles at ingest time; `lib/matching/` scores `SearchProfile` fit; `lib/recommend/` scores against `user_skills` (not full M16 structured evidence).

---

## 2. Telegram Integration (`apps/web/lib/telegram/`) `[V]`

- **Active Bot (`@ProR3zbot`):** Long-polling worker (`pollTelegram`, 120s DB lease, idempotent `telegram_processed_updates`), deep-link pairing (15-min SHA-256 token, private chat only), durable `notification_outbox` (`SKIP LOCKED`, max 6 attempts, 429 pause, quiet hours).
- **Commands:** `/jobs`, `/calgary`, `/saved`, `/matches`, `/transferable`, `/digest`, `/projects`, `/status`, `/settings`, `/stop`, `/resume`, `/unlink`, `/help`, `/start`.
- **Actionable Alerts (`job-actions.ts`):** Inline buttons: **View job**, **Apply** (external URL), **Save**, **Dismiss**, **Why this matches** (deterministic from stored `job_recommendations`, 0 LLM calls).
- **Uncommitted Technical-Internship Patch (live in prod `[R]`):** Adds `NotificationPreferences.technicalInternships` (migration `20270110000000`) and `lib/telegram/technical.ts` (12 technical areas + 37 computing signals). Bypasses recommendation score/category gates for Canadian software/computing internships while keeping regions, mutes, 24h freshness, and dedupe.
- **Telegram Quick Apply:** **Not implemented `[V]`.** Only an external **Apply** URL button exists.

---

## 3. Auto Apply & Application Answer Bank `[V]`

- **Auto Apply / Simplify Copilot:** **Entirely absent** (and explicitly prohibited by current code/docs: *"ProRez never submits applications on your behalf"*). Playwright outside `e2e/` is used solely for career-page rendering and offline Chromium PDF export.
- **Application Answer Bank:** **Entirely absent.** Zero tables or code for reusable form answers (work authorization, availability, employer questions). Future implementation can reuse `MasterResume` and `letterPreferences.voiceProfile`.

---

## 4. Application Tracking (`apps/web/lib/applications/`) `[V]`

```mermaid
stateDiagram-v2
    [*] --> not_submitted
    not_submitted --> submitted : Requires valid submittedOn date
    submitted --> interviewing : Manual or recordInterview()
    submitted --> offer
    submitted --> rejected
    submitted --> withdrawn
    interviewing --> offer
    interviewing --> rejected
    interviewing --> withdrawn
    offer --> rejected
    offer --> withdrawn
    rejected --> submitted : Reopen
    rejected --> interviewing : Reopen
    withdrawn --> submitted : Reopen
    withdrawn --> interviewing : Reopen
```

- **Immutable Submitted-Document Lineage:** `applications.submitted_resume_id` and `submitted_cover_letter_id` are `FK RESTRICT` and DB-trigger-pinned to approved immutable versions for that job. `application_events` is append-only (DB trigger rejects UPDATEs). Compare-and-swap concurrency (`expectedStatus`/`expectedUpdatedAt`).
- **Missing for Future Analytics:** Employer response email timestamps/classifications (Phase 3 Gmail), sector taxonomy on `JobPosting`, and automated generator/template attribution rollup views.
