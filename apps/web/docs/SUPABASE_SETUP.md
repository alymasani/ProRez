# Supabase setup and recovery

## Configure the project

- Create a Supabase project and one confirmed Auth user for this personal ProRez instance. Configure the browser-facing app over HTTPS. Use the same database and bucket on both computers.
- Set `PROREZ_DATA_SOURCE=database`, `PROREZ_AUTH_MODE=supabase` and `PROREZ_OWNER_EMAILS` to one confirmed email. A different account cannot read the legacy owner data. To carry the local account UUID and its document prefixes forward, set `PROREZ_ADOPT_LOCAL_OWNER=true` before the first cloud sign-in.
- Set `DATABASE_URL` to the runtime endpoint and `DIRECT_URL` to the direct or session-pooler connection for Prisma deployment. Use Supabase’s TLS configuration and CA. Set `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` for an intentional remote `migrate deploy` only. Reset, development migrations and seeding refuse remote targets. Keep disposable test URLs on loopback.
- Create a **private** Storage bucket, set `PROREZ_STORAGE_BACKEND=supabase`, and configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` and `PROREZ_STORAGE_BUCKET`. Storage operations verify the bucket is private. Store the database URLs and Storage secret on the backend and desktop only.
- The database application role needs access to the application-owned tables. Application tables have RLS enabled and no policies for anonymous or authenticated Data API clients. ProRez authorizes users at the server boundary. Disable the Data API if it is unused.

[Supabase Prisma configuration](https://supabase.com/docs/guides/database/prisma) · [Supabase backup and restore guidance](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)

## Back up and rehearse

Run from `apps/web`:

```sh
npm run db:maintenance -- inventory
npm run db:maintenance -- backup /secure/backups/prorez-YYYY-MM-DD
npm run db:maintenance -- restore-verify /secure/backups/prorez-YYYY-MM-DD/prorez.dump
npm run db:maintenance -- storage-backup /secure/backups/prorez-storage-YYYY-MM-DD
```

Backup uses `pg_dump` with an exported PostgreSQL snapshot shared by the inventory and dump. Keep the companion JSON next to the dump. The restore target in `RESTORE_DATABASE_URL` must be a new, empty loopback database ending in `_restore`. The restore verifies checksums, row counts, constraints, indexes, sequences, and Prisma migration checksums. The PostgreSQL client should be at least as new as the source server. Set `PROREZ_PG_BIN_DIR` to a client installation or `PROREZ_PG_DOCKER_CONTAINER` to the local PostgreSQL Compose container when client utilities are available there.

Storage backup copies each object referenced by a database version and checks SHA-256 against PostgreSQL. Both artifacts contain private data. Use a protected directory with restrictive permissions and an encrypted volume, or encrypt the resulting archive using your organization’s backup key. Keep the key separately. The backup tool creates a directory with owner-only permissions and does not encrypt the dump itself. Retain daily backups for 14 days and a weekly backup for 8 weeks, or apply your organization’s retention requirements. Rehearse a database and document restore before removing older copies.

## Cut over

1. Stop every desktop worker and local write client. Restart the source web app with `PROREZ_WRITE_FREEZE=true` and keep it read-only. Take a fresh database and Storage backup.
2. Verify the dump against a clean local restore. Run Prisma deployment there first, check the required row counts and application/job links, and run a local smoke test.
3. Set `CUTOVER_DATABASE_URL` to an empty Supabase direct/session connection. Use `npm run db:maintenance -- cutover /secure/path/prorez.dump --confirm` from the frozen environment. It restores only `public`, preserving Prisma history and leaving managed schemas outside the dump.
4. Run `PROREZ_ALLOW_REMOTE_MIGRATIONS=true npm run db:deploy` using the destination’s direct URL. With the destination database and private bucket configured, run `npm run db:maintenance -- storage-restore /secure/storage-backup --confirm`. Existing objects must match their hashes.
5. Verify destination row counts while the worker is stopped. Keep the source frozen. Deploy the destination app with the destination connection and with its freeze disabled, then verify the owner sign-in, a protected document download, and persistence across both computers. Restart the desktop worker with the destination configuration after those checks.
6. To roll back, stop destination writers before pointing back to the original database and its matching Storage backend. Keep the destination as a reconciliation source for any writes made since cutover.

## Telegram desktop worker

Set `PROREZ_TELEGRAM_ENABLED=true`, `PROREZ_TELEGRAM_MODE=polling` and `TELEGRAM_BOT_USERNAME` on the web app and the desktop worker. Set `TELEGRAM_BOT_TOKEN` only on the worker. Set the worker’s `PROREZ_PUBLIC_URL` to the HTTPS app origin for authenticated job links. Start `npm run worker`, then use **Notifications → Connect Telegram**. The connection link expires in 15 minutes. Use **Queue test notification** to verify delivery. Test and restore databases disable live Bot API clients. [Telegram Bot API](https://core.telegram.org/bots/api)

## Deployment runbook (verified 2026-11-24)

**Tools.** Install the PostgreSQL 17 client (`brew install postgresql@17`) and set `PROREZ_PG_BIN_DIR=/opt/homebrew/opt/postgresql@17/bin` when restoring to Supabase (the Docker-client mode is loopback-only).

**Verified TLS.** Supabase's pooler certificate is signed by Supabase's own CA, so system CAs fail (`SELF_SIGNED_CERT_IN_CHAIN`). Download the CA certificate from Supabase Dashboard → Project Settings → Database → SSL Configuration, save it outside the repo (for example `~/.prorez/supabase-ca.crt`), and add it to the URLs:
- `DATABASE_URL` (runtime, transaction pooler, port 6543): `…:6543/postgres?pgbouncer=true&sslmode=verify-full&sslrootcert=/Users/<you>/.prorez/supabase-ca.crt`
- `DIRECT_URL` (migrations, backups, cutover, session pooler, port 5432): `…:5432/postgres?sslmode=verify-full&sslrootcert=<same path>`
- URL-encode special characters in the password. `cutover` and `harden` refuse any remote URL without `sslmode=verify-full` and an existing CA file.

**Where settings live.** `.env` is the local database and is never changed for the cloud. Cloud settings go in `.env.supabase.local`; the bot token goes **only** in `.env.worker.local`. Both are gitignored. Run the cloud stack with two terminals:
```sh
npm run web:cloud      # web app on 127.0.0.1:3000 against Supabase
npm run worker:cloud   # worker: ATS sync, discovery, revalidation, Telegram polling + delivery
```
Empty values fail closed: a missing `DATABASE_URL` stops the process instead of falling back to the local database. `npm run dev:all` stays local-only.

**Auth notes.** `PROREZ_OWNER_EMAILS` must hold exactly one email, and its Supabase account must have a confirmed email. `PROREZ_ADOPT_LOCAL_OWNER=true` lets that one account take over the legacy local owner's data once; turn it off after the first successful sign-in. `PROREZ_COOKIE_SECURE=true` sets Secure cookies: use Chrome, Edge or Firefox on `http://127.0.0.1:3000` (Safari rejects Secure cookies on plain http) or serve over HTTPS.

