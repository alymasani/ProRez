# M19 — Implementation report

Status: **live in production, `PROREZ_QUICK_APPLY=on`, technically complete; owner usage and device checks pending.** Code `c6a0b03` … `21ae96d` on `main`. Originally written 2026-12-11 as the local release candidate; §1 is kept as found then, and §11–§13 record the release.

## 1. M18 release gate (verified 2026-12-11)
| Check | Finding |
|---|---|
| Branch / commit | `main` at `9f842df` = `origin/main`; working tree was clean before M19. Final M18 corrections are committed and pushed. |
| Running worker | One `sync-worker.ts` process (started 18:19:20, after the final commit 18:18) with `.env.supabase.local` + `.env.worker.local`. No web server running. Singleton: Studio lane advisory lock + Telegram polling lease (unchanged). |
| Effective flags | `PROREZ_LETTER_WRITER=v2`, `PROREZ_LETTER_REVIEW=v2` (CL-B on), `PROREZ_COMPACT_PROJECTS=true`, `INTEL_GENERATOR=direct-v2.1`, `REVIEW_ENGINE=v3`, `CRITIQUE=separate`, `EVIDENCE=structured`, `ELIGIBILITY=expanded`, `CORRECTIVE_PASSES=0`, `SOL_MODEL=gpt-6.2-sol`, `STUDIO_FALLBACK=none`. Task-scoped review context stays off (not set). |
| Evidence | 72 document-eligible items. |
| Production smoke | A private smoke run exists (git-ignored folder) but is **inconclusive**: one blocking `unsupported_skill` finding on V1 that does not appear in the rendered PDF, review fields read wrongly by the script (it has type errors), and the targeted revision produced no change, so stale-state rebinding was not exercised. It is not documented in `docs/m18/`, and `CONTEXT.md` has no M18 entry. |
| Conclusion | M18 appears deployed (flags live on the running worker) but its acceptance is **not proven**. Not reopened; listed in owner actions. M19 was built and tested locally against a disposable database. |

## 2. Gap analysis (source-level)
| Area | Before M19 | Gap closed by M19 |
|---|---|---|
| Telegram job alerts | View / Apply / Save / Dismiss / Why buttons; signed by outbox id + owner check | Quick Apply button (flag-gated), plan message with package choices |
| Callback actions | 1-char action + outbox uuid; no state binding | Package actions HMAC-signed, revision-bound, fail-closed |
| Telegram API | sendMessage, getUpdates, answerCallbackQuery | + editMessageText (single progress message), sendDocument (multipart) |
| Outbox | text alerts, command replies | + package_progress / package_ready / package_document, stored keyboards, deferred document render |
| Applications | one per job, preparationStatus, markSubmitted with pinned versions | reused unchanged; package record added beside it |
| Studio | web-only enqueue; follow-up critique in the same tx; sequential lane | Telegram enqueues the **same** requests via `generation-request.ts`; no new lane |
| Package readiness | per-document checks (Studio) | package-level lifecycle, approval bound to versions + hashes |
| Telemetry | per-run usage in workflow_runs | per-package stage telemetry (calls, tokens, cache, timings, failure class) |

## 3. Reused services
`startWorkspace`, `enqueueTask`/`cancelTask`, `runIntelTask` (Direct V2.1 + guards + page fit + journal), engine v3 critique, CL-B writer/reviewer, `approveVersion`, `markSubmitted`, export renderer (`resumeBlocks`/`letterBlocks`/`blocksToHtml`/Chromium), notification outbox, pairing, processed-update dedupe, polling lease, quiet hours, `application_events`.

## 4. Schema changes (migration `20270115000000_m19_quick_apply`, additive)
- `application_event_type` + `package_requested`, `package_ready`, `package_approved`, `package_approval_invalidated`, `package_cancelled`, `employer_application_opened`.
- New table `application_packages` (see state machine). Single-column `ON DELETE SET NULL` for run/draft links, `RESTRICT` on approved versions; existing M16 composite FKs untouched (drift check shows only the known pre-existing M16 differences).
- `notification_outbox` type CHECK widened with the three package types.
- RLS enabled, anon/authenticated revoked (same as other tables).
- Rollback SQL in the migration header (drop table, restore CHECK; enum values stay — harmless).

## 5. Orchestration and callbacks
Plan → start → package created → coordinator loop (5 s) advances deterministically: résumé task → bind version + review → letter task for that exact version (if mode with_letter) → letter review → review_ready → ready notification (once per revision). Edits in Studio: the package follows the newest version, increments revision, withdraws approval and records `package_approval_invalidated`. Old Telegram buttons carry the old revision and are refused.

