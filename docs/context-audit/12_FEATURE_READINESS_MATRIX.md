# 12 — Feature Readiness Matrix & External Research Alignment

## 1. Cross-Application Feature Readiness Matrix

| Feature | Implementation Status | Runtime Status | Evidence | End-to-End Verified | Main Deficiency | Dependencies | Recommended Action |
|---|---|---|---|---|---|---|---|
| **Resume Studio — Direct V2.1 Generation** | Complete | **Active** (`direct-v2.1`) | `[V]` `lib/intelligence/fresh-generation.ts`, `.env.supabase.local`, `1281/1285` unit pass | Yes (`[R]` GDMSI + Rivian–VW) | Participle attribution guard false positive; no reserve-bullet fitting | M16 structured evidence, Codex CLI | Fix participle guard; add reserve-bullet fit |
| **Resume Studio — Qualification v3 & ATS Context** | Complete | **Active** (`v3`) | `[V]` `lib/intelligence/qualification.ts`, `coverage.ts`, `ats-context.ts` | Yes (`[R]` 141/141 bench + live) | Provisional score (up to 7pt variance); post-gen only | `ats-context-v2.1` | Keep provisional; evaluate lightweight pre-gen hint |
| **Resume Studio — Hiring Manager Critique v3.1** | Complete | **Active** (`v3`) | `[V]` `lib/intelligence/prompts.ts`, `review.ts` | Yes (`[R]` live acceptance) | Recommendation oscillation on reassessment; no partial Skills apply | `hiring-review-v3.1` | Track accepted trade-offs; allow partial Skills apply |
| **Resume Studio — Renderer, PDF & DOCX Export** | Complete | **Active** | `[V]` `lib/studio/render.ts`, `pdf.ts`, `docx.ts`, `pdf-layout.test.ts` | Yes (`[V]` unit + `[R]` live) | No compact single-bullet project layout (`**Boardly:** ...`) | Playwright Chromium | Add compact single-bullet project branch in `render.ts`/`docx.ts` |
| **Resume Studio — Combined Single-Call Critique** | Experimental | **Inactive** (`separate`) | `[V]` `PROREZ_INTEL_CRITIQUE=separate`, `CRITIQUE_STAGE1_RESULTS.md` | Failed Stage 1 `[R]` | 67% requirement agreement, 217s latency | Engine v3 | Keep deferred |
| **M15 Composition Intelligence** | Deprecated | **Inactive** | `[V]` `lib/composition/` | Lost blind eval (`6.80` vs `8.40`) `[R]` | ATS-link bottleneck drops strong evidence; 2.5× latency | `PROREZ_INTEL_COMPOSER` | Keep frozen; do not develop |
| **M16 Structured Evidence (Backfill)** | Complete | **Active** (`structured`) | `[V]` `lib/profile/load.ts`, `.env.supabase.local`; `[R]` 311-op backfill | Yes (`[R]` prod rollout) | 7-op ParaGuardian/ATCO reconciliation not yet applied to prod | `20270105000000` migration | Apply manifest `f559438a03b4609d` after owner confirm |
| **M16 GitHub Repo Indexing & AI Extraction** | Implemented (unverified in prod) | **Inactive** (opt-in) | `[V]` `lib/repo-index/`, `lib/repo-ai/`; `[R]` 0 linked prod repos | Local pilot only `[R]` | Not enabled in `.env.supabase.local`; 0 prod repos linked | Read-only GitHub PAT | Enable opt-in sync & link owner's primary repos |
| **Cover Letter Studio — CL-A** | Complete | **Active** (default) | `[V]` `lib/intelligence/letter.ts`, `LETTER_BASELINE_RESULTS.md` | Yes (`[R]` 3-call baseline) | Drops 8–16 eligible units; 2/3 false guard blocks; raw board slugs | `PROREZ_LETTER_WRITER=v1` | Replace with CL-B after validation |
| **Cover Letter Studio — CL-B (CL2–CL4)** | Implemented (uncommitted) | **Inactive** (flag-gated) | `[V]` `letter-claims.ts`, `voice-profile.ts`, `package-readiness.ts`, `letter-cl4.test.ts` (15/15) | Offline replay only `[V]` | Uncommitted; Voice Profile empty; 9-call live validation pending | `PROREZ_LETTER_WRITER=v2` | Commit, populate Voice Profile, run CL-B validation |
| **Job Discovery & Multi-ATS Board Sync** | Complete | **Active** (discovery off) | `[V]` `lib/ats/`, `lib/discovery/`, `.env.supabase.local` | Yes `[R]` | `PROREZ_DISCOVERY_ENABLED=false` in cloud `.env` | `sync-worker.ts` | Keep stable; enable discovery only when desired |
| **Recommendation Engine (`v4`)** | Complete (uncommitted v4) | **Active** | `[V]` `lib/recommend/engine.ts` | Unit verified `[V]` | Uses `user_skills` only, not full M16 structured evidence | `skills` catalog | Commit v4; Phase 6 convergence later |
| **Telegram Bot & Technical Internships** | Complete (uncommitted patch) | **Active** | `[V]` `lib/telegram/`, `technical.ts`, `.env.supabase.local` | Yes `[R]` | Uncommitted code & migration `20270110000000` already in prod | `@ProR3zbot` | Commit immediately |
| **Telegram Quick Apply** | Missing | Not applicable | `[V]` Only external Apply URL button exists | No | Not implemented | Phase 1 Resume Studio | Defer to Phase 2 |
| **Auto Apply / Simplify Copilot** | Missing | Not applicable | `[V]` Explicitly prohibited in current code/docs | No | Not implemented | Phase 1–2 | Defer to Phase 2 |
| **Application Answer Bank** | Missing | Not applicable | `[V]` 0 matches in repo | No | Not implemented | `MasterResume`, `voiceProfile` | Defer to Phase 2 |
| **Application Tracking & Lineage** | Complete | **Active** | `[V]` `lib/applications/`, DB triggers | Yes `[R]` | No funnel/response-rate analytics dashboard yet | `applications`, `application_events` | Reuse as-is for Phase 3 & 5 |
| **Gmail Integration** | Planned | Not applicable | `[V]` `application_events.source='email'` schema hook only | No | Zero OAuth/API/classifier code | Phase 2 | Defer to Phase 3 |
| **Gemini AI Provider** | Complete | **Active** (Quick / router) | `[V]` `lib/studio/gemini.ts`, `router.ts` | Yes `[R]` | Not yet wired for Gmail classification or interview research | `GEMINI_API_KEY`, owner consent | Reuse in Phase 3 & 4 |
| **Interview Intelligence** | Planned | Not applicable | `[V]` Manual `ApplicationInterview` logging only | No | Zero research/prep/mock-interview code | Phase 3 Gmail | Defer to Phase 4 |
| **Application Analytics Dashboard** | Missing | Not applicable | `[V]` Only overview KPIs on `/` | No | No funnel/sector/version analytics views | Phase 3 Gmail | Defer to Phase 5 |
| **Master Skills & Convergence** | Partial | **Active** (`/skills`) | `[V]` `lib/skills/`, `app/skills/` | Yes `[R]` | No market-demand aggregation or fixed/rolling convergence trends | `job_postings`, `skills` | Defer to Phase 6 |
| **Autonomous Project Builder (M5)** | Complete | **Inactive** (0 published) | `[V]` `lib/projects/`, Docker sandbox, `publish.ts` | Live-accepted (4/4 milestones, 142 tests) `[R]` | Security defects in generated scanner; legacy `/projects` still demo | Docker, `claude-code`, `gh` CLI | Defer to Phase 8 |

