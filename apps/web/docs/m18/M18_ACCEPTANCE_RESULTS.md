# M18F — Live Experimental Results, M16 Extraction & CL-B Validation

**Date:** 2026-12-11  
**Retained Artifacts (gitignored, no PII committed):**
- Résumé PDFs & summary: `apps/web/docs/m16/m16j/private/m18/kepler-exp/` (`kepler-v1.pdf`, `kepler-m18.pdf`, `summary.json`, `cross-family-judge.json`)
- M16 deterministic repo index: `apps/web/docs/m16/m16j/private/m18/m16-extraction/deterministic-index.json`
- CL-B Cover Letter PDF & review: `apps/web/docs/m16/m16j/private/m18/clb-exp/` (`kepler-clb.pdf`, `kepler-clb-summary.json`)

---

## 1. Controlled Kepler Résumé Comparison (Real `ats-context-v2.1`, `[V]` Live)

| Metric | Kepler V1 (Prod Direct V2.1) | Kepler V2 (Prod Legacy Op 2) | M18 Live Run (ATS Guidance + Reserves + Compact) |
|---|---|---|---|
| **Generator / Model** | `direct-v2.1` (`gpt-6.2-sol` med) | Legacy `studio-v1` (Op 2) | M18 `direct-v2.1` + ATS guidance (`gpt-6.2-sol` med) |
| **Model Calls / Latency** | 1 call / 71s | 1 call / 185s | **1 call / 78.5s** (0 retries, cached `ats-context-v2.1` HIT) |
| **Tokens (In / Out / Reas)** | ~21.5k / ~4.6k `[R]` | N/A | **22,849 / 4,619 / 1,007** ($0 ChatGPT plan) |
| **Measured Pages & Fill** | 1 pg / **97%** | 1 pg / **86%** | 1 pg / **96.6%** (`within_target`, 1 free line) |
| **Qualification Match (`v3`)** | **34%** | **31%** | **37%** (**+3 pts vs V1, +6 pts vs V2**) |
| **Record Coverage Ceiling** | 47% | 47% | 47% |
| **Evidence Utilization Ratio** | 0.723 (72.3%) | N/A | **0.787 (78.7%, +6.4%)** |
| **Omitted Supported Units** | 8 | N/A | **7** (improved) |
| **Professional Summary** | No | **Yes** (regression) | **No** (suppressed) |
| **Blocking Guard Issues** | 0 | N/A | **1** (un-reconciled prod record) |
| **Evidence Preservation vs V1** | Baseline | Dropped SOAR UKF | `unexplainedMaterialLoss: true` (3 high-value losses flagged) |

---

## 2. Kepler ATS Requirement-Level Calibration Findings (`ats-context-v2.1`, 53 units) `[V]`
- **Why the earlier M18 run printed `9% / 12%`:** `scripts/m18-kepler-exp.ts` previously picked legacy Op 2's newer `ats-context-v1` row instead of v3's `ats-context-v2.1` row. Fixed; true baseline is **34% document / 47% record ceiling** (+13% recoverable, `41.8%` unknown weight across 21 genuine aerospace/MBSE gaps such as trade studies, technical budgets, Capella/SysML, traceability).
- **Confirmed False Negatives in `ats-context-v2.1` (`[V]`):**
  - `R21`: `"Experience with software development or full-stack development."` (`w=1`) → **`credit: 0`** despite BSc Software Engineering, ATCO, SOAR, and ParaGuardian.
  - `R18`: `"hands-on technical project"` (`w=1`) → **`credit: 0`** despite SOAR, ParaGuardian, and Fridge Scanning App.
  - `R14`: `"use AI-assisted engineering and development tools"` (`w=3`) → **`credit: 0`** (ProRez not yet in production evidence).

---

