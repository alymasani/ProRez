# 03 — Resume Studio Deep Dive

Resume Studio is ProRez's central product (`apps/web/lib/intelligence/`, `apps/web/lib/studio/`, `apps/web/components/studio/`, `apps/web/app/jobs/[jobId]/apply/`).

---

## 1. End-to-End Generation & Review Lifecycle `[V]`

```mermaid
sequenceDiagram
    actor Owner
    participant UI as Studio UI (resume-studio.tsx)
    participant DB as PostgreSQL (workflow_runs / artifacts / checks)
    participant Worker as Studio Worker (singleton lock)
    participant Codex as Codex CLI (gpt-6.2-sol medium)
    participant Chrome as Playwright Chromium (offline)

    Owner->>UI: Click Generate (fresh_generate)
    UI->>DB: Enqueue workflow_runs (expectedJobHash, expectedEvidenceHash)
    Worker->>DB: Claim row (SKIP LOCKED, 15m lease)
    Worker->>Codex: 1. Direct V2.1 (all 64 eligible units, no pre-gen ATS)
    Codex-->>Worker: Structured JSON resume (~73s, ~21.5k in / 4.6k out)
    Worker->>Worker: Assemble protected fields + guardResume()
    Worker->>Chrome: Render HTML -> PDF + DOM measure (~1.3s)
    Worker->>DB: Atomic commit: ResumeArtifact v1 + raw journal + enqueue auto-review
    Worker->>DB: Claim auto-review (alignment / intel_review)
    Worker->>Codex: 2. ats-context-v2.1 (cached per job+evidence+model, ~160s)
    Worker->>Worker: Deterministic qualification-v3 + coverage.ts
    Worker->>Codex: 3. hiring-review-v3.1 (independent, no ATS statuses, ~100s)
    Worker->>DB: Persist DocumentCheck bound to (v1, docHash, jobHash, evidenceHash, formatKey)
    Owner->>UI: Apply recommendations / manual edit
    UI->>DB: Create immutable ResumeArtifact v2 (v1 review marked stale)
    Worker->>Codex: 4. Reassessment: HM-only (reuses cached ATS, ~90s)
    Owner->>UI: Approve (0 blocking guard issues) -> Export PDF + DOCX
```

---

## 2. Generator Comparison Matrix `[V][R]`

| Generator | Flag / Code Path | Evidence Exposure | Pre-Gen ATS? | Avg Tokens (In / Out) & Latency | 3-Role Blind Mean `[R]` | Status |
|---|---|---|---|---|---|---|
| **Legacy (Op 2)** | `runGeneration` (revision path) | `evidencePack` (capped) | Yes (`ats-context-v1`) | Legacy | N/A | **Active** (revisions of existing drafts only) |
| **M14B (`m14`)** | `PROREZ_INTEL_GENERATOR=m14` (code default) | Capped (7 proj, 55 acc) + code plan + labels | Yes (`ats-context-v1`) | 17.5k / 4.1k, 64s (+ATS 89s) | Weakest (bland one-liners) | Superseded in prod |
| **M15 Lean (`m15-*`)** | `PROREZ_INTEL_COMPOSER` (`lib/composition/`) | 55 → 40 retrieved → 42–44 candidate bank | Yes (`ats-context-v1`) | 111.2k / 29.1k, **582s** (3 roles) | **6.80 / 10** | **[D] Frozen & Retired** (2026-12-09) |
| **Direct V1** | `PROREZ_INTEL_GENERATOR=direct-v1` | All 63–64 eligible structured units | **No** | 65.0k / 12.7k, **200s** (3 roles) | **8.27 / 10** | Selectable via flag |
| **Direct V2.1** | `PROREZ_INTEL_GENERATOR=direct-v2.1` | All 63–64 eligible units, no plan/digest | **No** | 64.2k / 15.1k, **229s** (3 roles) | **8.40 / 10** | **ACTIVE IN PROD** (2026-12-10) |

- **Why M15 was retired `[V][R]`:** Composition valued units almost solely via ATS requirement links; strong unlinked or context-only evidence scored ~0 and was dropped (e.g., ATCO metrics on Affirm, UKF on GDMSI, all 7 ATCO units on Rivian–VW), at ~2.5× latency and ~2× tokens.
- **Reusable M15/M13 infrastructure `[V]`:** Fact guard, protected-field assembly, Chromium DOM/PDF measurement, raw-response journaling (`intel:generation-raw:*`), per-task ceiling ledgers (`TASK_CEILINGS`), and review caching are all retained and active.

---

## 3. Exact Model Call Inventory (`mode: "professional"` = Codex `gpt-6.2-sol` medium) `[V][R]`

