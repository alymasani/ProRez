# M21 Autofill Coverage Analysis & Implementation Requirements (Affirm Stage 2 Pilot Prep)

Date: 2026-12-14 · Status: `[V]` findings derived from the live Affirm Greenhouse schema (`8222698003`, 19 fields) and deterministic resolver (`lib/autofill/facts.ts`, `intents.ts`, `resolve.ts`, `extension/src/content/scan.ts`). No personal values are recorded here.

---

## 1. Current Coverage on Affirm (Greenhouse, 19 Fields)

| Group | Count | Fields | Current ProRez behavior |
|---|---:|---|---|
| **Filled from verified profile** | 4 | `Email`, `Phone`, `LinkedIn Profile`, `GitHub` | Deterministic fill with read-back verification |
| **Document attach** | 1 | `Resume/CV` | Exact SHA-256-verified PDF attachment |
| **Abstained — multi-word full name** | 2 | `First Name`, `Last Name` | `buildFacts` splits `name.full` only when `parts.length === 2` (safe abstention for 3+ word names) |
| **Abstained — profile-adjacent / common** | 6 | `Preferred First Name`, `Preferred Name`, `Current Company`, `Name Pronunciation`, `Twitter`, `Portfolio`, `Other Links` | Intentionally never guessed |
| **Abstained — dynamic `react-select` / employer-specific** | 3 | `Which U.S. State or Canadian Province do you reside in?`, `How did you first learn about Affirm as an employer?`, `Have you previously been employed at Affirm for any length of time?` | Options load dynamically on open (Greenhouse `react-select`) and/or employer-specific with 0 Answer Bank entries |
| **Sensitive — strictly manual** | 2 | `Pronouns`, `Do you now, or will you in the future, require immigration sponsorship to work for Affirm in Canada?` | Never filled automatically (policy invariant) |

---

## 2. High-Value Coverage Opportunities for M21 (Without Guessing or Breaking Safety)

### A. Explicit Name Fields in Master Profile (`firstName`, `lastName`, `preferredName`)
- **Finding:** `buildFacts` conservatively abstains on `name.first` and `name.last` whenever a candidate's full name has 3+ tokens, dropping coverage on `First Name` and `Last Name` across every Greenhouse/Workday form.
- **M21 Requirement:** Add optional, owner-confirmed `firstName`, `lastName`, and `preferredName` fields to Master Profile settings (stored in `master_resumes.letter_preferences` or dedicated columns; no heuristic splitting when explicit values exist). `Preferred First Name` / `Preferred Name` fills **only** when the owner explicitly sets `preferredName` — never inferred from `firstName`.

### B. Province / State Full-Name Alias Matching (`location.region`)
- **Finding:** `buildFacts` derives `location.region` as a 2-letter code (e.g. `AB`) while Greenhouse/Ashby province dropdowns list full names (e.g. `Alberta`) or `Alberta (AB)`.
- **M21 Requirement:** Extend `matchOption` in `lib/autofill/resolve.ts` for `location.region` to accept exact canonical 2-letter code ↔ full province/state name equivalence (`CA_REGIONS` / `US_REGIONS`) when a unique option matches.

### C. Deterministic Answer Bank Coverage for Common Non-Sensitive Questions
- **Previous employer relationship** (`Have you previously been employed at {employer}...?`):
  - **Safe deterministic rule:** When the owner has a confirmed **global** Answer Bank rule or checks `experiences` (verified employment history) — wait: **never** infer "No" from an incomplete employment list! Instead, support an explicit owner-confirmed Answer Bank entry scoped by `{employer}` (or owner-confirmed per-application answer during M21 review) that maps cleanly to `"No"` / `"I have not previously been employed at {employer}"` via normalized option-intent matching only when unambiguous.
- **Referral / source** (`How did you first learn about {employer}?`):
  - **Safe deterministic rule:** Allow a single owner-confirmed global Answer Bank preference (e.g. `"Company Career Site"` / `"Job Board"`) matched only when the dropdown offers an exact/canonical match; abstain otherwise.
- **Current company:**
  - Only fill from verified current employment (`isCurrent: true` in `experiences`) when explicitly enabled by the owner, or abstain if multiple/none (e.g. student).

### D. Dynamic Dropdowns (`react-select`) & Custom Controls (Ashby Yes/No, Type-Ahead)
- **Current limitation (D11):**
  - Greenhouse `react-select` menus do not mount `[role="option"]` nodes into the DOM until the control is focused/clicked. Read-only scanning (`scan.ts`) inspects mounted menus, `<datalist>`, backing `<select>`, and `.select__single-value` without touching the page.
  - Ashby styled Yes/No button pairs and location type-ahead comboboxes are reported as `custom` / unsupported and left manual.
- **M21 Requirement:**
  - Keep **preflight / Stage 1** strictly read-only (never click or open menus during passive scans).
  - For **explicitly owner-authorized Stage 2 / M21 fill sessions** on supported Wave 1 adapters only:
    - Implement a bounded, reversible `react-select` option-open-and-read primitive in `extension/src/content/widgets.ts` (triggered ONLY when the owner clicks Fill, never during scan; reads `[role="option"]`, selects ONLY an exact single match, verifies `.select__single-value` read-back, closes menu on Escape if no exact match).
    - Keep type-ahead location APIs and unverified custom controls manual until provider-specific read-back verification is proven on fixtures.

### E. Non-Negotiable Safety Invariants Preserved
- **Sensitive, legal, EEO, pronouns, work-authorization, sponsorship, background-check, and consent/attestation fields** remain **strictly manual** — never auto-answered or guessed.
- **No blanket inference** for employer-specific or ambiguous questions; every reusable answer requires explicit owner confirmation in the Answer Bank.

---

## 3. Verified Before vs After Coverage (M21 Application Profile Implemented)

Measured deterministically in `lib/autofill/resolve.test.ts` (`M21 Application Profile, province/state aliases, and before/after coverage`) using a synthetic 3-word legal name candidate (`Sam Jordan Rivera`), distinguishing **required** vs **optional** fields. Sensitive fields remain strictly manual (0 auto-filled); jurisdiction-confirmed work authorization/sponsorship values surface only as read-only review suggestions.

| Fixture | Required Covered (Before → After) | Optional Covered (Before → After) | Sensitive (Strictly Manual) | Key Gains |
|---|---|---|---|---|
| **Greenhouse (Affirm 19-field schema)** | `4/8` (50%) → `7/8` (88%) | `2/11` (18%) → `6/11` (55%) | 2 (0 auto-filled; CA sponsorship shows read-only suggestion) | Legal First/Last Name, Province alias (`AB` → `Alberta`), Referral source, Preferred Name, Portfolio, Current Company |
| **Ashby (11-field early-career)** | `5/6` (83%) → `5/6` (83%) | `2/5` (40%) → `5/5` (100%) | 1 (0 auto-filled; CA work auth shows read-only suggestion) | Preferred Name, Portfolio, Open to relocate (`Yes`) |
| **Lever (10-field intern)** | `4/5` (80%) → `5/5` (100%) | `2/5` (40%) → `5/5` (100%) | 0 | Current Company, Preferred Name, Portfolio, Referral source |

**Notes:**
- On Greenhouse, the remaining `1/8` required field is the sensitive immigration sponsorship question (strictly manual by policy).
- On Ashby, the remaining `1/6` required field is the sensitive Canadian work authorization question (strictly manual by policy).
- Live Greenhouse `react-select` dropdowns whose options are not mounted in the DOM until clicked still abstain during read-only preflight scans (D11); authorized option-open-and-read interaction remains tracked for the next M21 extension phase.
