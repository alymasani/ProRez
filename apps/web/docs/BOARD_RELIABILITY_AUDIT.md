# Board reliability audit (2026-11-24)

Findings and fixes from the Supabase/Telegram validation and Employer Boards reliability pass. Reproduce the queue numbers any time with `npm run board-audit` (read-only, no network; `--rows` / `--json` for detail).

## Supabase

- **The cutover has not happened.** The Supabase `public` schema is empty (no tables, no `_prisma_migrations`). Local PostgreSQL (`prorez_dev`) remains authoritative: 17 migrations, 37 boards, 465 candidates, 77 jobs, 9 applications, 0 documents. A row-level reconciliation needs the owner-approved `db:maintenance cutover` first (CONTEXT.md runbook); nothing was copied.
- **Private Storage verified live** (bucket `prorez-documents`) with the real document service, a synthetic text file, and metadata in the isolated `_test` DB. Results: v1/v2 SHA-256 match; v1 unchanged after v2; another user's read is rejected; the DB trigger blocks edits to saved versions; public, publishable-key and unauthenticated object URLs all return 400; a traversal key is rejected; test objects were removed. About 12 Storage requests.
- Existing documents: none in either database, so there are no orphans to reconcile.

## Employer boards

- 37 registered boards. **0 confirmed duplicates, 0 probable duplicates**; uniqueness on `(provider, board_token)` and `board_url` holds.
- New centralized checker, `lib/boards/overlaps.ts`. It classifies confirmed duplicates, probable duplicates (two career pages on one host), same employer with a distinct board (Workday sites, Lever regions; never merged) and cross-provider overlaps. Used by manual registration, the URL importer preview, manual approval, the review queue and the audit.
- New "Mark as duplicate" action (`markCandidateDuplicate`): rejects a queued candidate with a recorded `duplicateOfBoardId`. It is idempotent, accepts only a board the checker relates to the candidate, and deletes nothing.
- Board editing (new): display name and check interval, respecting the career-manifest poll floor. Identity fields are read-only by design.
- **Bug fixed:** candidates left `verified` (ownership proven) were never registered later. Three were stuck since 2026-11-12: PolicyMe, PointClickCare and Magnet Forensics, all Lever. Each discovery run now registers leftovers when auto-register is on. A Prisma JSON `NOT` filter would have silently skipped NULL `source_config` rows, so manifest rows are filtered in code.

## Needs Attention: 486 items (matches the UI)

418 discovery candidates + 68 career-directory entries. Each item has one primary category; the counts sum to 486.

| Count | Category |
|---:|---|
| 202 | Career manifest: needs an employer link and polling-permission review |
| 79 | Unsupported: no approved extraction or polling route (company pages, Workday) |
| 77 | Board live, ownership not proven (manual review) |
| 68 | Directory entries, link only (no supported adapter) |
| 47 | Discovered, not yet validated (normal bounded backlog, none older than 30 days) |
| 7 | Probable duplicate: second careers page on the same site (CNRL, Imperial Oil, Pason, Pembina, Spartan Controls, Suncor, TransAlta) |
| 3 | Same employer queued on an ATS board and as a careers page (Attabotics, Benevity, Jobber) |
| 3 | Ownership verified, awaiting registration (the bug above) |
| 0 | Already registered · confirmed duplicates · invalid URLs |

The Workday `workday` and `workday_early_career` sites are distinct boards. Nothing was rejected or deleted: the 10 duplicate and overlap rows are shown in the "Possible duplicates" filter for review.

## UI

- Registered Boards: fixed-layout table at ≥1280 px with Found / Added / Updated / Skipped / Errors from each board's latest run, an expandable detail row (source, schedule, full run accounting, skip reasons, edit form), and stacked cards below 1280 px. The page no longer overflows horizontally at any width; before, the table overflowed its container even at 1440 px.
- Sync History: table with the same metrics, a detail row and consistent local-time formatting.
- Both are server-paginated, 10 per page, through independent `?boardsPage=` / `?runsPage=` parameters (clamped). The discovery pager now preserves them.
- Review queue: ATS filter, "Possible duplicates" filter, overlap badges.
- Metric definitions: Found = `fetched`; Added = `created`; Updated = `updated`; Skipped = outside Canada + not entry-level. Unchanged, already-known and save errors are shown separately. Runs store counts and per-posting skip/error details only, so job-level added/updated lists are not available.

## Telegram

- Job alerts now carry inline buttons: View job, Apply (only when it differs from View), Save, Dismiss, Why this matches. Callback data is `s|d|w:<outbox uuid>` (opaque); each tap re-checks the private chat, the linked Telegram user, the owner role, alert ownership and that the job exists, and reuses the processed-update dedupe. Save and Dismiss go through the web's own services (`changeDiscoveryStatus`, `saveRecommendationFeedback`).
- Live (local DB, 2026-11-24): bot `@ProR3zbot` verified; chat linked. Two TEST alerts were delivered instead of one, because of an operator error (two pollers briefly ran). Buttons rendered; Save (job saved, one event) and Why this matches (evidence reply) were tapped and verified. Dismiss was verified only by DB tests.

## External usage

Tavily 0 · other search 0 · AI APIs 0 · live ATS 0 · Supabase Storage ~12 · Telegram: 1 getMe, 2 test alerts, ~5 replies and acknowledgements, plus long polling.
