# M16F–G: AI engineering intelligence and evidence verification

Status: **IMPLEMENTED; unit-tested with a scripted model; persistence UNVERIFIED (no PostgreSQL); no live AI call made.** Code: `lib/repo-ai/`. Read with `M16E_ANALYSIS.md` (index and `selectSources`) and `HANDOFF.md`.

## 1. Pipeline

```
M16E snapshot (pinned commit) ──► selectSources + context docs ──► payload (fenced, numbered, secret-filtered, blob-verified)
   ──► guarded provider chain (consent re-read + budget + secret filter per request) ──► zod schema
   ──► validate.ts (ground every ref, number, technology, status) ──► consolidate (merge duplicates, cap)
   ──► cache (content + versions + model) ──► commit (lease + consent re-check) ──► contributions in needs_review
   ──► M16G: attribution SUGGESTION · clarification questions · owner review actions ──► approved + owner-confirmed ⇒ eligible
```

Three levels, in two kinds of call: **repository overview** (README/architecture docs plus the deterministic subsystem table; 1 call) and **per subsystem** (understanding + up to 5 accomplishment proposals; 1 call each, largest subsystems first, `maxSubsystems` default 12). Unchanged subsystems cost zero calls.

## 2. Extraction contract (`types.ts`, schema v1, prompt v1)
Per proposal: `title, problem, implementation, decisions[], technologies[{name,role,refs}], competencies[{id,rationale}], outcome, validation{method, executed: recorded|present|none, refs}, metrics[{name,unit,originalText,ref}], status: implemented|experimental|planned|documented_only, facts[{statement, basis: observed|documented|inferred, refs}], refs, limitations, confidence`. There is **no ownership, involvement, approval or state field**; extra fields a model adds are dropped by the schema.

Validated form (`ValidProposal`): refs carry the pinned `blobSha` and an evidence class (implementation, test, benchmark, documentation, manifest, build, result). `inferences[]` holds everything unsupported and is never résumé-eligible.

## 3. What validation enforces (`validate.ts`)
| Rule | Effect |
|---|---|
| Path not in the sent set, unsafe path, lines outside the file, quote not in the cited lines | ref rejected; a proposal with no valid ref is dropped |
| Metric: `originalText` (or all its numbers + a quote) must appear in the cited file; must come from documentation or a result artefact (numbers in code are configuration, not results); unit must appear in the text | else rejected. Qualifier, range, baseline→result are re-parsed from the source text; the model's interpretation is ignored. Provenance `recorded` (result file) vs `documented` (prose); neither is verification |
| Technology must be named in the cited files | `used_in_source` / `declared_only` (manifest) / `documented_only`; only `used_in_source` becomes a (low-confidence "exposure") contribution skill |
| Competency id must be in the catalogue and backed by implementation evidence | dependency/doc-only support rejected |
| `implemented` needs implementation-class refs; stub text or an experimental/prototype path | downgraded to `documented_only` / `experimental` with a limitation |
| `validation.executed = recorded` needs a result artefact | else `present` (test/benchmark code exists) or `none` |
| Facts with basis `inferred`, or no valid ref; an outcome with no supporting fact or metric | moved to `inferences` |
| Trivial (manifest/doc-only support, or one small change, or "update README/dependencies") | dropped |
| Near-duplicates (same files or ≥0.6 wording similarity) | merged (refs, technologies, metrics unioned; the more conservative status wins); cap 4 per subsystem |

A dependency never proves use; a test file never proves a pass; a benchmark script never proves a result; a README never establishes who wrote the code.

## 4. Consent, budget, secrets, injection
* A job exists only if enqueued manually with a pinned 40-hex commit, **explicit provider names** (no `auto`, no `local`) and an explicit positive budget (`maxCalls, maxInputTokens, maxOutputTokens, maxCostUsd`; no defaults). Enqueue and execution both require the owner to have granted **each** provider on that repository (`ai_authorization`); public and private repositories are equal here: no grant, no call.
* `guardedProvider` wraps each concrete provider. The router's fallback therefore passes through the next provider's own guard: consent is **re-read from the database immediately before every request**, for the provider actually receiving the data. `PROREZ_REPO_AI_ENABLED` (default off) gates the lane; `productionProvider` never builds the `auto` chain.
* The secret filter runs on the **exact system+prompt string** in the guard (after payload construction), and the request is refused if a credential survives. Sensitive/generated/vendored/binary files are never selected. Each blob is verified against its git SHA, so content outside the pinned snapshot cannot be sent.
* Repository text is untrusted data: fenced (`<<<FILE … <<<END FILE>>>`, fence markers escaped inside content), numbered, bounded (10 files, 48 KB, 400 lines each + ≤3 context documents), and the system prompt says it is data. Instruction-like text is reported (`injectionSuspected`), never obeyed; it cannot change permissions because the model has no tools here and the schema has no authority fields. Validation is the real defence: a model that "complies" with an injected README still cannot create ownership, approval or ungrounded facts.
* Known residual: prompt text sent to a hosted provider leaves the machine once consent is granted; Gemini's free tier may use prompts for product improvement (see `gemini.ts`). Grant per provider, deliberately.

