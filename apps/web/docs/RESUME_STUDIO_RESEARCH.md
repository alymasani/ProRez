# Resume Studio Research & Benchmarking Audit

Date: 2026-11-30
Scope: Time-boxed technical audit of commercial résumé tools, Reactive Resume source code, official ATS vendor documentation, and university engineering résumé guidance prior to finalizing ProRez Resume Studio.

---

## 1. Commercial Reference Products (Documented Functionality vs. Marketing Claims)

| Product | Documented Functionality | Marketing Claims / Unconfirmed Details | Architectural Takeaway for ProRez |
|---|---|---|---|
| **Teal** (`tealhq.com`) | Master Career History library; toggles bullets/experiences on or off per tailored version; prompts whether edits propagate to all versions or current only; colour-coded keyword matching (in résumé / in master / missing); Job Tracker + Chrome extension; **PDF export only (no DOCX)**. | Match score formula is proprietary/undocumented; required vs. preferred qualification split unconfirmed. | Adopt master-to-tailored toggle model and color-coded "in résumé / in master / gap" UI; add **DOCX export** alongside PDF. |
| **Rezi** (`rezi.ai`) | Live "Rezi Score" (0–100) across ~23–27 rules grouped into Content, Formatting, Optimization, Best Practices, and Application Ready; AI bullet writer; PDF/DOCX/Google Drive export. | Claims résumés "pass ATS filters" via score; third-party reviews note generic high scores even with weak job alignment. | Separate **Writing Quality** from **Job Alignment** and **ATS Readability** so good formatting never hides missing qualifications. |
| **Jobscan** (`jobscan.co`) | Match Rate (0–100%, recommends ≥75%); hard skills weighted higher than soft skills; exact-match focus; separate Education & Seniority checks; ATS-specific formatting tips (tables, headers/footers, dates). **No self-serve public API** (enterprise partnership only). | Claims to "mimic the logic real ATS use". Required vs. preferred skills appear pooled. | Enforce exact-term + acronym visibility without keyword stuffing; separate required vs. preferred vs. eligibility checks; clearly state internal score is not an employer ATS score. |
| **Huntr** (`huntr.co`) | Kanban tracker, job clipper, tailored résumé linked directly to each job card, keyword extractor, PDF + DOCX export. | Markets "core responsibilities and qualifications" matching; exact scoring algorithm undocumented. | Bind tailored résumé/cover-letter versions, validation checks, exports, and pinned submitted versions directly to the job's `applications` workspace. |

---

## 2. Open-Source Reference Audit: Reactive Resume

- **Repository:** `https://github.com/reactive-resume/reactive-resume`
- **Inspected commit:** `ee033f02f652ce4b8cee544de7968c51e89a07e8` (v6.1.2, 2026-11-30)
- **License:** MIT License (Copyright 2026 Amruth Pillai). *No Reactive Resume source code was copied into ProRez.*
- **Inspected Source Paths & Findings:**
  - `packages/schema/src/resume/data.ts`, `write.ts`, `json-schema.ts`: Strict Zod schemas as canonical source of truth, driving API DTOs, renderers, and importers.
  - `packages/resume/src/patch.ts`, `patch.test.ts`: Validated RFC 6902 JSON Patch operations (`add`, `remove`, `replace`, `move`, `copy`, `test`) with structured path-specific error messages (`ResumePatchError`) instead of silent full-document rewrites.
  - `packages/resume/src/ats-pdf/` (`extract.ts`, `pdf-ops.ts`, `locate.ts`, `score.ts`, `verdict.ts`) & `packages/pdf/fixtures/ats/` (`image-only-scan.pdf`, `outlined-text.pdf`, `type3-font.pdf`): Dedicated PDF text-layer, font-mapping, layout/reading-order, contact, and date verification separated from job-match tips; explicitly documents that scores reflect text recoverability, not interview probability (`docs/guides/using-the-ats-checker.mdx`).
  - `packages/pdf/src/forme/` & `packages/docx/src/html-to-docx.ts`: Deterministic PDF/DOCX generation with font subsetting/embedding checks and DOCX extraction tests (`packages/import/src/docx-text.ts`).
  - `packages/ai/src/models.ts`: Provider abstraction covering OpenAI (`gpt-6-luna`, `gpt-6-astra`, `gpt-4.1`), Anthropic, Gemini, OpenRouter, and Ollama.
  - `packages/db/src/schema/applications.ts` & `resume.ts`: Pinned `sentResumeVersionId` on submitted applications and immutable version rows.

