# Telegram messaging audit (2026-12-13)

Audit and design only. Nothing here changes the bot, and no second bot exists.

**Evidence labels:**
- **Measured** `[V]`: offline counts from `tests/db/m19-quick-apply.db.test.ts` § "message audit (recorder)". The test drives the real update handler, outbox, Studio worker and package coordinator through a recorder at the transport boundary (`lib/telegram/recorder.ts`). The recorder keeps no text, chat ids or tokens, and nothing reaches Telegram.
- **Source-derived** `[I]`: read from code, not executed.
- **Production** `[V]`: read-only aggregate of `notification_outbox` over the last 30 days. No content was read.

## 1. Every code path that talks to Telegram

All Telegram requests go through one transport, `lib/telegram/api.ts` (`createTelegramApi`). It makes six calls: `getUpdates`, `sendMessage`, `editMessageText`, `sendDocument`, `answerCallbackQuery`, `getMe`. There is no `deleteMessage` and no `disable_notification`, so every new message and document can ring the phone.

| Path | Operation | Through the durable outbox? |
|---|---|---|
| `lib/telegram/outbox.ts` `deliverNotifications` | `sendMessage` for every queued type; `sendDocument` for `package_document` (rendered just before sending) | Is the outbox: leases, 6 attempts, backoff, 429 pause, dedupe key |
| `lib/telegram/alerts.ts` `enqueueJobNotifications` | Queues per-job alerts (best, transferable, stretch, internship) and daily/weekly digests | Yes. Quiet hours and pause apply |
| `lib/telegram/commands.ts` command replies | Queues `command_reply` (dedupe `telegram-update:<id>`) | Yes. Bypasses quiet hours |
| `lib/telegram/commands.ts` link/unlink | **Direct `api.send`** | **No** (best-effort) |
| `lib/telegram/commands.ts` `answerJobCallback` | `answerCallbackQuery` (toast) + optional `command_reply` (Why this matches) | Reply yes, toast direct |
| `lib/quick-apply/telegram.ts` `answerQuickApplyCallback` | Toast + optional `command_reply`, or the first `package_progress` | Yes (toast direct) |
| `lib/quick-apply/telegram.ts` `notify` (coordinator, every 5 s) | **`editMessageText`** of the progress message when its text or keyboard hash changes. Queues `package_ready` once per package, and `package_document` when auto-send is on | Edits direct (best effort); ready notice yes |
| `lib/projects/notify.ts` | Queues 9 `project_*` event types (Project Builder) | Yes |
| `app/notifications/actions.ts` | Queues `test` (rate-limited 1/min) | Yes |

**Delivery guarantees** `[I]`:
- The outbox is at-least-once. If Telegram accepted a message but the response was lost (timeout), the retry sends it again; a dedupe key prevents re-queueing, not re-delivery.
- Updates are deduplicated (`telegram_processed_updates`), so a replayed callback is ignored. Measured: a double tap creates one package.

## 2. Counts per interaction

Columns:
- **New:** user-visible new messages; may notify the phone.
- **Edit:** in-place edits; no notification.
- **Doc:** document messages; new, may notify.
- **Toast:** `answerCallbackQuery`; no chat message, no notification.

API requests = new + edit + doc + toast.

