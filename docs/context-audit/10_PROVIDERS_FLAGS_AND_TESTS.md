# 10 — AI Providers, Prompts, Feature Flags, Tests & Reliability

## 1. AI Provider Inventory `[V]`

| Provider | Module | Transport | Default Model | Billing | Status |
|---|---|---|---|---|---|
| **Codex CLI (`codex`)** | `lib/studio/providers.ts` | Headless `codex exec` (read-only, ephemeral, 17 tools disabled, `--output-schema`, Windows `codex.exe` resolver) | `gpt-6.2-sol` (Intel Pro/Deep), `gpt-6-luna` (Studio) | ChatGPT plan ($0/call) | **Active (Primary)** |
| **Gemini (`gemini`)** | `lib/studio/gemini.ts` | REST `/v1beta/interactions` (`store: false`, `geminiSchema`, pseudonymization, owner consent required) | `gemini-3.8-flash` / `gemini-3.5-flash-lite` | Free tier (default) or paid | **Active (Quick / `auto` router)** |
| **Router (`auto`)** | `lib/studio/router.ts` | Gemini primary → secondary → `PROREZ_STUDIO_FALLBACK` (prod `none`); 4-attempt cap, quota parking, circuit breaker | Chained | Logs to `project_ai_usage` | **Active** |
| **Claude Code CLI (`claude-code`)** | `lib/projects/providers/claude-cli.ts`, `lib/studio/providers.ts` | Headless `claude -p` (`--permission-mode dontAsk`, stripped env, budget cap) | `sonnet` | Subscription (API-equiv USD) | **Active (M5; selectable in Studio)** |
| **OpenAI API (`openai`)** | `lib/studio/providers.ts` | REST `/chat/completions` (`json_schema`) | `gpt-5-mini` | Metered API | **Implemented, not live-verified** `[R]` |
| **Anthropic Direct API** | — | None | — | — | **Absent** |

---

## 2. Active & Key Prompt Inventory `[V]`

| Source Path | Version ID | Purpose | Status |
|---|---|---|---|
| `lib/intelligence/fresh-generation.ts` | `resume-fresh-v2.1` | Direct single-call résumé generation (10 owner principles) | **Active (Prod)** |
| `lib/intelligence/fresh-generation.ts` | `resume-fresh-v1` | M14B / Direct V1 résumé generation | Selectable |
| `lib/intelligence/ats-context.ts` | `ats-context-v2.1` | Engine v3 contextual ATS interpretation | **Active (Prod)** |
| `lib/intelligence/prompts.ts` | `hiring-review-v3.1` | Engine v3 independent 12-category HM critique | **Active (Prod)** |
| `lib/intelligence/prompts.ts` | `resume-critique-v1.1` | Combined single-call ATS + HM critique | **[D] Deferred** |
| `lib/intelligence/prompts.ts` | `letter-generate-v1` / `letter-review-v1` | CL-A cover letter generation & critique | **Active (Prod default)** |
| `lib/intelligence/prompts.ts` | `letter-generate-v2` / `letter-review-v2` | CL-B cover letter generation & critique | **Uncommitted / Flag-gated** |
| `lib/studio/skills/*/SKILL.md` | `resume-writer`, `cover-letter-writer`, `cover-letter-writer-v2` | Editable writing skills appended to system prompts | **Active** (`v2` flag-gated) |
| `lib/composition/writer.ts` | `m15-writer-*` | M15 candidate bullet bank | **[D] Frozen / Retired** |
| `lib/repo-ai/payload.ts` | `PROMPT_VERSION=1` | M16E GitHub subsystem extraction | Opt-in |
| `lib/projects/ideation.ts` | `PROPOSAL_PROMPT_VERSION=1` | M5 Project Builder planner & review | Active (M5 opt-in) |

---

## 3. Core Feature Flags (Code Default vs Verified `.env.supabase.local`) `[V]`

| Flag | Accepted Values | Code Default | `.env.supabase.local` `[V]` |
|---|---|---|---|
| `PROREZ_INTEL_GENERATOR` | `m14`, `direct-v1`, `direct-v2.1` | `m14` | **`direct-v2.1`** |
| `PROREZ_INTEL_REVIEW_ENGINE` | `v2`, `v3` | `v2` | **`v3`** |
| `PROREZ_INTEL_CRITIQUE` | `separate`, `combined` | `separate` | **`separate`** |
| `PROREZ_INTEL_EVIDENCE` | `legacy`, `structured` | `legacy` | **`structured`** |
| `PROREZ_INTEL_ELIGIBILITY` | `legacy`, `strict`, `expanded` | `expanded` (if direct) / `legacy` | **`expanded`** |
| `PROREZ_INTEL_CORRECTIVE_PASSES` | `0..2` | `1` | **`0`** |
| `PROREZ_INTEL_DEFAULT_MODE` | `quick`, `professional`, `deep` | `professional` | **`professional`** |
| `PROREZ_INTEL_SOL_MODEL` | model id | `gpt-6.2-sol` | **`gpt-6.2-sol`** |
| `PROREZ_STUDIO_FALLBACK` | `codex`, `none`, etc. | `codex` | **`none`** |
| `PROREZ_LETTER_WRITER` / `_REVIEW` | `v1`, `v2` | `v1` | *(unset → `v1`)* |
| `PROREZ_TELEGRAM_ENABLED` | `true`, `false` | `false` | **`true`** (`polling`) |
| `PROREZ_DISCOVERY_ENABLED` | `true`, `false` | `false` | **`false`** |

---

## 4. Testing, Benchmarks & Operational Reliability

- **Test Suites (`apps/web/package.json`):** Unit (`vitest`, `lib/**/*.test.ts`), DB (`tests/db/`, 31+ files), Playwright E2E (`e2e/`, fixture + DB + render configs). Historical 2026-12-10 counts: ~1,248 unit, 294 DB, 156 DB E2E, 124 fixture E2E `[R]`. Live local Vitest run executed during this audit (see final report for exact verified count).
- **Historical Benchmarks (`docs/m17/*`, `docs/cl/*`) `[R]`:**
  - Cross-role 3-posting blind eval (Affirm, GDMSI, Rivian–VW; 12 calls, 240k in / 57k out): Direct V2.1 **8.40/10**, Direct V1 **8.27/10**, M15 Lean **6.80/10**.
  - `qualification-v3` degradation bench: **141/141** pass (0 calls).
  - Live Studio acceptance (GDMSI, 4 calls, 89.5k in / 25.8k out) & Prod smoke test (Rivian–VW, 4 calls, 91.9k in / 25.3k out): **PASS**.
  - CL-A baseline (3 calls, 61.0k in / 3.2k out): exposed 8–16 dropped accomplishments and 2/3 false guard blocks.
- **Operational Reliability Strengths `[V]`:** Atomic artifact commits, raw-response journaling (`intel:generation-raw:*`), `SKIP LOCKED` leases with lease-loss abort, `DIRECT_URL` singleton advisory lock, per-task token ceilings, immutable versions.
- **Key Reliability Risks `[V][R]`:** Dirty working tree with applied production migration; low Codex prompt-cache hit rate (5–7% `[R]`); `prisma migrate dev` FK reset hazard; 6 pre-existing ESLint errors in `scripts/affirm-*.cjs`; intermittent 5s timeout in frozen M15 tests under full-suite load.
