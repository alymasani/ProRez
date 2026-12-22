# Bridge API (external extension → ProRez packages)

Status: `[V]` offline, uncommitted, OFF. No migration.

## Purpose
Lets a separate Chrome extension ("Bridge") add a LinkedIn posting as a job, check fit, start a résumé + cover letter package and download approved documents, by calling ProRez functions directly instead of driving ProRez pages.

## Flags
- `PROREZ_BRIDGE_API=on` **and** `PROREZ_BRIDGE_EXTENSION_IDS=<32-char id>[,…]`. Both required; otherwise every Bridge route returns 404 `disabled` before any DB access.
- A Bridge ID is accepted only on Bridge routes; it is refused by all autofill and M21 routes even if also listed in `PROREZ_EXTENSION_IDS`. Autofill IDs are refused by Bridge routes.
- Pairing uses the existing `/settings/extension` code flow (open when either autofill or Bridge is enabled).

## Endpoints (all POST, extension Origin + device bearer token)
| Route | Does | Reuses |
|---|---|---|
| `/api/extension/bridge/job` | create or find the job; 409 with candidates on a possible duplicate | `parseManualJobInput`, `createManualJob` |
| `/api/extension/bridge/fit` | deterministic fit (category, score, matched, missing, gates); writes nothing; `modelCalls: 0` | `rankJob`, `recommendationProfile` |
| `/api/extension/bridge/package` | start the package (`letter: false` → résumé only); idempotent, one live package per job | `requestPackage` |
| `/api/extension/bridge/package/<id>` | compact status: stages, scores, `running`, approved document ids | `ownedPackage`, `packageView` |
| `/api/extension/bridge/package/<id>/document` | approved résumé/letter as PDF (rendered if needed) or an existing DOCX export; headers `x-prorez-sha256`, `x-prorez-mime`, `x-prorez-filename` | `ensureBoundDocumentPdf`, stored exports |

## Behaviour notes
- Bridge packages keep `source = "web"` (the DB CHECK allows only `telegram`/`web`); the origin is recorded as `handoff.client = "bridge"` and the event channel `bridge`. They have no Telegram chat, so Telegram sends nothing for them.
- Approval stays in ProRez: unapproved documents return 409 `not_approved` with `reviewUrl` (`/jobs/<id>/apply`).
- DOCX needs a prior Studio export (404 `not_exported`); integrity mismatch → 410 `document_gone`.
- Model cost: one package = the same calls as a Quick Apply package. Fit costs none. The client should poll status at most every 30 s and only while `running`.

## Tests
- `lib/bridge/bridge.test.ts` 6/6 (flags, 0 DB queries when off, schemas).
- `tests/db/bridge.db.test.ts` 12/12 (scoping both ways, idempotent job/package, fit writes nothing, no Telegram outbox, ownership, document hashes, not-approved/not-exported).
- Full suites on 2026-12-21: unit 1,753/1,753; DB 417 passed, 5 skipped (pre-existing); extension e2e 10 passed, 1 skipped (pre-existing).

## Rollback
Unset `PROREZ_BRIDGE_API`; restart `web:cloud`. Revoke the Bridge device in `/settings/extension`.