## 5. Cache semantics
Key = sha256(prompt version, schema version, provider+model identity of the chain, level, subsystem `analysisKey` (own content + transitive dependencies), the exact `(path@blobSha)` set sent including context docs, payload limits). Any change is a miss. Entries live in `repository_analyses` and are reusable only while the repository is `linked` **and** the producing provider is still authorised; revocation (`revokeProviderConsent`) updates authorisation, invalidates that provider's entries and cancels active analysis jobs. A result from a provider revoked mid-run is discarded at commit.
Results carry no raw source text, only validated findings and refs.

## 6. Worker lane (`worker.ts`, `store.ts`)
Same table, lease and `SKIP LOCKED` claim as M16E but `kind = 'analyze'` with its own `params`; unique active job per `(repository, kind)`, so a sync and an analysis can coexist but never two of the same kind. The sync claimer ignores `analyze` jobs. Status is separate: a complete index is **not** a successful analysis; the job is `succeeded` only if every selected unit was analysed or reused. Otherwise results are stored and the job ends `failed` with `partial: …` (provider failures requeue with back-off, max 3 attempts; completed units are cached so a retry resumes). Every write verifies the lease; consent and ownership are re-checked inside the commit transaction. Enable with `PROREZ_REPO_AI_ENABLED=true` (and `PROREZ_REPO_AI_POLL_MS`). Analysis is never scheduled. Priority: runs in the one worker process alongside résumé/discovery/sync lanes, one job at a time, yielding between jobs.

## 7. M16G: attribution is a separate stage
Extraction confidence, factual verification (claim approval) and personal ownership are three independent fields.

