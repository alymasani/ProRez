# M20 extension architecture

## Layout

| Part | Path | Role |
|---|---|---|
| Shared protocol | `lib/autofill/protocol.ts` | Descriptor, plan, result and attach types. Limits: 300 fields, 2,000 characters, 5 MB documents, 192 KiB chunks |
| Field understanding | `lib/autofill/intents.ts`, `facts.ts`, `resolve.ts` | Normalization, facets, sensitive detection, rules with positive and negative context, profile facts, resolver. Server side: the plan is computed by the backend |
| Binding | `lib/autofill/binding.ts` | Posting identity from URL (Wave 1, https only, Greenhouse embeds) |
| Backend service | `lib/autofill/service.ts`, `answer-bank.ts`, `schemas.ts`, `http.ts` | Pairing, device auth, package match, sessions, revalidation, documents, reports, Answer Bank |
| API | `app/api/extension/**` (POST only) | `pair`, `match`, `sessions`, `sessions/[id]/{status,resolve,document,report,answers,close}` |
| Owner pages | `app/settings/extension`, `app/settings/answers` | Pairing codes, device revocation, Answer Bank review and edit |
| Service worker | `extension/src/background/` | The only network broker. Token in IndexedDB. State in `storage.session`. Serial operation queue. Tab binding |
| Content script | `extension/src/content/` (`scan.ts`, `widgets.ts`, `adapters.ts`, `content.ts`) | Injected on demand. Scans, fills, reads back, attaches, guards submit. No credentials, no network |
| Side panel | `extension/src/sidepanel/` | Review UI with a strict CSP. Page text inserted only as `textContent` |
| Build | `scripts/m20/build-extension.mts` (`npm run extension:build -- --backend <url> --out <dir>`) | esbuild IIFE bundles and a generated manifest. Default output `extension/dist/` (git-ignored) |

## Manifest

- `permissions`: `storage`, `scripting`, `sidePanel`.
- `host_permissions`: the backend origin, plus `job-boards.greenhouse.io`, `boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com`.
- No `<all_urls>`, no `tabs`, no `debugger`, no declared content scripts.
- A `key` from `extension/dev-key.json` (public key only) gives the stable development ID `bckkegajekbejppafailgbclppmfmbnl`.

## Flow

1. **Pair.** The panel sends the code to `/pair`. The backend checks the code hash (10-minute TTL, single use) and that the request Origin is an allow-listed extension ID. It returns a 30-day device token, stored hashed on the server.
2. **Match.** The SW reads the active tab URL and the backend matches the posting identity to the owner's approved packages.
3. **Start.** `/sessions`: ownership check, then approval check, then identity check, then documents. The session is bound to the tab and frame in the SW.
4. **Scan.** The SW injects `content.js` into frame 0. The content script returns descriptors with a nonce. `/resolve` returns the plan (fill, existing, sensitive, abstain, document, manual).
5. **Fill** (owner click, selected items only). The SW first re-validates through `/status`. Then:
   - The content script sets values and waits for the page to settle.
   - It reads each value back, and checks untouched fields for contamination.
   - It reports statuses only (no values) to `/report`.
6. **Attach** (owner click).
   - The SW downloads bytes from `/document` (re-hashed by the server) and checks the hash three ways: the server header, the session record, and its own SHA-256.
   - It sends the bytes in base64 chunks. The content script re-hashes them and attaches them through DataTransfer.
   - Statuses: `selected`, `upload_pending`, `rejected`, `uncertain`, `skipped_existing`, `manual_required`. `accepted` is never claimed in Wave 1.
7. **Stop or close.** The session closes and an `autofill_session_ended` event is recorded. Navigation away or closing the tab suspends or ends the session.

## Widget primitives (`widgets.ts`)

- **Text and textarea:** native prototype setter plus `input`/`change`, with focus and blur around it.
- **Select:** exact option text. A placeholder (empty value or disabled) counts as empty.
- **Radio:** `click()` on the exact option, judged by `checked`.
- **Checkbox:** never auto-ticked (treated as attestation).
- **Combobox:** open, type, pick the exact option. Otherwise press Escape, clear, and report `unsupported`.
- **Never** clicks anything that submits.
