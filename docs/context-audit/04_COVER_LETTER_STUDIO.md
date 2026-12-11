# 04 — Cover Letter Studio

## 1. Current Production vs Offline Implementation `[V]`

| Aspect | Production Active (CL-A, Default) | Implemented Offline / Uncommitted (CL-B, Flag-Gated) |
|---|---|---|
| **Feature Flags** | `PROREZ_LETTER_WRITER=v1`, `PROREZ_LETTER_REVIEW=v1` | `PROREZ_LETTER_WRITER=v2`, `PROREZ_LETTER_REVIEW=v2` |
| **Prompts / Skills** | `letter-generate-v1` + `cover-letter-writer` / `letter-review-v1` | `letter-generate-v2` + `cover-letter-writer-v2` / `letter-review-v2` |
| **Evidence Exposure** | `evidencePack(pageLimit: 1)` — **drops 8–16 of 64 eligible units** | **All 64 eligible units** (+800–900 input tokens) + full posting + accompanying résumé (≤6k chars, contact stripped) |
| **Voice Profile** | None | `letterPreferences.voiceProfile` (`lib/studio/voice-profile.ts`) — owner-confirmed items scoped (`reusable|company|role|application`) |
| **Company Context** | Raw board slug (`gdmsi`, `Rivianvw`) on recipient line | Per-company `employerDisplayNames` + optional owner-entered employer notes (with source URL + date; no auto web search) |
| **Fact Guard** | Falsely blocks role/employer wording (`"networking"`, `"Data engineering"`) as unsupported candidate skills (2/3 baseline letters blocked `[R]`) | Clause-classified (`lib/studio/letter-claims.ts`): masks role/employer names; blocks unsupported motivation/employer claims; `review: "semantic"` ("needs confirming") for scope/count/tech-scope slips |
| **Critique & Repetition** | `letter-review-v1` | `LETTER_RUBRIC_V2` (7 categories, never rewards unsourced flattery or unconfirmed motivation) + deterministic `lib/intelligence/letter-style.ts` cross-letter opening/closing repetition warning |
| **Résumé Binding** | Weak version link | Immutable `basis: { resumeVersionId, resumeContentHash }` in `LetterContent`; cache key binds `relatedResumeHash` & `profileHash` |
| **Package Readiness** | Basic | `lib/studio/package-readiness.ts`: 8 explicit states (`omitted`, `missing`, `awaiting_review`, `blocked`, `needs_confirmation`, `draft`, `approved_with_suggestions`, `approved`). Separate from résumé score. |

---

## 2. Lifecycle & Model Call Footprint `[V][R]`

```mermaid
flowchart LR
    JD["Job Description + Display Name + Optional Employer Notes"] --> Writer["Cover Letter Writer (1 Codex Sol-medium call, ~20k in / 1.1k out, ~21s)"]
    Ev["All 64 Eligible Units (CL-B) + Voice Profile + Accompanying Resume"] --> Writer
    Writer --> Guard["Clause-Classified Fact Guard (letter-claims.ts) + Style Check (letter-style.ts)"]
    Guard --> Art["Immutable CoverLetterArtifact (basis: resumeContentHash)"]
    Art --> Crit["Cover Letter Critique (1 Codex Sol-medium call, ~25k in, cached)"]
    Crit --> Ready["Package Readiness (package-readiness.ts) -> Approve -> PDF/DOCX Export"]
```

---

## 3. Verified Gaps & Remaining Work `[V][R]`

1. **CL-B is uncommitted and inactive in production:** All CL2–CL4 code lives in the dirty working tree and is flag-gated off (`PROREZ_LETTER_WRITER` unset in `.env.supabase.local`).
2. **CL-B live validation not yet run:** The 9-call CL-B validation plan (`apps/web/docs/cl/LETTER_CLB_PLAN.md`, approval hash `41fbc7bb86609a7e`) awaits owner authorization.
3. **Owner Voice Profile not populated:** `letterPreferences.voiceProfile` schema and UI (`letter-settings-section.tsx`) exist, but the owner's confirmed identity, motivations, stories, and style preferences have not been entered yet.
4. **7-op Evidence Reconciliation not applied to production:** `scripts/letter-cl-b-evidence.ts` (manifest `f559438a03b4609d` covering ATCO three outcomes & ParaGuardian sole developer) was applied only to scratch DB `prorez_cl_b`, not production.
