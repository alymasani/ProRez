# Auto Apply audit

Date: 2026-12-24 · Base: `main` at `0079664` · Read-only audit. No application was submitted, no flag or production row was changed, and no model was called.

Paths are relative to `apps/web/`. Evidence labels: **[src]** read in source · **[run]** observed in a test or probe run for this audit · **[db]** read-only production query · **[inf]** inference, not demonstrated.

## 1. Executive summary

**Auto Apply does not work today, and turning on its flags would not make it work.** Three things are true at once:

1. **The chain is broken in the middle.** Nothing in the running product inspects an employer form and builds the package you would approve. `runPackagePortalPreflight`, `buildApplicationSnapshot` and `saveApplicationSnapshot` are called only from tests [src]. Production has 14 packages and none has M21 data [db]. With both flags on, Telegram would never show the "Everything looks good" button.
2. **The execution half is unsafe.** The extension does not submit what was approved. It works out the answers again at execution time and never compares them with the approved snapshot. In a real-Chromium test with synthetic data, the snapshot approved first name "Sam", the form received "CHANGED", a new required question was left blank, and ProRez recorded a verified submission [run].
3. **It would rarely apply to your jobs.** Automatic submission covers Greenhouse and Ashby hosted pages only. 1 of your 14 packages and 0 of your 15 alerted jobs are on such a page [db]. Of the 6 live forms scanned in Stage 1, only 1 could reach "ready for approval", even with a complete synthetic profile [run].

What is solid: Quick Apply document preparation, document version binding and hashing, extension pairing and its API security, the read-only scanner, and the design of the authorization record. Those are worth keeping.

**Keep `PROREZ_M21_AUTHORIZED_APPLY` and `PROREZ_M21_AUTO_SUBMIT` off** until milestones A1 to A4 (section 10) pass.

### Corrections to earlier reports

| Earlier claim | Finding |
|---|---|
| M21 is "`[V]` verified via connected E2E DB (9/9) and Chromium extension E2E (10/10)" (`context/STATE.md`) | Those tests build the snapshot by hand from a hard-coded field list. The step that should produce it does not exist in the product. The 10/10 run *skips* the M21 dispatcher test, which needs special flags. |
| Post-approval question changes, navigation and revocation are "verified" (`M21_FOUNDATION.md`) | Verified in `executeAuthorizedSubmission`, which has no production caller. The extension path that would really run lacks the new-question check. |
| "0 DB queries when OFF" | The listing makes none, but device authentication runs first: one read and usually one write per poll (`lib/autofill/service.ts:97-109`). An extension is polling production now [db]. |
| M20 live Stage 2 is pending; "no live fields have been filled" | It happened on 2026-12-18: two sessions on the live Affirm form, 7 fields filled and the résumé attached, not submitted [db]. |

## 2. Baseline

| Item | State |
|---|---|
| Branch | `main`, clean, equal to `origin/main` |
| Flags on | `PROREZ_QUICK_APPLY`, `PROREZ_TELEGRAM_PANEL=v2`, `PROREZ_EXTENSION_IDS` |
| Flags unset | `PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT`, `PROREZ_M21_AUTO_SUBMIT_PROVIDERS`, `PROREZ_AUTOFILL_RESOLVER`, `PROREZ_AUTOFILL_AI_FALLBACK`, `PROREZ_AUTOFILL_WORK_AUTH` |
| Migrations | 29 applied; Auto Apply needs none for its current design (state is in `application_packages.handoff.m21`) |
| Packages | 10 ready for review, 2 approved, 1 preparing, 1 cancelled; 0 submitted by ProRez |
| Autofill sessions | 2, both Affirm on Greenhouse, 2026-12-18 |
| Answer Bank / mappings | 2 confirmed and 4 pending answers; 0 field mappings |
| Application Profile | Name, contact, location, links, relocation, referral source and 4 work-authorization entries set; preferred name, portfolio and current employer empty |
| Built extension | `extension/dist` is from 2026-12-18. `content.js` differs from a fresh build; the background worker is identical |
| Installed extension | The paired device was used on the day of the audit with no open session, so its background poller is running. **Which browser and which exact build could not be confirmed.** |

## 3. Execution flow as it really is

