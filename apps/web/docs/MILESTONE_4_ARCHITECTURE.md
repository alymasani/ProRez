# Milestone 4 architecture

Audited 2026-11-23, at commit `6690547` plus uncommitted 3E work and concurrent Codex work (`manifest-*`).

## 1. Current architecture

| Area | Finding |
|---|---|
| App | Next.js 16.4.6 (App Router, Cache Components, `proxy.ts` replaces middleware), React 19.3, TypeScript, Tailwind 4 |
| Data | PostgreSQL 17 (Docker, `127.0.0.1:5433`) through Prisma 7.10 with `@prisma/adapter-pg` and `pg`. 14 migrations applied. The database is 13 MB with only the `plpgsql` extension. |
| Data boundary | Every page reads through `lib/data.ts` → `repository()` (fixtures or Prisma). Writes are Server Actions that call `requireMutationAccess()`. |
| Identity | **None.** Single user. Writes are allowed only from loopback Host/Origin with `PROREZ_LOCAL_MUTATIONS=enabled` (`lib/auth/mutation-guard.ts`). The file already names Supabase Auth as the intended replacement. |
| Personal data | `search_profiles`, `applications`, `user_settings` (single `default` row), `projects`, `resume_artifacts`, `cover_letter_artifacts`, plus job triage state (`job_postings.discovery_status`, notes). Today they have **no owner column**. |
| Global data | `job_postings`, `source_observations`, `employer_boards`, `companies`, discovery and sync tables. |
| Matching | `lib/matching/`: deterministic eligibility per search profile (province, arrangement, job type, duration, discipline). There is no skills model. |
| Worker | `npm run worker` (`scripts/sync-worker.ts`). It runs three lanes from PostgreSQL: board syncs (leases, `FOR UPDATE SKIP LOCKED`), discovery and job revalidation. `npm run dev:all` runs the app and the worker. |
| Files | No uploads. `resume_artifacts.storage_key` exists but is unused. |
| Tests | Vitest unit tests (`npm test`), DB tests against `prorez_test` (`npm run test:db`), Playwright with fixtures, DB and render configs. Guards: `isTestDatabase` (`*_test` / `*_e2e`), fixtures transport only on test DBs, live search blocked on test DBs. |

Row counts in the dev database at the audit:

| Table | Rows |
|---|---|
| `discovery_evidence` | 717 |
| `discovery_candidates` | 427 |
| `board_sync_runs` | 106 |
| `job_postings` | 65 |
| `employer_boards` | 25 |
| `companies` | 11 |
| `applications` | 9 |
| `search_profiles` | 4 |

## 2. Target architecture

```text
Browser (any computer)              Browser (any computer)
        │  httpOnly session cookies         │
        ▼                                   ▼
ProRez Next.js on each desktop (or one desktop, LAN/tunnel)   ── server only ──▶ Supabase Auth (REST)
        │ Prisma (pooled DATABASE_URL)                                         Supabase Storage (REST, secret key)
        ▼
Supabase PostgreSQL  ◀── Prisma (DIRECT_URL for migrations)
        ▲
Desktop worker (npm run worker): ATS sync · discovery · revalidation · recommendations · Telegram polling · outbox delivery
```

- **Data:** Supabase PostgreSQL is the single source of truth. Every computer runs ProRez (or opens one desktop-hosted instance) against the same database.
- **Database access:** Prisma stays. Runtime uses Supabase's pooled connection (`DATABASE_URL`, port 6543, `pgbouncer=true`); migrations use `DIRECT_URL`.
- **No database access from the browser:** browsers never receive database or service credentials. Auth tokens are kept in httpOnly cookies set by server code. The Supabase "publishable" key is only used server-side for auth calls.
- **No new runtime dependencies:** Supabase Auth and Storage are called through their documented REST APIs with `fetch`. That keeps the dependency surface small and makes every call mockable in tests.
- **The worker stays on the desktop**, extended with a Telegram polling lane and a notification outbox lane.

## 3. Authentication and data ownership

`PROREZ_AUTH_MODE` selects the mode.

**`local` (default, current behaviour)**
- Implicit owner account `local-owner`.
- Writes keep the loopback checks.

**`supabase`**
- Email/password sign-in through Supabase Auth (`/auth/v1/token`). The access and refresh tokens go into httpOnly, `SameSite=Lax`, `Secure` (on https) cookies.
- Every data read (`repository()`) and every write (`requireMutationAccess()`) validates the session server-side (`/auth/v1/user`, short in-memory cache keyed by a token hash) and refreshes it when expired.
- `proxy.ts` handles optimistic redirects and renews expiring sessions. Server data operations check the authenticated owner.
- Writes from other origins are refused, as CSRF defence in depth. Loopback is no longer required, so a second computer can sign in.

