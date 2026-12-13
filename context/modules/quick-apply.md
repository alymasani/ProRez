# Telegram Quick Apply (M19)

**Source (apps/web):**
- Core: `lib/quick-apply/` (`service.ts` with `ownedPackage` and `packageView`, `callbacks.ts`, `telegram.ts`), `lib/studio/generation-request.ts`.
- UI: `components/studio/quick-apply-panel.tsx`, `app/jobs/[jobId]/apply/{quick-apply-actions.ts,open/}`.

**Status**
- `[V]` Live (`PROREZ_QUICK_APPLY=on`; the callback secret is in `.env.worker.local`).
- The coordinator runs inside the one worker, and the Studio lane is sequential. It never submits applications.

**Contract for M20:** always call `ownedPackage(db, userId, packageId)` before `packageView(db, pkg)`. Approval is withdrawn when the package revision changes.

- `[V]` 2026-12-13 Telegram message audit: one transport, per-interaction counts measured offline with `lib/telegram/recorder.ts` (m19 DB test § "message audit"). A full journey (alert → submission) sends 8 notifying messages. Defects: duplicate panels at ready, stale panels after cancel/submit, silent success after retry, nothing silent. `[P]` Option B (optimized single bot, ~3 notifying messages) recommended; no second bot. `apps/web/docs/telegram/TELEGRAM_MESSAGING_AUDIT.md`.

**Docs:** `apps/web/docs/m19/M19_ARCHITECTURE.md`, `M19_STATE_MACHINE.md`, `M19_ACCEPTANCE_RESULTS.md`, `M19_OWNER_ACTIONS.md`, `M20_HANDOFF.md` (open items: Telegram acknowledgement latency of 3–8 s, physical-device checks).

**Tests:** `lib/quick-apply/quick-apply.test.ts`, the M19 DB tests.