```mermaid
flowchart TD
  A[Quick Apply request<br/>Telegram or web] -->|works, live| B[Résumé, letter, reviews]
  B -->|works, live| C[Review documents]
  C -->|tap 1: Approve package| D[Documents approved, PDFs prepared]
  D -.->|MISSING: no production caller| E[Inspect employer form]
  E -.->|MISSING: no production caller| F[Build and save snapshot]
  F -.->|tap 2, Telegram only, flag off| G[Authorize exact snapshot]
  G -.->|flag off| H[Extension polls and claims]
  H --> I[Open tab, rescan,<br/>re-resolve answers]
  I -->|approved snapshot is NOT compared| J[Fill and attach]
  J -->|fill failures ignored| K[Click first submit button]
  K --> L[Look for confirmation, 12 s]
  L --> M[Record outcome]
  M -.->|no message on success or not_submitted| N[Telegram]
```

Dotted lines are missing or disabled. Everything from H onward has only run against one synthetic page.

## 4. Feature matrix

Statuses are the ones you defined.

### Preparation

| Feature | Status | Evidence |
|---|---|---|
| Quick Apply request | **Production ready** | `lib/quick-apply/service.ts:67`; 14 production packages [db] |
| Résumé, letter and reviews | **Production ready** | 13 packages became ready; median 6 min, maximum 22 min [db] |
| Exact version and hash binding | **Verified against a live portal** | `service.ts:502-548`, `lib/autofill/service.ts` `verifyApproval`; used in the Affirm session |
| Automatic PDF after approval | **Integrated but unverified** at volume | `lib/quick-apply/pdf-prep.ts:235`; errors are swallowed (`telegram.ts:124`) |
| Portal identification from job URL | **Partially implemented** | Hosted URLs only (`lib/autofill/binding.ts:16`). 32 of 73 Greenhouse jobs use an employer's own URL and cannot be bound [db] |
| Form inspection before approval | **Implemented but not integrated** | `m21/preflight.ts:314`; test callers only |
| Closed-posting detection on the live page | **Implemented but not integrated** | `closedSignals` is an input nobody supplies |
| Conditional questions | **Partially implemented** | A change is noticed (`formChanged`) and shown to a person; the dispatcher ignores it |
| Multi-page forms | **Not implemented** | Detected only (`lib/autofill/structure.ts:20`); nothing moves to the next page |
| Deterministic answers | **Verified against a live portal**, limited | Affirm: 7 to 9 of 18 to 20 fields resolved, 8 abstained, 2 sensitive [db] |
| Resolver v2 (semantic, mappings, AI) | **Verified offline** | Off; 0 production mappings |
| Unanswerable questions detected | **Verified offline** | Abstention is sound in the resolver |
| Owner answers inside the review | **Not implemented** | Telegram lists unresolved questions but cannot take an answer; the snapshot is never rebuilt |

### Approval

| Feature | Status | Evidence |
|---|---|---|
| Document approval | **Production ready** | 2 packages hold an approval [db] |
| Complete-application approval, Telegram | **Implemented but not integrated** | Button exists (`messages.ts:200`) but needs a snapshot nobody creates |
| Complete-application approval, web | **Not implemented** in the interface | Server action exists (`quick-apply-actions.ts:53`); no component renders it or shows the answers |
| One approval | **Not implemented** | Two taps: "Approve package", then "Everything looks good". Authorization requires prior document approval (`snapshot.ts:625`) |
| Every material answer shown | **Partially implemented** | Routine answers are cut to 8 lines, 50/60 characters (`review.ts:13,54`); consents to 4; unresolved questions to 4 |
| Approval withdrawn when documents change | **Verified offline** | `service.ts:266`, DB tests |
| Approval withdrawn when answers change | **Not implemented** | Profile and Answer Bank edits do not touch the authorization [run] |
| Consent accepted by approval | **Not implemented** | `explicitly_accepted` is declared at `snapshot.ts:47` and set nowhere |

### Chrome execution