**Data API hardening (after the restore).** Supabase exposes `public` through its Data API. Application tables have row security without policies, but Prisma's own `_prisma_migrations` table did not, and Supabase may grant default privileges to `anon`/`authenticated`:
```sh
npm run -s db:maintenance -- harden DIRECT_URL            # report only
npm run -s db:maintenance -- harden DIRECT_URL --confirm  # enable RLS, revoke browser-role grants, then verify
```

**Second computer.** Run its own web process: clone the repo, copy `.env.supabase.local` over a private channel (not through Git or chat), run `npm install` and `npm run web:cloud`, then sign in with the same account. Do not run a second worker (one worker is enough and Telegram has a single poller). Do not expose the dev server to the internet; if remote access is wanted later, put it behind HTTPS and a private network such as Tailscale.

**Telegram links.** `PROREZ_PUBLIC_URL` is unset on purpose while ProRez is only on localhost: messages then carry the employer's own HTTPS application link and no ProRez link. Set it only to a real HTTPS address.

**Rehearsal results (2026-11-24).** Backup `~/ProRezBackups/prorez-2026-11-24/` (dump + SHA-256 inventory), isolated restore `prorez_20261124_restore` verified identical (51 tables, 231 constraints, 142 indexes, row counts, Prisma history), `migrate status/deploy` on the restored copy: nothing pending. The `rolled_back` row for `20261120000001_career_sources` in the migration history is the failed first attempt that was re-applied cleanly, which is normal.

**Cutover performed (2026-11-24).** See CONTEXT.md "Cloud deployment state". Lessons: `web:cloud` uses `scripts/with-env.mjs` because Next.js forwards Node's `--env-file` through `NODE_OPTIONS`, which Node rejects; the worker loads the local `.env` as a fallback via `dotenv/config`, so the cloud file pins `PROREZ_DISCOVERY_ENABLED=false` to avoid inheriting local discovery and the Tavily key; without Chrome/Edge/Firefox, sign in with Playwright's Chromium (Safari drops Secure cookies on http).
