# M19 — Implementation report

Status: **local release candidate, feature flag off, not committed, not deployed.** Date 2026-12-11.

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
- Live acceptance and device tests not run (need authorization / devices).

## 10. Rollback
Set `PROREZ_QUICK_APPLY` off (or unset) and restart the worker: Quick Apply buttons disappear, the coordinator stops, Telegram alerts and web behave as before. Schema rollback (only if needed): the SQL in the migration header. Code rollback: revert the M19 commit.