**Accounts and ownership**
- `app_users` maps an auth subject to a ProRez account.
- **Instance ownership:** ProRez is a personal app. `PROREZ_OWNER_EMAILS` must contain one confirmed owner email. Any other authenticated account gets a "not authorized" page and no data.
- **Existing personal tables** (profiles, applications, settings, legacy artifacts, job triage state) belong to the instance owner. Converting them to multi-tenant would mean rewriting every repository and is out of scope. Documented as a limitation.
- **New personal tables (Milestone 4)** carry `user_id` and are queried only through services that take the authenticated user's id. Cross-account isolation for them is tested.

**Row Level Security:** RLS is enabled on every application table, with no policies for the `anon` and `authenticated` roles. Supabase's Data API therefore returns nothing to browser keys, while Prisma connects as the database owner. Authorization is enforced in the server layer above.

## 4. Documents (4A.6)

| Table | Purpose |
|---|---|
| `career_documents` | One logical document: kind (resume or cover letter), title, owner, optional job or application association |
| `career_document_versions` | **Immutable** versions: number, sha256, size, MIME type, original filename, storage key, `draft`/`saved` status, `source` (upload or future generated) |

- **Storage backends:** `PROREZ_STORAGE_BACKEND=local` stores files under `PROREZ_STORAGE_DIR` (default `~/.prorez/storage`, outside the repository). `supabase` uses a **private** bucket (`PROREZ_STORAGE_BUCKET`, default `career-documents`) through the Storage REST API with the server-only secret key.
- **Uploads:** server-side validation of size (≤ 10 MB), extension and MIME type, plus magic bytes (PDF, DOCX/ZIP, plain text).
- **Downloads:** a route handler checks ownership.
- **Deletion:** removes the storage objects first, then the metadata.
- **Versions are never overwritten,** so the resume used for an earlier application stays retrievable.

## 5. Master Skills schema (4B)

| Table | Contents |
|---|---|
| `skills` (global) | Slug id, canonical name, category, description, parent, deprecated |
| `skill_aliases` | Normalised alias (lowercased, punctuation-normalised) → skill; unique |
| `skill_relationships` | (from, to, type): `alias_of`, `equivalent`, `closely_related`, `transferable_foundation`, `prerequisite`, `complementary`, `distinct`, plus a strength (0–1) |
| `user_skills` | User, skill, self proficiency (1–5), evidence proficiency, years, first/last used, verification (`user_confirmed`, `document_supported`, `project_supported`, `inferred`, `unverified`, `rejected`), interest, learning goal, notes, version |
| `experiences` | User, kind (`employment`, `project`, `education`, `certification`, `hackathon`, `open_source`, `research`, `training`, `work_sample`), title, organization, role, dates, description, achievements, technologies, URL, completion state, `source` (manual / imported:`projects:<id>`) |
| `skill_evidence` | User, skill, experience, evidence type, supporting text, verification, source, `reviewed_at`; unique per (user, skill, experience) |

The catalogue is seeded from version-controlled data (`lib/skills/catalog.ts`). C and C++ are separate skills, and FreeRTOS and Linux are marked `distinct`.

Inferred skills never count as verified. AI-proposed evidence (future Project Builder) enters as `inferred` and must be reviewed.

## 6. Transferable recommendations (4B.1)

- **Requirement extraction** is deterministic (`lib/recommend/engine.ts`). Over the job description it detects:
  - required and preferred sections;
  - catalogue skills found through alias matching;
  - minimum years and seniority;
  - degree requirements;
  - work authorisation and security-clearance gates;
  - location and remote evidence.

  Each requirement keeps the sentence it came from as evidence.
- **Matching** classifies each requirement:
  - `direct`: the user has the skill as `user_confirmed`, `document_supported` or `project_supported`;
  - `strong_transfer` / `partial_transfer`: a confirmed skill connects through `equivalent`, `closely_related` or `transferable_foundation` relationships (weighted by strength);
  - `missing`;
  - `gap`: the user marked the skill rejected;
  - `unknown`.

  Positive classes reference `user_skills` and `skill_evidence` ids.
- **Ranking:** a configurable weighted heuristic.

  | Factor | Weight |
  |---|---|
  | Direct coverage | 35% |
  | Transferable | 20% |
  | Geography | 20% |
  | Seniority | 15% |
  | Interests | 10% |

  Hard gates (senior or 5+ years for an early-career user, clearance, required work authorisation the user lacks) cap the category at "stretch" and are shown. There are no probabilities.
- **Geography ladder:** Calgary → Calgary metro → Calgary hybrid → remote Alberta → Alberta → remote Canada → other Canada. Remote eligibility needs explicit evidence.
- **Categories:** `best` / `transferable` / `growth` / `stretch`, from coverage of required skills, transfer share and gates.
- **Cache:** `job_recommendations` is keyed by (user, job). It stores a hash of the profile version, the job content hash and the analysis version, so unchanged inputs are never recomputed. Feedback goes in `recommendation_feedback`.
- **Invalidation:** a profile version counter on the user (`app_users.skills_version`) is bumped by every skill or evidence change. New and changed jobs carry a new content hash.

