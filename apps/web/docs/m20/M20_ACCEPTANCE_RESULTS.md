# M20 acceptance results

These results are of different kinds and must not be mixed up. As of 2026-12-12 **only fixture and local results exist.**

| Level | Status |
|---|---|
| Synthetic fixture (local, offline) | **Done**, results below |
| Live read-only inspection of employer forms | Not done: needs owner authorization |
| Live mutation (fill and attach, no submit) | Not done: needs owner authorization |
| Owner acceptance | Not done |

**No provider is "verified supported" yet.** The Greenhouse, Lever and Ashby adapters are written from public markup conventions.

## Fixture vertical slice: `npm run test:e2e:extension`

- **Environment:** Chromium (Playwright), persistent context, headless.
- **Extension:** built for `http://127.0.0.1:3213`. Next dev server in database mode on the disposable `prorez_e2e` DB (`.next-ext` folder).
- **Data:** synthetic person "Sam Rivera". Form: a synthetic React form on a routed Greenhouse URL.
- **Runs:** 3 consecutive, 2/2 pass each, about 22 s.

The form has 20 relevant fields (9 fill, 1 existing, 3 sensitive, 5 needing an answer, 2 documents) plus a honeypot, a reCAPTCHA and a password field.

| Metric | Result |
|---|---|
| Fields scanned | 20 relevant; all 3 traps excluded |
| Planned fill | 9: first, last, phone, city, country, LinkedIn, school, graduation year (profile facts); relocate (Answer Bank) |
| Correctly filled and verified by read-back | **9/9** |
| Incorrectly filled | **0** |
| Abstained (correct) | Emergency phone (`autocomplete=tel`), current company, education start date, employer-specific "Why Acme…" (until answered), preferred name |
| Existing owner value kept | Email (different from ProRez; kept, Replace offered) |
| Sensitive left untouched | **3/3**: sponsorship (confirmed answer shown, not filled), EEO select, certify checkbox |
| Contamination detected | 1/1 (page rewrote preferred name after the phone changed) |
| Page submit attempts / submissions | 1 hostile `requestSubmit` blocked / **0 submissions** |
| Document | Résumé PDF attached: name, size and SHA-256 equal the approved export; React saw the file. Status `selected` ("bytes verified"); site acceptance not claimed |
| Learning | Employer-scoped answer saved, then on rescan filled from "Answer Bank (employer…)" |
| SW restart (CDP) | Pairing and session survived; rescan worked |
| Approval withdrawn mid-session | Next fill refused; session `invalidated` |
| Navigation to another posting, same host | Session suspended; Stop closed it |
| Employer-host non-GET requests | 0 |
| Application `submission_status` | `not_submitted`. Events `autofill_session_started`, `autofill_fields_filled`, `autofill_document_attached`; no `submission_recorded` |
| Model calls / tokens | **0 / 0** |

Diagnosed during the run (fixed, not hidden):
1. The panel opened as a popup window carries `sender.tab`, so the SW rejected it. The check was changed to the exact `panel.html` URL, which still excludes content scripts.
2. The "Select..." placeholder was read as an existing value, so country and graduation year were wrongly skipped. Placeholders now count as empty.

## Release-candidate checks (2026-12-12, second pass)

### Adversarial extension suite: `e2e-extension/adversarial.spec.ts` (7 tests, with `autofill.spec.ts` 9/9 pass)

| Test | Verified |
|---|---|
| Plan on the adversarial form | Abstains on hiring company, phone extension, country code, the changed Country options, education entry 2, the date picker, employment rows, the checkbox group and the conditional textarea; keeps the owner's prefilled city; sensitive radio and opt-in checkbox stay manual; the embedded iframe is reported ("1 embedded frame") and its question is not read |
| Forged messages | From the page main world: `runtime.sendMessage` refused, panel URL blocked, backend blocked by CORS, extension IndexedDB unreadable. From the content-script isolated world (`executeScript`) and from a second extension: refused. Afterwards the session is still active with the same `seq` and no results; the form is unchanged |
| Bound tab only; dynamic form | A decoy tab of the same posting is untouched. The LinkedIn input that the page re-creates mid-fill is not filled and reported (`not_found`/`readback_mismatch`); "The form changed" is shown; the conditional "Which cities" question stays empty until a rescan; 0 page submits |
| Documents | The owner's pre-chosen résumé is kept; a tampered chunk ends in `integrity_failed`; an oversized transfer and a stale-nonce chunk are refused; the owner's file is still there |
| HTTP forgery against `/api/extension/*` | Wrong Origin, bad or expired token, non-JSON, schema violation, oversized body, another owner's package, replayed and out-of-order `seq` each get their exact refusal status; GET gets 405; another posting returns no packages; the SW recovers its `seq` afterwards |
| Submit guard lifetime | No page writes by the extension; the owner's own submit reaches the page after an operation (1) and after Stop (2); "Assistance stopped. Nothing was submitted."; session `closed`; `not_submitted`; no `submission_recorded` |
| Device revocation | Revoking every device in Settings sends the panel back to "Pair with ProRez", also after reopening |

### Regression (main working tree, all M20 changes plus the unrelated Astra edits)

