# M19 — Acceptance results

## Offline (2026-12-11, local disposable PostgreSQL on 127.0.0.1:5433)
| Suite | Result |
|---|---|
| `lib/quick-apply/quick-apply.test.ts` (unit) | 15/15 pass |
| `tests/db/m19-quick-apply.db.test.ts` | 13/13 pass |
| Full DB suite `npm run test:db` | 34 files, 309 pass, 5 skipped, 0 fail |
| Full unit suite `npm test` | 1314/1315; the 1 failure is the known M16i/M15 timeout under load (passes 14/14 alone) |
| `tsc --noEmit` | clean except a pre-existing git-ignored private M18 smoke script |
| eslint (changed files) | clean |
| Schema drift (`prisma migrate diff`) | only the known pre-existing M16 composite-FK differences; nothing from M19 |

The DB tests run the real Telegram update handler, outbox, Studio task lane and package coordinator with scripted model providers (no model calls).

### K4 regression coverage
| Scenario | Test |
|---|---|
| Double-tapping Quick Apply / concurrent requests | 6 concurrent → 1 package, 1 run, 1 event |
| Same Telegram update twice | processed-update dedupe (K3 flow) |
| Worker crash after generation, before notification | lease expiry → next coordinator notifies once |
| Cover letter failure after résumé success | résumé kept; retry re-runs only the letter |
| Critique failure | readable draft kept; retry re-runs only the review |
| Telegram document delivery failure | retried without regeneration; superseded document cancelled |
| Edit résumé after approval | approval withdrawn, event recorded, old Approve refused |
| Old Approve button | revision mismatch refused |
| Cancel queued package | tasks cancelled, status cancelled |
| Expired posting / missing evidence / no description | preflight blocks before any model call |
| Unlinked account, revoked pairing, group chat, forged data, cross-user, flag off | all refused |
| Provider subscription limit | classified `usage_limit`, no fallback |
| Open employer without submitting | event `employer_application_opened`; application status unchanged |
| Résumé-only + reuse existing draft | 0 new generation calls |

## Live acceptance (K5)
**Not run.** Needs the production migration and `PROREZ_QUICK_APPLY=on` (owner actions 3–6). No employer applications were submitted.

## Device handoff
**Blocked**: no device tests were run. Windows desktop, macOS, Android, iOS/iPadOS, Telegram Web and in-app browser behavior are documented from Telegram's documentation and bug tracker only (see architecture).

## Model usage during M19 development
No production model calls were made. All tests used scripted providers.