`assessAttribution` (deterministic, GitHub history pinned to the analysed commit, ≤40 requests) can only **suggest** a kind with confidence `none|weak|moderate` and lists signals and conflicts (name-only matches, bulk/import commits, others' commits). It never writes ownership: stored ownership stays `unverified_inferred`, which `documentEligibility` rejects, so **unknown or unverified ownership prevents résumé eligibility**. Emails are matched in memory against confirmed identities and never stored. Commit counts, blame and matching names are explicitly not proof.

| Kind | Involvement | Ownership when owner-confirmed | May claim | Must not claim | Inferable |
|---|---|---|---|---|---|
| authored_implementation | implemented | authored (accepted evidence) / owner_confirmed | built, implemented | leadership | yes |
| collaborative_implementation | collaborated | team | contributed to, co-developed | sole ownership | yes |
| architecture_design | designed | authored/owner_confirmed | designed, architected | implemented | no |
| maintenance | maintained | reviewed_maintained | maintained, fixed | built | yes |
| integration | integrated | authored/owner_confirmed | integrated, configured | built the component | no |
| testing_validation | tested | authored/owner_confirmed | tested, validated | implemented code under test | no |
| code_review | reviewed | reviewed_maintained | reviewed | implemented | yes |
| technical_leadership | led | owner_confirmed (needs the owner's own description) | led | anything unstated | **never** |
| team_level | collaborated | team | participated in | personal sole ownership | yes |
| unknown | unknown | unverified_inferred | nothing | any personal claim | – |

Wording is enforced by the existing `checkAttribution` (verb vs involvement, team vs sole-ownership verbs); reviewing can never become implementing.

## 8. Lifecycle contract for M16H (`lifecycle.ts`, `service.ts`)
Operations (each atomic, version-checked, evented in `evidence_events`): `reviewContribution(db, userId, contributionId, action)` with actions `approve_claims`, `reject_claims`, `approve`, `reject`, `reopen`, `confirm_ownership`, `correct`, `add_context`, `set_disclosure`, `supersede`, `mark_stale`, `resolve_stale(keep_historical|re_review|supersede)`, `revoke`. Reads: `listReviewQueue(db, userId, repositoryId?)` → `{items, questions, staleHistorical}`. Answers: `answerQuestion(db, userId, question, answer)`. Attribution: `assessContributionAttribution(...)`. Consent: `revokeProviderConsent`, `invalidateAnalysisCache`. Materialisation: `materializeProposals` (called inside the analysis commit).

Rules:
* `approve` requires every claim decided and ≥1 approved; it is **factual only**. Eligibility = `documentEligibility` (approved + ownership established + public + not planned/unknown status + repository disclosure allowed).
* AI never overwrites approved, rejected, superseded or owner-edited contributions (`planMaterialization`): identical-in-substance → keep; materially different → a **new** `needs_review` contribution flagged `conflictsWith`; rejected proposals are not resurrected; near-duplicates under another key are skipped. Re-running is idempotent (`proposal_key` unique per user).
* **Changed sources:** approved evidence stays approved and eligible (the accomplishment happened at the pinned commit) and gets `source_status = changed|removed` plus a `source_changed` event; unapproved proposals become `stale`. Renewed review is required only when a re-extraction materially differs, consent/disclosure is revoked, the owner marks it stale, or the owner chooses `re_review`.
* **Confidentiality/revocation:** `set_disclosure`, `revoke`, `reject`, repository disclosure `denied` and consent revocation change eligibility immediately; the semantic hash that all résumé caches key on changes with them (`projection.ts`). Legacy trust semantics are untouched (legacy-linked contributions are not re-evaluated).
* Contradictions (`findContradictions`: same files, different status; same metric name, different value) are reported for owner resolution via `supersede`.

## 9. Clarification (`questions.ts`)
At most 8 questions, deterministic ids, grouped: one ownership question per subsystem (options = the kinds above, with the repository suggestion shown as a hint, never preselected); completion status when status is unknown/experimental; "was this measured?" only for metrics that exist only in prose; responsibilities for shared work. No question is generated for dependencies, tools or decided evidence. `answerToEffect` turns an answer into lifecycle actions plus an `owner_statement` evidence source (trust `owner_confirmed`), so answers are traceable and survive the conversation.

## 10. Schema additions (inside the unapplied M16 migration; now 14 tables)
`repository_analyses` (cache/results), `repository_sync_jobs.params`, `contributions.proposal_key|source_status|owner_edited_at`, unique active job per `(repository, kind)`. Migration parses (127 statements). Rollback and the new `preserve-m16-evidence.sql` parse; neither executed.

## 11. Evaluation (scripted model; NOT a measure of real extraction quality)
Fixtures: STM32/FreeRTOS, TS backend (with README injection), Python ML; manual labels = one distinct accomplishment per fixture.

| Measure | Result |
|---|---|
| Labelled accomplishments found | 3 / 3 (recall 1.00) |
| Precision of accepted proposals | 0.60 (3 of 5): two grounded but low-value proposals survive (a config-constant "accomplishment" and a near-duplicate whose invented metric was stripped). Value judgement is the model's and the owner's; the pipeline only guarantees grounding |
| Planted failure modes neutralised | 8 / 8 codes observed (fabricated path, impossible lines, invented metric, metric from code, trivial ×2, inference, unrecorded validation) |
| Source-reference accuracy | 10 of 15 submitted refs survive in accepted proposals (0.67). The other 5 are planted fabrications (invented path, impossible lines) and refs of proposals dropped as trivial or documentation-only; it is not a rate over genuine model output |
| Owner review burden | 5 contributions and 4 questions for 3 gold accomplishments |
| Initial vs incremental (STM32, 1 file edited) | 4 calls / 7,351 prompt chars → 2 calls / 4,884 chars; 2 cache hits |
| Bounded payload | 166,099-char repository → 10,125 chars sent over 4 requests |
| Token usage | **measured: none (no live call)**. Prompt sizes above are character counts; the guard's token numbers are `chars/4` estimates, reported separately from provider-measured usage |

Duplicate rate after consolidation within a unit: 0 (merging covered by `analyze.test.ts`). Do not read these as model accuracy: the model is scripted.

## 12. Residual risks
1. Real-model behaviour is unmeasured; the first live run needs owner authorisation, an explicit budget, and a human read of its proposals before trusting precision.
2. Grounding checks are textual: a quote can exist in the file yet be misinterpreted; owner approval of each claim is the backstop.
3. Technology/competency evidence is substring-based and can over-match short names.
4. Deterministic attribution is heuristic and ≤40 requests; squashed/imported/pair-programmed history yields weak or wrong suggestions by design, hence owner confirmation.
5. A hosted provider receives selected code after consent; revocation prevents future sends but cannot recall past ones.
6. The PostgreSQL adapters, SQL claim and transactions are unexecuted; `tests/db/m16-ai-evidence.db.test.ts` is BLOCKED.
7. Proposals are materialised only when the repository is linked to an experience (M16H creates that link); until then results sit in `repository_analyses`.
8. Rollback discards every contribution created after the migration: run `preserve-m16-evidence.sql` first.
