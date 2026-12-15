# M20 Live Stage 2 — Proposed Candidate Applications (Owner Approval Required)

Date: 2026-12-14 · Status: `[PEND]` awaiting explicit owner authorization per posting. **No live fields have been filled, no files attached, and no applications submitted.**

## Prerequisites before running any live Stage 2 test

1. **Production migration (`20270120000000_m20_autofill`):** `[V]` **Applied 2026-12-14** (RLS enabled, `anon`/`authenticated` revoked, verified up to date).
2. **Extension build:** `[V]` Built to `apps/web/extension/dist` against `http://127.0.0.1:3000`. Verified extension ID: **`bckkegajekbejppafailgbclppmfmbnl`** (from `apps/web/extension/dev-key.json`).
3. **Owner local setup (off by default until you approve):**
   - Add `PROREZ_EXTENSION_IDS=bckkegajekbejppafailgbclppmfmbnl` to `apps/web/.env.supabase.local` and restart `web:cloud`.
   - Open Chrome (`chrome://extensions`), enable **Developer mode**, click **Load unpacked**, and select `D:\Side Projects\ProRez\ProRez\apps\web\extension\dist`.
   - Open `http://127.0.0.1:3000/settings/extension`, click **Create pairing code**, and paste the code into the ProRez Autofill side panel.
4. **Approved packages:** Each posting below must have an **approved** Quick Apply package in ProRez before filling/attaching.
5. **Disclosure warning:** Approving a résumé does **not** authorize employer disclosure. Attaching a PDF or typing into Greenhouse, Ashby, or Lever forms may immediately upload the file or autosave typed text to the employer before submission. Do not submit during Stage 2 unless you independently choose to apply.

---

## Proposed live Stage 2 candidates (1 per Wave 1 ATS provider)

### 1. Greenhouse — Affirm, Software Engineer I, Backend
- **Job ID:** `job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9` (`discoveryStatus: saved`; **live posting verified OPEN** via read-only Greenhouse board API `HTTP 200`, `Remote Canada`, updated `2026-12-04`)
- **Exact URL:** `https://job-boards.greenhouse.io/affirm/jobs/8222698003`
- **Existing package / documents (verified 2026-12-14):** Quick Apply package `6e01b91c-659e-4afa-9322-451040ba279a` (`status: review_ready`, `letterMode: with_letter`, `revision: 2`):
  - **Résumé v4** (`res-82731734-06ef-4dda-97ca-ff512693b318`, content SHA-256 `c2fa2b6eddf969ab7e5295bf946125842fdbcac58155383084924f0166e2a9b0`) — `approved: false`, ATS/hiring-manager review `not_reviewed`, **no exported PDF yet**.
  - **Cover Letter v2** (`cl-7551668c-e15a-4703-a0f9-63fdebc00041`, content SHA-256 `efc18e1478cb3e87500b6ef10ae5aa4358d0959a58a4f12e1cbc4360f08c3332`) — `approved: true` (`2026-12-12`), review score `83`, **WARNING: `writtenFor: "3"` (`boundToCurrent: false`)** — written for résumé v3, not v4! `approvePackage` will refuse approving this `with_letter` package until either (a) résumé v4 is approved résumé-only, or (b) a cover letter bound to v4 is explicitly authorized/prepared, and PDF export(s) are generated (`exportedDocuments: []` today).
- **Proposed standard-field answers (from verified master profile — name, email, phone, location, LinkedIn & GitHub links present):** first name, last name, email, phone, location/city, LinkedIn URL, GitHub URL, school/education where matched by own label (phone country-code dropdown and yes/no enrolment questions excluded by D1/D2).
- **Proposed employer-specific answers:** None pre-populated (Answer Bank currently has 0 entries; any employer-specific questions stay abstained/manual unless you confirm them in the side panel).
- **Sensitive questions & consent:** Work authorization, sponsorship, EEO/self-identification, attestations, and privacy/data-retention checkboxes remain **manual only** (never autofilled).
- **Documents to attach:** Approved Résumé PDF (v4 after owner approval) and Approved Cover Letter PDF (v2, if a cover-letter file input exists).
- **Expected authentication / CAPTCHA:** Public Greenhouse hosted form (no sign-in expected; optional MyGreenhouse untouched; no mandatory pre-form CAPTCHA expected).
- **Expected unsupported controls:** Dynamically loaded Greenhouse `react-select` menus whose options load only on open remain manual (D11 read-only reader reports mounted options / backing selects / pre-selected single-values without clicking).
- **Exact information disclosed if authorized:** Standard profile contact/education fields filled + approved Résumé v4 PDF (+ Cover Letter v2 PDF if attached) disclosed to Affirm (`job-boards.greenhouse.io`).
- *(Alternates: AutoTrader.ca Co-op Student `https://job-boards.greenhouse.io/autotradercanada/jobs/8201416003` with approved résumé v5, or Stage-1-scanned AON3D Software Developer Intern `https://job-boards.greenhouse.io/aon3d/jobs/4504702009`.)*

