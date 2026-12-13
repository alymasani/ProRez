# M20 security model and tests

## Trust boundaries

- **The backend is authoritative.** The extension never decides ownership, approval or identity. Each mutating call re-validates the session against the database.
- **Service worker:**
  - It is the only holder of the device token, kept in extension-origin IndexedDB, which content scripts cannot read.
  - It is the only network caller: POST, `credentials: "omit"`, `Authorization: Bearer`.
- **Content script:**
  - It has no token and no network access.
  - It accepts messages only from this extension's SW (`sender.id` is this extension and there is no `sender.tab`).
  - Its field map is bound to a per-scan nonce.
- **SW message intake:** only from this extension's `panel.html` (exact URL check). Messages from web pages and content scripts are ignored.
- **Page content is untrusted data.**
  - It is bounded and control-character-stripped by zod schemas.
  - It is rendered with `textContent` only.
  - It is never sent to a model in M20A/B.

## Session binding

A session records:
- owner, device, package and revision;
- approved résumé ID and content hash, and approved cover letter ID and hash;
- exported file IDs and their **binary SHA-256** (distinct from the artifact content hash);
- provider, board token and posting ID;
- allowed origin and path prefix;
- tab and frame, expiry, status, and `lastSeq`.

| Check | Where |
|---|---|
| Device token plus extension Origin allow-list (`PROREZ_EXTENSION_IDS`) | `authenticateDevice` |
| Package ownership before `packageView` | `ownedPackage(db, userId, packageId)` in `createSession` (no unscoped lookup is exposed) |
| Approval: status `approved`; résumé equals the approved résumé and is still the newest; hashes equal; letter likewise | `verifyApproval`, at start and on every `/status`, `/resolve`, `/document`, `/report` |
| Page identity equals job identity (posting, not hostname) | `createSession`, plus `urlInBinding` on each call |
| Replay protection: monotonic `seq` (atomic update `lastSeq < seq`) | `validateSession` |
| Tab binding: navigation outside the binding suspends; tab close ends the session | SW `tabs.onUpdated` / `onRemoved` |
| Expiry and revocation (device revoke ends its sessions) | `validateSession`, `revokeDevice` |
| Exact bytes: the server re-reads and re-hashes; the SW and the page re-hash | `/document`, SW `attach`, content `attach` |

## Field policy

- **Excluded from scanning:** hidden inputs, password fields, CAPTCHA (reCAPTCHA, hCaptcha, Turnstile), authentication fields (autocomplete or name), honeypots (names, ids, classes or labels such as `honeypot`, `hp_`, "leave blank", "do not fill"; also invisible `tabindex=-1` controls), invisible fields in general, disabled and read-only fields, and buttons. A visually hidden file input is kept only when its visible upload area belongs to the field.
- **Sensitive** (checked before anything else, regex only): work authorization, sponsorship, immigration and citizenship, self-identification and EEO, disability, criminal history, age, attestation (consent, certify, signature, terms, SMS/marketing opt-in). Any lone checkbox also counts.
  - These are never filled, never inferred, and never sent to a model.
  - A previously confirmed answer for *exactly* this question is shown as a reminder.
- **Existing values** are never replaced unless the owner ticks Replace for that field. An existing file is never replaced without confirmation.
- **Submission:**
  - The extension never clicks submit-type controls.
  - A capture-phase guard cancels page-triggered submits while assistance is active, and reports them.
  - Filling and attaching record `autofill_*` events only. `submission_status` changes only through the existing `markSubmitted`.

## Release-candidate review (2026-12-12)

### Defects found and fixed in this pass

| Severity | Defect | Fix |
|---|---|---|
| High | Extension allow-list failed **open**: with `PROREZ_EXTENSION_IDS` unset any well-formed extension origin was accepted | Fail closed: unset or invalid means the extension API returns 404 `disabled`, pairing codes cannot be created and the two settings pages say Autofill is off. Only valid 32-character IDs count |
| High | The 4 M20 tables had no row security: on Supabase they would be readable through the Data API | Migration enables RLS and revokes `anon`/`authenticated` (M16 pattern) |
| Medium | `validateSession` compared package rows but did not re-run artifact-level approval | Every call re-runs `verifyApproval`; a newer résumé artifact invalidates the session (`approval_changed`) |
| Medium | Document download trusted the stored version row for the artifact | The version's `structuredContent.artifactId` must equal the bound artifact before bytes are read |
| Medium | Owner and lineage integrity relied on code only | Composite `(id, user_id)` FKs for device, package and revisions; FKs to `applications` and `job_postings` |
| Medium | Unauthenticated `/pair` read the whole body before size checks | `content-length` over the limit is refused with 413 before reading |
| Medium | Submit guard listener stayed installed for the page lifetime | Installed per fill/attach operation and removed in `finally`, on Stop, teardown and navigation |
| Low | SW `state` broadcasts could ping-pong with the panel | `state` reads no longer broadcast |
| Low | Repeated sections reused one profile fact; date pickers were treated as fillable | Entry 2+ of a repeated section and date/month controls are left to the owner |

