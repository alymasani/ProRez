# Telegram Quick Apply (M19)

**Source (apps/web):**
- Core: `lib/quick-apply/` (`service.ts` with `ownedPackage` and `packageView`, `callbacks.ts`, `telegram.ts`), `lib/studio/generation-request.ts`.
- UI: `components/studio/quick-apply-panel.tsx`, `app/jobs/[jobId]/apply/{quick-apply-actions.ts,open/}`.

**Status**
- `[V]` Live (`PROREZ_QUICK_APPLY=on`; the callback secret is in `.env.worker.local`).
- The coordinator runs inside the one worker, and the Studio lane is sequential. It never submits applications.

**Contract for M20:** always call `ownedPackage(db, userId, packageId)` before `packageView(db, pkg)`. Approval is withdrawn when the package revision changes.

- `[V]` **2026-12-14 Telegram Option B (panel v2) activated in production (`PROREZ_TELEGRAM_PANEL=v2`):** single bot, one persistent panel per application edited in place (`applyPanelV2`, `notifyV2`), silent routine updates and PDFs, one notifying line per outcome (also after retries). Coordinator uses narrow id-only projections for panel redraws (`4 B` idle pass) and event-driven `notifyWorkerLane(db, "packages")` wake-ups on state transitions (`approve`, `cancel`, `retry`, `submit`, M20E `recordAssistState`, M21 snapshot/auth/execution).
- `[V]` **2026-12-14 M20E:** `lib/quick-apply/assist.ts` keeps employer-site state in `handoff.assist` (no migration) and provides `assistQueue` + `dashboardApplicationQueue` (wired into `/applications` "Queue" tab via `components/applications/application-queue-panel.tsx`). `quickApply.notifyBlockers` remains off by default.
- `[V]` **2026-12-14 M21 Authorized Quick Apply foundation** (`lib/quick-apply/m21/`, offline, behind disabled flags `PROREZ_M21_AUTHORIZED_APPLY` & `PROREZ_M21_AUTO_SUBMIT`): read-only portal preflight, complete hash-bound application snapshots in Supabase `handoff.m21`, explicit approval-bound single-use submission authorization, synthetic-tested submission executor distinguishing `submitted`/`not_submitted`/`outcome_unknown`/`human_intervention_required`, and Telegram v2 panel lines. See `apps/web/docs/m21/M21_FOUNDATION.md`.

**Docs:** `apps/web/docs/m19/M19_ARCHITECTURE.md`, `M19_STATE_MACHINE.md`, `M19_ACCEPTANCE_RESULTS.md`, `M19_OWNER_ACTIONS.md`, `M20_HANDOFF.md` (open items: Telegram acknowledgement latency of 3–8 s, physical-device checks).

**Tests:** `lib/quick-apply/quick-apply.test.ts`, the M19 DB tests.