---

## 2. External Research Alignment (Section 57) `[V]`

| External Proposal | Classification | Rationale Against Actual Repository |
|---|---|---|
| **Deterministic evidence optimization / MILP / multiple-choice knapsack** | **Unnecessary** | M15 (`lib/composition/`) already built a full deterministic candidate-bank + beam-search optimizer and **lost** to Direct V2.1 (`6.80` vs `8.40`) at 2.5× latency. Do not build another optimizer. |
| **Primary & reserve accomplishments** | **Requires extension (worth doing)** | `freshResumeOutputSchema` + `createChromiumRenderer().measure()` already exist; adding optional `reserveBullets` enables 0-call deterministic page fitting. |
| **Contextual competency mapping** | **Partially implemented** | `ContributionCompetency` & `competencies` table exist in M16; Direct V2.1 already sees all 64 units. Needed later for Phase 6 Master Skills convergence. |
| **Atomic claim verification** | **Already implemented** | `EvidenceClaim` + `ClaimSource` + `lib/studio/facts.ts` + `lib/studio/letter-claims.ts` already enforce atomic/clause-level grounding. |
| **Cross-family critique / Pairwise evaluation** | **Worth prototyping (P3)** | Current setup uses Codex `gpt-6.2-sol` for both writer and critic; Claude Code CLI & Gemini are already wired in `lib/studio/providers.ts` for low-effort A/B tests. |
| **PDF parser validation** | **Already implemented** | `lib/studio/pdf.ts` + `pdf-native.ts` + `docx.ts` already run dual extraction verification on every export. |
| **Typst** | **Unnecessary** | Existing single-block HTML → tagged Chromium PDF + OOXML DOCX renderer (`render.ts`, `pdf.ts`, `docx.ts`) is tested, ATS-safe, and measures exact DOM/PDF geometry in ~1.3s. |
| **Tree-sitter / PageRank repository maps** | **Premature** | M16 `lib/repo-index/` already has deterministic subsystem grouping + owner `subsystemMap` globs; not yet even enabled in production. |
| **Promptfoo** | **Unnecessary** | Repo already has custom journaled, hash-approved offline/live benchmark harnesses (`lib/benchmark/`, `scripts/cross-role.ts`, `scripts/qualification-bench.ts`). |
| **Model routing & Prompt caching** | **Partially implemented** | `lib/studio/router.ts` already routes Gemini → Codex; Codex ephemeral CLI has low cache hit rate (5–7% `[R]`). |
| **Independent acceptance testing** | **Already implemented** | `scripts/studio-acceptance.ts`, `critique-compare.ts`, and `qualification-bench.ts` enforce blinded/degradation acceptance. |
| **Restricted GitHub publication** | **Already implemented** | M5 `lib/projects/publish.ts` fails closed on existing repos; M16 `lib/github/credentials.ts` refuses sharing M5's `GITHUB_TOKEN`/`GH_TOKEN`. |
| **Cross-job maximum coverage** | **Premature (Phase 8)** | Belongs to Phase 8 Autonomous Project Builder after Phase 6 Master Skills convergence. |