---

## 3. Official ATS Vendor & University Guidance

- **Greenhouse** (`support.greenhouse.io/hc/en-us/articles/200989175`, `articles/115004600186`):
  - Accepts `.pdf`, `.docx`, `.doc`, `.rtf`, `.txt`; files **over 2.5 MB are attached but not parsed**.
  - Recruiters run literal/Boolean full-text searches over parsed text and can require vs. prefer terms.
  - Avoid putting contact info in headers/footers, complex tables, or multi-column text boxes that disrupt parsing.
- **Lever** (`help.lever.co/hc/en-us/articles/20087345054749`):
  - Cannot parse image-only PDFs or scans; text must be selectable.
  - Parses employment dates (`Mon YYYY – Mon YYYY`) to compute experience duration.
- **Ashby & Workday** (`docs.ashbyhq.com`, Workday developer docs):
  - Prefer single-column, text-based PDF/DOCX; criteria-based review looks for demonstrated evidence in bullets rather than keyword repetition; knockout questions act on application form answers rather than résumé prose.
- **University of Calgary Career Services / Schulich Engineering**:
  - 1 page preferred for undergraduate/co-op/internship applications (2 pages max).
  - Standard headings (`Education`, `Experience`, `Projects`, `Technical Skills`, `Awards`), action verb + technical implementation + verified result bullets, tailored per posting.
- **Do commercial "ATS scores" predict employer rankings?**
  - **No empirical evidence or peer-reviewed study** shows Jobscan/Rezi/Teal/Huntr scores predict employer ATS ranking or callbacks. Consumer scores must be presented strictly as internal ProRez diagnostics.

---

## 4. Implementation Decisions Made for ProRez

1. **Canonical schema & immutability:** `resumeContentSchema` / `letterContentSchema` in `lib/studio/content.ts` with SHA-256 `contentHash`, DB-immutable `resume_artifacts` / `cover_letter_artifacts`, and trigger-pinned `submitted_resume_id` / `submitted_cover_letter_id`.
2. **Evidence-constrained policy & locks:** Deterministic `guardResume` (`lib/studio/facts.ts`) enforces R01–R09 (numbers, skills, cross-experience citations, `[verify]` flags, protected `title`/`organization`/`dates`, simulated-vs-real-world R06, WIP-vs-completed R07) plus `enforceLocks` (`lib/studio/integrity.ts`) preserving locked summaries, skills, order, entries, and bullets.
3. **Two genuinely independent parsers per format:**
   - PDF: `unpdf` (`pdfjs-dist`) cross-checked against pure TypeScript + `node:zlib` native stream/`ToUnicode` parser (`lib/studio/pdf-native.ts`). (Avoided `pdf-parse` v2 as a second PDF parser because it wraps `pdfjs-dist` v5.)
   - DOCX: custom OOXML `word/document.xml` extractor (`lib/studio/docx.ts`) cross-checked against `mammoth`.
4. **Five separated assessments:** (E) Evidence Integrity Gate (pass/fail, overrides all scores), (A) ATS Readability, (B) Job Alignment (`lib/ats/analyze.ts`), (C) Writing Quality (`lib/ats/quality.ts`), and (D) Candidate Fit (`lib/ats/fit.ts`, computed solely from master evidence, invariant to résumé edits).
5. **Privacy & security:** Contact PII (`email`, `phone`, `location`, `links`) omitted from AI prompts and reinserted during deterministic rendering; job descriptions placed inside delimited untrusted `<job_posting>` blocks; headless Codex (`gpt-6-luna`) runs with all tool features disabled, read-only sandbox, ephemeral empty temp directory, and stripped environment.

