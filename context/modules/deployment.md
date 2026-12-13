# Running and deployment

**Production:** the owner's PC runs `npm run web:cloud` (Next dev on 127.0.0.1:3000) and exactly one `npm run worker:cloud`, both against Supabase.
- `.env.supabase.local` holds the cloud settings and flags (authoritative).
- `.env.worker.local` holds the worker secrets.
- Never print or commit either file.

**Restart rules**
- Restart the worker after changes to the worker, studio, intelligence or env.
- Before starting a new worker, confirm the old one is gone: there must be exactly one `sync-worker.ts` process.
- The Studio lane takes a session advisory lock (`lib/studio/singleton.ts`, on `DIRECT_URL`).

**Remote access:** `[P]` Tailscale Serve evaluation (M20D). Nothing activated; Funnel is not the default.

**Gotchas**
- In a git worktree, Turbopack needs a real `node_modules` (not a symlink or junction); `next build --webpack` works with a junction.
- `core.autocrlf=true`: fresh worktrees check out CRLF files.
- Cutover tooling rejects port 6543; use 5432.
- Delete a stale `.next/lock` only when no build is running.
