# M16H ProRez pilot: preparation and exact steps

Status: **prepared, not run.** No live GitHub or AI call has been made. Scripted-model results in `lib/repo-ai/eval.test.ts` validate the pipeline only and are not live extraction quality.

## What exists
- `docs/m16/pilot/prorez-pilot-gold-set.json`: 8 source-grounded expected accomplishments, 3 expected misses and 6 negative traps, written from the source files at commit `478cb6a` BEFORE any live call. Every item has `confirmedByOwner: false`; you confirm or edit them.
- `docs/m16/pilot/prorez-subsystem-map.json`: the owner subsystem map (14 subsystems, no residual bucket). Paste it into Repositories → Settings → Subsystem map.
- `scripts/m16-pilot-preview.ts`: offline preview of exactly what would be transmitted (no network, no AI).
- `lib/repo-ai/pilot.ts` (`scorePilot`): precision, recall, unsupported claims, incorrect associations, incorrect ownership, duplicates, review burden, source-ref accuracy, calls, tokens, latency, cost, cache reuse. Reports carry `provenance: live | scripted` and `status: draft | scored`.
- UI: Repositories, Evidence review (quality labels), Master Profile.

## Preconditions (all owner actions)
1. A working isolated test database passed the DB suite (see `DB_TEST_SETUP.md`). Until then the whole workflow is unexecuted against PostgreSQL.
2. The M16 migration is applied to the database the pilot uses (a copy or dev database first; production needs your approval).
3. Fine-grained GitHub token: read-only; Repository access limited to the ProRez repository; permissions Contents: read, Metadata: read, Pull requests: read. Put it in the server env as `PROREZ_GITHUB_PERSONAL_TOKEN` (never in chat, never committed).
4. AI provider key for exactly one provider (Gemini key in `.env.worker.local`), and a deliberate budget.
5. Worker env: `PROREZ_REPO_AI_ENABLED=true` for the pilot only.

## Steps
1. Confirm the gold set: edit the JSON, add accomplishments and negatives, set `confirmedByOwner: true` per item you verified.
2. Repositories → Discover repositories on `personal` → Link ProRez; attach it to a project experience.
3. Settings: set the branch, add exclusions (e.g. `docs/**`, generated files, `.next/**`), set disclosure to Allowed.
4. Index now. Check the file count and limitations are plausible. No AI is involved.
5. AI consent: read the transmission notice, grant one provider.
6. Analyse with an explicit small budget (suggested starting point: 12 calls, 150,000 input tokens, 30,000 output tokens, USD 1). The job stops when any cap is hit.
7. Evidence review: for each proposal open the sources, decide claims, confirm your own role (reviewing, maintaining, testing, integrating, designing and implementing are different), answer questions, and set a quality label. Use bulk only for claim decisions and labels.
8. Record usage (job usage line on the Repositories page), then run the scorer with your labels and spot-checked refs.
9. Re-run Analyse unchanged to measure cache reuse (expected: no new model calls).
10. Do not change prompts or scoring from this single pilot. Labels are calibration data only.

## Pass criteria for moving on (suggested)
Precision at least 0.6, zero unsupported claims reaching approved evidence, ref accuracy at least 0.9, cache reuse on rerun, budget never exceeded. A pilot with fewer than 20 reviewed proposals is indicative only.

## Live pilot: GPT-6.2 Sol, Medium effort (AMENDED; PREFLIGHT PASSED; NOT RUN, awaiting go)
This replaces the earlier Gemini proposal. Goal: a strong résumé-quality baseline before optimising model choice or tokens.

