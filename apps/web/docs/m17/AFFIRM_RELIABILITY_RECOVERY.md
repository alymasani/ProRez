# Affirm run 1: independent audit, recovery attempt and reliability fixes (2026-12-07)

Zero model calls, no production access, nothing committed. Supersedes the causes stated in `AFFIRM_RUN1_INCIDENT.md` where they differ.

## A. Diagnosis

| # | Finding | Root cause (source) | Status | Previous report |
|---|---|---|---|---|
| 1 | Run 1 lost every successful response | `codexProvider` passes `--ephemeral` and writes `-o out.json` into a `mkdtemp` dir deleted in `finally`; the `--json` stdout (which contains the agent message) is parsed for usage and discarded (`lib/studio/providers.ts` `runCodex`/`codexProvider`). `affirm-compare.ts run` held arm results in memory until after packet building. | Verified | "Unrecoverable" correct; the cause is our own wiring, not Codex |
| 2 | `ats:B` failure | Error was `alternatives.0: Too big: expected array to have <=6 items` (not "expected array"). `strictSchema` strips `maxItems` (structured outputs cannot enforce it) and leaves a text hint; zod enforces it afterwards. The model put more than 6 terms in one alternatives group. Schema/structured-output mismatch, not a parser defect. | Verified | Called "model-side"; partly ours |
| 3 | Second `C:writer` call | `runComposition` sends one repair call whenever a rejected candidate touches an essential unit (`lib/composition/pipeline.ts` ~L115). There was no input to disable it; "no repair" existed only as a ledger rule. | Verified | Correctly refused; cause not identified |
| 4 | Packet leak abort | `leaksIn` regex list (`GPT-\d`, `structured`, `legacy`, `score`, `ATS`, ...) applied to `resumeText`, which is already an allowlist of document fields. On the real rehearsal résumés the old check fails **all three** of A, B′ and C′ (`GPT-4` in Fridge; A also on "Structured session management"). It then threw before any arm was written. | Verified | Only the C/GPT-4 case was reported |
| 5 | Writer told the role is an intern role | `interpretJob` → `seniority: "intern"` because the posting says "previous work or internship experience" (`lib/intelligence/job.ts:83`); the writer prompt prints `<target_role>… (backend, intern)` with or without the ATS context (`requirements.ts` `finish` takes seniority from `interpretJob`). | Verified | Known limitation; its path into the writer prompt was not stated |
| 6 | Plan underestimates interpretation output | `outputEstimate` for `ats:*` gives 2,100 typical; measured 5,238 and 5,373. | Verified | Estimates were called "conservative": true for input and writer, not for ATS |

## B. Recovery

Inspected, read-only, with credentials redacted: `~/.codex/sessions` and `archived_sessions` (newest rollout 2026-11-29: `--ephemeral` honoured), `~/.codex/state_5.sqlite` threads (last update 2026-11-29), `~/.codex/logs_2.sqlite` (+WAL, snapshotted: 45 rows in the run window, all `/models` GETs and app-server traces, max body 1.2 KB, no response content), `~/.codex/.sandbox/sandbox.2026-12-07.log` (confirms three `codex.exe` launches at 23:23:05, 23:24:42, 23:26:18 local, i.e. the run used this `CODEX_HOME`), `%TEMP%/prorez-codex-*` and `prorez-codex-work` (empty or deleted), the run directory (manifest, attempts, empty `packets/` and `key/`), `run-console.log` (one stack line), and `prorez_affirm` (the run never wrote to it).

**Nothing recoverable**: not `ats:B` raw, not the `ats:C` interpretation, not the writer bank, the composed C résumé, its selections or its validation findings. No résumé can be rendered from run 1 without new calls.

## C. Fixes (all uncommitted)

