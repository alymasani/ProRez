# Autofill extension and Answer Bank (M20, active milestone)

**Source (apps/web):**
- Extension: `extension/src/` (`background/service-worker.ts` is the only network broker; `content/` holds the scan, adapters, widgets and the per-operation submit guard; `sidepanel/`).
- Backend: `lib/autofill/` (`service.ts` handles pairing, devices, sessions and documents; `resolve.ts` maps fields deterministically; `answer-bank.ts`; `binding.ts`).
- API and pages: `app/api/extension/*` (POST only), `/settings/extension`, `/settings/answers`.
- Build: `npm run extension:build -- --backend <url>` writes to the git-ignored `extension/dist/`.

**Status**
- `[V]` Committed (`baab332`); off by default (`PROREZ_EXTENSION_IDS` unset gives 404).
- `[B]` Migration `20270120000000_m20_autofill` is not applied to production; it needs owner approval.
- `[PEND]` Adapters are not confirmed on live forms. The Stage 1 scan-only list needs the owner's postings.

**Safety:**
- Sensitive, legal and consent fields stay manual.
- The guard blocks only native form submission during fill and attach. It does NOT stop page-script `form.submit()`, fetch or XHR, autosave, or uploads that start on file selection.
- Attaching a file counts as disclosure to that employer.

**Docs:** `apps/web/docs/m20/` (`M20_PLAN.md`, `M20_SECURITY.md`, `M20_ACCEPTANCE_RESULTS.md`, `M20_OWNER_ACTIONS.md`).

**Tests:**
- `lib/autofill/*.test.ts`
- `tests/db/m20-autofill.db.test.ts`
- `npm run test:e2e:extension` (port 3213, `.next-ext`, needs `E2E_DATABASE_URL`)
