# M19 — Owner actions

## Done (2026-12-11/12, authorized in the acceptance brief)
- M19 committed and pushed (`c6a0b03` … `21ae96d`).
- M18 smoke defects closed (`docs/m18/M18_PRODUCTION_SMOKE.md`).
- Production backup (verified by restore), migration rehearsed and applied.
- `PROREZ_QUICK_APPLY=on` (`.env.supabase.local`), dedicated `PROREZ_QUICK_APPLY_SECRET` (`.env.worker.local`), one worker restarted.
- Live acceptance A/B/C, stale approval, cancellation (`M19_ACCEPTANCE_RESULTS.md`).

## Still yours
1. **Look at the documents.** Technical checks passed; visual and quality acceptance is yours: the M18 smoke drafts in `D:\Side Projects\ProRez\deliverables\m18-smoke-2026-12-11-v2\` and the PDFs the bot sent for AlayaCare and Capital One.
2. **Tap it yourself once.** The live run used synthetic taps through the production handler. Press Quick Apply on a real alert in Telegram Desktop and on your phone, and note where "Employer application ↗" opens (system browser vs in-app browser).
3. **Decide on a reachable ProRez URL.** `PROREZ_PUBLIC_URL` is empty and the web app listens on `127.0.0.1`, so Telegram messages have no "Review in ProRez" link and the phone can't open ProRez. Options: keep desktop-only (current), or expose ProRez through a private tunnel / LAN address and set `PROREZ_PUBLIC_URL` (owner security decision).
4. **Capital One Data Scientist package**: one cover-letter statement needs your confirmation in the Studio before it can be approved.
5. **Test leftovers to clear if you like**: AlayaCare (approved, not submitted), Affirm (approval withdrawn by the stale-approval test, résumé v4), Capital One Data Analytics (cancelled). None was submitted.
6. **Supabase password rotation**: a separate security operation, not done here.
7. **Delete the backup** at `D:\Side Projects\ProRez\backups\prorez-pre-m19-20261211\` when you no longer need it (it contains private data).

## Preferences (optional)
`letter_preferences.quickApply` = `{ "defaultLetterMode": "auto|with_letter|resume_only", "sendDocuments": false, "waitForCritique": true, "maxConcurrent": 3, "dailyLimit": null }`. `sendDocuments: true` sends the PDFs automatically when ready; Telegram keeps sent files on its servers.

## Rollback
Remove `PROREZ_QUICK_APPLY` and restart the worker and web app: buttons disappear, the coordinator stops, alerts behave as before. Schema rollback SQL: implementation report §12. Code: revert the M19 commits.
