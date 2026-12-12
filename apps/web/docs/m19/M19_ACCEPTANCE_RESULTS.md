# M19 — Acceptance results

## Release
- Code on `main`: `c6a0b03` (M19), `b1275d4` (Windows matcher fix, orphaned-run adoption, approval race), `f5f52cb` (letter staleness reason, M18 smoke record), `6262774` (gap text), `a2223cd` (reuse the current letter), `21ae96d` (reuse-aware telemetry).
- Production migration `20270115000000_m19_quick_apply` applied 2026-12-12 (UTC; evening of 2026-12-11 local) after a verified backup (below).
- `PROREZ_QUICK_APPLY=on` in `.env.supabase.local`; dedicated `PROREZ_QUICK_APPLY_SECRET` (32 random bytes) in `.env.worker.local` (git-ignored, never printed).
- One worker (`npm run worker:cloud`), Studio lane singleton held, Telegram polling lease held by it, Quick Apply coordinator running (5 s).

## Backup and migration
| Check | Result |
|---|---|
| Backup | `D:\Side Projects\ProRez\backups\prorez-pre-m19-20261211\prorez.dump` (+ inventory JSON), sha256 `7cd6b1ac…`, made by `db:maintenance backup` (pg_dump, exported snapshot) |
| Integrity | Restored into a fresh local database (`prorez_m19_restore`). Tables, row counts, 393 constraints, 224 indexes and 21 migrations are identical to the inventory. The tool's own constraint comparison fails only because PostgreSQL 18+ lists NOT NULL constraints in `pg_constraint` (local 19 vs production 17); with those excluded, all 393 match. |
| Rehearsal on the restored production copy | `migrate status`: only M19 pending; `migrate deploy` OK; drift: only the known M16 composite-FK differences; migration only adds (20 constraints, 5 indexes, the widened outbox CHECK); rollback SQL returns the schema exactly to the backup state; re-apply OK |
| Production | `migrate status`: only M19 pending → `migrate deploy` → "up to date". M16 composite FKs unchanged; RLS on every table, no browser-role access (`db:maintenance harden DIRECT_URL` check) |

## Offline
| Suite | Result |
|---|---|
| Unit (`npm test`) | 1317/1318 (1 known M16i timeout under load) + new `windows-os.test.ts` (3) and `letter-stale.test.ts` (3) |
| M19 DB suite | 16/16, including new crash-window adoption, approval race and letter reuse tests |
| Full DB suite (before the review fixes) | 309 pass / 5 skipped / 0 fail |
| tsc / eslint | clean (except git-ignored private scripts) |

## Live acceptance (2026-12-12, production bot and worker)
Owner button taps were fed into the production update handler (`handleTelegramUpdate` → `answerQuickApplyCallback`) as the linked private chat, using negative update ids so they could never collide with or skip real updates. Every reply, progress edit and PDF went to the owner's real private chat through the outbox and the running worker. **Physical taps in a Telegram client were not part of this run.** No employer application was submitted.

### Scenario A: strong match (AlayaCare, Intern – Fullstack Developer, Python)
| Step | Result |
|---|---|
| Alert → Quick Apply plan | Accurate plan; no eligibility concerns (the posting has none); default résumé-only (no letter requested) |
| Résumé + cover letter, tapped twice at once | One "Started", one "Already prepared — showing it"; 1 package, 1 generation run |
| Acknowledgement | 5.8 s (callback answered after the package is created over remote round trips; Telegram shows a spinner until then) |
| Progress | One message (id recorded), edited in place as stages changed |
| Résumé / review / letter / letter review | All succeeded; résumé v1 `res-73f8951e…` (hash `8dcce2fe…`), letter v1 `cl-2929e979…` written for it |
| Ready notice | 6 min 35 s after the tap: qualification match 29 % (provisional), HM 70 % (ready after fixes), letter 79 %, no blocking issues, gaps listed, internal-estimate disclaimer |
| Send PDFs | 2 PDFs delivered in 3 s; a second tap within 10 min is de-duplicated |
| Approve | Approved; `approved_resume_id/hash` = the bound artifact and its content hash; letter bound; event `package_approved` |
| Employer handoff | Message with the verified posting URL button and "I submitted it"; event `employer_application_opened` (observed); application `not_submitted` |

### Scenario B: stretch (Capital One, Intern – Data Scientist)
| Check | Result |
|---|---|
| Generation despite low fit | Yes; reviewable after 7 min 21 s |
| Scores / gaps | Qualification 48 %, HM 70 %, letter 80 %; gaps listed with their reasons |
| Unsupported claims | 0 blocking fact-guard issues in the résumé |
| Blocking/confirmation before approval | 1 cover-letter statement needs confirmation → Approve refused with that reason; nothing approved (not even the résumé in the Studio) |
| Eligibility | The posting contains no authorization, citizenship, enrolment or relocation statements; none were invented |