| Feature | Status | Evidence |
|---|---|---|
| Poll, claim, single use | **Verified offline** | `m21/dispatch.ts`; concurrent claims tested in the database |
| Alarm-driven background run | **Integrated but unverified** | `service-worker.ts:462-466`. The test presses "poll now" and never waits for an alarm |
| Opening its own background tab | **Integrated but unverified** | The test opens the employer tab first, so this branch never runs |
| Minimised Chrome, throttled tab | **Integrated but unverified** | Test is headless Chromium |
| Chrome closed, PC asleep or offline | **Not implemented** | Work waits, then the approval expires after 24 h with no message |
| Existing sign-ins and password manager | **Partially implemented** | Uses your normal profile, so sessions are shared; no sign-in flow is supported |
| Text, native select, radio | **Verified against a live portal** (text) / **Verified offline** (others) | `widgets.ts:192` |
| Greenhouse dropdowns | **Partially implemented** | 2 dropdowns failed live (`option_missing`) in both sessions, including after the fix [db] |
| Checkboxes, dates, styled Yes/No | **Not implemented** | `widgets.ts:220`, `structure.ts:8-10` |
| File upload | **Verified against a live portal**, once | "selected" on Affirm; whether the site accepted the file was not confirmed |
| CAPTCHA, MFA, sign-in detection | **Verified offline** | `lib/autofill/access.ts`; never bypassed. Not re-checked after the click |

### Submission and after

| Feature | Status | Evidence |
|---|---|---|
| Submit click | **Verified offline** on one synthetic page, **unsafe** | Section 6 |
| Outcome detection | **Partially implemented** | Wrong in 5 of 6 probe cases [run] |
| Duplicate prevention | **Partially implemented** | Strong at the claim; gaps B5 and B6 |
| Crash recovery | **Implemented but not integrated** | `reconcileInterruptedExecution` has no production caller |
| Status update after success | **Verified offline** | `dispatch.ts:347`; the result of `markSubmitted` is ignored |
| Telegram message on success | **Not implemented** | 0 messages queued and panel not marked for redraw after a recorded success [run] |
| Telegram message on "not submitted" | **Not implemented** | No branch in `dispatch.ts:347-385` |
| Telegram message when you are needed | **Integrated but unverified** | `dispatch.ts:364-384` |
| Daily limit on submissions | **Not implemented** | The target of 10 is an unused constant (`m21/config.ts:58`) |

## 5. Portal compatibility

V = verified live · O = verified offline only · P = partial · – = none

| Portal | Open jobs [db] | Discover form | Authenticate | Detect questions | Fill | Upload | Multi-page | Submit | Verify | Recover |
|---|---:|---|---|---|---|---|---|---|---|---|
| Greenhouse, hosted | 25 | V | not needed | V | P (Affirm) | P (Affirm, "selected") | – | O | O, unreliable | P |
| Greenhouse, employer site | 20 | – | – | – | – | – | – | – | – | – |
| Ashby | 18 | V | not needed | V | O | O | – | code only | code only | P |
| Lever | 22 | V | not needed | V | O | O | – | – by design (hCaptcha) | – | – |
| Workday | 11 | – | labels only | – | – | – | – | – | – | – |
| SmartRecruiters | 33 | – | – | – | – | – | – | – | – | – |
| LinkedIn Easy Apply | 6 | – | – | – | – | – | – | – | – | – |
| Other | 1 | – | – | – | – | – | – | – | – | – |

- **Ashby:** none of the 25 stored job URLs is the `/application` page [db], and the dispatcher opens the stored URL as is. If the overview page has no form, every run ends as "needs you" [inf].
- **Your real demand:** packages are LinkedIn 6, Workday 4, Greenhouse 2 (1 bindable), Lever 1, SmartRecruiters 1. Alerted jobs are Workday 9, Lever 4, Greenhouse 1 (not bindable), SmartRecruiters 1.

### Replay of the six live Stage 1 forms through the approval gate [run]

Real field structures, a complete synthetic profile, an empty Answer Bank and resolver v1.

| Form | Fields (required) | Filled | Unanswered required | Sensitive | Unsupported required | Approvable once every ordinary question is answered? |
|---|---|---:|---:|---:|---:|---|
| Greenhouse A | 14 (11) | 6 | 6 | 1 | 7 | No |
| Greenhouse B | 18 (11) | 7 | 6 | 2 | 6 | No |
| Ashby A | 19 (14) | 7 | 4 | 7 | 1 | No |
| Ashby B | 6 (5) | 5 | 0 | 0 | 0 | **Yes** |
| Lever A | 11 (3) | 9 | 0 | 0 | 0 | No, CAPTCHA by policy |
| Lever B | 14 (7) | 5 | 2 | 6 | 0 | No |

