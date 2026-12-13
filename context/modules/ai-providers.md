# AI providers and model configuration

**Source (apps/web):**
- Model selection: `lib/intelligence/config.ts` (`PREFERRED_CODEX_MODEL`, `OPERATION_POLICY`, `EFFORT_ENV`, `intelConfigFromEnv`, `modelFor`).
- Providers: `lib/studio/providers.ts` (Codex CLI provider, `codexEffort`), `router.ts`, `gemini.ts`.
- Cache keys: `lib/intelligence/cache.ts` (`cacheKey` and `interpretationKey` include provider, model and effort).
- GitHub analysis: `lib/repo-ai/worker.ts`.

**Effective models:** see `context/STATE.md` (the runtime value comes from `.env.supabase.local`, not from the code defaults).

**Precedence:**
1. A per-role variable (`PROREZ_INTEL_WRITER_MODEL`, `_CRITIC_MODEL`, `_ATS_MODEL`).
2. `PROREZ_INTEL_MODEL`.
3. The legacy `PROREZ_INTEL_SOL_MODEL`.
4. The default `gpt-6.3-astra`.

Effort overrides: `PROREZ_INTEL_EFFORT_<OPERATION>`. Mode `deep` uses high effort.

**Legacy paths:** older Studio tasks (`lib/studio/recommendations.ts` and Quick mode) still use Luna or Gemini. They are unchanged and documented in `apps/web/docs/benchmarks/astra-adoption-2026-12-12.md`.

**Gotchas**
- On Windows, set `PROREZ_CODEX_BIN` to the native `codex.exe`.
- Codex runs in `$TMPDIR/prorez-codex-work`.
- Gemini rejects schemas with size limits (`geminiSchema` strips them).
- No silent fallback (`PROREZ_STUDIO_FALLBACK=none`).