## 3. Live M16 Read-Only Repository Discovery (`PROREZ_GITHUB_PERSONAL_TOKEN`, `[V]`)
Auth verified `200 OK` (`alymasani`, 100 accessible repos, zero new PAT needed). Key public repos indexed:
- **`alymasani/ParaGuardian` (`f4049646e3a1`, 354 code files, `8/8 = 100%` owner commits):** Sensor-fusion & navigation pipeline is **IMPLEMENTED in C++** (`MadgwickFilter.cpp`, `UnscentedKalmanFilter.hpp`, `SensorDataHub.cpp`, `HalSpiDevice.cpp`, `TaskSupervisor.cpp`, `Bmp585.cpp`) through **Milestone 9** (kinematic vertical estimator, flash logging, automatic SOS delivery, synthetic benchmark). Explains why stale production records only had 2 ParaGuardian bullets!
- **`UCSOAR/AvionicsPropulsionPipeline` (`1e8dd8df07ff`, 74 code files, `4/50 = 8%` owner commits):** Confirmed owner PRs on calibration backend (`Cal row backend aly (#26)`) and Svelte UI (`Svelte sidebar aly (#22)`).
- **`UCSOAR/AltitudePredictionFilter` (`6bf193bbef87`, 29 code files, `0/50` owner commits):** Properly distinguished as team repo capability without automatic personal attribution.
- **`UCSOAR/SoarUserInterface` (`bc349276b318`, 40 code files, `0/50` recent owner commits).**

---

## 4. Live CL-B Cover Letter Validation (Kepler Communications, `[V]`)
- **Profile:** Confirmed Dec 9 Personal Voice Profile v1.0 (`voiceProfileHash=587339185723`, 0 invented motivations; missing optional fields: `dislikedPhrases`, `samples`, company-specific items).
- **Generation (`letter-generate-v2`, Codex `gpt-6.2-sol` medium):** 20,587 in / 1,305 out tokens, **21s**, 261 words, **1 page measured**.
- **Review (`letter-review-v2` + `letter-claims.ts` guard):** 21,838 in / 3,899 out tokens, **56s**, **`blocking: 0`**, `warnings: 2`, `semantic: 1`.
- **Quality:** Zero formulaic opener, zero invented flattery, concrete STM32H7 64 KB FreeRTOS / 270 KB apogee predictor + SOAR simulation/calibration + ATCO version-history state reconstruction + authentic reflective Dec 9 Voice Profile closing. Rendered to `kepler-clb.pdf`.


---

## 5. Multi-Role Live Quality Convergence Benchmark (`[V]` 2026-12-11)

**Script:** `apps/web/scripts/m18-multi-role-bench.ts`  
**Artifacts (gitignored):** `apps/web/docs/m16/m16j/private/m18/multi-role/` (`affirm-{v21,m18,clb}.pdf`, `embedded-{v21,m18,clb}.pdf`, `mldata-{v21,m18}.pdf`, `affirm-manual-claude.md`, `multi-role-summary.json`)

| Role | Direct V2.1 (Fill / Block) | M18 Stabilized (Fill / Block) | Blinded Claude Judge (Fwd: A=V2.1, B=M18) | Blinded Claude Judge (Swp: A=M18, B=V2.1) | Position-Swapped Verdict |
|---|---|---|---|---|---|
| **GDMSI (Embedded)** | 1 pg, 95.5% / 2 blk | 1 pg, **91.2%** / 2 blk (ParaGuardian in Exp + 2 inline projects) | **M18 (`B`)** — HM 78 vs 77, ATS **80 vs 78** | **M18 (`A`)** — HM 79 vs 78, ATS **84 vs 82** | **Unanimous M18 Win (2/2)** |
| **Rivian–VW (Data)** | 1 pg, 97.5% / 2 blk | 1 pg, **90.7%** / **0 blk** | **M18 (`B`)** — HM 75 vs 69, ATS **75 vs 71** | **M18 (`A`)** — HM 73 vs 70, ATS **78 vs 72** | **Unanimous M18 Win (2/2)** |
| **Affirm (Backend)** | 1 pg, 94.2% / 2 blk | 1 pg, **92.6%** / 2 blk | **M18 (`B`)** — HM 68 vs 66, ATS **75 vs 73** | V2.1 (`B`) — HM 72 vs 69, **M18 ATS 78 vs 76** | **M18 ATS Win (2/2); HM Split** |

