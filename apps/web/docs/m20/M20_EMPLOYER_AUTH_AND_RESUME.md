# Employer authentication and resumable applications (audit and design, 2026-12-13)

Audit and design only. No employer account was created, no live sign-in was attempted, and no saved credentials were read.

**Labels:** `[V]` verified here (source, test or the Stage 1 scan) · `[R]` platform behavior as publicly documented or commonly reported, **not** re-checked this session · `[H]` hypothesis · `[P]` proposed.

## 1. What exists today

| Area | Current behavior | Label |
|---|---|---|
| Browser | The M20 extension runs **inside the owner's own Chrome profile** (unpacked, paired device). Native employer sessions, Google/Microsoft sign-in and the browser's password manager are used as they are; ProRez never launches an isolated browser for applying | `[V]` `extension/`, `M20_EXTENSION_ARCHITECTURE.md` |
| Credentials | The scanner excludes password, username, OTP and verification-code fields (`excluded: auth`) and never fills them. No credential storage exists anywhere in ProRez | `[V]` `extension/src/content/scan.ts` |
| CAPTCHA | CAPTCHA widgets are excluded. A challenge on the page ends automated help; there is no workaround | `[V]` scan.ts. Stage 1 found hCaptcha and a Cloudflare challenge on both Lever pages |
| Wave 1 forms | All 6 approved Greenhouse, Ashby and Lever postings had **public application forms with no sign-in** | `[V]` Stage 1 |
| Session binding | An autofill session is bound to the exact posting (provider, board, posting id, path prefix), tab and frame. It lasts 30 minutes, and its device token 30 days | `[V]` `lib/autofill/binding.ts`, `service.ts` |
| Leaving the page | Navigating away (an SSO redirect, a login page, another job) **suspends** assistance: "Assistance is paused; return to it and rescan". Coming back revalidates the session | `[V]` `extension/src/background/service-worker.ts` |
| Resume without regeneration | Approved package, approved artifact ids and content hashes are durable rows. A new autofill session is created from the same approved package with **no new generation**. Approval changes invalidate sessions | `[V]` M19/M20 tests |
| Cross-device | Telegram "Continue on desktop" sends a ProRez link that carries no token and needs sign-in on the desktop | `[V]` `lib/quick-apply/telegram.ts` |
| Application states | Package: preparing → review_ready → approved → submitted (also failed, cancelled, superseded). Application: `submissionStatus`. **No authentication or human-intervention states** | `[V]` |
| Login-wall detection | **None.** A sign-in page scans as a form with excluded auth fields, and nothing tells the owner "sign in first" | `[V]` (gap) |

## 2. Missing functionality

1. **No detection** of sign-in, registration, email/MFA verification or CAPTCHA pages as distinct states. They currently look like an unsupported or empty form.
2. **No resumable application state** between "approved" and "submitted": nothing records "waiting for the owner to sign in", and nothing survives the 30-minute session as a queue item.
3. **No dashboard queue** separating "ready to fill" from "needs your sign-in or verification".
4. **No Telegram representation:** the handoff message is static.
5. **No Workday or SmartRecruiters support** (Wave 2). These are the providers where accounts are routine.

## 3. Proposed architecture `[P]`

**Principle:** ProRez never handles employer authentication. The owner signs in, registers, verifies and solves challenges in their own browser. ProRez only **recognizes** the state, **pauses**, and **resumes** with the same approved documents once the page is a form again.

### 3.1 States (on the application package, not a new tracker)

| State | Entered when | Leaves when |
|---|---|---|
| `documents_ready` | The package is approved (existing `approved`) | The owner opens the employer page |
| `authentication_required` | The page shows a sign-in form (password or username field, SSO buttons, a "Sign in" heading) at the bound origin or an identity provider | A form scan on the bound posting succeeds |
| `registration_required` | The page offers "Create account" with no application form | Same |
| `verification_required` | The page asks for an email, SMS or authenticator code, or says to check your email | Same |
| `human_intervention_required` | CAPTCHA or challenge, an unsupported multi-step gate, or an employer-specific blocker | The owner resolves it and rescans |
| `form_ready` | The scan finds the application form for the bound posting | Fill starts |
| `autofill_in_progress` | The owner pressed Fill or Attach in the side panel | Fill ends |
| `review_required` | Fill finished; unresolved, sensitive or manual fields remain | The owner records submission |
| `manually_submitted` | The owner confirms submission (existing `markSubmitted` / `submitted_confirm`, pins exact versions) | – |