### 2. Ashby — Feathery, Full Stack Engineer, Early Career
- **Job ID:** `job-bd99c5f7-b865-421c-8393-68d468b19e8d` (`discoveryStatus: discovered`, Stage 1 scanned `[V]`, **live posting verified OPEN** `HTTP 200` on 2026-12-14)
- **Exact URL:** `https://jobs.ashbyhq.com/feathery/0814d62d-2742-454a-b8f4-7e302fdf5a24/application`
- **Existing package / documents:** None yet — requires creating and approving a Quick Apply package (résumé, optionally cover letter) before Stage 2.
- **Proposed standard-field answers (from Stage 1 scan — 6 fields, 5 required):** 5 standard profile fields (name, email, phone, links/education as matched).
- **Proposed employer-specific answers:** None (Stage 1 found 0 abstain questions; Answer Bank has 0 entries).
- **Sensitive questions & consent:** 0 sensitive fields seen in Stage 1; any work-authorization, sponsorship, consent, or styled Yes/No controls remain strictly manual.
- **Documents to attach:** Approved Résumé PDF (once generated and owner-approved).
- **Expected authentication / CAPTCHA:** Public Ashby application form; no sign-in or CAPTCHA seen in Stage 1. (Note: if Ashby's resume parser overwrites fields after upload, the post-fill contamination sweep flags it.)
- **Expected unsupported controls:** 1 location type-ahead control (stays manual).
- **Exact information disclosed if authorized:** Standard profile fields + approved Résumé PDF disclosed to Feathery (`jobs.ashbyhq.com`).
- *(Alternate: Veeda AI Internship - Software Engineering `https://jobs.ashbyhq.com/veeda-ai/84dfad5c-d790-4c4a-9411-40b676b1abbb`.)*

### 3. Lever — EQ Bank, Intern, Software Engineer (Winter 2027)
- **Job ID:** `job-bfa331ff-3f7b-43ed-8bea-fd9ff840fc65` (`discoveryStatus: discovered`, Stage 1 scanned `[V]`, **live posting verified OPEN** `HTTP 200` on 2026-12-14)
- **Exact URL:** `https://jobs.lever.co/eqbank/c924506b-22ad-4906-aea5-61d9b79163f3/apply`
- **Existing package / documents:** None yet — requires creating and approving a Quick Apply package before Stage 2.
- **Proposed standard-field answers (from Stage 1 scan — 14 fields, 7 required):** 5 standard profile fields (full name, email, phone, location/links).
- **Proposed employer-specific answers:** 2 custom questions abstained in Stage 1 — stay manual unless you confirm answers in the Answer Bank.
- **Sensitive questions & consent:** 6 sensitive fields observed in Stage 1 (work authorization, background check, and 4 self-identification questions) — strictly **manual only** (never autofilled).
- **Documents to attach:** Approved Résumé PDF (once generated and owner-approved).
- **Expected authentication / CAPTCHA:** No account required; **hCaptcha / Cloudflare challenge present on page** (D12) — ProRez never interacts with CAPTCHAs and submission stays strictly human.
- **Expected unsupported controls:** 0 unsupported controls observed in Stage 1.
- **Exact information disclosed if authorized:** Standard profile fields + approved Résumé PDF disclosed to EQ Bank (`jobs.lever.co`).
- *(Alternate: Veeva Associate Software Engineer in Test `https://jobs.lever.co/veeva/fecaef42-b5c1-4fb2-b819-058171174ed1`.)*
