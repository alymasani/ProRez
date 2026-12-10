# Final live Resume Studio acceptance: preflight and execution plan (0 calls; NOT approved)

Approval hash **`5999bc116fa03859`** · implementation `c28f3008719c442a` (git 7e2f6d1 plus uncommitted changes) · codex gpt-6.2-sol (medium) · database `prorez_studio_acc` (local scratch).

**Preflight: all checks pass.**

| Check | Result | Detail |
|---|---|---|
| configuration | pass | direct-v2.1, review v3, separate, eligibility expanded, evidence structured, corrective passes 0, fallback none, gpt-6.2-sol (medium) for generation, ATS and HM; Codex CLI found |
| codex cli | pass | Codex CLI present (not invoked) |
| renderer | pass | Chromium rendered a 19,209-byte PDF |
| isolation | pass | acceptance URL is local 127.0.0.1:5433/prorez_studio_acc; production host differs; no Supabase variables in the acceptance environment |
| posting | pass | GDMSI "Junior – Intermediate Embedded Software Developer" job hash f96fc5a3d9fec07236f45918396d8aff = the cross-role acceptance posting |
| clean | pass | 1 application, 0 résumé versions, 0 runs, 0 checks, 0 AI usage rows |
| source snapshot | pass | prorez_affirm snapshot 3524ed30d296 = the cross-role snapshot |
| static-fire | pass | acceptance snapshot = source snapshot except the static-fire record (agreed wording; original wording kept in its note; ownership basis annotated); ids, source, verification, owner_confirmed/designed and the chunk-loading accomplishment unchanged |
| evidence policy | pass | 63 eligible units under the expanded policy (cross-role: 63); Studio evidence hash 21c7de27e53217d9de7be6a5f36fc966 |
| source untouched | pass | prorez_affirm keeps the original static-fire wording |
| single worker | pass | 0 other connection(s) to prorez_studio_acc; worker lock free; the worker refuses to start without the lock and runs the Studio lane only |
| dry: enqueue generation | pass | queued run-3c150ec6-58f8-4b8d-bd53-f1a39934c501 |
| dry: generation | pass | succeeded: res-3a450d81-2ca4-4085-87d4-b78776c0431c |
| dry: measured PDF layout | pass | generation pages 1 (measured) with the Chromium renderer |
| dry: raw generation persisted | pass | 1 raw row; sha256 verified; consumed by v1 |
| dry: immediate display | pass | workspace shows v1 at once; review running |
| dry: critique failure reported | pass | failed: gpt-6.2-sol (medium) could not review this version: transport failure (scripted) Any response received was saved: Retry  |
| dry: ATS raw + context saved | pass | 1 raw ATS response, 1 saved interpretation |
| dry: no review after failure | pass | state failed |
| dry: retry review enqueued | pass | run run-97cb3f1b-83ce-448e-b377-8a286a9762d4 |
| dry: raw recovery + retry without regeneration | pass | succeeded; sent ["hiring-review"], replayed ["ats-context"] (ATS rebuilt from the saved response, 0 calls); still 1 version |
| dry: v1 review current | pass | state current; qualification 0 |
| dry: HM independent of ATS | pass | HM request with the real interpretation identical to the one without |
| dry: apply | pass | 1 recommendation(s) → new version 2 |
| dry: no stale review as current | pass | v2 review running (stale: shown as stale); v1 review stays current for v1 |
| dry: reassessment | pass | succeeded; sent ["hiring-review"]; v2 review current |
| dry: reviews bound to versions | pass | 2 reviews on 2 versions |
| dry: version comparison | pass | 1 change(s) in projects; panel comparison present |
| dry: approve | pass | v2 approved |
| dry: export | pass | succeeded: pdf + docx of the approved v2; 2 stored files bound to it; 0 provider attempts |
| dry: no real provider calls | pass | 5 scripted attempts, all through the guard in the planned order; no Codex binary was reachable in the dry run |
| acceptance db untouched by preflight | pass | 1 application, 0 résumé versions, 0 runs, 0 checks, 0 AI usage rows |
| exact requests = worker path | pass | the dry run's generation and ATS requests equal the planned exact hashes for this hour |
| date dependence | pass | over the next 168 h: generation 1 exact request(s); ATS 7 exact request(s) (its evidence pack ranks by recency); the guard accepts only the hash planned for the hour of sending |

## Requests (4 provider attempts at most, one each, in this order)

| # | Step | Request | Est. input | Cap in / out |
|---|---|---|---|---|
| 1 | Direct V2.1 generation (Generate résumé) | exact, 1 hash(es) over the window (below) | 25,050 | 30,000 / 12,000 |
| 2 | ATS interpretation (ats-context-v2.1), automatic critique | exact, 7 hash(es) over the window (below) | 23,025 | 30,000 / 12,000 |
| 3 | Independent HM review (hiring-review-v3.1) of v1, automatic critique | contract (depends on v1) | ≈26,391 on the dry-run document | 34,000 / 10,000 |
| 4 | HM reassessment of the edited version (hiring-review-v3.1), automatic | contract (depends on the edited version) | as call 3 ± the edit | 34,000 / 10,000 |