Two rules cause most of this:
- Any sensitive field blocks approval, **even an optional one** (`preflight.ts:249`, `snapshot.ts:225`).
- Every Greenhouse dropdown whose options load on opening counts as unsupported (`structure.ts:12`), although the filler can operate them.

Resolver v2 with work authorization would remove some sensitive blocks. It would not remove the dropdown or consent blocks.

## 6. Bugs and integration failures

### Can send wrong data or misreport a submission

| # | Defect | Evidence |
|---|---|---|
| B1 | **Approved answers are not enforced.** The dispatcher fills from a fresh plan (`service-worker.ts:399-411`). The claimed snapshot's answers are not even in its type (`:308`). | [run] Approved "Sam", typed "CHANGED" |
| B2 | **New required questions do not stop submission.** The check exists only in the unused executor (`executor.ts:245`). | [run] Required question left blank, outcome "submitted" |
| B3 | **Failed fields do not stop submission.** Fill results, contamination and `formChanged` are ignored. Attachments that are pending, uncertain or already present are accepted (`:417`). | [src] |
| B4 | **False "submitted".** Confirmation is matched against page text without checking whether it was there before the click (`content.ts:223`). | [run] Rejected submission reported as verified |
| B5 | **False "not submitted", which permits a retry.** Any `role="alert"` text after the click counts as a rejection (`content.ts:235`). This risks a **duplicate application**. | [run] Cookie notice present, submission succeeded, reported "not submitted" |
| B6 | **Re-approval is possible during an unfinished attempt.** `authorizeApplicationSnapshot` does not check for the `consuming` state, and the button reappears in it (`messages.ts:200`). After a crash this risks a **duplicate application**. | [src] |
| B7 | **Wrong button.** The first enabled submit button on the page is clicked, not the form's own (`content.ts:199`). | [run] A newsletter form was submitted |

### Reliability

| # | Defect | Evidence |
|---|---|---|
| B8 | A confirmation on a new page loses the reply, so a success becomes "unknown". | [run] |
| B9 | An emailed security code requested after the click becomes "unknown" instead of "needs you". | [run] |
| B10 | A lost completion report is dropped (`service-worker.ts:361`) and the package stays `consuming` forever with no message. | [src] |
| B11 | No message on success or "not submitted". | [run], [src] |
| B12 | An approved package's panel always ends "Nothing has been sent to the employer", even when the outcome is unknown (`messages.ts:183`). | [src] |
| B13 | If `markSubmitted` fails, the package is still marked submitted (`dispatch.ts:349-362`). | [src] |
| B14 | Only the 10 least recently updated approved packages are considered (`dispatch.ts:85`), so ten idle ones would hide a new approval. | [src] |
| B15 | With auto-submit on and the provider list empty, **both** providers are enabled (`config.ts:40`). It should fail closed. | [src] |
| B16 | The dispatcher reuses an already open tab for the job, including one you are typing in (`service-worker.ts:367`). | [src] |
| B17 | Pairing lasts 30 days and does not renew (current one ends 2027-01-14). Automation would then stop silently. | [src], [db] |
| B18 | The extension describes itself as "Never submits" and has no way to pause or see Auto Apply. | [src] |

## 7. Architectural gaps

1. **No inspection job.** Reading the form needs a browser, but the only browser component runs after approval. Inspection has to be a job type of its own, before the review.
2. **Two execution paths.** The server executor has the safety checks and no caller; the extension path has the caller and lacks the checks. Tests of the first gave confidence in the second.
3. **The snapshot is a record, not an instruction.** Execution must use it as the only source of values.
4. **One-tap approval conflicts with the current policy.** Work authorization, sponsorship and consents are "you do it yourself", yet most real forms contain them. This is your decision (section 12).
5. **No heartbeat.** Nothing tells you that Chrome, the web app or the PC is unavailable. On your PC, sleep is off on mains power and 10 minutes on battery; no scheduled task or startup entry for ProRez was found.
6. **No attempt history.** One JSON value holds only the latest attempt, so past attempts live only in event text.