- **Storage:** an `assistState` column plus a `stateHistory` JSON on `application_packages` (one additive migration). **Opening, filling and attaching never mark submitted** (existing rule).
- **Detection:** deterministic in the content script (`structure.ts`), from page signals only: input types, autocomplete tokens, button text, known IdP hosts. Nothing is read from cookies or storage, and nothing goes to a model.

### 3.2 Resume protocol

Every resume step revalidates server-side, with no regeneration:
1. **User:** the paired device token is valid and its owner matches the package owner.
2. **Employer origin and job identity:** `urlInBinding` must hold for the page the owner returned to.
   - Identity-provider pages (accounts.google.com, login.microsoftonline.com, the employer's own SSO) are **recognized as auth states but never bound**. The extension does nothing there.
3. **Approved documents:** the package revision, approved artifact ids, content hashes and the exported file SHA-256 are unchanged. If not, the session is invalidated (existing).
4. **Application state:** the package is still `approved`, not superseded, cancelled or submitted.

A new 30-minute session is minted per resume. The queue item persists, the session does not.

### 3.3 Dashboard queue `[P]`

The applications page gets one list grouped by `assistState`:
- **Ready to fill:** `documents_ready`, `form_ready`.
- **Needs you:** authentication, registration, verification and human intervention, each with the employer link.
- **Review before submitting:** `review_required`.
- **Submitted.**

This is not a separate tracker: it reads application packages.

### 3.4 Telegram

The state is one line on the application panel, edited in place (`docs/telegram/TELEGRAM_MESSAGING_AUDIT.md` §6–7). A notifying ping is sent only for "needs you" states, and only if the owner enables it. Telegram never asks for or carries codes or passwords.

## 4. Security

- **Kept:** passwords and auth cookies are never stored, extracted or transferred. ProRez never collects MFA or verification codes, never bypasses CAPTCHA or other employer protections, and never sends credentials to AI models.
- **Human-only steps:** authentication, consent and attestation are always done by a person.
- **Disclosure:** filling or attaching needs the owner's approval, because it discloses data to the employer even before submission.
- **No automation on auth pages:** the extension keeps excluding auth fields. The new detector only *labels* a page; it never interacts with it.
- **Pausing:** a redirect to an identity provider suspends the session (existing). An IdP page can never be a bound page, so autofill can't run on it.
- **Auditability:** state changes carry no page content, only the state, the provider, the time and the URL path *pattern* (no query strings, which can carry tokens).

## 5. ATS-specific notes

| Provider | Account model | Native reusable profile | Implication | Label |
|---|---|---|---|---|
| Greenhouse (hosted board) | No account to apply | **MyGreenhouse:** a candidate account that can prefill Greenhouse forms from a saved profile | Wave 1 works without sign-in. MyGreenhouse is optional and owner-driven; ProRez neither drives nor reads it | `[V]` no sign-in (Stage 1); MyGreenhouse `[R]` |
| Ashby | No account to apply; the employer may cap applications (Rivian–VW: 5 roles / 90 days, seen in Stage 1) | "Autofill from resume" upload on the form | The employer's own résumé parser may overwrite fields filled by ProRez. Detect it with the existing post-fill contamination sweep | `[V]` Stage 1; parser overwrite `[H]` |
| Lever | No account to apply. hCaptcha and Cloudflare challenge on the apply page | "Apply with LinkedIn" widget | Submission always needs a human; ProRez may fill and attach, then hand over | `[V]` Stage 1 |
| Workday (Wave 2) | **Account per employer tenant**, with email verification and often a password policy | **Workday Candidate Profile** (per tenant; some tenants offer reuse) | Expect `registration_required` → `verification_required` → `authentication_required` per tenant. Multi-step SPA; never advance steps automatically (M20 rule) | `[R]` |
| SmartRecruiters (Wave 2) | Apply without an account is common; optional candidate account | Candidate profile | Mostly `form_ready` | `[R]` |
| Employer SSO portals (Oracle, SAP SuccessFactors, iCIMS) | Often an account | Varies | `human_intervention_required` until a provider is supported | `[H]` |

## 6. Proposed milestone: M20E "Resumable applications" `[P]`

Owner approval needed.

1. **Detector:** an `assistState` classifier in the content script for sign-in, registration, verification and challenge pages, with fixtures built from public markup patterns. Zero model calls.
2. **Persistence:** additive migration (`application_packages.assist_state`, `state_history`), with state transitions in the service and RLS unchanged.
3. **Resume protocol** (§3.2), with tests:
   - cross-user resume rejected;
   - another posting on the same host rejected;
   - IdP pages never bound;
   - a stale approval invalidates the session;
   - no regeneration on resume.
4. **Dashboard queue view and Telegram panel line**, the latter after Telegram Option B.
5. **Live validation:** Stage 1-style read-only observation of one Workday tenant's sign-in page. This needs separate approval: no account creation, no sign-in.

**Estimate:** 4–6 days for steps 1–4. No live employer interaction is needed until step 5.

## 7. Implemented (2026-12-14) `[V]` offline; no live sign-in was performed

The owner approved starting M20E. Everything below runs behind Autofill (`PROREZ_AUTOFILL_ENABLED`, still off) and Quick Apply.

| Piece | Where | Notes |
|---|---|---|
| Page classifier | `lib/autofill/access.ts` (pure) and `extension/src/content/structure.ts` `readAccess` | `form_ready`, `authentication_required`, `registration_required`, `verification_required`, `human_intervention_required`, `no_form`. It also flags an expired session and identity-provider hosts. It reads only input types, autocomplete tokens, names and labels, headings, button text and a bounded page excerpt. It never reads values, cookies or storage. A form with a CAPTCHA under it (Lever) stays `form_ready`. |
| States | `lib/quick-apply/assist.ts` | The §3.1 states plus `paused`. They are stored in the package's existing `handoff.assist` JSON with a 20-entry history, updated atomically through `jsonb_set`. **No migration.** This deviates from §6.2 to avoid a third pending production migration. Only `approved` packages move. `manually_submitted` comes only from the existing explicit confirmation and is never set here. |
| Reporting | `POST /api/extension/sessions/:id/access`, `reportAccess` in `lib/autofill/service.ts` | The device token and sequence number are validated. The bound posting may report any state. Another page on the same employer origin, or an identity-provider host, may report **only** an access state, and the IdP is stored as `identity_provider` with no path. Any other origin is refused. Paths are masked and query strings dropped. |
| Pause and resume | The service worker reports `paused` when the bound tab leaves the posting. `createSession` re-verifies the owner, job identity, approval and artifact hashes, then records `form_ready` with event `resumed` | No regeneration and no new tasks or artifacts (tested). A stale or withdrawn approval refuses the resume. |
| Telegram | The panel shows an "Employer site: …" line, redrawn by the v2 coordinator. `quickApply.notifyBlockers` (off by default) sends **one** notifying line per blocker state | It never mentions or asks for passwords or codes. |
| Queue | `assistQueue` | Groups: ready to fill, needs you, review before submitting, submitted. The dashboard UI is `[P]`. |

**Tests:**
- `lib/autofill/access.test.ts` (6, minimal pairs).
- `tests/db/m20-autofill.db.test.ts` "M20E resumable applications" (5):
  - pause and resume with the same documents and nothing regenerated;
  - IdP and foreign-origin rules;
  - another owner refused;
  - stale approval;
  - submitted package immutable;
  - queue;
  - Telegram blocker policy.
- `e2e-stage1/stage1-scan.spec.ts` M20E fixtures (sign-in, registration, verification, CAPTCHA, and a real form).

**Limits:**
- The extension has host permission only for Wave 1 ATS hosts, so it can't read an identity-provider page. Leaving the posting is reported as `paused`, and the owner resumes by returning and pressing Start.
- Workday tenant sign-in pages need Wave 2 host permissions.
- No live sign-in page has been observed: §6.5 still needs approval.
