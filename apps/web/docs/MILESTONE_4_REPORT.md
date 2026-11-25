# Milestone 4 engineering report

## Summary and status

The local implementation covers Supabase-ready persistence, private versioned documents, Master Skills and professional experience, explainable recommendations, and Telegram notifications. The original PostgreSQL database was backed up and restored in isolation before the additive integrity migration was applied to local development. All 65 jobs, nine applications, and 12 sources remained in the active database. A hosted Supabase project, a second physical device, and live bot delivery are pending external configuration and verification.

| Workstream | Implementation and verification |
| --- | --- |
| 4A database and backup | Implemented. PostgreSQL backup, isolated restore, and additive local deployment verified. Cloud restore, TLS, and Supabase role configuration await the project. |
| 4A authentication and documents | Implemented. Auth and Storage HTTP behavior tested with fixtures, owner isolation verified in PostgreSQL, and document history checked in two browser sessions. Live authentication, private bucket access, and two physical devices await configuration. |
| 4B Master Skills | Implemented locally with owner-scoped editing, normalized skills, professional experience, project import, and verified evidence. Cloud persistence uses the same Prisma path after cutover. |
| 4B.1 recommendations | Implemented locally with evidence-based direct and transfer matching, geographic ranking, explicit gaps, persisted feedback, and integration with job details. |
| 4C Telegram | Implemented with polling, private chat links, automated alerts, digest scheduling, and a durable outbox. PostgreSQL and simulated Bot API outcomes tested. Live linking and message delivery await the bot. |

## Baseline and final architecture

The repository already contained the Next.js app, Prisma 7 repositories, a desktop ATS worker, employer sources, job sightings, applications, saved search profiles, and fictional demo records. Claude had added the Milestone 4 foundation/FK migrations, Supabase session bridge, document backend and API, and navigation. The document manager was empty, and the skills, recommendations, notifications and backup workflows had no working pages or services.

The browser uses Next.js. Server-rendered reads and server actions use Prisma over PostgreSQL. Supabase Auth supplies identities in cloud mode, and the backend alone can access private Supabase Storage. The desktop worker uses the same database for employer jobs, recommendation refresh, and optional Bot API polling and delivery. Browser settings, jobs, documents, skills, recommendations, and notifications are persisted in PostgreSQL. Theme remains a browser preference.

## 4A · Data migration, authorization and documents

- The local PostgreSQL 17.11 database initially had 51 public tables and 15 completed Prisma migrations. A private custom-format dump and SHA-256 manifest were created using one exported snapshot. An independent empty local database restored row counts, constraints, indexes, sequences and the Prisma migration checksums. The new migration was deployed successfully on the restored copy and then in local development. Both results retained the job and application counts. The active development check also reconciled source counts and the new total of 16 completed migrations.
- The inherited `20261210000000_milestone4_foundation` creates account, document, skills, recommendation and delivery tables and enables RLS on the application schema. The inherited `20261210000001_milestone4_fk_alignment` aligns foreign-key actions. `20261210000002_milestone4_integrity` protects structured document content, strengthens evidence ownership, ensures unique imported project provenance, and indexes expired delivery leases.
- Cloud sessions use server-validated Supabase tokens in HTTP-only cookies. Reads and writes check the confirmed owner, and mutations check the request origin. Single-owner bridging preserves the existing UUID and private Storage paths. New records are scoped by owner ID. Legacy personal records remain available only to the sole configured owner. The PostgreSQL application role accesses its tables, with no browser Data API policies for application records.
- Documents accept validated PDF, DOCX, text and Markdown files up to 10 MB. Uploads create numbered versions with SHA-256, MIME type, filename, structured notes and draft or saved status. Downloads verify ownership and content integrity. Optional associations point to a job or its application. Storage is private in both modes, and saved version fields are immutable. A failed deletion can be retried to reconcile metadata after a partial object deletion.
- Maintenance provides inventory, consistent dump, empty-target restore, cloud cutover, and checksum-verified document backup and restore. The runbook covers storage encryption, retention and rollback. Restore testing used the local development dataset. The local Storage recovery rehearsal copied a synthetic private document to a backup, restored it into a separate location, and verified its bytes against the recorded SHA-256. Cloud object recovery awaits a configured bucket.

## 4B · Master Skills and professional experience

The catalogue provides canonical names, aliases and directional relationships. C, C++, and C# have distinct identities. Related skills can provide transfer evidence without claiming equivalence. Users can add, review, filter, edit or remove skills, skill evidence and professional experience, with separate self-assessed and evidence-based proficiency fields. Experience covers employment, projects, education, certifications, training, research, open source, hackathons and work samples. Real legacy project records can be imported idempotently, and the source link is retained. Catalogue matching stays in the backend. The database rejects evidence relationships to experience owned by another account.

## 4B.1 · Explainable recommendations