### Verified configuration (`scripts/m16-pilot-preflight.ts`, 25 of 25 checks; no model call)
- **Provider:** the existing `codex` provider (Codex CLI signed in with ChatGPT: plan billing, no API key). The `openai` provider (API key, pay per token) is not used; `OPENAI_API_KEY` is absent and removed from the runner environment. Analysis builds exactly the provider named in the job, so there is no router and no fallback chain (`PROREZ_STUDIO_FALLBACK=none` is also set).
- **Model / effort:** `gpt-6.2-sol` / `medium`. The account's model catalogue lists it with levels low..ultra; its own default is *low* and `~/.codex/config.toml` says *high*, so ProRez passes both explicitly (`-m`, `model_reasoning_effort="medium"`, `--ignore-user-config`). The served model is read back from the CLI event stream and stored as `servedModel` / `modelVerified`; the runner records it per attempt.
- **Defect found and worked around (no code change):** `resolveCodexBinary` finds the extensionless npm shim `...\npm\codex`, which cannot be spawned on Windows (ENOENT), so ProRez could not have started Codex here. Set `PROREZ_CODEX_BIN` to the native `codex.exe` (`...\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`, v0.172.0). It starts under the provider's minimal environment and reports "Logged in using ChatGPT".
- **Budget enforcement:** `BudgetMeter`/`guardedProvider` charge every provider attempt (retries included) against maxCalls before it is sent; input is the pre-call estimate (chars/4) summed, replaced by measured tokens afterwards; output tokens recorded INCLUDE reasoning tokens. Output and cost caps are checked before the next call, so one call can overshoot the output cap by its own output. Codex cost is $0 (plan), so the USD cap is inert; the form still needs a positive number (enter 1). Wall-clock limit per call: 300 s (`PROREZ_STUDIO_CODEX_TIMEOUT_SECONDS`).
- **Caps:** 3 planned calls, 6 attempts, 80,000 input, 30,000 output+reasoning. Estimated input ~32,400 tokens (116,551 bytes, 0 redactions); 6 attempts of that size ~64,800, inside the cap.
- **Isolation:** dedicated local database `prorez_pilot` on 127.0.0.1:5433 (migrated, owner and a "ProRez" project seeded). The runner and web launcher refuse any other database, read only the GitHub token from `.env.supabase.local`, and never touch production. Production defaults (`PROREZ_INTEL_EVIDENCE=legacy`, composer `m14`) are untouched. Nothing is auto-approved: proposals arrive `needs_review` with ownership `unverified_inferred`.
- **Structured-output risk:** the Codex CLI gets a strict JSON schema; ours carries numeric `minimum/maximum` on line numbers. If the service rejects it, the attempt fails and counts against the 6; this is a prompt/extraction-contract failure, recorded as such, not retried silently.

### Source sufficiency (the preflight checks that each expected accomplishment's anchors are in the transmitted text)
All 8 gold items pass after two honest corrections made BEFORE any call: `c-search` no longer claims the exhaustive/greedy searches (`compose.ts` is cut at line 231, before `exactSearch` and `greedySearch`), and `p-provider-abstraction` no longer relies on the Codex runner (`providers.ts` is cut at line 259, before `runCodex`/`codexProvider`). `retrieve()` in `evidence.ts` is also cut. 5 of 6 negative traps cite transmitted files and are testable. A model claim about a non-transmitted part is an unsupported claim, not a recall hit.

### Running it (after you approve)
```
# once per shell (bash): all values local; PROREZ_CODEX_BIN is the native exe above
export PILOT_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_pilot
export PROREZ_CODEX_BIN="<native codex.exe>" PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium
node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-preflight.ts          # must print PREFLIGHT PASSED
node scripts/m16-pilot-web.mjs                                              # http://127.0.0.1:3300, local owner, pilot DB
```
1. Repositories → Discover on `personal` → Link `alymasani/ProRez` to the "ProRez" project. Settings: disclosure Allowed; paste `pilot/prorez-subsystem-map.json` into Subsystem map; Save.
2. Index now, then `PROREZ_PILOT_APPROVED=yes node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-run.ts sync`. Check the indexed commit equals `478cb6a` (origin/main is at that commit today; stop if it moved).
3. Grant `codex`; Analyse with codex, subsystems `ai-provider-infrastructure` + `composition-optimization`, budget 6 / 80000 / 30000 / 1.
4. `PROREZ_PILOT_APPROVED=yes node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-run.ts analyze` (the runner refuses any job that differs from the approval). Per-attempt tokens, reasoning, cached input, latency, served model and errors are saved to `pilot/runs/attempts-*.json`.
5. Review every proposal in Evidence review (nothing is pre-approved); label quality; spot-check refs.
6. `m16-pilot-run.ts report` for jobs, usage and counts; re-run Analyse unchanged for cache reuse (expect 0 new attempts).

