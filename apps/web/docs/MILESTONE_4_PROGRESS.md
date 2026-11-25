# Milestone 4 progress

## Repository audit

Reused the two inherited foundation migrations, Supabase REST client, authenticated server-action boundary, Prisma repositories and desktop worker. The document manager was empty. Skills, recommendations, notification services and operator tooling were missing. Cloud cutover and live Telegram are pending credentials and external verification.

## 4A · Centralized data and documents

Added private upload and download UI, immutable structured version notes, optional job/application links, owner adoption for local-to-cloud migration, direct Prisma CLI connections, loopback test guards, backup inventory and restore tooling. PostgreSQL 17.11 inventory found 65 jobs, 9 applications and 15 completed migrations. Backup and isolated restore reconciled row-security flags, constraints, indexes, sequences, row counts and Prisma checksums. A synthetic private file was recovered from a separate Storage backup and matched its original checksum. The additive integrity migration was deployed on the restored copy and then on local development. Local development still has 65 jobs, 9 applications and 12 sources, with 16 completed migrations. Live Supabase sign-in, Storage and cutover are pending configuration.

## 4B · Master Skills

Added the canonical catalogue, alias and transfer relationships, owner-scoped skill, experience and evidence operations, project import provenance, and a dashboard with review states and filters. The integrity migration makes cross-account evidence links invalid at the database level.

## 4B.1 · Recommendations

Added bounded deterministic requirement analysis, direct and transferable matches, skill gaps, eligibility gates, Calgary/Alberta ranking, persisted preferences and feedback, and a versioned cache. The page and worker refresh changed profiles and jobs. Job details also show evidence-based matching. Legacy search-profile changes invalidate cached recommendations, and the existing profile matcher controls notification eligibility.

## 4C · Telegram

Added single-use links, private-chat command authorization, durable offsets, delivery leases, duplicate suppression, retries, regional alerts and time-zone-aware digests. Telegram runs alongside ATS synchronization in separate desktop worker loops. Live delivery remains pending bot configuration.

## Verification and outstanding live checks

- ESLint, TypeScript, the production build and `git diff --check` passed. The final unit suite passed 422 tests.
- Database integration suite: 164 passed. This covers owner adoption and isolation, concurrent immutable document versions, evidence and recommendation cache changes, Telegram authorization, lease recovery, rate limiting, digest deduplication, and existing discovery and application flows.
- Full browser regressions: 132 passed against disposable PostgreSQL and 118 passed in fixture mode. Each suite skipped tests specific to the other mode or already exercised on desktop. Three additional Next.js rendering checks passed. The final Settings and cross-session updates were rerun in 19 PostgreSQL browser checks and 20 fixture browser checks, all passing.
- The two-session browser check confirmed persisted skills, private historical file downloads and notification preferences. Physical-device validation requires the hosted account and database.
- The active local database still contains 65 jobs, 9 applications and 12 sources. The user’s existing local environment file was left in place. No remote migrations ran and no live Telegram messages were sent.
- Remaining dependencies: a Supabase project with database endpoints, one confirmed Auth user and a private Storage bucket, plus a Telegram bot and a running worker. Follow the live acceptance checks in the engineering report after configuration.

[Engineering report](MILESTONE_4_REPORT.md) · [Supabase and Telegram setup](SUPABASE_SETUP.md)