### Device token review

- **Issuance:** a pairing code is created only by the signed-in owner in Settings: 10 random bytes, stored only as SHA-256, valid 10 minutes, usable once (atomic `pending → active`). Pairing must come from an allow-listed extension Origin.
- **Token:** 32 random bytes, returned once, stored server-side only as SHA-256. Valid 30 days. Bound to the extension ID that paired it.
- **Storage in the browser:** extension-origin IndexedDB, readable only by the SW and panel; never in `chrome.storage`, the page or the content script (tested: the page cannot read it).
- **Scope:** one owner. Every mutating call also needs an active session bound to the device, package, revision, artifacts and exact posting; requests are POST JSON with a monotonic `seq`.
- **Expiry and revocation:** expired tokens get 401; revoking a device clears its hash and ends its sessions.
- **Not relied on:** POST alone, missing cookies, or client-sent IDs. The server derives owner, package and posting from the token and the session row.
- **Pairing brake (corrected 2026-12-12):** `/pair` allows at most 10 failed codes per minute per server process (`lib/autofill/rate-limit.ts`, unit-tested). An earlier note here said there was no limit; that was wrong. While the brake is engaged, even a correct code waits until the minute is over. That fails closed, so a local flood can delay pairing but cannot pair. Codes are 80-bit, single-use and expire after 10 minutes. A holder of a stolen token *and* the extension's Origin could read the facts the session's form needs (name, contact, links) and push `seq` forward (fails closed). Origin headers can be forged outside a browser, so the token is the real credential.

### What the submit guard does and does not stop

| Path | Stopped while ProRez acts? |
|---|---|
| HTML form submission (`submit` event: button, Enter, `requestSubmit`) | Yes, cancelled and counted |
| `form.submit()` called by page script | No (fires no `submit` event) |
| `fetch`/XHR sent by page script (including "next step" SPA calls) | No |
| Automatic draft saving by the employer site | No |
| File upload that starts as soon as a file is selected | No: attaching is itself a disclosure to that employer |
| The extension clicking submit or "next" controls | Never happens: no code path clicks any button |

Outside fill and attach operations no listener is installed, so the owner's own submit always works (tested). Consent, certification, signature and opt-in controls are never filled. Live forms may still save drafts or upload files when fields change, which is why live mutation tests need separate approval.

## Tests

| Suite | Result 2026-12-12 (release candidate) |
|---|---|
| `lib/autofill/resolve.test.ts` (unit, 65) | Pass. Adds minimal pairs: applicant vs hiring company, emergency contact, phone extension and country code, graduation vs employment start date, repeated education and employment entries, changed dropdown options, checkbox groups, date pickers; Answer Bank: jurisdiction, polarity, temporal scope, changed choices, employer-specific never global, expiry, unconfirmed, sensitive exclusion |
| `tests/db/m20-autofill.db.test.ts` (DB, 19) | Pass. Adds: off by default; expired token and web-origin tokens; a session usable only by its own device; cross-owner package refused; concurrent identical `seq` (exactly one wins); a newer résumé artifact invalidates the session; look-alike and other-posting URLs; documents limited to bound kinds and formats; tampered `versionId` refused |
| `e2e-extension/autofill.spec.ts` + `adversarial.spec.ts` (Chromium, 9) | Pass. See M20_ACCEPTANCE_RESULTS for each forged-message, wrong-tab, document, HTTP-forgery, guard and revocation case |

**Not covered yet:** iframe embeds on live sites (the content script runs in the top frame only and reports frames), closed shadow roots, real prompt-injection content (no model sees page text in M20A/B), and live employer behaviour (autosave, upload-on-select, validation).
