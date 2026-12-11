# 07 — Gmail, Gemini & Interview Intelligence

## 1. Gmail Integration — `[P]` Planned Only (Schema Hook Only) `[V]`

- **What exists:** `application_events.source` includes `"email"` (documented in `docs/MILESTONE_6.md:22` as `email (future Gmail tracking)`) plus a `metadata` JSON column.
- **What is missing:** Zero code exists for Gmail OAuth, token storage, message retrieval, Gmail history/push notifications, email classification, employer/thread matching, deduplication, or automated status updates.
- **Integration path:** Can reuse `scripts/sync-worker.ts` (new leased worker lane), `lib/applications/transitions.ts` (validated state transitions), and `notification_outbox` (Telegram alerts on confirmed progression).

---

## 2. Gemini Integration — `[V]` Active AI Provider (Studio Quick Mode & Router)

- **What exists (`apps/web/lib/studio/gemini.ts`, `router.ts`, `intelligence/config.ts`):**
  - REST Interactions API (`POST /v1beta/interactions`, `Api-Revision: 2026-05-20`, `store: false`, `thinking_level`).
  - Models: primary `gemini-3.8-flash`, secondary `gemini-3.5-flash-lite` (free tier default, requires versioned owner consent via `saveGeminiConsent` / `lib/github/consent.ts`).
  - `geminiSchema` strips JSON Schema size keywords that Gemini rejects; optional pseudonymization (`ORG_x`) for org/project/owner names.
  - Used for Studio **Quick mode** and the `auto` router (with daily quota parking until midnight Pacific and 3-outage 2-min circuit breaker).
- **What is missing:** No email classification prompt/pipeline or web-grounded company interview research workflow using Gemini yet.
- **Reusability:** Existing `lib/studio/gemini.ts` client, consent gate, and `project_ai_usage` ledger can be directly reused for Phase 3 (Gmail classification) and Phase 4 (Interview research).

---

## 3. Interview Intelligence — `[P]` Planned Only (Manual Logging Only) `[V]`

- **What exists:** `ApplicationInterview` table (`stage`, `occurredOn`, `notes`) and `lib/applications/service.ts:recordInterview()`, which records a manual interview stage and automatically transitions `submitted → interviewing`.
- **What is missing:** No employer research, no public search-grounded interview/pre-screening/coding question research, no distinction between employer-published vs candidate-reported vs AI-generated practice questions, no personalized prep bound to `applications.submitted_resume_id`, no Telegram prep notifications, and no mock interviews.
- **Required integration points:** Bind directly to `applications.submitted_resume_id` (immutable submitted résumé), `job_description_snapshots` (immutable JD), and confirmed progression events from Phase 3 (never silence).