## 6. Usage controls (owner prefs `letter_preferences.quickApply`)
`defaultLetterMode` (auto → letter only when the posting asks for one), `sendDocuments` (default off), `waitForCritique` (default on), `maxConcurrent` (3), `dailyLimit` (none). Subscription usage limits are classified (`usage_limit`) and reported; no automatic fallback to metered APIs (`STUDIO_FALLBACK=none` respected). Retries: owner-triggered only, max 3, only failed stages; résumé retry replays the journaled provider response when present.

## 7. Telemetry
Stored in `application_packages.telemetry`: per stage provider, model, modelCalls, cacheHit, input/output/reasoning tokens, queuedAt, finishedAt, elapsedMs, failure class; package `timeToFirstResumeMs`, `timeToReviewableMs`, retries. Raw tokens are explicitly not a quota-percentage estimate.

## 8. Web UI
`QuickApplyPanel` on `/jobs/[jobId]/apply` (indigo accents): stages, internal-score disclaimer, blocking/warnings/gaps, Approve / Cancel / Retry / Regenerate, Open employer (POST → event → 303), link to the existing Apply & track form for submission. Documents are edited in the existing Studio below it.

## 9. Known limitations
- Studio lane is sequential, so review and letter don't run in parallel (see architecture).
- Telegram "Approve" acknowledges no warnings: if Studio approval requires acknowledgement (ATS failure / unacknowledged fact-guard), Telegram replies "open ProRez to review" instead of approving.
- "I submitted it" records submission with the approved versions only; different documents → use the web Apply & track form.
- Targeted Telegram revision (D4) not built: revisions go through the Studio.
- `login_url` same-device sign-in not built (owner decision).
- Physical device tests not run (blocked: no device session). Live acceptance ran with synthetic taps through the production handler (see acceptance results).
- Telegram acknowledgement takes 3–8 s: the callback is answered after the package is created, over several round trips to the remote database.
- `PROREZ_PUBLIC_URL` is empty and the web app listens only on localhost, so Telegram messages carry no ProRez link and phones cannot open ProRez.
- The qualification engine can list a vague gap (e.g. "programming language") taken literally from the posting; it is shown as it is.

## 10. Rollback
Set `PROREZ_QUICK_APPLY` off (or unset) and restart the worker: Quick Apply buttons disappear, the coordinator stops, Telegram alerts and web behave as before. Schema rollback (only if needed): the SQL in the migration header. Code rollback: revert the M19 commit.

## 11. Release fixes found during acceptance
| Commit | Fix |
|---|---|
| `b1275d4` | M18 Windows finding: the ATS taxonomy matcher (`lib/ats/taxonomy.ts`) matched the catalogue alias "windows" case-insensitively, so "timestamp windows" in a bullet became `unsupported_skill: Windows`. The M18 fix had only covered `skillMentions`. Both now share `lib/skills/windows-os.ts` (same prefix list, OS context required for lowercase). "Windows Server" stays unsupported → blocking (test). Also: the coordinator adopts a run that was queued but not bound before a crash (no duplicate model call), and approval re-checks the newest versions inside its transaction (approval racing a Studio edit is refused). |
| `f5f52cb` | Letter staleness reason used the old reviewer version, so a stale letter was labelled "engine changed" instead of "résumé changed". |
| `6262774` | Gaps were shown twice (label already holds the requirement). |
| `a2223cd` | Reusing a draft ignored its current cover letter and generated a new one; it now binds the letter (and its review) when it was written for that résumé version: 0 model calls. |
| `21ae96d` | Telemetry counted reused runs as calls of the package; now marked `reused` with 0 calls/tokens. |

## 12. Migration and backup
Backup `D:\Side Projects\ProRez\backups\prorez-pre-m19-20261211\prorez.dump` (sha256 `7cd6b1ac…`), verified by full restore into a local database. Rehearsed deploy → rollback → re-deploy on the restored copy; applied to production with `PROREZ_ALLOW_REMOTE_MIGRATIONS=true node --env-file=.env.supabase.local node_modules/prisma/build/index.js migrate deploy` (the `with-env.mjs` wrapper cannot spawn the `.bin` shims on Windows). Rollback SQL (verified to restore the exact pre-M19 schema): `DROP TABLE application_packages;` restore the old `notification_outbox_type` CHECK list (in the migration header) and `DELETE FROM _prisma_migrations WHERE migration_name = '20270115000000_m19_quick_apply';`. The new enum values remain (harmless).

## 13. Production runtime
One worker (`npm run worker:cloud`, commit `21ae96d`), web app on `127.0.0.1:3000` (`npm run web:cloud`). Flags: `PROREZ_QUICK_APPLY=on` (`.env.supabase.local`), `PROREZ_QUICK_APPLY_SECRET` (`.env.worker.local`, 32 random bytes; the web app reads only the flag, the worker signs and checks callbacks; web actions don't use callbacks). M18 flags unchanged. Task-scoped review context remains off.