### Scenario C: reuse and duplicate prevention
| Check | Result |
|---|---|
| Plan + 3 start variants on A's alert again | All return the existing package; 0 new runs, packages, applications or artifacts |
| Reuse draft with letter (Affirm, web entry point) | Ready in 3.7 s with **0 model calls**: bound résumé v3 + letter v2 (written for v3) and their current reviews (41 / 72 / 83). This exposed and fixed a gap: reuse previously ignored the existing letter and would have generated a new one. |
| Explicit regeneration | "Regenerate…" only asks for confirmation; 0 runs created |
| Stale approval | Approved, then a Studio change (restore of an older version as v4) → approval withdrawn (`package_approval_invalidated`), scores shown as not assessed for v4, old Approve refused ("documents changed"); current Approve refused (letter written for v3) |
| Cancellation | Started then cancelled: package cancelled, its run stopped 4.6 s after the worker had started it (best-effort cancel of a running task; queued cancel is covered by the DB test); event `package_cancelled` |

### Existing behaviour
`/status` answered by the new worker through the real bot. Existing alerts keep View/Apply/Save/Dismiss/Why (now with Quick Apply first). A new technical-internship alert was not observed during the test window; that path is covered by `tests/db/telegram-technical-internships.db.test.ts`.

### Usage and latency (production Codex `gpt-6.2-sol` medium, subscription)
| Package | Model calls | Input | Output | Reasoning | Time to first résumé | Time to reviewable |
|---|---|---|---|---|---|---|
| A (résumé + letter) | 5 (generation 1, separate critique 2, letter 1, letter review 1) | 96,207 | 15,420 | 3,723 | ~1 min 40 s | 6 min 35 s |
| B (résumé + letter) | 5 | 96,854 | 14,552 | 3,538 | ~1 min 30 s | 7 min 21 s |
| C reuse (Affirm) | 0 | 0 | 0 | 0 | — | 3.7 s |
Stage times include queueing on the single Studio lane (the letter waits for the résumé review). Raw tokens are not subscription-quota percentages.

### Documents
PDFs were sent to the private chat (rendered on demand, not stored). Artifacts are in the Studio: A résumé `res-73f8951e…` / letter `cl-2929e979…`; B résumé `res-73a5ff2f…` / letter `cl-aa9df8a1…`. M18 smoke drafts: `D:\Side Projects\ProRez\deliverables\m18-smoke-2026-12-11-v2\`.

## Device continuation
| Path | Result |
|---|---|
| Telegram → ProRez link | **Not available in this deployment**: `PROREZ_PUBLIC_URL` is empty and the web app listens on `127.0.0.1:3000`, so messages carry no "Review in ProRez" button (by design the code omits it). "Continue on desktop" tells the owner to open ProRez on the computer. |
| Unauthenticated continuation | Verified: the package page and the employer-open route redirect to `/login?next=<same page>` and record nothing |
| Signed-in desktop continuation | Not verified (requires the owner's browser session); the page data was verified through the same loader |
| Telegram Desktop / Android / iOS / Web | **Blocked**: no physical device test was run. Behaviour is documented from Telegram documentation only. |
| Employer URL button | Accepted by Telegram (message delivered); where it opens on each client was not verified |

## Bounded concurrency experiment (outside the worker)
Simultaneous CLI runs of the production letter writer (Codex `gpt-6.2-sol` medium, subscription, CL-B v2) on identical, immutable inputs (résumé `8dcce2fe…`, evidence `fa9c6a6d…`). Nothing was written to the database. Private script and raw results: `docs/m16/m16j/private/m19/` (git-ignored).

| N in parallel | Wall clock | Overlap (sum of run times ÷ wall) | Successes | Errors | Input / output tokens per run |
|---|---|---|---|---|---|
| 1 | 35.3 s | 1.00 | 1/1 | 0 | 22,238 / 1,916 |
| 2 | 19.0 s | 1.91 | 2/2 | 0 | 22,238 / 1,070–1,208 |
| 3 | 26.2 s | 2.46 | 3/3 | 0 | 22,238 / 935–1,914 |
| Cancel probe (N = 2, one aborted at 5 s) | 15.4 s | — | survivor ok | aborted one reports "Cancelled" | — |

Findings:
- Codex really ran 2–3 letters concurrently (all started within 30 ms, true overlap), with no provider errors and no subscription-limit response in this short burst. Per-run latency varies so much (16–35 s for the same input) that the experiment cannot show a speed-up or slowdown; a 3-call burst says nothing about sustained quota use.
- Cancelling one run did not affect the other.
- Output: all runs returned valid structured letters (3–4 paragraphs). Quality was **not** compared: the script's word counter was broken (it joined paragraph objects), and no reviewer was run.
- **Not tested**: worker lease safety, duplicate execution and version binding under concurrency. The Studio lane is a single advisory lock by design, so concurrent tasks would need a new multi-slot lane, which is a design change.
- **Decision: production stays sequential.** Concurrency is feasible at the provider level, but the gain inside a package is small: only the HM critique and the letter could overlap, saving roughly 1–2 min out of about 7. It would need lane changes plus a sustained-quota test.