### Manual Frontier-Model Baseline (Affirm — M18 vs Manual Claude `sonnet` Tailoring) `[V]`
- **Codex `gpt-6.2-sol` Judge (`A=M18, B=Manual Claude`):** **M18 WON (`winner: "A"`, HM 78 vs 73, ATS 82 vs 74)** — M18 preserved structured employment dates, Alberta location, verified production metrics, and ATS terminology cleanly without manual prompt babysitting.

### Live CL-B Cover Letters (Persisted Personal Voice Profile v1.0) `[V]`
- **Affirm (`affirm-clb.pdf`, 13.5s, 20,663/629 tokens):** Modular ATCO child-flow debugging (`≥3h → 4–5 min`) + Spring Boot/MySQL/Stripe checkout sequence + OpenCV/Node.js testing.
- **GDMSI (`embedded-clb.pdf`, 14.2s, 21,112/678 tokens):** 270 KB vs 64 KB FreeRTOS heap constraint on STM32H7 + ParaGuardian pub-sub sensor acquisition + SOAR simulation/thermocouple validation + authentic Voice Profile closing.


## 7. Post-Approval Evidence Activation & Validation (`[V]`)

### Applied Dispositions (`scripts/m18-apply-dispositions.ts`, 0 extra extraction calls)
- **Approved (`PG-1`, `PG-2`, `PG-4`, `PG-5`, `PG-7`):** Both `contributions.state='approved'` and `evidence_claims.verification='approved'` updated atomically.
- **Merged & Superseded:** `PG-3` (SPI/protocol helpers) and corrected `PG-8` (`TaskSupervisor` fault supervision) merged into ParaGuardian sensor acquisition; `PG-6` (SMS offline provider) merged into `PG-7`; `PG-3`, `PG-6`, `PG-8` marked `superseded`.
- **Rejected:** `PG-9` (CubeMX HAL boilerplate) and `SOAR-4` (Go entrypoint boilerplate).
- **SOAR Attribution Verified (`[V]`):** Read-only GitHub API commit check on `UCSOAR/AvionicsPropulsionPipeline` confirmed 0 `alymasani` commits on `internal/controllers/post_upload_static_fire.go`, `internal/controllers`, and `internal/middlewares`; `SOAR-1..3` safely kept `needs_review`.
- **ProRez Materialized (`[V]`):** Created & linked `ProRez — Personal Career Intelligence Platform` (`kind='project'`, `organization='Independent Product'`) and materialized cached `PR-1`, `PR-2`, `PR-3` (`state='approved'`, `ownership='owner_confirmed'`, `origin='ai_extracted'`).

### Live Writer Consumption (`[V]`)
- **New `evidenceHash`:** `fa9c6a6db707b32cfa4ecccf666e1cb6`
- **Total eligible accomplishments:** `72` (`8` GitHub-derived: `5` ParaGuardian + `3` ProRez; `ParaGuardian=8`, `ProRez=3`; `writerSeesNewPG=true`, `writerSeesProRez=true`).

### Bugs Exposed & Fixed During Post-Approval Validation (`[V]`)
1. **Project title rendering (`lib/studio/master.ts`):** `entryFromExperience` previously used `x.role || x.title` for projects, causing `ProRez` to render as `"Creator & Software Architect"`. Fixed to always use `x.title` for `section === "projects"`.
2. **Branding check false positive (`lib/studio/ats.ts`, `lib/studio/facts.ts`):** `BRANDING` matched bare `prorez`, `openai`, `claude`, and `anthropic`, blocking any résumé referencing the candidate's own `ProRez` project. Narrowed to meta-tool leaks (`as an ai`, `large language model`, `language model`, `chatgpt`, `generated by`, `written by ai`, `created with prorez`, `generated by/with/using prorez`). Verified with regression tests (`75/75` passing across `studio.test.ts`, `profile.test.ts`, `m18.test.ts`, `tsc --noEmit` exit `0`).

