# Workstream A: Resolver V2 hardening (2026-12-18)

Status: `[V]` offline, **uncommitted**, all flags **off**. 0 live model calls. Builds on `docs/m20/RESOLVER_V2.md` (resolver v2 architecture, unchanged in shape).

## 1. What was preserved
The resolver v2 pipeline stayed as built: field context → deterministic rules → knowledge base → semantic matcher → one batched AI identification call → deterministic answer resolution → DOM execution → read-back. Identification, answer resolution, execution and post-fill verification remain separate modules. No embeddings were added: the benchmark (§6) shows 0 wrong fills without them, and the misses are unfamiliar wording, which the AI fallback is built for.

## 2. Mapping confirmation (A3)
Before, a read-back of `filled_verified` promoted an AI mapping to `verified`. A correct fill proves the value went in, not that the field was understood, so that promotion is gone.

Four separate signals now:

| Signal | Where | Effect |
|---|---|---|
| Semantic mapping (AI or semantic) | `saveMappings` | stored as `proposed` (30-day TTL; an AI "no field" answer expires after 14 days) |
| Owner approval of the proposed answer | `authorizeApplicationSnapshot` → `confirmMappingsFromApproval` | `proposed` → `confirmed`, **only** for inferred answers displayed in full in the review (question + answer). Appends `{authorizationId, packageId, snapshotHash, question, answer, at}` (≤10, deduped by authorization) |
| Browser execution | `recordReport` → `recordMappingExecution` | `fill_verified_count` and `last_fill_verified_at` only |
| Owner correction | `/settings/mappings`, Answer Bank save | `verified` (owner) or `rejected`; always wins |

Details:
- The review (`lib/quick-apply/m21/review.ts`) lists inferred and legal answers first and in full. At most 12 are shown; more move to `unresolvedQuestions`, so nothing hidden can be confirmed. Routine answers are summarized (≤8 shown).
- The snapshot records each answer's `resolution {stage, canonicalId, mappingKey}` and `category`, so the integrity hash covers how an answer was obtained. Changing a mapping after approval changes the hash and invalidates the authorization. Old snapshots hash the same (undefined keys are omitted).
- Each mapping carries:
  - scope: `global` | `provider:<ats>` | `host:<host>`, with lookup precedence host > provider > global;
  - qualifiers: jurisdiction, negation, compound, temporal;
  - `canonical_version`, a row `version` and `status_reason`;
  - the approval history;
  - the execution counters.
- Lookup skips:
  - disabled mappings;
  - expired proposals;
  - proposals made under an older canonical vocabulary;
  - mappings whose qualifiers differ from the field's. For example, a "Canada" mapping never answers a "United States" question.
- Contradiction: saving a confirmed Answer Bank answer that disagrees with a mapping marks that mapping contradicted: `contradictions += 1`, status back to `proposed` and expired immediately. It is no longer reused and the question is re-evaluated the next time it appears. Nothing is rejected automatically; only the owner rejects. Owner rows are never overwritten by AI or semantic writes.

## 3. Application Profile (A4) and legal answers (A5)
I audited the existing groups (`commonPreferences`, `workAuthorization[]`, employer history, referral) first and extended them rather than adding new tables. Storage is the same JSON object in `master_resumes.letter_preferences`, updated as an atomic merge.

- New fields:
  - `ableToRelocate`, kept separate from `willingToRelocate`;
  - `preferredLocations[]` and `workArrangements[]`;
  - an `internship` group: `availableFrom` and `availableUntil` (months), `preferredDurationMonths` and `acceptableDurationsMonths`;
  - an `education` group: `expectedGraduation`.
- Work authorization per country gains `requiresSponsorshipNow` and `autofillApproved` (default false).
- Staleness: each group stamps `confirmedAt` when saved.
  - Preferences expire after 180 days, the internship group after 120 days and work authorization after 365 days.
  - A stale group abstains and does not answer.
- Transformations:
  - **Relocation:** "willing" questions use willingness and "able" questions use ability. A single simple negation inverts the answer ("Are you unwilling…" → "No"); a double or unclear negation is an exception.
  - **Internship:** start and end are month facts. A duration is answered only when exactly one preferred option fits, otherwise when exactly one acceptable option fits.
  - **Work arrangement:** a yes/no question is answered "Yes" only for an accepted arrangement, never "No". A choice is answered only when exactly one arrangement is accepted.
  - **Graduation:** expected graduation feeds `education.end`.
