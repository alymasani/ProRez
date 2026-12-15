# Autofill extension and Answer Bank (M20, active milestone)

**Source (apps/web):**
- Extension: `extension/src/` (`background/service-worker.ts` is the only network broker; `content/` holds the scan, adapters, widgets and the per-operation submit guard; `sidepanel/`).
- Backend: `lib/autofill/` (`service.ts` handles pairing, devices, sessions and documents; `resolve.ts` maps fields deterministically; `answer-bank.ts`; `binding.ts`).
- API and pages: `app/api/extension/*` (POST only), `/settings/extension`, `/settings/answers`.
- Build: `npm run extension:build -- --backend <url>` writes to the git-ignored `extension/dist/`.

**Status**
- `[V]` Committed (`baab332`); off by default (`PROREZ_EXTENSION_IDS` unset gives 404).
- `[V]` **2026-12-14 Production migration `20270120000000_m20_autofill` applied and verified** (4 tables with RLS on & `anon`/`authenticated` revoked, composite owner FKs, `application_packages_id_owner_key`). Autofill remains OFF until `PROREZ_EXTENSION_IDS` is configured and live Stage 2 is authorized.
- `[V]` 2026-12-13 Stage 1 live scan-only on the 6 approved postings (`43a35a4`): all forms read after fixes D1–D6.
- `[V]` 2026-12-14 Stage 1 rerun after D7–D11 fixes (`d871223`) + Greenhouse `react-select` read-only reader (`extension/src/content/scan.ts`: reads mounted options, `<datalist>`, backing `<select>`, and `.select__single-value` without operating the widget; Stage 1 e2e 11/11).
- `[V]` Stage 2 offline (`e2e-extension/stage2.spec.ts`); extension built to `extension/dist` with verified ID `bckkegajekbejppafailgbclppmfmbnl`; 3 live Stage 2 candidate proposals ready for owner approval in `apps/web/docs/m20/M20_STAGE2_PROPOSAL.md`.
- `[V]` M20E (`0aa2105` + 2026-12-14 dashboard queue UI):
  - `lib/autofill/access.ts` classifies form, sign-in, registration, verification, challenge or none;
  - `POST /api/extension/sessions/:id/access` + `reportAccess` enforce IdP/origin rules without requesting broad browser host permissions (Google/Microsoft redirects safely pause the session with zero URL/cookie/credential access);
  - `createSession` resumes with the exact same approved documents (zero regeneration);
  - `/applications` "Queue" tab renders `dashboardApplicationQueue` (`needs_you`, `paused`, `awaiting_approval`, `ready_to_fill`, `review_before_submitting`, `submitted`).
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
