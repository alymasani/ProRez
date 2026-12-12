# M19 — Owner actions

Nothing below has been done. Each needs your go-ahead.

1. **Review and commit** the M19 changes (local only; nothing committed or pushed).
2. **M18 acceptance**: the private M18 smoke run is inconclusive (see implementation report §1). Re-run a clean M18 smoke (or confirm the result you saw) before relying on M19 package quality in production.
3. **Production migration** `20270115000000_m19_quick_apply` (additive):
   - take a backup first (`pg_dump` of the Supabase database);
   - `npx prisma migrate deploy` with `.env.supabase.local`;
   - check: `select count(*) from application_packages;` returns 0, and `\d notification_outbox` shows the widened type CHECK.
4. **Enable**: add `PROREZ_QUICK_APPLY=on` to `.env.supabase.local` (optionally `PROREZ_QUICK_APPLY_SECRET=<32+ random chars>`; otherwise the key is derived from the bot token, and rotating the token invalidates old buttons). Restart the **single** worker (`npm run worker:cloud`) and the web app.
5. **Preferences (optional)**: `letter_preferences.quickApply` = `{ "defaultLetterMode": "auto|with_letter|resume_only", "sendDocuments": false, "waitForCritique": true, "maxConcurrent": 3, "dailyLimit": null }`. `sendDocuments: true` makes Telegram send the PDFs automatically when ready; Telegram keeps sent files on its servers.
6. **Live acceptance** (K5): with the bot, run Quick Apply on (a) one strong match, (b) one stretch role, (c) a job that already has a draft (reuse). Do **not** submit any employer application. Record timings and provider usage from the package telemetry in `M19_ACCEPTANCE_RESULTS.md`.
7. **Device checks**: tap "Review in ProRez" and "Open employer" on Windows desktop, Android, iOS and Telegram Web; note where each opens (system browser vs in-app browser) and whether you are signed in there.
8. **Decide** whether to add Telegram `login_url` sign-in for same-device continuation (needs the domain linked in BotFather and a security review). Not built.

## Rollback
Remove `PROREZ_QUICK_APPLY` and restart the worker and web app. The table can stay; the SQL to remove it is in the migration header.
