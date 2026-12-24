# Cover letter context optimization (2026-12-22)

Status: `[I]` implemented, unit-tested and audited offline. 0 model calls. No letter has been written with it, so writing quality is **not yet measured**. The running worker still uses the previous code until it is restarted.

Reproduce: `npx tsx --env-file=.env.supabase.local scripts/cl/letter-context-audit.ts [--removed]` (captures the exact requests, sends nothing).

## Sizes (characters, system + prompt)
| Job | Writer before | Writer now | Reviewer before | Reviewer now |
|---|---:|---:|---:|---:|
| Affirm | 60,309 | 54,823 | 51,871 | 38,828 |
| Xsolla | 54,405 | 55,694 | 47,854 | 35,269 |
| GDMSI | 53,242 | 53,903 | 28,435 | 30,124 |
| Rivian | 65,058 | 55,394 | 50,179 | 28,991 |

"Before" is the version from earlier the same day (v4.2 with a cap of 4 extra projects). The original v4.1 Xsolla prompts were 72,009 and 73,385. GDMSI and Rivian have no saved letter: their reviewer rows use a short stand-in, so a real letter will add several thousand characters. GDMSI has no résumé either.

## Retention
| Check | Before | Now |
|---|---|---|
| Evidence items the writer sees (of 72) | 37–53 | 72 on every job |
| Supporting facts (mechanism, validation, outcome, limits) in the writer prompt | not measured | 66 of 66 |
| Posting requirement concepts the record supports, visible to the writer | not measured | all, on every job |
| Same, visible to the reviewer | not measured | all on Xsolla and Rivian; all but one on Affirm and GDMSI |
| Role fit reaches the writer | Xsolla only | Affirm, Xsolla, Rivian (GDMSI has no stored analysis) |
| Posting lines removed | | read one by one: French copies, pay, benefits, legal and privacy text only |

## What changed
- `lib/intelligence/letter-context.ts` (letters only; `evidencePack` and the résumé pipeline are untouched).
- **Evidence:** a résumé-bullet instruction was repeated on almost every item. It is now a short tag plus one legend. Facts already in an item's text, or identical to an earlier item, are not repeated. The project cap is gone: the writer gets the whole eligible record.
- **Posting:** French copies and boilerplate removed; eligibility and clearance conditions always stay; if little would remain, nothing is removed. Quotation checks still use the full posting. Benefits sentences are no longer offered as quotable employer statements.
- **Role fit:** when the record has changed since the analysis, its requirements are scored again in code against the current record (no call). Its "no evidence" lines now tell the writer to trust the evidence, because the analysis misses things.
- **Reviewer:** cited items in full, plus 10 unused items chosen by code from the whole record (uncovered requirements first). The writer has no say in that choice. The code fact guard still checks against the whole record.
- **Evidence ids:** the writer already returned them per paragraph; it is now told to list every item whose facts it uses.

## Caching
The Codex CLI reports cached tokens, and all 8 most recent letter generations and 3 letter reviews on record show 0. No two prompts shared a long opening. The writer's first 42,297 characters are now identical for every job, and the reviewer's first 11,767. Whether Codex then reuses them, and whether cached tokens count less against the plan, is unknown until a live run.

## Reviewer target
The 20–30k target is met only where the letter is a short stand-in. About 21k is fixed: instructions, rubric, voice, personal items, résumé and posting. The rest depends on how much the letter cites. Going lower would mean hiding cited evidence or the résumé from the reviewer.

## Proposed benchmark (needs owner approval)
Estimates scale from the last live Xsolla run (24,158 + 24,930 input tokens).
| Step | Calls | Input | Output |
|---|---:|---:|---:|
| 1. Xsolla, then stop for review | 2 | 31–35k (was 49k) | 2.5–6k |
| 2. Affirm, GDMSI, Rivian back to back (tests caching) | 6 | 94–105k | 8–17k |

Compare with the stored Xsolla v2 and Affirm v4.1 letters: authenticity, employer specificity, factual issues, review tests, and input, cached, output and reasoning tokens.