---

## 5. External Scanner Benchmarking Workflow (Manual / Pending Execution)

Automated scraping or automated account creation on Jobscan, Rezi, or Teal is intentionally prohibited. When manually benchmarking with synthetic fixtures:

1. Export the synthetic `Jordan Patel` (`benchmarkEvidence()`) Arm D PDF and DOCX for a target fixture (e.g., `bench-embedded-1` and `bench-backend-1`).
2. Never upload real personal résumés to external scanners without explicit permission.
3. Upload the synthetic PDF and paste the synthetic job description into:
   - **Reactive Resume ATS Checker** (`https://rxresu.me/ats-checker`)
   - **Jobscan** (authenticated manual session)
   - **Rezi** (authenticated manual session)
   - **Teal** (authenticated manual session)
4. Record: scanner name, test date, fixture ID & version, returned score, detected parsing/formatting issues, differences from ProRez assessments, and known limitations.

*Current status (2026-11-30):* **Pending manual external execution** (no automated accounts created; no external uploads performed).

## Gemini Developer API audit (2026-11-30)

Sources (official, read 2026-11-30; ai.google.dev/gemini-api/docs/* now redirects to aistudio.google.com/docs/*): models, pricing, rate-limits, structured-output, thinking, interactions, api-errors, terms (effective 2026-03-23).

- **Models.** Stable Flash-family text models with a free tier: `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`. `gemini-3-flash-preview` is preview. `gemini-2.5-flash` is deprecated (routes to 3.5-flash-lite from 2026-12-01). **Default chosen: `gemini-3.8-flash`** (newest stable Flash) with **`gemini-3.5-flash-lite`** as secondary. Both are configurable. Choice is by documentation only: no live quality benchmark has been run (no key yet).
- **Limits.** Google no longer publishes per-model free-tier RPM/TPM/RPD; they are shown per project in AI Studio (aistudio.google.com/rate-limit). Limits are per project, not per key; daily quotas reset at midnight Pacific. ProRez therefore hard-codes no quota: it reacts to 429s (`rate_limit_exceeded` → backoff and retry; `quota_exceeded` → park that model until midnight Pacific) and offers an optional local cap (`PROREZ_GEMINI_DAILY_REQUESTS`).
- **API.** Documented REST surface is the Interactions API: `POST /v1beta/interactions`, header `x-goog-api-key` (+ `Api-Revision: 2026-05-20` as in the examples), body `model`, `system_instruction`, `input`, `response_format {type:"text", mime_type:"application/json", schema}`, `generation_config {thinking_level, max_output_tokens}`, `store:false` (stateless). Reply text in `steps[type=model_output].content[type=text].text`; `status` `completed`/`incomplete`/…; usage `total_input_tokens`, `total_output_tokens` (excludes thoughts, by the documented example arithmetic), `total_thought_tokens`, `total_cached_tokens`. Unsupported schema keywords (minLength/maxLength…) are ignored server-side; zod re-validates every reply.
- **Thinking.** `thinking_level`: 3.8-flash supports low/medium/high (no minimal); Flash-Lite supports minimal..high. Thinking tokens are billed as output. Default `low`.
- **Data use (free tier).** Google uses prompts and responses to improve its products; human reviewers may read them; the terms say not to submit personal information to unpaid services; EEA/CH/UK users must use paid services. Paid tier: not used for training. ProRez response: explicit consent (versioned) before any Gemini call, no contact details in any prompt, employer/school/project names and the owner's name replaced with placeholders (restored locally), `store:false`.
- **Billing caveat.** The API cannot tell ProRez whether a key's project has billing enabled. Free-only use requires a key from a project without billing; this is documented in `.env.example` and the studio.
- **Open questions.** Live quality versus GPT-6 Luna, measured tokens per résumé, and actual free-tier capacity for ~10 résumés/day are unmeasured until a key is configured (`npm run gemini:smoke`, then real runs).