**Exact request hashes by hour (UTC).** The ATS evidence pack orders evidence partly by recency, so its exact request changes as time passes; the plan computes the request the code builds for every hour of the approval window (0 calls) and the guard refuses any generation or ATS request that is not the one planned for the hour in which it is sent (or the adjacent hour). The run must start inside the window; otherwise the plan is re-run.

| Request | From | To | Exact hash |
|---|---|---|---|
| generation | 2026-12-10T06:00:00.000Z | 2026-12-17T06:00:00.000Z | `9bb3b172a6c378cabb6900fbb4c73f97c00be10d6dfe70022f028467171640c2` |
| ATS interpretation | 2026-12-10T06:00:00.000Z | 2026-12-10T12:00:00.000Z | `31443e76710971b8a127ce4e5a700431944e3a8c08eb898f0e39591343d81ddd` |
| ATS interpretation | 2026-12-10T12:00:00.000Z | 2026-12-12T16:00:00.000Z | `1c4edb6ea55b4f55edd25162d940387d00233b905e752a84d28ff0cbd3bba4ab` |
| ATS interpretation | 2026-12-12T16:00:00.000Z | 2026-12-13T17:00:00.000Z | `26170a7c29a383f20451e8ef48c6938bcd4d821b2447106f75c44553e57ec3d4` |
| ATS interpretation | 2026-12-13T17:00:00.000Z | 2026-12-14T07:00:00.000Z | `eaf70bc14f24b906a6d27d85ba345725fc83c2b14aa0eeaa628a24e48cc9697b` |
| ATS interpretation | 2026-12-14T07:00:00.000Z | 2026-12-15T16:00:00.000Z | `ff9000416d1e722d6c7590aa4dcfe310af2cf4c18b49d3b09d588aaa82b8477a` |
| ATS interpretation | 2026-12-15T16:00:00.000Z | 2026-12-16T02:00:00.000Z | `2cfc83727959efb9c43b4951b944429af0cc403422a78d7895aee28cd47681b9` |
| ATS interpretation | 2026-12-16T02:00:00.000Z | 2026-12-17T06:00:00.000Z | `999c1fddd51b5fc5cd098d3e3b3422f6ee160c4f6060fc63d6165a60a4c5822c` |

**HM contract (calls 3 and 4; no exact hash exists before the document does):** system prompt sha256 `67e654e82392173332a39d450260d5724dc37ca5821beba3aa159110fe84860f` (hiring-review-v3.1); output schema sha256 `0929dd72a4635195118c90fbaf7db474200ae96c148fe68c10b507b2f384d90b`; rubric hiring-review-v3 (sha256 `fd24a7aa93775853`).
Input construction (reviewPromptV3, fixed by the implementation fingerprint): the full posting, the submitted version's text, the factual and measured-layout checks of that version (Chromium PDF), and the eligible evidence pack of the Studio evidence snapshot `21c7de27e53217d9de7be6a5f36fc966`. No ATS statuses, scores, keywords or readiness (verified in the dry run: identical request with and without a real interpretation).
Run-time rules: the request must use the contract's system prompt and schema, stay under its cap, contain the text of the newest version of the application, and call 4 must review a different version than call 3. Every request is journaled with its full text and exact hash before it is sent.

**Budget.** 4 attempts, no retry, repair, corrective pass or fallback. Ceilings 128,000 input and 44,000 output including reasoning (sum of the per-call caps). Expected about 89,763 input after calibration (×0.89) and 20–28k output. The Codex CLI has no output limit flag: before each call the guard refuses unless the remaining output budget covers that call's cap. Time: about 6–9 minutes of model time.

## Execution (only after approval; from apps/web, three terminals)

1. `node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts web` — the app on http://127.0.0.1:3310 against the scratch database.
2. `PROREZ_STUDIO_ACCEPTANCE_APPROVED=5999bc116fa03859 node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts worker` — the only worker (Studio lane, guarded provider).
3. In the browser, workspace for "Junior – Intermediate Embedded Software Developer": Generate résumé (Professional, 1 page) → v1 shown → automatic critique → select the recommendations that are meaningful and supported (no forced project replacement) → Apply as a new version → automatic reassessment → compare v1 ↔ v2 → Approve → Export PDF and DOCX.
4. `node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts status` at any point (0 calls).

Stop rules: any refusal, failed call, cap breach, out-of-order request, stale review shown as current or export of another version ends the run; nothing is retried. Production records and flags are not touched.