| Interaction | New | Edit | Doc | Toast | Basis |
|---|---:|---:|---:|---:|---|
| New job discovered (instant alert) | 1 per qualifying job | 0 | 0 | 0 | source; production 5 alerts / 30 days |
| Daily / weekly digest | 1 each | 0 | 0 | 0 | source; production 1 / 30 days |
| Open job details ("View job") | 0 (URL button opens the browser) | 0 | 0 | 0 | source |
| Save / Dismiss | 0 | 0 | 0 | 1 | source |
| Why this matches | 1 | 0 | 0 | 1 | source |
| Tap Quick Apply (plan) | 1 | 0 | 0 | 1 | measured B1 |
| Start (résumé only, or + letter) | 1 (progress message) | 0 | 0 | 1 | measured B2/E2 |
| Résumé generation starts | 0 | 0–1 | 0 | 0 | source (seen only if a pass lands while running) |
| Résumé generation completes | 0 | 1 | 0 | 0 | source |
| ATS interpretation completes | 0 | 0 (same stage as the hiring-manager review) | 0 | 0 | source |
| Hiring-manager critique completes → package ready | 1 (ready notice) | 1 | 0 | 0 | measured B3: 1 new, ≥1 edit |
| Résumé PDF delivered, on request | 0 | 0 | 1 (2 with letter) | 1 | measured B4 |
| Résumé PDF delivered, automatic (`sendDocuments`, default **off**) | 0 | 0 | 1–2 | 0 | measured E3 |
| User requests improvements | Telegram offers only whole-package **Regenerate**: 2 new (confirm prompt, new progress) | 0 | 0 | 2 | measured D1–D2. Targeted revisions are web-only |
| Revised résumé delivered | 1 (new ready notice) | ≥1 | 0 (PDFs on request) | 0 | measured D3 |
| Cover letter generation | 0 | 1–3 | 0 | 0 | measured E3 (2 edits total, both stages) |
| Cover letter critique | 0 | 1–3 | 0 | 0 | same |
| Complete package delivered | 1 | ≥2 | 0 (2 if auto) | 0 | measured E3: 1 new, 2 edits, 2 docs |
| Approve documents | 1 (status reply) | 0 | 0 | 1 | measured F1 |
| Autofill handoff ("Open employer application") | 1 (handoff message with the URL button) | 0 | 0 | 1 | measured F2. The extension itself sends nothing to Telegram |
| Continue on desktop | 1 | 0 | 0 | 1 | source |
| Mark submitted ("I submitted it" + confirm) | 1 (confirm prompt) | 0 | 0 | 2 | measured F3–F4 |
| Application status changes (web tracker) | 0 | 0 | 0 | 0 | source: no notification path |
| Generation failure | 1 (failure notice) | 1 | 0 | 0 | measured G2 |
| Automatic retry | none: Studio stages are never retried automatically (`attempts: 1`); outbox delivery retries are invisible unless at-least-once duplicates | – | – | – | source + K4 test |
| Owner's retry, then success | 0 | 1 | 0 | 1 | measured G3–G4 |
| Cancel while preparing | 0 | **0** | 0 | 1 | measured X2–X3 |
| Project Builder events (9 types) | 1 each | 0 | 0 | 0 | source; production 17 / 30 days |
| Link / unlink, commands (/status etc.) | 1 each | 0 | 0 | 0 | source |

**Production, 30 days:** 54 messages sent on 5 active days (max 25 in a day, median 5).
- Command replies: 19
- Project Builder: 17
- Job alerts: 5, plus 1 digest
- Quick Apply: 3 progress, 2 ready, 4 documents
- Test notifications: 3

So far, discovery is not the main source of volume.

## 3. Workflow traces

"Notifying" means new messages and documents. Edits and toasts don't notify.

| Trace | Chronology | New + doc (notifying) | Edits | Toasts |
|---|---|---|---|---|
| **A** Job alert only | alert | 1 per job (0 when below threshold; deferred in quiet hours) + digests | 0 | 0 |
| **B** Alert → Quick Apply → résumé → PDF | alert · plan · progress · ready · PDF | **5** (4 + 1 doc) | 1 measured, ≤ 4 source-derived | 3 |
| **C** Generation → ATS → hiring-manager review → delivery | progress · ready | 2 | 1–4 | 0 |
| **D** … → regenerate → revised document | confirm prompt · new progress · new ready | 3 | 1–4 | 2 |
| **E** Full package (résumé + letter) | alert · plan · progress · ready (+2 auto PDFs) | 4 (6 with auto PDFs) | 2 measured, ≤ 8 source-derived | 2 |
| **F** Approve → handoff → submission | status reply · handoff · confirm prompt | 3 | 0 | 4 |
| **G** Failure → owner's retry | failure notice; success shown by an edit only | 1 | 2 | 1 |

**Whole journey**, alert to recorded submission (B + F): **8 notifying messages, 7 toasts, 1–4 edits**. With a cover letter and auto PDFs: **9–10**.
- **Actionable:** alert, plan, ready notice, handoff and confirm prompts (they carry buttons).
- **Informational:** the progress message (it has Status/Cancel), approve status reply and PDF captions.

## 4. Inefficiencies and defects found