### Failure classification (each miss, false positive or defect gets exactly one primary class)
1. Source-selection failure: the needed code was not in the payload (preflight predicts these).
2. Model interpretation failure: the code was present and the model misread or under-valued it.
3. Prompt / extraction-contract failure: schema rejection, ignored instructions, wrong output shape.
4. Grounding-validation failure: ProRez accepted an unsupported claim or rejected a supported one.
5. Evidence persistence failure: a valid proposal was lost, duplicated or mis-stored.
6. Incorrect attribution: wrong ownership, subsystem, or experience association.
7. Low-value accomplishment: true and grounded but not a meaningful engineering accomplishment.
Meaningful accomplishments are prioritised over count: precision and review burden are reported before recall.

### No automatic escalation
If Medium is unsatisfactory despite sufficient source evidence, I will name the failed task and propose a targeted High-effort comparison on identical inputs (same payload hash, same prompt), and wait for your approval before any extra call. Results are never used to retune prompts or scoring from this single pilot.

### To start
Reply "approved" (or amend a cap). Until then no GitHub link, index, consent grant or model call has been made for the pilot.

## Run controls added on approval (2026-12-06); gold set later confirmed technically; run complete
- **Gold set confirmation is outstanding.** The approval is conditional on it. `confirmedByOwner` is `false` on every item in `pilot/prorez-pilot-gold-set.json` (narrowed) and `pilot/prorez-pilot-gold-set.original.json` (as first written). I do not set it on your behalf.
- **Target = exactly 3 successful calls** (overview + 2 subsystems). The 6-attempt cap is a recovery ceiling. The runner refuses a 4th successful call.
- **Deterministic failures are not retried.** A configuration, schema, model-name or authentication failure writes `pilot/runs/HALT.json` and blocks every later attempt and every later runner invocation until the cause is fixed and the file is deleted by hand. (The job-level requeue would otherwise repeat them.)
- **Output budget:** the Codex CLI has no max-output-tokens option, so a hard per-call limit cannot be enforced. Enforced instead: before each attempt the runner refuses if fewer than 4,000 of the 30,000 output+reasoning tokens remain, and the meter refuses once the total is reached. **Disclosed overshoot:** any single call may exceed what remains by its own output; with three calls the worst case is 30,000 minus one plus one call's output, which I will report if it happens. Remaining output and input budget before each attempt are saved in the per-attempt record.
- **No escalation:** no automatic effort change, provider switch or API billing; the runner builds only `codex`, deletes `OPENAI_API_KEY` from its environment and requires the approved model and effort.
- **Source sufficiency is structural, not identifier presence** (`scripts/m16-pilot-sufficiency.ts`): each anchor must be a *complete definition inside the transmitted text*. Current result, narrowed set: 6 sufficient, 2 partial (`p-provider-abstraction`: `openAiProvider` is cut; `c-search`: `beamSearch` is cut), 0 insufficient. Original set: the same 2 items are partial with more anchors missing (`codexProvider`, `runCodex`, `strictSchema`, `exactSearch`, `greedySearch` absent). Comparing the two sets keeps source-selection limits separate from model errors.
- **Cache reuse without extra model calls:** after the 3 calls, Analyse is queued again unchanged; the runner must show 0 provider attempts and cache hits for all three units. A cache miss is a finding, not something to repeat.
- **Evaluation pack:** `scripts/m16-pilot-evaluate.ts` renders every extracted accomplishment in plain language with its claims, each cited line range re-read from git at `478cb6a` (existence and range checks), gold matches in both sets, authorship hints and what the owner must confirm. All evidence stays `needs_review`. My judgements on technical accuracy, usefulness and résumé value are written after reading it.
- **Defect for a targeted fix:** `WINDOWS_CODEX_DEFECT.md`.