The engine extracts bounded requirements and supporting excerpts from the posting, qualifications and responsibilities. It identifies technical role families, location eligibility, seniority, minimum experience, degree, clearance and work-authorization language. Requirements distinguish direct matches, strong and partial transfers, missing claims, rejected claims, and unknowns. Confirmed skills and verified supporting records can contribute. Inferred claims do not establish qualifications. C++ experience remains separate from C, and FreeRTOS experience remains separate from Linux. Qualification caveats stay visible alongside the score.

Default normalized weights are 35% direct, 20% transfer, 20% geography, 15% seniority and 10% interests. Categories are Best Matches, Transferable Opportunities, Growth Opportunities and Stretch Opportunities. Regional ordering favors Calgary, its metro area and hybrid roles, then Alberta and other eligible Canadian postings. Important eligibility constraints and incomplete source descriptions cap scores. Saved preferences adjust weights and interests. Feedback and dismissals persist. Saving uses the existing job workflow. Versioned caches key on the owner profile, job input and algorithm version. Edits to skills, evidence, experience and preferences invalidate cached results. The worker refreshes changes in bounded batches, and job details can show the same matching logic directly.

## 4C · Telegram and the desktop worker

One-use link tokens are hashed, expire after 15 minutes and are consumed only from private chats. Bot polling persists the update offset and suppresses replay. Supported commands include `/start`, `/help`, `/status`, `/jobs`, `/calgary`, `/saved`, `/matches`, `/transferable`, `/digest`, `/settings`, `/stop`, `/resume` and `/unlink`.

Eligible jobs can generate direct or transferable alerts. Notification settings cover roles, regions, minimum relevance, time zone, quiet hours, daily/weekly digests and test notifications. Growth and stretch controls are separate. Active search profiles and their notification cadence still gate automatic notifications. Unique delivery keys and per-owner digest locking suppress repeats. Leases, bounded retries, delivery attempts, dead letters and Telegram rate-limit handling let the process recover without blocking board synchronization. Project Builder event types are reserved for the later feature.

The worker runs ATS sync, recommendation refresh, Telegram polling and outbox delivery as independent loops. Bot secrets stay on the server/desktop, and disposable test/restore databases refuse live Telegram. Telegram acknowledgement precedes durable success recording, so a process crash between the two can repeat an individual message.

## Files and configuration

| Area | Files and directories |
| --- | --- |
| Authentication and persistence | `lib/auth/`, `lib/supabase/`, `app/login/`, `proxy.ts`, `lib/db/client.ts`, `prisma.config.ts`, `prisma/` |
| Documents | `app/documents/`, `components/documents/`, `lib/documents/`, `scripts/db/maintenance.ts` |
| Skills and job matching | `app/skills/`, `lib/skills/`, `app/recommendations/`, `lib/recommend/`, `app/jobs/[jobId]/page.tsx` |
| Notifications | `app/notifications/`, `lib/telegram/`, `scripts/sync-worker.ts` |
| Verification | `tests/db/milestone4.db.test.ts`, `lib/recommend/engine.test.ts`, `lib/telegram/telegram.test.ts`, `lib/supabase/rest.test.ts`, `e2e/milestone4.spec.ts` |

Use `.env.example` for configuration names. The existing `.env` was kept intact. Cloud setup requires the runtime and direct PostgreSQL endpoints, Supabase URL and keys, one confirmed owner email, and a private bucket. Telegram requires a token, bot username, enabled polling and, for links back to the app, its externally reachable HTTPS origin. Keep secrets in the web or desktop process environment. [Supabase and Telegram runbook](SUPABASE_SETUP.md)

## Verification and external acceptance

Automated verification covers requirement parsing and ranking, alias boundaries, authorization rules, private bucket configuration, document ownership and concurrent releases, persisted feedback, skill-cache invalidation, Telegram link expiry and replay, delivery retries, deduplication, and timezone calculations. The browser test uses two independent sessions to verify that a skills edit, private document history and notification settings are shared. Database browser regressions cover the existing ATS and application paths. See the progress log for final command results. [Verification log](MILESTONE_4_PROGRESS.md)

Once credentials are configured, follow the runbook to verify the fresh dump against a rehearsal restore, load the cloud database and bucket, run the guarded migrations, and perform the live checks. Sign in from two physical computers with the owner account, create a search profile on the first and retrieve it on the second, save a job from the second and reload from the first, download a test document from both, and compare employer sources and applications with the backup. Verify a second account cannot see owner data. Link the live Telegram bot, use **Queue test notification**, confirm the actual message arrives and the outbox records success, then check an alert and a digest against a real eligible posting.

## Limits and follow-through

The deployment remains a personal instance with one owner. The extractor is deterministic and treats ambiguous posting text conservatively. Education and ambiguous requirements need human review. The legacy resume and cover-letter metadata screens remain available alongside the private Documents workspace. Real-time push, LLM-based matching, Telegram webhooks, project generation from chat and third-party application submission are outside this implementation. Complete the live acceptance checklist before switching the desktop worker permanently to a hosted database. A later dry run should test recovery with a nonempty cloud Storage bucket and review the application role grants.
