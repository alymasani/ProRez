# GPT-6.3 Astra adoption: model configuration (2026-12-12)

Basis: the nine-résumé Astra vs Sol benchmark (`benchmarks/astra-vs-sol/BENCHMARK_REPORT.md`). Astra medium scored HM 72.0 against Sol 73.0, ran about 33 % faster and used about 12.6 % fewer tokens. All 6 Astra generations returned valid structured output on Codex CLI 0.177.4. Only résumé generation was benchmarked; the evaluator was always Sol medium.

## Configuration (`lib/intelligence/config.ts`)

- `PREFERRED_CODEX_MODEL = "gpt-6.3-astra"` is the default for writer, critic and ATS models.
- **GPT-6.2 Sol stays selectable:**
  - `PROREZ_INTEL_MODEL` (new, wins over the legacy variable);
  - the legacy `PROREZ_INTEL_SOL_MODEL`;
  - per role, `PROREZ_INTEL_WRITER_MODEL`, `PROREZ_INTEL_CRITIC_MODEL` and `PROREZ_INTEL_ATS_MODEL`;
  - per run, `ModelOverride`.
- `OPERATION_POLICY` gives the Professional-mode reasoning effort per operation. Each can be overridden with `PROREZ_INTEL_EFFORT_<OPERATION>`; an invalid value keeps the policy. Deep mode stays high and Quick mode is unchanged.

| Operation | Effort | Status |
|---|---|---|
| Résumé generation (Direct V2.1) | medium | Benchmarked on Astra |
| Cover letter generation | medium | Provisional |
| Hiring-manager critique | medium | Provisional |
| Cover letter critique | medium | Provisional |
| Targeted revisions (condense, expand, repair) | medium | Provisional |
| ATS AI interpretation and job requirement extraction (`atsContext`) | **low** (was medium) | Provisional |
| GitHub evidence extraction (repo-ai) | **low**, on the preferred model (was GPT-6 Luna medium); `PROREZ_REPO_AI_MODEL` / `PROREZ_REPO_AI_EFFORT` override | Provisional |
| Autonomous project planning | high | Reserved: no model call exists yet |
| Master Skills analysis | none | Deterministic (`lib/skills`): no model call |
| Job recommendations | none | Deterministic (`lib/recommend`): no model call |

- **Not changed:** the legacy Studio tasks (`lib/studio/worker.ts` plan and alignment recommendations) still use `PROREZ_STUDIO_CODEX_MODEL` (default GPT-6 Luna) and their own "GPT-6 Luna" messages. They are outside the intelligence pipeline and were left as they are to avoid unrelated refactoring.
- **No silent fallback:** a Codex choice runs the configured model or fails. Only the "auto" (Gemini) router has a fallback chain, and that is unchanged. Telemetry from the benchmark branch is kept: reported model, verification, tokens, reasoning tokens and rate limits.

## Cache keys

| Key | Includes model and effort |
|---|---|
| Review and letter-review cache (`cacheKey`) | Yes (provider, model, effort); tested |
| ATS interpretation (`interpretationKey`) | Yes; tested |
| Raw journal request hash | Yes (already) |
| repo-ai analysis cache | Model already; **effort added** (`StudioProvider.effort`). Existing Codex repo-ai cache entries miss once and are re-analysed when the owner next enqueues a job |

## Tests (0 model calls)

- `lib/intelligence/astra-adoption.test.ts` (8): per-operation model and effort; Deep and Quick; Sol by every variable; effort overrides; policy statuses; repo-ai on the preferred model at low; cache keys separate models and efforts.
- Updated default expectations in `intelligence.test.ts`, `m12.test.ts`, `m14a.test.ts` (ATS effort is now low) and `ai-usage.test.ts`.
- **Full unit suite on the branch: 1,350 passed, 2 failed.**
  - `m16i` is the known 5 s timeout under load.
  - `profile/migration.test.ts` fails only because this worktree was checked out with CRLF (`core.autocrlf=true`); the same file passes on main's LF checkout.
- `tsc` is clean apart from Next route types that a fresh worktree has not generated. ESLint on the changed files is clean, after a `prefer-const` fix in the branch's own `providers.ts` telemetry code.

## Activation record (2026-12-12, owner-authorized)

- Merged to main as `92fb9da`.
- `.env.supabase.local`: the `PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol` pin is commented out. To return to Sol set `PROREZ_INTEL_MODEL=gpt-6.2-sol`.
- Effective config checked by loading `intelConfigFromEnv` with that file: writer, critic and ATS on `gpt-6.3-astra`; generation, letters, critiques and condense at medium; ATS context at low; Deep mode high; repo-ai Astra low.
- Web server and the single worker restarted. No live model call was made to verify.

## Activation steps as originally planned

1. Merge this branch. It touches the same 3 files as the uncommitted edits in main's working tree; those are byte-identical to the branch base `73bfd09`.
2. In `.env.supabase.local`, remove `PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol` (it pins Sol today), or set `PROREZ_INTEL_MODEL=gpt-6.3-astra`.
3. Restart the one worker (today: pid 9900 with its tsx child, from main) and `web:cloud`.

## Compatibility concerns

- Critique, letter and ATS settings on Astra are not benchmarked (the benchmark evaluator was Sol), and ATS at low effort is untested on Astra. A critique and ATS benchmark should come before relying on these scores across models.
- Review and ATS caches are keyed by model, so switching models re-runs reviews instead of reusing Sol results. That is intended, but it costs calls.
- GitHub evidence extraction changes model (Luna → preferred) and effort (medium → low); its quality on Astra low is unmeasured.
- Prompt-version labels are unchanged, so stored results tell models apart by model and effort, not by prompt version.