## 8. Tests

### Runs for this audit

| Suite | Result | What it really exercises |
|---|---|---|
| Quick Apply, autofill and Telegram unit tests | 232 / 232 | Pure logic; adapters use a fake browser driver |
| Database suite (full) | 434 passed, **1 failed**, 5 skipped | Real PostgreSQL, synthetic rows; submission is a fake adapter |
| Extension browser suite | 10 passed, 1 skipped (M21 dispatcher) | Real Chromium and extension, synthetic pages |
| M21 dispatcher, flags on | 1 / 1 | One synthetic five-field page, tab already open, manual trigger |
| Stage 1 scan suite | 11 / 11 | Synthetic copies of live form patterns, read-only |
| Audit: approved versus submitted | Defects B1, B2, B11 shown | Temporary test, removed |
| Audit: submit step, 6 pages | 1 correct, 5 wrong or unknown | Temporary probe, removed |

The database failure is `tests/db/worker-coordination.db.test.ts:155` (which worker runs Studio tasks after a lost connection), not Auto Apply. The suite ran as three parallel parts; the file then passed 9 of 9 repeats on its own. The likely cause is a race in the test: the disconnected worker may win the lock back before the standby does [inf]. It was not fixed here.

No test uses an employer site. No test runs the workflow from Quick Apply to submission. The build was not re-run.

### Missing coverage that matters

- Approved values equal submitted values; a changed form stops the run.
- The real path from Quick Apply through inspection, snapshot and approval.
- Alarm wake-up, worker suspension mid-run, Chrome restart, and the extension's own background tab.
- Ashby execution, multi-page forms, confirmation on a new page, lost completion report.
- Re-approval after an interrupted attempt.
- A Telegram message for each of the four outcomes.

## 9. Production readiness

**Not ready.** Two separate measures over 15 workflow stages, unweighted:

- *Implementation:* 0 = missing, 1 = partial or not connected, 2 = connected and doing its job.
- *Production verification:* counted only when the stage did its job in real use.

| Stage | Implementation | Real use |
|---|---:|---|
| 1 Request | 2 | Yes, repeatedly |
| 2 Documents | 2 | Yes, repeatedly |
| 3 Portal identification | 1 | Once, hosted Greenhouse |
| 4 Form inspection | 1 | No (scanner alone read 6 forms) |
| 5 Answers | 1 | Once, partial |
| 6 Complete review | 1 | No |
| 7 Single approval | 1 | No |
| 8 Dispatch | 1 | No |
| 9 Fill | 1 | Once, driven by hand |
| 10 Upload | 1 | Once, driven by hand |
| 11 Multi-page | 0 | No |
| 12 Submit | 1 | No |
| 13 Verify outcome | 1 | No |
| 14 Recover | 1 | No |
| 15 Update and notify | 1 | No |

- **Implementation: 16 of 30, about 53%.** This counts code that exists, including code that needs correcting. It is not "53% of the way there".
- **Production verification: 2 of 15 stages (13%).** Four more were touched once, by hand. **0 of the 13 stages after document generation have run unattended.**

### Efficiency at 10 applications a day

- **Model calls:** execution uses none. Preparation is normally four tasks per package (résumé, review, letter, letter review), so about 40 a day before retries. Resolver AI is off.
- **Time:** preparation runs one at a time. At the observed 6 to 22 minutes, 10 packages take roughly 1 to 4 hours, which is feasible.
- **Execution:** one application per poll, one minute apart when busy. Throughput is not the constraint.
- **Database:** an idle extension polls every 5 minutes, so up to 288 polls and about 576 small queries a day **with the feature off**. The bytes are small, but STATE reported about 1,030 application queries for a whole day, so it is worth removing.
- **Answer reuse:** works by design, but 2 confirmed answers and 0 mappings give it almost nothing to reuse.

## 10. Remaining work

**P0, before any automatic submission**
1. Submit only approved values, and stop on any difference in the form (B1, B2, B3).
2. Reliable outcome detection and the correct submit button (B4, B5, B7, B8, B9).
3. Close both duplicate-application paths and recover interrupted attempts (B5, B6, B10, B13).
4. Form inspection before review, wired into Quick Apply.
5. One approval covering documents, answers and consents, on Telegram and web, with every answer visible.
6. A Telegram message for every outcome (B11, B12).
7. Fail-closed provider list and a daily submission limit (B15).

