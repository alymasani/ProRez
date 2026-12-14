# Autofill extension and Answer Bank (M20, active milestone)

**Source (apps/web):**
- Extension: `extension/src/` (`background/service-worker.ts` is the only network broker; `content/` holds the scan, adapters, widgets and the per-operation submit guard; `sidepanel/`).
- Backend: `lib/autofill/` (`service.ts` handles pairing, devices, sessions and documents; `resolve.ts` maps fields deterministically; `answer-bank.ts`; `binding.ts`).
- API and pages: `app/api/extension/*` (POST only), `/settings/extension`, `/settings/answers`.
- Build: `npm run extension:build -- --backend <url>` writes to the git-ignored `extension/dist/`.

**Status**
- `[V]` Committed (`baab332`); off by default (`PROREZ_EXTENSION_IDS` unset gives 404).
- `[B]` Migration `20270120000000_m20_autofill` is not applied to production; it needs owner approval.
- `[V]` 2026-12-13 Stage 1 live scan-only on the 6 approved postings (`43a35a4`): all forms read after fixes D1–D6 (choice controls match profile facts by own label only; yes/no questions never take profile values; Ashby read-query allowlist, best-root, styled radios; Lever upload area and question container). Open D7–D12 in `apps/web/docs/m20/M20_ACCEPTANCE_RESULTS.md`. Filling and attaching on live forms `[PEND]` Stage 2.
- `[V]` 2026-12-14 Stage 1 rerun after D7–D11 fixes (`d871223`):
  - required read from the heading's class and CSS `*`;
  - the nearest question text is used;
  - same-name checkboxes are split by container;
  - consent wording is caught;
  - a new `custom` control kind (Ashby Yes/No buttons) is reported and never operated.
- `[V]` Stage 2 offline: `e2e-extension/stage2.spec.ts`.
- `[V]` M20E offline (`0aa2105`):
  - `lib/autofill/access.ts` classifies a page as form, sign-in, registration, verification, challenge or none;
  - the content script `readAccess` collects the page signals;
  - `POST /api/extension/sessions/:id/access` and `reportAccess` decide which URL may claim which state; IdP pages can only report an access state;
  - `createSession` records the resume with the same approved documents.
  - Design and limits: `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md` §7.

**Safety:**
- Sensitive, legal and consent fields stay manual.
- The guard blocks only native form submission during fill and attach. It does NOT stop page-script `form.submit()`, fetch or XHR, autosave, or uploads that start on file selection.
- Attaching a file counts as disclosure to that employer.

**Docs:** `apps/web/docs/m20/` (`M20_PLAN.md`, `M20_SECURITY.md`, `M20_ACCEPTANCE_RESULTS.md`, `M20_OWNER_ACTIONS.md`).

**Tests:**
- `lib/autofill/*.test.ts`
- `tests/db/m20-autofill.db.test.ts`
- `npm run test:e2e:extension` (port 3213, `.next-ext`, needs `E2E_DATABASE_URL`)
