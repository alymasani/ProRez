# M20 acceptance results

These results are of different kinds and must not be mixed up.

| Level | Status |
|---|---|
| Synthetic fixture (local, offline) | **Done**, results below |
| Live read-only inspection of employer forms (Stage 1) | **Done 2026-12-13** on the 6 approved postings (hash `aae5ea64e0095e82`), results below |
| Live mutation (fill and attach, no submit) (Stage 2) | Not done: needs a separate owner authorization |
| Owner acceptance | Not done |

**No provider is "verified supported" yet.** Stage 1 confirms that the scanner reads the live forms of all three providers (after the fixes below), not that filling or attaching works on them.

## Stage 1: live scan-only inspection (2026-12-13) `[V]`

- **Scope:** exactly the six approved URLs. Before the run, `plan` reproduced hash `aae5ea64e0095e82` and the list matched `M20_OWNER_ACTIONS.md` §3.
- **What ran:** Playwright Chromium (fresh context, page service workers blocked) loaded each page and evaluated the extension's own scanner in every frame. It planned fills against a synthetic identity.
  - No typing, selecting, clicking, uploading or submitting. No ProRez data was used.
  - Every non-GET request was aborted, except the two named Ashby read queries below. Each blocked or allowed request was logged by host, path and GraphQL operation name, never its body.
- **Results:** none expired or inaccessible, none hit a bot wall. Six scan runs were made while diagnosing; the final one is shown.
- **Private output** (git-ignored, not committed): `docs/m20/private/stage1/<time>/{scan.json, matrix.md, screenshots}`.

| Posting | Provider | Fields (required) | Plan for synthetic identity: fill / document / sensitive / abstain / manual | Unsupported | Notes |
|---|---|---|---|---|---|
| AON3D, Software Developer Intern | Greenhouse | 14 (11) | 5 / 1 / 1 / 7 / 0 | 7 | 7 honeypots excluded; required yes/no questions are custom dropdowns |
| PlayStation, SDET Co-op | Greenhouse | 18 (11) | 5 / 2 / 2 / 8 / 1 | 6 | Attestation dropdown and data-retention checkbox left to owner; third file input manual |
| Rivian–VW, Vehicle Controls Intern | Ashby | 17 (4*) | 5 / 1 / 4 / 7 / 0 | 2 | Work authorization, sponsorship, attestation, SMS consent left to owner |
| Feathery, Full Stack Early Career | Ashby | 6 (5) | 5 / 1 / 0 / 0 / 0 | 1 | Location is a type-ahead (unsupported) |
| Magnet Forensics, SWE Co-op | Lever | 11 (2) | 6 / 1 / 0 / 4 / 0 | 0 | hCaptcha + Cloudflare challenge on page (submission needs a human) |
| EQ Bank, SWE Intern | Lever | 14 (6) | 5 / 1 / 6 / 2 / 0 | 0 | Work authorization, background check, 4 self-identification questions left to owner; hCaptcha |

\* Ashby marks required questions with a CSS asterisk, so the count was low (defect D7, fixed 2026-12-14). No multi-step forms were seen, and no form fields were in child frames on these hosts.

### Defects found and fixed in this run

| # | Severity | Provider | Defect | Fix | Test |
|---|---|---|---|---|---|
| D1 | **High (wrong fill)** | Greenhouse | The phone country-code dropdown, labelled "Country" under the legend "Phone", was planned to receive the phone number | A choice control matches a profile fact only by its own label, never group context (`lib/autofill/intents.ts`) | `resolve.test.ts` live regressions |
| D2 | **High (wrong fill)** | Greenhouse | The yes/no question "Are you currently enrolled at the University of Toronto?" was planned to receive the school name | Yes/no questions never take profile values | same |
| D3 | High (form unseen) | Ashby | The form loads through two GraphQL **read** queries sent as POST, which the read-only guard aborted ("Application submission is unavailable") | Narrow exception: only `ApiJobPosting` and `ApiOrganizationFromHostedJobsPageName` queries to `jobs.ashbyhq.com/api/non-user-graphql`. Mutations and all else stay blocked | `stage1-scan.spec.ts` exception test |
| D4 | High (0 fields) | Ashby | The adapter used the first `<form>` (one hidden input), not the application form | Root = candidate with the most user-facing controls, for all three adapters (`extension/src/content/adapters.ts`) | live Ashby pattern fixture |
| D5 | High (sensitive questions unseen) | Ashby | Styled radios and checkboxes hide the native input; the scanner dropped them, so work-authorization and sponsorship questions were missing from the review | A hidden radio or checkbox counts as visible when its own label is visible (honeypots are still excluded first) | same |
| D6 | Medium | Lever | Résumé upload not detected: the hidden input matched its own upload-area selector. Custom questions were read without their text (labels such as "First" or empty) | Upload area is an ancestor; question container is `li.application-question` | live Lever pattern fixture |
| D0 | Low | all | The scan could run before a client-rendered form existed | Wait for a visible control before scanning | — |

### Adapter defects after the 2026-12-14 rerun `[V]`

Fixed and covered by `e2e-stage1/stage1-scan.spec.ts` "live Ashby pattern 2" plus a unit regression in `lib/autofill/resolve.test.ts`. The approved list (hash `aae5ea64e0095e82`, unchanged) was rescanned read-only on 2026-12-14. There were no fills, no uploads and no clicks; output is in `docs/m20/private/stage1/2026-12-14T19-12-26-835Z/`.

| ID | Status | Fix |
|---|---|---|
| D7 | Fixed | Required is read from the question heading as well: a `required` class, a CSS `::after "*"` or a required descendant. Rivian went from 4 to 14 required of 19 fields. |
| D8 | Fixed | The group question is taken from the nearest ancestor holding non-option text, so the SMS-consent radios read "Check Yes or No to indicate your agreement to receive text messages…" instead of "Phone". |
| D9 | Fixed | Checkboxes group only by the same name *and* the same question container. Ashby reuses `name="Yes"`; each attestation is now a single checkbox with its own question, and both are sensitive. |
| D10 | Fixed | The consent rule also matches "I authorize…", "permission to contact", "contact me", "talent community/pool" and "other/future opportunities". |
| D11 | Partly fixed | The Ashby Yes/No button pair is now reported as a `custom` control that is never operated. Its backing `tabindex=-1` checkbox had been excluded as a honeypot. Greenhouse react-select and type-ahead lists whose options load on open stay manual, which is a known limitation. |
| D12 | Known limitation | Lever hCaptcha and Cloudflare challenge: submission is always the owner's. |

Rerun totals: AON3D 14 (11 required); PlayStation 18 (11); Rivian 19 (14), with fill 5, sensitive 7, abstain 6 and 2 unsupported; Feathery 6 (5); Magnet 11 (3); EQ Bank 14 (7). Every planned fill was checked against its label, and none was wrong.

### Fixture versus live

- **Greenhouse:** the live forms match the fixtures. The new behavior is the Country-in-phone-group dropdown and the attestation dropdown.
- **Ashby:** the live form differs a lot from the fixture. It renders client-side after GraphQL reads, an earlier hidden form comes first in the page, and radios are styled. The fixtures were extended (`LIVE_ASHBY`).
- **Lever:** custom-question cards nest the control in `div.application-field` inside `li.application-question`, and the résumé input sits inside an `<a>` button. Fixture added (`LIVE_LEVER`).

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