**P1, for it to be useful**
1. Greenhouse dropdowns accepted by inspection; the two live failures diagnosed.
2. Optional sensitive fields no longer block; approved consent and work-authorization answers.
3. Answering open questions from the review, then rebuilding the snapshot.
4. Greenhouse jobs on employer sites resolved to their hosted form; Ashby application URL.
5. Availability warning, pairing renewal, automatic start (B17).
6. Checkboxes, dates and styled Yes/No controls; own tab only (B16); fair queue (B14); Auto Apply status in the extension (B18).

**P2, coverage**
1. Workday: accounts, multi-page forms, sign-in.
2. SmartRecruiters.
3. Attempt history table; polling only when enabled.
4. LinkedIn jobs redirected to a supported employer form. Automating Easy Apply itself is not recommended.

### Milestones in dependency order

| Milestone | Scope | Acceptance criteria |
|---|---|---|
| **A1 Safe execution core** | B1 to B10, B13, B15. One execution path; delete or merge the unused executor. Offline only. | Submitted values equal the approved snapshot field by field. Any added, removed or changed question, failed field or unconfirmed upload stops before the click. All six probe pages are reported correctly. An attempt interrupted at each step never submits twice. |
| **A2 Inspection and snapshot** | Extension inspection job (read-only, public form page, no applicant data), snapshot creation, rebuild on document, profile or answer change. | Requesting Quick Apply on a synthetic Greenhouse job produces a snapshot with no test helper. Closed, unsupported and sign-in pages become exceptions. Any answer change withdraws the approval. |
| **A3 One approval** | Single "Looks good / Not good" on Telegram and web, full answer list, open questions answered in place, four outcome messages. | One tap approves documents, answers and consents. Nothing is truncated without a link to the full list. Web and Telegram show the same content. Each outcome sends exactly one message. |
| **A4 Greenhouse pilot** | Dropdowns, consents, daily limit, availability warning. Live in steps, each needing your authorization: inspect only; fill without submitting; submit one while you watch; then unattended. | Inspection matches the page on 5 live forms. 3 live fills have no wrong field. 1 watched and then 3 unattended submissions are confirmed by the employer's page or email, with no duplicate and no false status. Works with Chrome minimised, after a Chrome restart, and after a missed poll. |
| **A5 Ashby and employer-hosted Greenhouse** | URL resolution, Ashby widgets, tests per portal. | The A4 criteria, per portal. |
| **A6 Volume** | Queue fairness, limits, attempt history, polling cost. | 10 a day for 5 days, no manual repair, no duplicate, no measurable egress increase over the current baseline. |
| **A7 Workday, then SmartRecruiters** | Multi-page engine, account handling by you, per-tenant differences. | Multi-page fixtures pass; the A4 steps per portal. Verification steps always come to you. |

A1 comes first because A2 and A3 make the current executor reachable. **"Approve on Telegram and put the phone away" is A4 for hosted Greenhouse jobs only.** For most jobs you are currently alerted to, it is A7.

## 11. What stays yours

CAPTCHA, MFA, account creation and emailed codes are always handed to you, and Lever stays assisted because of hCaptcha. No milestone tries to get around them, so "no interaction" will never hold for every job.

## 12. Recommended next step

**Start A1, offline, with all flags off.** Turn the defects shown here into failing tests first, beginning with "approved values equal submitted values".

Decisions needed from you before A3:

1. **Sensitive answers.** May one approval cover work-authorization, sponsorship and consent answers when each exact question and answer is shown? Recommended: yes for answers you confirmed in your profile, and for privacy or accuracy consents shown in full. Self-identification questions stay blank or "decline" only if you choose that.
2. **Portal order.** After Greenhouse and Ashby, Workday matters most for your alerts, but it is the hardest. SmartRecruiters has the most open jobs.

## 13. Limits of this audit

- No employer page was opened, so live portals may have changed since the 2026-12-13/14 scans and the 2026-12-18 fill.
- The probe pages are synthetic. They show that the logic fails under those conditions, not how often employers' pages create them.
- Ashby's page layout, the installed browser and build, and Chrome's background throttling were not tested.
