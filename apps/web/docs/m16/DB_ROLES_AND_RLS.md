# Database roles and row-level security (M16)

## What exists
- Before M16 every table had RLS enabled and **no policies**, and `anon`/`authenticated` were revoked. No `CREATE POLICY` existed anywhere.
- The web app, worker and tests connect with `DATABASE_URL`/`DIRECT_URL` (Supabase `postgres` or a local superuser). Those roles are table owners / superuser / BYPASSRLS, so **RLS does not bind them**. This is HYPOTHESIS until the owner runs the probe below on production (not run by the agent).
- Therefore the *enforced* isolation layer in this app is application-level `user_id` scoping plus **composite foreign keys** `(parent_id, user_id)`: a row cannot reference another user's parent. M16 follows this on every new table.

## What M16 adds
New tables enable RLS and carry owner-isolation policies keyed on `current_setting('app.user_id', true)` (competencies: shared read). `anon`/`authenticated` are revoked. These bind only a non-bypass role that sets `app.user_id` per transaction. They are defence in depth and a path to a restricted runtime role later; they do not change how the current app connects and no auth code was rewritten.

## Owner probe (read-only, run in the Supabase SQL editor)
```sql
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;
SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('repositories','contributions');
```
If `rolsuper` or `rolbypassrls` is true (expected), policies are not enforced for the app role.

## Privileged access (document)
Migrations: owner role. App/worker: same connection string role. Tests: local superuser. A future least-privilege runtime role (NOBYPASSRLS, `SET LOCAL app.user_id`) is a separate owner decision.

## Tests
`tests/db/m16-master-profile.db.test.ts` covers FK cross-user rejection, scoped reads/joins/updates, sync-job tenancy and the policy behaviour for a non-bypass role. BLOCKED until PostgreSQL is available.

## Production probe result (2026-12-06, read-only, TLS verified against the supplied Supabase CA)
Run with `node scripts/db/prod-role-probe.cjs <ca.crt>` (catalog SELECTs in `BEGIN READ ONLY`, rolled back; nothing changed). Identical for `DATABASE_URL` (pooler 6543) and `DIRECT_URL` (5432):
- Server **PostgreSQL 17.12** (matches the PG 17 the M16 migration was designed for; local tests ran on PG 19, so a production dry run on a PG 17 copy is still advisable).
- Role `postgres`: not superuser, **BYPASSRLS = true**, CREATEROLE and CREATEDB, member of `anon`, `authenticated`, `authenticator`, `service_role`, `supabase_privileged_role`, `pg_read_all_data`, among others. So RLS does not bind the app role; isolation relies on `user_id` predicates and composite FKs (as HYPOTHESISED).
- 65 public tables, all owned by `postgres`, RLS enabled, not forced, **0 policies** (default-deny for `anon`/`authenticated`, as designed).
- `repositories` and `contributions` do not exist: the M16 migration has NOT been applied to production (expected; no production migration was done).
