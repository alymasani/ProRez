# Bridge API (external extension → ProRez packages)

Status: `[V]` offline, committed, OFF. No migration.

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
| `/api/extension/bridge/history` | `{limit?}` (≤50): latest package per job with submission state; read only | narrow selects |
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

## Activation and live smoke test (not activated)

State 2026-12-22: the API is committed and off. The Bridge extension (separate project) still drives ChatGPT only; it has a
ProRez client (`src/shared/prorezApi.ts`) that nothing imports yet.

| Capability | ProRez side | Extension side |
|---|---|---|
| LinkedIn job detection | — | exists (passive read) |
| Duplicate-safe capture | `bridge/job` | not wired |
| Fit and skill gaps (0 model calls) | `bridge/fit` | not wired |
| Résumé and letter generation, progress | `bridge/package`, `.../<id>` | not wired |
| Review and download | review link; approved documents only | not wired |
| Application history | `bridge/history` | not wired |
| Pairing and revocation | `pair`, `/settings/extension` | not wired (no token storage or settings field) |

Steps, in order (each needs the owner's go-ahead):
1. In the extension: approve host access to `http://127.0.0.1:3000`, a matching `connect-src`, and the rule change in its
   `AGENTS.md`; then wire pairing, settings, the card and popup to the client, keeping ChatGPT as the fallback.
2. In `.env.supabase.local`: `PROREZ_BRIDGE_API=on`, `PROREZ_BRIDGE_EXTENSION_IDS=<Bridge id from chrome://extensions>`; restart `web:cloud`.
3. Pair from `/settings/extension`, then `BRIDGE_CODE=<code> npx tsx scripts/bridge/smoke.ts --extension <id>` (no model
   calls, no job created). Revoke that test device.
4. One real job from the extension. `--package <jobId>` or Generate spends the same model calls as a Quick Apply package.
   Nothing approves or submits an application.

Rollback: remove the two variables, restart `web:cloud`, revoke the device. The extension falls back to ChatGPT.
