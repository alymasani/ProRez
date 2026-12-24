# Bridge API (external extension → ProRez packages)

Status: `[V]` ON in the local production app since 2026-12-22; live smoke test passed with 0 model calls. No migration. Today's changes are uncommitted.

## Purpose
Lets a separate Chrome extension ("Bridge") add a LinkedIn posting as a job, check fit, start a résumé + cover letter package and download approved documents, by calling ProRez functions directly instead of driving ProRez pages.

## Flags
- `PROREZ_BRIDGE_API=on` **and** `PROREZ_BRIDGE_EXTENSION_IDS=<32-char id>[,…]`. Both required; otherwise every Bridge route returns 404 `disabled` before any DB access.
- A Bridge ID is accepted only on Bridge routes; it is refused by all autofill and M21 routes even if also listed in `PROREZ_EXTENSION_IDS`. Autofill IDs are refused by Bridge routes.
- Pairing uses the existing `/settings/extension` code flow (open when either autofill or Bridge is enabled).

## Endpoints (all POST, extension Origin + device bearer token)
| Route | Does | Reuses |
|---|---|---|
| `/api/extension/bridge/job` | create or find the job; 409 with candidates on a possible duplicate; `job_type_needed` when the title states no level and none is sent; `location` text is kept only if it states a work arrangement | `parseManualJobInput`, `createManualJob` |
| `/api/extension/bridge/fit` | deterministic fit (category, score, matched, missing, gates); writes nothing; `modelCalls: 0` | `rankJob`, `recommendationProfile` |
| `/api/extension/bridge/package` | start the package (`documents`: `both`, `resume` or `cover_letter`; a letter alone needs an existing résumé); idempotent, one live package per job; `regenerate` replaces it, see below | `requestPackage` |
| `/api/extension/bridge/package/<id>` | compact status: stages, scores, `running`, approved document ids | `ownedPackage`, `packageView` |
| `/api/extension/bridge/package/<id>/versions` | résumé and letter version list (metadata only) | narrow selects |
| `/api/extension/bridge/history` | `{limit?}` (≤50): latest package per job with submission state; read only | narrow selects |
| `/api/extension/bridge/package/<id>/document` | approved résumé/letter as PDF or DOCX (exported by the worker if needed), or a draft; headers `x-prorez-sha256`, `x-prorez-mime`, `x-prorez-filename` | Studio `export` task, stored exports |

## Behaviour notes
- Bridge packages keep `source = "web"` (the DB CHECK allows only `telegram`/`web`); the origin is recorded as `handoff.client = "bridge"` and the event channel `bridge`. They have no Telegram chat, so Telegram sends nothing for them.
- Drafts (2026-12-22, owner request): `document` with `draft: true` returns the package's current résumé or letter before approval, also while its review runs (0 model calls); nothing is approved or stored as a document, and the filename starts with `DRAFT`. DOCX is built in the request. 409 `not_generated` until the document exists.
- Regeneration (2026-12-24, owner request): `regenerate: {packageId, revision}` starts the next generation, with the normal model calls, and supersedes exactly that package; the new documents need approval again. `documents` `both` or `resume` writes a new résumé (and its letter for `both`); `cover_letter` keeps the package's résumé and writes only a new letter. 409 `blocked` when the package changed, `still_running` while it is being prepared.
- Files made by the worker: Chromium never runs in the web server, so a draft PDF, or an approved version with no export yet, is queued as an `export` task. The answer is 202 `preparing` with `runId`; send the same request with that `runId` every few seconds until the file or a 409 comes back. Draft PDFs are handed over through the local PDF cache folder (`PROREZ_PDF_CACHE_DIR`), so the worker and web server must share a computer. Approved versions use Studio's own export and its checks. While the Studio lane is busy with a writing or review task, a second loop in the same worker takes `export` tasks only (no model calls), so files do not wait for it; writing stays one task at a time.
- Approval stays in ProRez: without `draft`, unapproved documents return 409 `not_approved` with `reviewUrl` (`/jobs/<id>/apply`).
- DOCX answers 404 `not_exported` only when a PDF exists without a Word file; integrity mismatch → 410 `document_gone`.
- Model cost: one package = the same calls as a Quick Apply package. Fit costs none. The client should poll status at most every 30 s and only while `running`.

## Tests
- `lib/bridge/bridge.test.ts` 6/6 (flags, 0 DB queries when off, schemas).
- `tests/db/bridge.db.test.ts` 12/12 (scoping both ways, idempotent job/package, fit writes nothing, no Telegram outbox, ownership, document hashes, not-approved/not-exported).
- Full suites on 2026-12-21: unit 1,753/1,753; DB 417 passed, 5 skipped (pre-existing); extension e2e 10 passed, 1 skipped (pre-existing).

## Rollback
Unset `PROREZ_BRIDGE_API`; restart `web:cloud`. Revoke the Bridge device in `/settings/extension`.

## Activation (done 2026-12-22)
- `.env.supabase.local`: `PROREZ_BRIDGE_API=on`, `PROREZ_BRIDGE_EXTENSION_IDS=cgnmlljidebgeganemlfocojagemnopn` (the ID of `D:\Side Projects\ProRez-Bridge\dist`; a different folder gives a different ID).
- The extension is wired: pairing, fit, document choice, progress, review, approved downloads, versions, history, ChatGPT only from its own button.
- Offline: the built extension against a local ProRez on the e2e database (pair, fit, one capture across double-click and reload, one queued package, revocation). This found three bugs the fake server missed, now fixed: capture needs an employment type, location needs all three parts, fit ignored the location.
- Live, 0 model calls: `scripts/bridge/smoke.ts` passed; the real build paired through the popup, ran fit and history. Both test devices revoked. The LinkedIn card was not run live (LinkedIn access is a Chrome prompt only the owner can accept).
- First real package: Xsolla Junior Frontend Developer, started through `bridge/package`; 5 model calls, 115,764 input and 16,619 output tokens, about 7 minutes. Awaiting owner review; not approved, not submitted.

Owner step: reload the extension in `chrome://extensions`, get a pairing code under Settings, Extension, and pair from the popup.

## Limits
- A letter alone needs an existing résumé; Bridge cannot add a letter to a résumé-only package.
- PDFs, and first downloads of an approved version, need the background worker running.
- Fit counts named skills. It is not the qualification score.

Rollback: remove the two variables, restart `web:cloud`, revoke the device. The extension falls back to ChatGPT.