1. **Duplicate panel:** at ready, the edited progress message and the new ready notice carry the **same keyboard**. Two live panels for one package.
2. **Approve, handoff and submit post new messages** instead of updating the panel (F: 3 new messages).
3. **Cancel leaves a stale panel:** the progress message still says "Preparing" with a Cancel button (measured X3: 0 edits). The coordinator ignores cancelled packages.
4. **Submission leaves stale panels:** the ready/handoff messages keep "I submitted it" and "Approve" buttons. They fail safely ("This package was…") but they are clutter.
5. **Success after a retry is silent:** `readyNotifiedRevision` was set by the failure notice, so the eventual ready state is only an edit. Edits don't notify, so the owner may never notice (measured G4).
6. **Every message notifies:** `disable_notification` is never used, not even for the plan, the progress message or the PDF captions.
7. **Regenerate after superseding** leaves the old package's panel and ready notice in the chat. They answer "replaced" when tapped.
8. **Link/unlink replies bypass the outbox:** no retry or 429 handling (minor).
9. **At-least-once delivery:** a timeout after Telegram accepted a message re-sends it on retry. Rare; not observed.
10. **Undercounted edits:** the offline harness completes each stage between coordinator passes, so the edits measured are a minimum. Production passes every 5 s can show "running" states (bounded by distinct stage states, ≤ 4 résumé-only and ≤ 8 with a letter).

## 5. Options

| | A. Current single bot | **B. Optimized single bot** (proposed) | C. Two bots (Discovery + Application Studio) |
|---|---|---|---|
| Notifying messages, alert → submission | 8 (9–10 with letter + auto PDFs) **observed/source** | **3** + PDFs requested: alert, plan/panel, one "ready" ping **proposed** | Same as B in bot 2, plus 1 hand-off message in bot 2 **proposed** |
| Edits per workflow | 1–8 | 4–12 (the panel also absorbs approve, handoff and submit states) | same as B |
| Conversation organization | Interleaved alerts, replies, panels | One panel per package, alerts stay as is | Discovery and applications in separate chats; can be **muted separately** |
| Implementation | – | ~2–3 days; no migration (`progressMessageId` exists; add `deleteMessage` + `disable_notification` to the transport) | ~6–9 days + migration (a connection per bot), second token, second polling lease, routing, cross-bot hand-off tokens |
| Security | Current: signed, revision-bound callbacks; owner-linked chat | Same model | New surface: the cross-bot hand-off must be a single-use, expiring token bound to the Telegram user. Bot 2 cannot see or edit bot 1's messages |
| Reliability | Proven (M19 tests) | Same outbox and coordinator | Two pollers and two delivery queues. A failure in one bot hides state from the other |
| Maintenance | Low | Low | Two bots to configure, link, revoke and monitor |
| Quick Apply scale (many packages) | Messages pile up | One panel per package; concurrent packages stay distinct | Same as B, in its own chat |
| M20 compatibility | Handoff message carries the employer link | Panel gains "Continue in browser (Autofill)" and auth states (§7) | Same as B, in bot 2 |

**Telegram facts behind Option C** `[R]` (Bot API behavior as documented, not re-checked live this session):
- A bot cannot message a user until that user has started it, so the owner must `/start` and link both bots.
- A deep link `t.me/<bot>?start=<param>` carries ≤ 64 characters of `[A-Za-z0-9_-]`. Only an opaque, single-use, expiring token may go there: no ids of jobs or packages, and no state.
- A bot can edit or delete only its own messages, and callback buttons reach only the bot that sent them. A discovery alert can therefore offer Quick Apply only as a URL button into bot 2.
- Each bot polls with its own token (one `getUpdates` consumer per token).

## 6. Recommendation and proposed message budget

**Recommendation: Option B.** It cuts the notifying messages of a full journey from 8 to about 3 with no new infrastructure, and fixes defects 1–7. Discovery volume is currently low (6 of 54 messages in 30 days). The strongest argument for C, muting discovery separately from applications, can be revisited if alert volume grows. If it is ever built, C should reuse B's panel unchanged.

**Proposed budget (B)**, per package:
- 1 alert. Unchanged; digest behavior unchanged.
- 1 **application panel**: the plan message, edited in place through every later state. These are: preparing (stages), ready, approved, handoff (employer link button), authentication or human action needed (§7), submitted, cancelled, failed and retrying. It is sent with `disable_notification` while preparing.
- **1 notifying "ready" ping** (or "failed", or "ready after retry"). It is a short new message that points to the panel; the old progress copy is deleted (`deleteMessage`) so the chat holds one panel.
- 0–2 documents, only on request or with the auto-send preference.
- Approve, handoff, confirm prompts and submission become **panel edits**, with confirmation as a two-step keyboard on the same message.
- Toasts unchanged: they are the acknowledgement and never notify.
- Critical failures still produce a notifying message. Approval and the human submission step are unchanged.

