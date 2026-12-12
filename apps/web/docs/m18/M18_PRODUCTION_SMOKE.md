# M18 — Production smoke test and release acceptance

Date: 2026-12-11/12 (run started 2026-12-12 05:14 UTC). Production database, production worker (commit `b1275d4`, single Studio lane), production flags (CL-B writer and reviewer, compact projects, Direct V2.1, engine v3, structured evidence, no metered fallback). Runner: a private, git-ignored script that queues **the same task requests as the Studio buttons**, lets the running worker execute them, and reads results through the Studio workspace loader (`loadWorkspace`, the contract the UI shows). Only ids, hashes, scores and states are recorded here; no document content.

## Status
- **Technical release verification: passed** (all checks below).
- **Owner visual and quality acceptance: pending.** The draft PDFs/DOCX are in `D:\Side Projects\ProRez\deliverables\m18-smoke-2026-12-11-v2\` (outside the repository) for the owner to read.

## The previous smoke run (superseded)
The earlier private run (2026-12-11 18:47) was inconclusive. Its three defects and their causes:
| Defect | Cause | Resolution |
|---|---|---|
| Blocking `unsupported_skill: Windows`, "not in the PDF" | The PDF did contain "timestamp windows" (the earlier check searched only for "Windows"). The fact guard reads concepts from two matchers. M18 had fixed the OS rule in `skillMentions` only; the ATS taxonomy matcher (`lib/ats/taxonomy.ts`) still matched the catalogue alias "windows" case-insensitively. **Taxonomy defect.** It was not hidden metadata, a stale assessment or wrong artifact validation. | Both matchers now share one rule (`lib/skills/windows-os.ts`): Windows the OS needs a capital "Windows" not preceded by a non-OS word (sliding, time, debounce, …) or explicit OS context (Windows 11/Server, Microsoft Windows, Linux and Windows). The exclusion list was not broadened. Regression tests: "timestamp windows" is not flagged; "Windows Server" without records is still blocking. Commit `b1275d4`. |
| Review scores null | The script read a field that doesn't exist (`review.overall`) and passed `atsContext: null`, which makes the qualification match "unavailable" by design. Production reviews were not affected. | Scores are now read from the stored review through the Studio loader, bound by artifact id and reviewed content hash. |
| Targeted revision changed nothing | It called the generation pipeline with an instruction outside the Studio; the writer returned the same content. | It now uses the Studio's targeted-revision service: apply one directly applicable recommendation from the review (deterministic, no model call). That creates a new immutable version and schedules its review. |

## Results (Affirm — Software Engineer I, Backend; evidence `fa9c6a6d…`, 72 eligible items)
| Step | Artifact | Content hash | Result |
|---|---|---|---|
| Fresh generation | résumé v2 `res-612cbf0b…` | `c2fa2b6e…` | 0 blocking fact-guard issues (no Windows finding) |
| Review (engine v3, separate critique) | check `3755445e…` | reviewed hash `c2fa2b6e…` (= artifact) | state current; qualification match **41** (assessed, provisional); hiring manager **72** (ready after fixes); combined overall-v2 **60** (complete); 0 blocking conditions |
| Cover letter (CL-B) | letter v1 `cl-fd4d7a90…` | `f7046d31…` | written for `res-612cbf0b…`; review **83**, state current; **1 blocking letter-guard claim** (the Studio's approval would refuse it until confirmed or fixed) |
| Targeted revision (1 of 4 directly applicable recommendations) | résumé v3 `res-eef17663…`, parent v2 | `42ad1c89…` | new artifact, hash changed; only 1 of 7 entries changed (header, summary, skills, awards and the other 6 entries identical); evidence preservation: no material loss, 0 high-value losses, 0 removed sources; 0 blocking; v2 unchanged |
| Right after the revision | — | — | résumé review **running** (no score shown for v3); letter v1's review **stale** and still bound to v2 |
| Reassessment of v3 | check `90cb6337…` | reviewed hash `42ad1c89…` (= artifact) | current; qualification 41, hiring manager 72, overall 60 (the applied recommendation was a wording fix, so no score change) |
| Refreshed letter | letter v2 `cl-7551668c…` | `efc18e14…` | written for `res-eef17663…` (v3); review **83**, current; 0 blocking, 0 to confirm |
| Draft exports | `resume-v3-draft.pdf/.docx`, `cover-letter-v2-draft.pdf/.docx` | rendered from `42ad1c89…` / `efc18e14…` (= artifacts) | rendered from exactly the bound versions. The Studio's own export requires owner approval, which the smoke did not give. |

Package approval carry-over is an M19 concern; it is covered by the M19 tests and live acceptance (`apps/web/docs/m19/M19_ACCEPTANCE_RESULTS.md`).

### Defect found and fixed during this run
After the revision, letter v1's review was correctly **stale**, but the reason shown was "an older review engine or rubric produced this review", with advice to check for an old worker. The staleness diagnosis compared letter reviews against the v1 reviewer constants while CL-B (letter-review-v2) is active, so it mislabelled every stale v2 letter review. It now uses the active reviewer, the same selection as the compatibility check, and the reason is "a different résumé version is selected". Regression test: `lib/intelligence/letter-stale.test.ts`.

## Usage and latency (production, Codex `gpt-6.2-sol` medium, subscription)
| Call | Input | Output | Reasoning | Duration |
|---|---|---|---|---|
| Résumé generation | 23,583 | 5,161 | 1,315 | 99.5 s |
| Résumé review v2 | 26,033 | 4,676 | 877 | 205.8 s |
| Letter v1 | 22,408 | 1,056 | 316 | 20.6 s |
| Letter review v1 | 23,623 | 2,568 | 654 | 43.7 s |
| Recommendation applied | 0 | 0 | 0 | — (deterministic) |
| Résumé review v3 | 26,071 | 5,913 | 1,248 | 103.3 s |
| Letter v2 | 22,439 | 1,087 | 326 | 20.3 s |
| Letter review v2 | 23,595 | 2,756 | 903 | 42.7 s |
| **Total (7 calls)** | **167,752** | **23,217** | **5,639** | **9 min 16 s end to end** |

No metered fallback was used. Raw token counts are not an estimate of subscription quota.
