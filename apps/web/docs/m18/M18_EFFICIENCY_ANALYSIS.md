# M18 — Everyday Production Efficiency Investigation (Target: 30–50% Reduction)

**Baseline (Verified Cold-Cache Complete Package, Codex `gpt-6.2-sol` medium, `$0` ChatGPT Plan) `[V]`:**
- **5 calls total:** ~110k input / ~24.2k output tokens (~6.9 min sequential wall-clock).
  1. Résumé Gen (`direct-v2.1` + ATS guidance): ~22.5k in / ~4.8k out (~78s)
  2. ATS Interpretation (`ats-context-v2.1`): ~20.2k in / ~8.5k out (~160s)
  3. HM Critique (`hiring-review-v3.1`): ~24.4k in / ~6.0k out (~100s)
  4. Cover Letter Gen (`CL-B letter-generate-v2`): ~20.8k in / ~1.0k out (~18s)
  5. Cover Letter Critique (`CL-B letter-review-v2`): ~21.8k in / ~3.9k out (~56s)
- **Warm-cache (ATS cached):** 4 calls, ~89.5k in / ~15.7k out (~4.0 min).

---

## Root Cause of Routine Token Bloat `[V]`
Every single one of the 5 calls independently serializes the **entire ~15–16k-token master evidence record** (all 68+ contributions, notes, limitations, and experience descriptions) — repeating ~75k–80k identical input tokens across one application package, while ephemeral `codex exec` achieves only 0–7% prompt-cache hit rate.

---

## Controlled Efficiency Levers (Retaining Sol Medium & Full Direct V2.1 Quality)

| Lever | Mechanism | Est. Input Token Savings | Est. Latency Savings | Quality Risk |
|---|---|---|---|---|
| **1. Task-Scoped Review Context (HM + CL Review)** | Keep full 68–77 unit evidence for **Direct V2.1 generation** & **ATS interpretation** (never reviving M15 pre-filtering!), but pass HM critique & CL review only the **cited evidence + 1-line compact inventory of omitted high-value units** (dropping redundant notes/limitations on unshown entries). | **−18k to −24k** (−16% to −22%) | −15% to −25% | **Low** (benchmark before activating) |
| **2. Safe Parallel Execution of Independent Tasks** | Once Résumé v1 is persisted (~78s), run **ATS interpretation**, **HM critique** (already ATS-independent in v3.1!), and **CL-B generation** in parallel instead of sequentially. | 0 tokens | **−2.5 to −3.2 min** (critical path 6.9m → **~3.7m**) | **Zero** (identical prompts & outputs) |
| **3. Targeted Revision Scoped Payload (Op 2)** | On single-entry or targeted edits, send only the target entry's full evidence + compact outline of the rest of the résumé instead of the full 68-unit dump. | **−12k to −15k / revision** | −25% to −35% / revision | **Low** (protected by active regression prevention) |
| **4. Persistent Job-Level `ats-context-v2.1` Sharing** | Share cached `ats-context-v2.1` across all versions of an application AND across identical `jobDescriptionHash` re-postings (already active per-application; extend lookup across same `jobDescriptionHash`). | **−20.2k** on warm/reposted jobs | **−160s** | **Zero** |
| **5. Compact Structured Evidence Prompt Format** | Strip repetitive boilerplate keys/labels in `structuredPromptLine()` while keeping every mechanism, metric, ownership, and limitation verbatim. | **−10k to −15k** across 5 calls | −10% | **Zero** (lossless formatting) |

### Projected Combined Everyday Footprint (Post-Benchmark Activation)
- **Cold-cache complete package:** ~110k → **~65k–75k input tokens (−32% to −41%)**, critical-path latency ~6.9 min → **~3.5–3.8 min (−45%)**.
- **Warm-cache complete package:** ~89.5k → **~50k–58k input tokens (−35% to −44%)**, critical-path latency ~4.0 min → **~2.0 min (−50%)**.
- **Rule:** Activate each lever only after controlled before/after quality validation confirms zero loss in ATS coverage, technical depth, or hiring-manager score.


## 4. Controlled Post-Approval Measurement (`[V]`, 72-Accomplishment Evidence Bank)

Measured deterministically via `scripts/m18-post-approval-validate.ts` against the live post-approval evidence bank (`evidenceHash=fa9c6a6db707b32cfa4ecccf666e1cb6`, 72 eligible accomplishments, 36 with structured facts; **0 extra model calls**; **100% full eligible evidence retained for the résumé writer**):

| Lever | Metric | Baseline | Optimized | Savings | Status |
| :--- | :--- | ---: | ---: | ---: | :--- |
| **Lever 5: Compact `structuredPromptLine()`** | Structured fact block across 36 accomplishments | `18,975` chars | `13,650` chars | **-5,325 chars (-28.1%, ~1,331 tokens/call)** | `[V]` Measured; not yet activated in prod |
| **Lever 1: Task-Scoped Review Context** | Cited-only compact evidence (16 cited sources vs 72 total) for HM/CL review calls | `32,461` chars | `8,347` chars | **-24,114 chars (-74.3%, ~6,029 tokens/review call)** | `[V]` Measured; not yet activated in prod |

### Key Takeaway
- Retaining **100% of eligible evidence** for the résumé writer while moving repeated per-bullet boilerplate out of `structuredPromptLine()` (Lever 5) and scoping HM/CL reviewer payloads to cited sources (Lever 1) saves **~17,300+ input tokens per full application package** without reintroducing M15 evidence-selection risk.
- Evidence-sensitive ATS cache keys (`evidenceHash`) and document-version binding (`basis.resumeContentHash`) remain intact across all measurements.


## 5. Live Provider-Reported HM Review Efficiency Benchmark (`[V]`)

Executed via `scripts/m18-review-efficiency-bench.ts` on Affirm (`Software Engineer I, Backend`) against the live 72-accomplishment bank (`evidenceHash=fa9c6a6db707b32cfa4ecccf666e1cb6`, Codex `gpt-6.2-sol` medium):

- **Evidence payload:** `32,461` chars (Arm A full) → `12,747` chars (Arm B task-scoped: 16 full cited accomplishments with compact ownership/limitations + 12 compact relevant omitted accomplishments + required job competencies) = **-60.7% evidence payload reduction**.
- **Arm B provider-reported usage:** `15,491` input tokens, `910` output tokens, `130` reasoning tokens, `18.05s` latency.
- **Arm B critique quality (`overallScore=77`):**
  - Identified 5 specific high-value omitted accomplishments from the compact omitted inventory (Fridge Scanning App backend tests, Cinema Ticketing API Spring Boot/JPA/MySQL, Stock Market Analyzer AWS DynamoDB, WeSave Flask/Firestore, ATCO SharePoint operations).
  - Enforced all 5 factual/ownership/limitation constraints (SOAR apogee `designed` + 64 KB configured heap budget, static-fire 1M design scale, ATCO single-redesign attribution, ParaGuardian SMS retry/lease limits, ParaGuardian contract vs field verification).
- **Arm A note:** Hit a 240-char schema string-length cap on `ownershipOrFactualFlags.3` (no silent retry).
- **Activation status:** Measured & validated `[V]`; **not yet activated in production** so core M18 release is not delayed. Full 72-accomplishment evidence bank remains untouched for résumé generation.