**Implementation plan (B)**, ~2–3 days, no model calls:
1. Transport: `deleteMessage` and a `silent` flag.
2. `runQuickApplyAction`: package replies become panel edits.
3. The coordinator edits cancelled and submitted panels (defects 3, 4).
4. A ready notice once per *outcome* (fixes 5).
5. Recorder-based tests asserting the budget above.

Restarts are needed for the worker only; there is no migration.

## 7. Authentication states in the panel

See `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md`. The panel line changes in place:
- "Sign-in required on the employer site"
- "Account registration required (you create it)"
- "Email / MFA verification required"
- "Human check required"
- "Form ready"
- "Review the filled form"
- "Recorded as submitted"

Only a state that needs the owner, after the owner chose to be told, sends one notifying ping. Verification codes, passwords and cookies never pass through Telegram or ProRez.

## 8. Option B implemented (2026-12-14) `[V]` offline, behind `PROREZ_TELEGRAM_PANEL=v2` (off)

The owner approved Option B. It is off by default; with the flag unset the behaviour is byte-for-byte the measured baseline above, and the legacy tests are unchanged.

**What v2 does** (`lib/quick-apply/telegram.ts` `applyPanelV2` and `notifyV2`; `lib/telegram/api.ts` `silent` and `isMessageGone`; `lib/telegram/outbox.ts` `silent` payload):

| Step | v2 behaviour |
|---|---|
| Quick Apply tap on an alert | The plan arrives as one **silent** new message. The alert itself is never edited. |
| Start (or Regenerate → Yes) | The tapped message **becomes the application panel** (`progressMessageId`). On regeneration the panel moves to the new package. |
| Background progress | The panel is edited in place when its content hash changes. Edits never notify. |
| Ready, or failed | **One notifying line**: "Ready for your review: …" or "Needs your attention: …". Scores, ATS, hiring-manager and letter results stay in the panel. The key carries the retry count, so a success after a retry is announced (this was the legacy bug). |
| PDFs (auto or on request) | Sent with `disable_notification`. |
| Approve, open employer, I submitted it, confirm, status, retry, cancel | The panel is redrawn in place. Temporary views (employer handoff, desktop) get a "‹ Back to application" button. Cancelled and submitted panels keep no action buttons. |
| Panel deleted or too old to edit | It is forgotten. One **silent** replacement is sent, or the outcome message becomes the panel if it is due anyway. |
| Worker restart | The panel id and content hash are in the database; a new coordinator edits the same message and repeats nothing. |
| Two applications | One panel each. A tap edits only the message it came from and acts only on its signed package. |
| Every actionable tap | Re-checks the owner, the private chat, the signature, the package revision (stale buttons are refused and the panel is redrawn) and the approval state, through the unchanged `resolveQuickApplyCallback` and `runQuickApplyAction`. |

**Measured, offline:** `tests/db/m19-quick-apply.db.test.ts` "Telegram panel v2 (Option B)", 7 tests, with a fake chat and the recorder. There were no Telegram API calls and no model calls.

| Workflow | Before: notifying messages | v2: notifying | v2: new / edits / silent PDFs |
|---|---|---|---|
| Plan → start → ready (+ PDFs) → approve → employer → submitted | 8 (plus the alert) | **1** (plus the alert) | 2 new (plan→panel, ready line) / 8 edits / 2 PDFs |
| Failure → retry → success | 3, and the success was **never** announced | **2** (failed, then ready) | 2 new / 4 edits |
| Cancel while preparing | 1 | **0** after the start | 0 new / 1 edit |
| Panel deleted during preparation | — | **1** (the outcome message becomes the panel) | 1 new |
| Two concurrent applications | — | **2** (one ready line each) | separate panels |

So a normal journey is the alert, the ready line, and a blocker or submission notice only when one happens. That is within the approved budget of about 3.

**Not done:**
- `[P]` Turning v2 on in production (the owner sets `PROREZ_TELEGRAM_PANEL=v2` and restarts the worker).
- `[P]` A live check with one real application.
- Job alerts are unchanged (one notifying message each).
- Authentication blockers use the same ping path (§7, `lib/quick-apply/assist.ts`).