## 7. Telegram (4C)

- **Bot API over HTTPS** (`api.telegram.org`, allow-listed host). The token stays server-side and is never logged. Long polling (`getUpdates`) runs in a worker lane. The update offset is persisted (`telegram_state`), and processed update ids are recorded, so duplicates are ignored.
- **Linking:** a signed-in user creates a single-use token (random 32 bytes; only its sha256 is stored; expires in 15 minutes). They open `t.me/<bot>?start=<token>`. `/start <token>` in a **private chat** consumes the token atomically (`UPDATE … WHERE used_at IS NULL AND expires_at > now()`) and stores the chat id. Expired, replayed and group-chat tokens are rejected.
- **Notifications:** `notification_outbox` has a unique `dedupe_key` (for example `job_alert:<user>:<job>`), so a re-synced job never re-alerts.
  - States: `pending`, `sending`, `sent`, `failed`, `dead`, `cancelled`.
  - Claims are atomic with leases; retries use exponential backoff, and Telegram's `retry_after` is honoured.
  - The dead letter comes after 6 attempts. Every attempt is recorded in `notification_delivery_attempts`.
  - Exactly-once delivery is not claimed: a crash between Telegram's acknowledgement and the database write can repeat one message.
- **Triggers:** syncs record newly created jobs. The worker's recommendation lane evaluates new jobs for every linked user and enqueues instant alerts (Best Match / Transferable, honouring preferences, minimum relevance, regions and quiet hours) or adds them to digests. Daily and weekly digests are enqueued once per local day or week, in the user's time zone.
- **Commands:** `/start`, `/help`, `/status`, `/jobs`, `/calgary`, `/saved`, `/matches`, `/transferable`, `/digest`, `/settings`, `/stop`, `/resume`, `/unlink`. They work only for a linked private chat and are read-only, except stop, resume and unlink. There is no shell or SQL access.
- **Project Builder event types** are defined in the outbox type set and are unused until that milestone.

## 8. Security

- **Secrets:** server-only environment variables. A test asserts that no `NEXT_PUBLIC_*` variable holds a secret.
- **Uploads:** validated by size, extension, MIME type and magic bytes, stored privately, served only after an ownership check.
- **Job descriptions** are untrusted text, processed deterministically (no LLM), so prompt injection is not applicable.
- **Telegram messages** contain a compact explanation and a link, no profile details.
- **Bounded queries everywhere;** the worker keeps its PostgreSQL leases.

## 9. Migration (local → Supabase)

Tooling in `scripts/db/`:
- `inventory`: version, size, extensions, tables, row counts, constraints, indexes, sequences, migration history.
- `backup`: `pg_dump -Fc` of the `public` schema, with SHA-256 verification. Place the dump on an encrypted volume or encrypt the archive separately.
- `restore-verify`: restores into an isolated `*_restore` database and compares row counts and constraints.
- `cutover`: write freeze through `PROREZ_WRITE_FREEZE`, backup, restore into Supabase `public` (application schema only, never `auth` or `storage`), verification, then switch `.env`.

Destructive steps require `--confirm`, and refuse hosts that are not Supabase or local.

## 10. Testing

- **Unit:** catalogue normalisation, extraction, matching, ranking, geography, link tokens, quiet hours and time zones, message formatting.
- **DB tests:** ownership isolation, documents and versions, skills and evidence, recommendation cache and invalidation, outbox claims, retries and dead letters, dedupe, digests, worker crash recovery.
- **E2E:** skills edits, document upload and history, notification settings, cross-session persistence, and route rendering.
- **External services** (Supabase, Telegram) are mocked through an injectable `fetch`. Live acceptance uses a configured Supabase project and a Telegram bot following the setup runbook.

## 11. Operations

- Supabase project setup, keys and bucket creation: `docs/SUPABASE_SETUP.md`.
- Backups: the free plan's automatic backups are limited, so run `npm run db:maintenance -- backup <directory>` regularly. Use `npm run db:maintenance -- storage-backup <directory>` for private Storage objects.
- The worker must be restarted after cutover. Leases recover any in-flight work.

## Implementation audit

The inherited foundation includes both 4A migrations, Supabase REST auth and storage, and the owner-scoped document service. The documents page, migration tooling, skills catalogue and services, recommendation engine, and Telegram worker and UI were absent. The implementation uses the existing Prisma tables and desktop worker. Legacy personal records retain the existing single-owner access boundary. New skill profiles, documents, recommendations and notifications carry an authenticated owner ID. The local environment has no configured cloud or Telegram credentials.