| File | Before → after |
|---|---|
| `lib/studio/providers.ts` | `GenerateRequest.normalize` (deterministic, applied before `safeParse` at all four parse sites; inlined in `gemini.ts` to avoid an import cycle). Codex results now carry `raw` (on success and on structure failure) and `normalized`. |
| `lib/intelligence/ats-context.ts` | `normalizeAtsContextOutput`: an alternatives group over 6 is split into consecutive groups of ≤6 (every term kept, same order); if that needs more than 4 groups the output fails as before. Lossless because every consumer flattens alternatives (`validateContext`, `qualify`, `matrixFromContext`, terminology checks). |
| `lib/composition/writer.ts`, `pipeline.ts` | `normalizeWriterOutput`: clips only a rating `why` over 160 chars (it is only checked for presence in `capAiQuality`); bullet text, sources and candidate count are never altered. `CompositionInput.repair` (default `true` = production unchanged); `false` sends exactly one writer call. `diagnostics.bank.repair` records `not_needed / sent / failed / disabled` + count. |
| `lib/benchmark/m16j.ts` | `ResponseJournal` + `journaledStep`: every raw response written atomically right after receipt (before downstream use), keyed by `requestHash` = SHA-256 of system, prompt, JSON schema sent, provider, model, effort; a journaled response is replayed (0 calls, no ledger attempt, re-validated with today's schema and normalizer) only for the identical request and only if its bytes still match their hash. `packetLeaks`: a pattern match is a leak only if absent from the owner's evidence text; exact run tokens (plan hash, fingerprints, evidence hashes, context and bank keys) always leak; `structured`/`legacy` narrowed to the experiment's phrases. `writeArmArtifacts`, `writeBlindPackets` (withholds a leaking or unrenderable packet, never throws). |
| `scripts/affirm-compare.ts` | `PROREZ_AFFIRM_ARMS` (default `B,C`; `C` alone = 2 calls, ceilings 2 / 45,000 / 24,000), bound into the plan hash. Live run: journaled + guarded providers, `repair: false`, each arm persisted under `<run>/arms/<arm>/` as soon as it exists (`ats-context.json`, `bank-*.json`, `content.json`, `diagnostics.json`, `guard.json`, `resume.md`, `resume.pdf`, `fingerprint.json`), per-arm try/catch (`error.json`), packets in `<run>/blind-<session>/`. `run --resume <dir>` and `replay <dir>` (offline, 0 calls; refuses anything not journaled; refuses a directory whose job or evidence hash differs). `plan` writes `docs/m17/AFFIRM_PLAN_<arms>.*` and no longer overwrites the plan run 1 was approved under. |

Tests: `lib/benchmark/m16j-reliability.test.ts` (new) and one in `composition.test.ts`. They cover: malformed interpretation (fails like run 1, normalizes losslessly, never truncates, provider flags it); parser failure after a successful response (raw returned and journaled); interrupted run then offline replay (0 calls, 0 ledger attempts); a journaled malformed response made usable by the fix without resending; fingerprint mismatch (prompt, schema, effort, tampered bytes); budget still enforced (unplanned second call refused, nothing journaled); GPT-4 vs real leaks; completed arm survives a leaking packet and a PDF failure; one arm's error beside another's output; repair disabled = one call; writer reason clipping. Results: unit 82 files / 1,060 passed, `tsc` 0, eslint 0 on changed files (repo-wide lint has 6 pre-existing `require()` errors in the earlier session's `scripts/affirm-*.cjs`).

Offline on real data: the new leak check gives no findings on A, B′ and C′ rehearsal résumés against the real enriched evidence and still flags injected "M15 … arm C". `replay` on a copy of the run-1 directory: 0 calls, B and C recorded as `error.json` ("no journaled response"), A packet written, original run-1 files byte-identical (SHA-256 checked), copy deleted. Production not touched; the DB test suites and e2e were not run.

Limits: the journal protects benchmark runs (and anything wrapped with `journaledStep`); production studio tasks still do not persist raw responses. Normalization covers the two observed and likely limits; other limits (bullet `text` > 330, > 60 candidates, > 30 requirements) still void a call, but the raw response is now kept, so a later fix can replay it without a new call.

## D. Performance (measured run-1 usage; composition from source)

- **Input:** Codex adds about 9,700 tokens of fixed overhead per call (M16 pilot fit, within 0.5% on 3 points): about 53% of `ats:C` (18,492) and 56% of `C:writer` (17,389). `cachedInputTokens` was 0 on all three calls. The evidence is sent twice per arm (ATS evidence pack 33.4k chars for C vs 23.8k for B; writer units again 25 to 28k chars) and again per arm.
- **Output and latency:** both calls ran at about 50 to 55 output tokens per second (5,373 in 96 s; 9,103 in 180 s), so latency is driven by output tokens. Reasoning was small (212 to 683).
- **Writer output (inferred from the schema; no response survived):** each candidate carries five self-ratings with a `why` of up to 160 chars. That is roughly two-thirds of a candidate's characters, against about 200 for the bullet. The `why` text is only checked for presence (`quality.ts:75`). The prompt requires one candidate per retrieved unit: 40 units for C, while a one-page résumé uses about 12 to 16 bullets. These two factors are the likely 2x over M14B (about 4.1k output, one résumé).
- **ATS (inferred):** up to 30 requirements, each with up to 6 matches carrying 240-char explanations. Composition uses the requirements (matrix) and match levels (retrieval), not the explanation text.
- **Duplicate interpretation (E):** the call mixes job-only fields (`roleSummary`, requirement `id/text/importance/kind/terms/alternatives/years/known`) with evidence-dependent ones (`matches`, `gap`, `uncertainty`, `action`). B and C need their own matches (C's evidence carries structured detail). Sharing the requirement half would *improve* B-vs-C validity by removing interpretation variance. With today's code the only reuse is `runAtsContext({ reuse })`, which still costs one call and makes the model echo every requirement: saves validity, little output. Splitting the call is a design change and is not done.
- **Opportunities (not implemented; they change writer behaviour):** drop or shorten `why`; write candidates only for units likely to fit (for example the top 20 by retrieval); share the job interpretation per job; skip the ATS call where composition can use the deterministic matrix.

## E. Revised plan: one M15 résumé (arm C only)

Plan hash **`13825e8ee0bf5471`** (implementation `8618d227cc387d7e`), `docs/m17/AFFIRM_PLAN_C.md`. Codex `gpt-6.2-sol` Medium, no fallback, writer repair disabled in code, no retries.

| Step | Run 1 measured | Plan estimate | |
|---|---|---|---|
| `ats:C` | 18,492 in / 5,373 out / 96 s | 21,010 in (same 33,362-char prompt) | |
| `C:writer` | 17,389 in / 9,103 out / 180 s | 18,239 in / 14,040 typical, 16,200 max | |
| **Ceilings** | | **2 attempts, 45,000 input, 24,000 output** | about 4.5 to 5 min |

Reusable now: nothing from run 1. Deliverable: `<run>/arms/C/resume.pdf` + `.md` + diagnostics, and a blind packet set with A. If anything after the provider fails, `replay <run dir>` rebuilds it with 0 calls.

Risks: the writer still sees `seniority: intern` (finding 5; smallest fix: ignore "internship" in the description when the title has a level such as "I/II" or "Engineer", a one-line change that alters the writer prompt and the plan hash, owner's call). Over-limit bullet text voids the writer call (raw kept). Repair disabled means essential candidates the validator rejects fall back to the master sentence.

```
PROREZ_CODEX_BIN=<native codex.exe> PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium PROREZ_STUDIO_FALLBACK=none \
PROREZ_AFFIRM_ARMS=C PROREZ_AFFIRM_APPROVED=13825e8ee0bf5471 node node_modules/tsx/dist/cli.mjs scripts/affirm-compare.ts run
```

## Run 2: arm C (2026-12-07, owner-approved)

Seniority fix first (`lib/intelligence/job.ts`: a level-I title is entry-level professional; "internship" in the description counts only when it describes the posting, never "internship experience"; tests in `intelligence.test.ts`; 72 labelled fixture postings: no classification changed). Affirm now `backend, new_grad`; writer prompt `<target_role>Software Engineer I, Backend at Affirm (backend, new_grad)</target_role>`. Plan hash `28b9d884822066c6`, implementation `f4a1851d3a434c9d` (git HEAD `a28bc5c` + uncommitted). Evidence, job, model, calls and ceilings unchanged.

Run dir `docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/`: 2 calls sent, 0 refused, 0 retries.

| Step | Latency | Input (cached) | Output (reasoning) |
|---|---|---|---|
| `ats:C` | 88.4 s | 18,492 (0) | 4,591 (300) |
| `C:writer` | 182.1 s | 17,330 (0) | 9,289 (316) |
| Total | 270.5 s model; composition after the writer 7.1 s; render 0.3 s | 35,822 / 45,000 | 13,880 / 24,000 |

Result: one page, fact-guard 0 findings, status `optimized_within_budget` (layout_limited, 96% of usable page). Repair would have fired for 1 candidate; disabled in code (no call). Zero-call `replay` of a copy reproduced `content.json` byte-identically.

Writer output, measured from the journaled response (visible output 8,973 tokens; split by character share of the minified JSON, since no tokenizer is installed): 43 candidates for 40 units (40 standard, 1 compact, 2 detailed). Ratings object 66.6% (`why` reasons alone 43.1%, about 3.9k tokens); bullet text 22.2% (alternative variants 1.8% of raw); remainder keys, sources, enums. Only 9 of 43 generated candidates (21%) reached the résumé (plus 4 master sentences); 34 (about 70% of output) contributed nothing. At the measured ~51 output tokens/s, the `why` text costs about 75 s of the 182 s writer call (inferred from throughput, not timed separately). ATS: 20 requirements; matches are 24.8% of its output.
