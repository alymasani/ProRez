# Local PostgreSQL for DB tests (owner actions)

Never run these against production Supabase. The test guard (`tests/db/test-database.ts`) already refuses non-loopback hosts and any database name not ending in `_test`.

## Prior configuration (found)
`docker-compose` + `.env.example` define PostgreSQL 17 on `127.0.0.1:5433`, user `prorez`, databases `prorez_dev`, `prorez_test`, `prorez_e2e` (`npm run db:up`). Docker is not installed on this PC, so this was not run.

## Option A: native PostgreSQL 17 (no Docker)
```powershell
winget install PostgreSQL.PostgreSQL.17         # note the superuser password you set; installer default port is 5432, choose 5433 or edit URLs below
```
Then, in `psql -U postgres -p 5433`:
```sql
CREATE ROLE prorez LOGIN SUPERUSER PASSWORD 'choose-a-local-password';
CREATE DATABASE prorez_dev OWNER prorez;
CREATE DATABASE prorez_test OWNER prorez;
CREATE DATABASE prorez_e2e OWNER prorez;
```
`apps/web/.env` (git-ignored):
```
DATABASE_URL=postgresql://prorez:<pw>@127.0.0.1:5433/prorez_dev
DIRECT_URL=postgresql://prorez:<pw>@127.0.0.1:5433/prorez_dev
TEST_DATABASE_URL=postgresql://prorez:<pw>@127.0.0.1:5433/prorez_test
E2E_DATABASE_URL=postgresql://prorez:<pw>@127.0.0.1:5433/prorez_e2e
```
(Use the exact variable names in `.env.example`.) PostgreSQL 15+ is required by the M16 migration; 17 matches production.

## Option B: Docker Desktop
Install Docker Desktop, then `npm run db:up`.

## Run
```
cd apps/web
npm run test:db     # applies every migration incl. M16 to prorez_test, then runs tests/db/*
```
Superuser is needed for the RLS probe test (it creates a NOLOGIN `m16_probe` role).

## Status
VERIFIED 2026-12-05 against a disposable PostgreSQL 19 (see HANDOFF.md).

## Verified local instance (what actually ran the M16 tests)
- **Server:** PostgreSQL 19.0 (Windows build, `C:\Program Files\PostgreSQL\19\bin`), a *disposable second cluster* on `127.0.0.1:5433`, trust auth, UTC. The installed Windows service `postgresql-x64-19` on 5432 is a different cluster and is never touched. Databases: `prorez_dev`, `prorez_test`, `prorez_e2e`.
- **Compatibility with production:** the M16 migration needs PostgreSQL 15+ (column-list `ON DELETE SET NULL (col)`); local 19 satisfies it. Production's version is **not verified** from this machine: the earlier "17 matches production" note was an assumption. `scripts/db/prod-role-probe.cjs` prints `server_version` once it can connect with verified TLS; until then treat 17 as unconfirmed. Nothing in the migration or code uses a feature added after 15.
- **Start / stop / recover** (PowerShell; pick a durable directory, not a temp folder, if you want the data to survive a reboot or cleanup):
```powershell
$b = "C:\Program Files\PostgreSQL\19\bin"; $d = "D:\pgdata-prorez"        # data directory (create once)
& "$b\initdb.exe" -D $d -U prorez -A trust -E UTF8 --locale=C            # first time only
& "$b\pg_ctl.exe" -D $d -o "-p 5433 -c listen_addresses=127.0.0.1" -l "$d\pg.log" -w start
foreach ($n in 'prorez_dev','prorez_test','prorez_e2e') { & "$b\psql.exe" -h 127.0.0.1 -p 5433 -U prorez -d postgres -c "CREATE DATABASE $n" }   # first time only
& "$b\psql.exe" -h 127.0.0.1 -p 5433 -U prorez -d postgres -c "ALTER SYSTEM SET timezone='UTC'" -c "SELECT pg_reload_conf()"
& "$b\pg_ctl.exe" -D $d status                                           # is it up?
& "$b\pg_ctl.exe" -D $d -m fast stop                                     # stop
```
  Recovery: after a crash or reboot just run the `start` line (WAL replay is automatic). If `postmaster.pid` is stale and `pg_ctl status` says no server, delete that file and start again. If the data directory is lost, repeat the first-time lines; schemas are rebuilt by `npm run test:db` (test) and `npx tsx scripts/reset-e2e-db.ts` (e2e). A non-UTC server timezone breaks one e2e, hence the `ALTER SYSTEM`.
- **Windows notes:** run `.cmd` tools through a shell (the repo helpers already do); run Playwright/tsx child processes as `node node_modules/tsx/dist/cli.mjs …` because shell mode breaks paths containing spaces.
- **Preserving evidence across a rebuild:** `docs/m16/preserve-m16-evidence.sql` then `restore-m16-evidence.sql` (verified round-trip with an identical evidence hash; restore refuses to run into non-empty evidence tables).