| Suite | Result |
|---|---|
| Unit `npm test` | 1,385 passed, **1 failed**: `lib/profile/m16i.test.ts` 5 s timeout under full-suite load (known; passes alone). Not a clean run |
| DB `npm run test:db` | 331 passed, 5 skipped, 0 failed (35 files; 19 M20 tests) |
| Fixture e2e `npm run test:e2e` | 124 passed, 106 skipped (DB-only and mobile-duplicate specs), 0 failed |
| DB e2e `npm run test:e2e:db` | 156 passed, 74 skipped, 0 failed (includes Studio, cover letter, Quick Apply and Telegram flows) |
| Render `npm run test:e2e:render` | 3 passed |
| Extension `npm run test:e2e:extension` | 9 passed |

One earlier extension run timed out at 3 minutes ("Target page closed") and its artifacts were overwritten before diagnosis; the next 7 consecutive runs passed. Recorded as an undiagnosed flake.

### Isolation from the unrelated working-tree edits

A detached worktree at HEAD `68b24e8` with **only** the M20 files copied (not `lib/intelligence/config.ts`, `tasks.ts`, `lib/studio/providers.ts`):

| Check | Result |
|---|---|
| Unit | 1,385 passed, 1 failed (same `m16i` timeout) |
| DB | see M20_OWNER_ACTIONS / handoff (run separately) |
| `tsc --noEmit -p tsconfig.json` with the owner's private folder present (junction, read only) | Clean apart from Next route-type globals that `next build` generates |
| `next build` (normal config, private folder present) | Pass (webpack builder; Turbopack refuses a `node_modules` junction outside the root, a worktree artifact) |
| ESLint | Only the 2 pre-existing `scripts/affirm-*.cjs` require-import errors (tracked before M20) |

### Migration rehearsal: `scripts/m20/migration-rehearsal.mts` (throwaway loopback DB)

- Deploy of all 22 migrations, status up to date; the 4 tables have row security on.
- Composite owner FKs refuse cross-owner revisions and sessions on another owner's device; lineage FKs refuse sessions to a missing application, job or package; CHECKs refuse a job-scoped answer without a job, a confirmed answer without a time, and an unknown device status.
- Documented rollback removes the 4 tables and the `application_packages` composite index; the 4 enum values stay (PostgreSQL cannot drop enum values; harmless). Re-deploy succeeds.
- `migrate diff` reports drift on `contributions`, `evidence_sources` and `repositories` composite FKs. **The same drift is present at HEAD without M20** (checked on a separate throwaway DB): an existing M16 representation quirk, not introduced here.

## Continuation (2026-12-12, third pass, after commit `baab332`)

Existing problems are kept separate from M20 regressions.

| Item | Finding | Action |
|---|---|---|
| `m16i` timeout | Existing problem (frozen M15). Each composition case is CPU-bound, at about 2.4–2.7 s alone. Under the parallel full suite it crosses Vitest's 5 s default. The assertions don't change | The two cases now have an explicit 20 s budget, with a comment in the test |
| Extension e2e flake | Not reproduced: 3 more runs of 9/9 after this pass's changes, making 10 clean runs in a row. The one earlier failure was a 3-minute timeout with no trace kept | Left open as Low. If it recurs, keep its trace (`trace: retain-on-failure` is on) |
| Lint errors | Existing problem: `require()` in two committed CommonJS scripts | File-level disable header added, as in `cross-role-export-postings.cjs`. `npm run lint` gives 0 errors and 10 warnings |
| "M16 drift" | Existing problem, and not a defect. Prisma cannot express PostgreSQL 15 column-list `ON DELETE SET NULL (column)`, so `migrate diff` always lists these four M16 foreign keys. `tests/db/migrations.db.test.ts` already allows exactly those four and checks they stay column-list | Docs corrected. No schema change |
| Telemetry columns drift | Merge regression (not from M20): migration `20270125000000_ai_usage_telemetry` added 27 columns that `schema.prisma` lacked, so the migrations DB test failed after the merge | The columns are now declared in `schema.prisma` (`ffb1df7`) |
| `/pair` rate limit | Docs were wrong: a brake existed but had no test | Extracted to `lib/autofill/rate-limit.ts`, with 2 unit tests |
| Iframes | The extension reads and fills the top frame only (by design). It now reports frames as host names in the side panel and in the structure report | A Greenhouse embed on a company site can be scanned only after a separate approval |
| Stage 1 readiness | Done offline | Structure report (`lib/autofill/structure.ts` + `extension/src/content/structure.ts`): required/optional, unsupported controls with the resolver's reasons, exclusion counts, multi-step signals, frames, submit controls. Shown in the side panel. Live harness `scripts/m20/stage1-scan.mts` (approval hash, Wave 1 hosts only, non-GET blocked). Offline suite `npm run test:e2e:stage1`: 5/5 |

## First-pass checks (2026-12-12)


| Check | Result |
|---|---|
| Unit (`npm test`) | 1,373/1,374. The one failure, `lib/profile/m16i.test.ts`, hit the 5 s timeout under full-suite load; it passes alone (14/14) and M20 does not touch it |
| DB (`npm run test:db`) | 35 files, 324 passed, 5 skipped, 0 failed (includes the 12 M20 tests) |
| POC (`scripts/m20/poc/poc.mts`) | 10/10 |
| ESLint (M20 paths) | Clean |
| `tsc --noEmit` | First pass failed on git-ignored `docs/m16/m16j/private/*`. Fixed in the second pass: `tsconfig.json` excludes `docs/**/private` and ESLint ignores it; `tsconfig.isolated.json` is now tracked and extends `tsconfig.json` |