### Post-Approval Generated Application Packages (`[V]`)
- **Kepler (`kepler-m18-post-approval.pdf`):** 1 page (`97.1%` fill), `hasSummary=false`, **`0` blocking guard issues, `0` warnings**, ParaGuardian under Engineering Experience (`3` bullets), ProRez under Projects (`2` bullets). Blinded Claude Code `sonnet` cross-family judge on post-approval Kepler vs V1 baseline: **M18 won (`70` vs `66`, ATS `70` vs `66`)**.
- **Affirm (`affirm-m18-post-approval.pdf`):** 1 page (`91.9%` fill, `within_target`), `hasSummary=false`, ProRez selected (`2` bullets); `1` non-fabricated `unsupported_skill` flag (`"Windows"` matched in ParaGuardian bullet 2 — likely `"time windows"`/`"sliding windows"` taxonomy false positive, tracked for cleanup).
- **Affirm CL-B (`affirm-cl-b-post-approval.pdf`):** 4 paragraphs, 300 words, 15.4s, **`0` blocking guard issues**, `1` non-blocking `unsupported_motivation` warning.
- **Local Owner Review Folder (outside Git):** `D:\Side Projects\ProRez\deliverables\m18-release-candidate-2026-12-11\` (pre-approval 11 PDFs + `post-approval/` 3 PDFs).


## 8. Final Targeted Corrections & Release Verification (`[V]`)

### Targeted Corrections
1. **Windows OS taxonomy false positive (`lib/recommend/engine.ts`):** `skillMentions()` now requires capitalized `Windows` (excluding non-OS phrases like `sliding windows`, `time windows`, `debounce windows`, `Sliding Windows`) or explicit OS context (`Microsoft Windows`, `Windows Server`, `Windows 11`, `Linux and Windows`).
2. **Grounded Voice Profile motivation paraphrases (`lib/studio/facts.ts`):** `guardLetter()` now defaults `opts.motivations` to `confirmedMotivations(readVoiceProfile(evidence.letterPreferences), ...)` when omitted, and `checkMotivation()` supports morphologically normalized, non-filler grounded paraphrases across confirmed Voice Profile items while keeping invented motivations flagged (warning) and strong fabricated history blocked (blocking).
3. **Metadata-only branding detection (`lib/studio/ats.ts`, `lib/studio/facts.ts`):** Refined `BRANDING` to match document-generation metadata (`Generated by ChatGPT`, `Generated by ProRez`, `As an AI language model`, `AI-generated resume`) while allowing legitimate candidate technical experience involving `ProRez`, `ChatGPT`, `OpenAI`, `Claude`, `Anthropic`, and `large language models`.

### Full Release Verification (`[V]`)
- **TypeScript (`tsc --noEmit`):** Exit `0` (0 errors).
- **ESLint (modified files):** Exit `0` (0 errors, 0 warnings).
- **Full Vitest Regression Suite (`vitest run`):** **96/97 files, 1,299/1,300 tests passed** in parallel run; the 1 timeout (`lib/profile/m16i.test.ts:151` under 96-way parallel load) passed **14/14** in isolation (`5.9s`), giving **1,300/1,300 verified passing tests**.
- **Active `.env.supabase.local` flags observed read-only:** `PROREZ_STUDIO_FALLBACK=none`, `PROREZ_REPO_SYNC_ENABLED=true`, `PROREZ_REPO_AI_ENABLED=true`. (`CL-B` writer/reviewer and `compactProjects` are ready to enable upon deployment authorization.)