| Workflow | Calls | Prompt Version | Caching / Replay | Measured Tokens (In / Out) & Latency `[R]` |
|---|---|---|---|---|
| **Initial Résumé Gen** | 1 (max 2 w/ repair) | `resume-fresh-v2.1` | Raw journal replayed until consumed | 21.3k–21.8k / 4.6k, 72–73s |
| **ATS Interpretation** | 1 (0 on reuse) | `ats-context-v2.1` | Cached by `(userId, jobHash, evidenceHash, model, ats)` | 19.9k–20.6k / 7.3k–9.7k, 144–188s |
| **HM Critique (v3)** | 1 | `hiring-review-v3.1` | Cached by `(docHash, jobHash, evidenceHash, formatKey, model, atsContextKey, engine)`; twin-content reuse | 24.1k–24.7k / 5.2k–7.3k, 87–117s |
| **Reassessment (post-edit)** | 1 (HM only) | `hiring-review-v3.1` | Reuses cached ATS; recomputes `qualification-v3` in 82–200ms | 24.1k–24.7k / 5.3k–6.0k, 85–101s |
| **Apply Critique Recs** | **0** | Deterministic | Creates new immutable version | ms |
| **Page-Fill Correction** | **0 in prod** (`CORRECTIVE_PASSES=0`) | `resume-condense-v3` / `expand-v3` | Shares `TASK_CEILINGS.generation` | ~20k / ~4k when enabled |

---

## 4. ATS / Qualification Engine, HM Engine & Combined Score `[V]`

- **Qualification Engine (`qualification-v3` on `ats-context-v2.1`):**
  - Never runs pre-generation under Direct V2.1; runs post-generation during critique.
  - Formula: `score = 100 * sum(w_i * c_i) / sum(w_i)` over deduplicated capability units (`w`: mandatory/core=3, preferred tech=2, other preferred/behaviour=1, eligibility/background=0; `c`: demonstrated=1.0, transferable=0.5, named-only=0.25 if in record, completed degree=1.0, in-progress=0.75, unknown=0).
  - `coverage.ts` compares Document coverage vs Record coverage (`demonstrated`, `document_gap`, `unknown`, `claimed_only`, `transferable`, `partial`). Passed 141/141 degradation checks `[R]`.
  - File compatibility (`parsing` + `structure`) and Keyword discoverability are strictly separate diagnostics (weight 0).
- **Hiring Manager Engine (`hiring-review-v3.1`):**
  - 12 anchored categories (1–5 → `level*20`, weights sum to 100): `direct_relevance` (15), `engineering_depth` (13), `accomplishment_strength` (13), `credibility` (10), `writing_quality` (9), `transferable_significance` (8), `persuasiveness` (8), `differentiation` (7), `ownership_judgment` (7), `content_prioritization` (5), `information_density` (3), `visual_presentation` (2).
  - Receives **no** ATS statuses/scores (independent verdict).
  - **Known limitations `[V][R]`:** 4-point review noise band; recommendation oscillation on reassessment (does not track accepted trade-offs); occasional omission blind spots (missed UKF on GDMSI, ML classifier on Rivian); no partial apply for Skills recommendations.
- **Combined Score (`overall-v2`):** `0.4 * Qualification (v3) + 0.6 * HM (v3)`, marked **provisional**, withheld if qualification is unavailable or review is stale.

---

## 5. Fact Guard, Renderer, Page Fitting & Editing `[V]`

- **Fact Guard (`lib/studio/facts.ts`):** Deterministic checks (`unsupported_number`, `unsupported_skill`, `no_evidence`, `wrong_evidence`, `attribution_mismatch`, `qualifier_dropped`, `protected_field`, etc.). Blocking issues prevent approval unless fixed or explicitly owner-confirmed. **Known defect:** multi-source bullets with participle clauses (`"Designed … and building …"`) trigger false `attribution_mismatch` blocks `[V][R]`.
- **Renderer (`lib/studio/render.ts`, `format.ts`, `pdf.ts`, `docx.ts`):** Single block model (`resumeBlocks`) drives HTML preview, offline tagged Chromium PDF (inlined WOFF2 fonts, ligatures off), and OOXML DOCX. 5 templates (`jakes`, `modern`, `classic`, `minimal`, `compact`).
- **Measured Page Fitting:** `createChromiumRenderer().measure(html)` measures exact DOM height, per-bullet line counts, `lastLineFill`, and PDF page count (~1.3s). `PROREZ_INTEL_CORRECTIVE_PASSES=0` in prod. **Reserve-bullet deterministic fitting** and **compact single-bullet project formatting** (`**Boardly:** ...`) are both **high-feasibility, low-complexity** extensions requiring 0 extra model calls and 0 schema changes `[V]`.
- **Editing & Evidence Preservation:** Every edit/apply/restore creates an immutable `ResumeArtifact` (`contentHash` SHA-256). Bullets carry `sourceIds`, `origin`, and `locked` flags; prior reviews immediately become stale on edit. **Gap:** no automatic cross-version evidence-loss regression guard on independent regenerations `[V]`.