- Work authorization and sponsorship (`semantic/legal.ts`) stay manual unless **both** `PROREZ_AUTOFILL_WORK_AUTH=on` and that country's `autofillApproved` with a fresh confirmation.
  - It abstains on: immigration status, citizenship, visa or permit type; compound or negated wording; no country or several countries; and stale or missing entries.
  - "Without sponsorship" uses the inverse of the stored answer.
  - "Now" uses `requiresSponsorshipNow`.
  - A "future-only" question can only be answered "No".
  - Nothing is inferred from location, education or name. This is recorded in `context/DECISIONS.md`.

## 4. AI fallback (A6)
- The model still chooses only from permitted canonical ids that have a verified value, at 0.85 confidence plus guards. It never sees or returns values.
- `scripts/m20/autofill-ai-benchmark.ts`:
  - `plan` mode (default, 0 calls) prints exactly what would be sent.
  - `run` mode needs `PROREZ_BENCH_APPROVED=autofill-ai-v1`, the AI fallback configured, `--out`, and `--reps 1–3`.
  - It reports correct, incorrect and abstention rates, coverage, per-category accuracy, misleading-wording and unseen-paraphrase results, latency, tokens, and calibration bins (0, .5, .7, .8, .85, .9, .95) relating reported confidence to correctness.
- Plan on the synthetic corpus: 50 fields would be sent (17 expect an id, 33 expect none), 25 allowed ids, 2 batches, about 1,544 input tokens for the first batch. **Not run live** (owner approval needed).

## 5. Mapping management (A7)
`/settings/mappings` (linked from Settings) lists saved mappings with status, scope, source, confirmations, execution count and approvals. It supports Correct, Confirm, Not a profile field (reject), Disable and Enable, and Change scope (zod-validated server action). It also lists unresolved questions from pending Answer Bank entries. The table stores mappings, never personal values.

## 6. Benchmark (A10): `lib/autofill/semantic/benchmark/`
179 synthetic cases.

| Category | Cases |
|---|---|
| paraphrase | 61 |
| paraphrase_hard | 16 |
| misleading | 33 |
| other_person (references, emergency contacts) | 12 |
| authorization | 9 |
| negation | 5 |
| compound | 4 |
| preference | 5 |
| dynamic | 5 |
| custom_control | 3 |
| repeated labels | 2 |
| multi_step | 2 |
| unsupported | 5 |
| sensitive | 7 |
| ats_variation | 10 |

ATS fixtures cover Greenhouse, Lever, Workday, Ashby and custom portals.

| Run | Correct | Wrong fills | Abstained | Ordinary-paraphrase recall |
|---|---|---|---|---|
| Resolver v2, AI off | 160 / 179 | **0** | 19 | 76 / 80 |
| v2 + `PROREZ_AUTOFILL_WORK_AUTH=on` (synthetic profile) | n/a | **0** | n/a | 80 / 84 |
| Hard paraphrases, offline only | 1 / 16 | 0 | 15 | these are left for the AI fallback |

Wrong fills by ATS: 0 for every provider. One batched AI call per form; sensitive, other-person, compound, authorization and textarea fields are never sent.

**Caveat:** the first run found 7 wrong fills and 2 false sensitive classifications. I fixed the rules (for example "Company phone number", "Email subject line", a bare "End date", and Workday "Legal Name" sections). Those cases therefore no longer count as held out. The older 28 + 28 held-out set (`calibration.test.ts`) still passes: 25/28 resolved, 0 traps filled.

## 7. Replay protection and execution reliability (A9)
- **Fixed:** `e2e-extension/adversarial.spec.ts` replay test.
  - Root cause: since M20E a scan sends `/resolve` and then `/access`, so the sequence number advances by 2. The test expected +1.
  - The server-side replay guard itself was correct: an atomic `updateMany … lastSeq < seq`.
  - The test now also asserts that a replayed `/document` with an old sequence number gets 409 after a resync.
- Verified by existing suites, all passing:
  - **M21 DB:** duplicate and replay attempts blocked; `outcome_unknown` locks blind retries (dispatcher skips it; claim refuses `outcome_unknown_locked`); concurrent workers; revocation mid-execution; unexpected navigation; new required questions after approval; worker crash; expiry; changed document artifacts.
  - **Extension e2e:** forged, stolen-token, malformed, oversized and replayed requests refused; revoked device; bound-tab-only filling.
- Not verified: a real Chrome restart during a live submission. `m21-dispatcher.spec.ts` is skipped unless its live-like environment is configured.

## 8. Readiness
- **Stage 2 (Affirm fill-and-attach):** ready to resume after the owner's explicit disclosure approval. Resolver v2 can stay off for it.
- **M21 autonomous submission:** not ready to enable. It needs the migration, a Resolver v2 Stage 1 observation on real portals, the approved AI benchmark, and a separate security review.
