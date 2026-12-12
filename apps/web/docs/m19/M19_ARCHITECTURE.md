# M19 — Architecture

## Components (new code in bold)
```
Telegram (existing bot, long polling, private chat)
  └─ lib/telegram/commands.ts  handleTelegramUpdate: processed-update dedupe → callback routed by prefix
        ├─ job buttons s/d/w (unchanged)
        └─ **lib/quick-apply/telegram.ts** resolveQuickApplyCallback (inside the update tx) → answerQuickApplyCallback (after commit)
  └─ lib/telegram/outbox.ts  durable outbox (+ types package_progress / package_ready / package_document, stored signed keyboards,
                              document send through an injected renderer, onSent hook)
  └─ lib/telegram/api.ts     (+ editMessageText, sendDocument)
lib/telegram/worker.ts startCareerAutomation (same process, same leases)
  └─ **packages loop** every 5 s → runPackageCoordinator (claims with FOR UPDATE SKIP LOCKED, 60 s lease) — model-free
**lib/quick-apply/**
  config.ts      flag PROREZ_QUICK_APPLY, owner prefs (letter_preferences.quickApply)
  callbacks.ts   ≤64-byte callback data; package actions HMAC-signed + revision-bound
  preflight.ts   deterministic checks + quoted eligibility concerns
  service.ts     requestPackage / advancePackage / packageView / approve / cancel / retry / handoff / submission / telemetry
  messages.ts    texts + keyboards (pure)
  documents.ts   PDF render for Telegram (same renderer/format as Studio export)
**lib/studio/generation-request.ts**  the exact enqueue requests of the Studio buttons (web actions now use it too)
Studio (unchanged): enqueueTask → workflow_runs → single Studio lane (advisory lock) → runIntelTask (Direct V2.1, guards,
  page fit, raw-response journal, follow-up critique scheduled in the same transaction, CL-B letter + review)
Web: **components/studio/quick-apply-panel.tsx** on /jobs/[jobId]/apply, **quick-apply-actions.ts**, **apply/open/route.ts**
```

## Reused, not duplicated
Resume Studio generation and critique tasks (via `enqueueTask`, same payloads and dedupe keys as the web buttons), `startWorkspace` (application create/reuse), `approveVersion` (fact-guard and ATS-failure gating), `markSubmitted` (pinned submitted versions), `cancelTask`, notification outbox (retries, 429 pause, quiet hours), pairing and processed-update dedupe, `application_events`, export renderer.

## Dependency graph and scheduling
résumé generation → (same tx) résumé review; résumé version → cover letter → (same tx) letter review. All tasks run on the existing **single** Studio lane in created-at order, so review and letter run one after another. Parallel execution was evaluated and **not enabled**: the lane is a deliberate singleton (session advisory lock) and Codex subscription concurrency is unvalidated; overlapping review and letter would save roughly one review duration (~1.5 min measured in the M18 smoke) per package. Enabling it later = a second lane for letter tasks only, after a concurrency test against the subscription.

## Idempotency / duplicate-work prevention
1. Telegram update id inserted in `telegram_processed_updates` in the same tx as authorization (replayed updates do nothing).
2. `requestPackage`: live package lookup → preflight → `startWorkspace` (unique job_id) → `SELECT … FOR UPDATE` on the application → partial unique index (one live package) → P2002 fallback returns the existing one.
3. Child tasks: identical dedupe keys to the Studio (`intel_fresh_generate:…`, `cover_letter`, `intel_review:<artifact>:…`), so Telegram and web join the same open task.
4. Coordinator: advancing is a pure function of durable state, guarded by `updateMany where {status, revision}`; outbox dedupe keys `package-progress:<id>`, `package-ready:<id>`, `package-doc:<artifact>:<10-min bucket>`.
5. Explicit regeneration only via confirm button bound to the shown revision.
6. (Pre-release review fix) Queueing a task and recording it on the package are two writes. A run queued before a crash but never bound is **adopted** by the next pass (same dedupe key, created since the package began, queued/running/succeeded; letters also match the bound résumé version) instead of queued again, so a crash in that window cannot repeat a model call. DB test "crash between queueing a task and binding it".

## Crash windows and delivery semantics (pre-release review, 2026-12-11)
| Window | Behaviour |
|---|---|
| Telegram update committed as processed, crash before the action runs | The tap is lost (at most once), as for the existing Save/Dismiss buttons; the owner taps again. Nothing is half-done: the action has not started. |
| Task queued, crash before the package records it | Adopted on the next pass (no second model call). |
| Package became ready, crash before the ready notice | Next coordinator pass sends it once (`readyNotifiedRevision` + outbox dedupe key). DB test. |
| Outbox: Telegram accepted the message, crash before the row is marked sent | The row's lease expires and the message is sent **again** (at least once). A duplicate message is possible; a message is never marked sent without Telegram's acceptance. For `package_progress` a resend creates a second progress message; later edits target the first one recorded. |
| Document delivery fails | Retried from the outbox without regenerating; if the bound version changed meanwhile the row is cancelled (never sends a superseded document). |
| Approval tap racing a Studio edit | The approval transaction re-checks that the shown résumé/letter are still the newest versions; otherwise it is refused (DB test). An approval that is later outdated by an edit is withdrawn on the next pass (event `package_approval_invalidated`). |
| Worker restart | Package leases (60 s) and Studio run leases expire and are reclaimed; all progress is in the database. |

Employer status: only `markSubmitted` (owner-confirmed "I submitted it" with the approved versions, or the Studio's Apply & track form) changes `applications.submission_status`. Preparing, approving or opening the employer page records events only (DB tests assert the status stays `not_submitted`).

## Authorization boundaries
Every callback: private chat, `from.id == chat.id`, linked `telegram_connections` row with matching Telegram user, owner role, feature flag on. Plan/start buttons: the referenced outbox row must be an alert sent to that owner. Package buttons: valid HMAC (key `PROREZ_QUICK_APPLY_SECRET`, else derived from the bot token), package owned by that user, not superseded/cancelled, revision match for binding actions. Document delivery re-checks ownership and that the artifact is still the bound version immediately before rendering. Web: `requireMutationAccess` (owner session + same-origin) on every action and on the open route. Revoked pairing → coordinator stops sending for that package.

## Device handoff findings (E2/E3)
- A bot receives no device information with a callback (only user, chat and message). Device-specific continuation cannot be promised.
- URL buttons: desktop clients and Telegram Web open the system browser / a new tab; Android and iOS open links in the in-app browser or the external browser depending on the user's Telegram setting (Android: Chat Settings → In-App Browser / Windowed mode; iOS: Data and Storage → Web Browser → Open Links In). Not verified on real devices in M19.
- Implemented: "Continue on desktop" records `handoff.continueOn = desktop` and sends the Studio link; the link carries **no token** — it works only where the owner is signed in, so no continuation token was needed.
- Option for later (not built): `login_url` buttons (Telegram-signed login for a domain linked to the bot via BotFather) could sign the owner in on the tapping device. It is a new authentication path and needs a security review and owner decision.

## Personal data
No document content, tokens or PII in callback data or logs. PDFs are rendered on demand and sent only to the linked private chat; no permanent URLs; nothing written to Git. Telegram retains sent files on its servers under Telegram's policy — hence document sending is off by default (`sendDocuments`), per-tap otherwise.
