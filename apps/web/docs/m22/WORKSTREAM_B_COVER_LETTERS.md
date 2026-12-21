# Workstream B: Cover Letter Studio V2 (2026-12-18)

Status: `[V]` offline, **uncommitted**, behind three independent flags that are all **off**. 0 live model calls. Production stays on `PROREZ_LETTER_WRITER=v3` / `PROREZ_LETTER_REVIEW=v3` (CL v3.1). Resume Studio was not touched: no change to its writer, composition, scoring, prompts or the Jake's template.

## 1. Missing dependencies
- `ProRez_Personal_Intelligence_Profile.md` and the "Cover Letter Studio specification" were **not found** anywhere on this machine. I did not invent their contents.
  - The P01–P13 / A01–A07 importer is built and tested against synthetic markdown in heading, list and table forms. It reports any identifiers it could not find.
  - Until the file is supplied, the owner context stated in the brief (B4/B5) is the seed: `docs/cl/private/personal-intelligence.seed.json`. It is git-ignored and uses `OC-*` identifiers.
- `Cover_Letter_MANCITY.pdf` and `CoverLetterBMW.pdf` were found in Downloads and measured with pdf.js. Only their layout is reproduced; none of their text or vocabulary is used.

## 2. Template "reference-v1": `lib/studio/letter-reference.ts`

| Element | Reference (measured) | Rendered (Chromium, measured) |
|---|---|---|
| Page and side margins | Letter, 36 pt | Letter, text 36–576 pt |
| Font | Times New Roman / Bold | TimesNewRomanPSMT / PS-BoldMT embedded |
| Name | 18 pt, baseline 48 | 18 pt, baseline ~48 (top margin 33 pt) |
| Rule under name | 1.5 pt black, full width | 1.5 pt border |
| Contact | email and phone left, address right-aligned | same; links shown without `https://` |
| Date | blank line, superscript ordinal | "December 18th, 2026", `<sup>` ordinal |
| Position title | blank line, bold | same |
| Body | 12 pt, 1.15 leading, justified, blank line between paragraphs | same (~28 pt gaps); 11 pt above 360 words (the BMW size) |
| Sign-off | "Sincerely," then 18 pt name, then 12 pt name | same |

- New letters carry `layout: "reference-v1"` and `position`.
- Letters without them render exactly as before, with an unchanged content hash. Stored letters are never rewritten.
- The DOCX export has an equivalent layout (rule, tabbed contact rows, 18 pt name).
- Times New Roman is not bundled (licence). Without it, the fallback order is Tinos, then Liberation Serif, then Times.
- Flag: `PROREZ_LETTER_TEMPLATE=reference`. It also sets the greeting to "Dear Hiring Manager," and the ordinal date.
- Tests: real Chromium renders of 4×70, 4×90 and 5×90-word letters are each one page with the text extractable in order.

## 3. Personal Intelligence: extends the Voice Profile, no new table
- Voice items gain:
  - `ref` (P01–P13, A01–A07 or OC-*);
  - `certainty` (confirmed_fact | confirmed_aspiration | documented_evidence | supported_interpretation | unconfirmed_inference);
  - `tags` and `title`;
  - new kinds: value, philosophy, anecdote, learning, aspiration.
- The profile gains attribution rules (`attribution[]`, sent when their subject appears).
- **Only owner-confirmed facts, aspirations and documented evidence reach a writer.** Interpretations and inferences need promotion by the owner, whatever their status field says.
- Import never confirms an inference, and owner edits survive a re-import (merge by ref).
- Selective retrieval (`personal-intelligence.ts`):
  - at most 6 items and 2,400 characters;
  - ranked by tag and keyword overlap with the job, scoped items first;
  - always one opening anchor (origin, philosophy or anecdote).
  - Example: a robotics posting picks the automation philosophy and drops coffee and hiking.
- The v1–v3 voice block is byte-identical when the new kinds are added, so existing letters and review cache keys do not change.
- Editor: Settings → Voice → **Personal Intelligence**, with Needs review, In use and Add item; actions are promote, mark unconfirmed, edit and remove.
- Import script: `scripts/cl/personal-intelligence.ts` (`--seed`, `--profile`, `--owner-confirmed`). It is a dry run unless `--apply`, and it prints refs only, never personal text.
- Attribution rules seeded from B5:
  - ATCO is one redesign, not literal OOP, with personal (not team) debugging metrics;
  - ParaGuardian: sole software developer, no Garmin employment, no safety-certification or deployment claims;
  - SOAR: the DMA, FreeRTOS-notification and KDTree work is Javier's;
  - no ProRez adoption claims;
  - no invented deep-learning results.

## 4. Employer sources: `lib/intelligence/employer-sources.ts`
- **J1…** exact mission, values or work sentences from the posting (EEO and benefits boilerplate excluded).
- **O1…** the owner's saved employer notes. A quoted passage is treated as an exact quotation; anything else as a paraphrase. URL and retrieval date are kept, and notes older than 365 days are flagged.
- **Verification:** every quotation of four or more words in a letter must appear verbatim in the posting or an exact-wording source. Otherwise it is a blocking finding.
- No web search: Gemini grounding stays off (owner decision). The optional Employer Intelligence record (`PROREZ_EMPLOYER_INTELLIGENCE`, off) is passed through unchanged when enabled.

## 5. Writer v4 (`letter-generate-v4`, skill `cover-letter-writer-v4`)
- One call, as before.
- The output adds a short `plan`:
  - employer theme and sources;
  - personal refs;
  - opening strategy: anecdote | employer_quote | philosophy | ambition | interest_product | other;
  - central narrative;
  - learning connection;
  - closing direction.
- The prompt adds:
  - the selected Personal Intelligence block (with certainty labels and attribution rules);
  - the style block only (no duplicated items);
  - employer sources;
  - the first sentences of the five most recent letters, fetched by one narrow SQL query (~1 KB).
- Skill gaps become learning only when the profile confirms the interest. A missing mandatory qualification is never disguised, and an aspiration is never claimed as a skill.

## 6. Critique v4 (`letter-review-v4`)
- Scored on the CL3.1 rubric as before.
- Adds five tests, each pass, concern or fail with a note: company substitution, candidate substitution, narrative continuity, evidence, aspiration.
- Deterministic findings are sent to the reviewer and shown in the panel:
  - unverified quotation (blocking);
  - more than one dash;
  - stock opening;
  - opening too close to a recent letter;
  - third letter in a row with the same strategy;
  - plan cites a ref that was not provided;
  - exclamation mark.
- Targeted recommendations (sentence or paragraph locators) are kept, so strong paragraphs are not regenerated.
- AI-detection scores are not used.

## 7. Flags and rollout
| Flag | Effect | Default |
|---|---|---|
| `PROREZ_LETTER_TEMPLATE=reference` | new letters use reference-v1 | off |
| `PROREZ_LETTER_WRITER=v4` | Personal Intelligence + plan writer | off (prod: v3) |
| `PROREZ_LETTER_REVIEW=v4` | five-test critique | off (prod: v3) |

Rollback: unset the flag and restart web and the worker. Existing v4 letters keep their stored content and layout, and reviews re-run on the active reviewer.

## 8. Tests and what is not verified
- `lib/studio/cover-letter-v2.test.ts`: 18 tests.
  - Selection;
  - exclusion of unconfirmed items;
  - aspiration labelling;
  - stability of the v1–v3 voice block;
  - attribution;
  - markdown import and merge;
  - promotion;
  - seed idempotency;
  - employer sources;
  - quotation verification;
  - deterministic checks;
  - v4 writer and reviewer wiring with a fake provider (one call; prompt contents; nothing unconfirmed sent);
  - flags.
- `letter-reference.test.ts`: 9 tests, including real Chromium PDFs.
- Studio and intelligence suites: 536 / 536.
- **Not done:**
  - no live v3-versus-v4 comparison (needs owner approval);
  - no generated sample letters;
  - no latency or token measurements.
- Expected cost: the v4 prompt replaces the 1,124-word v3 skill with a ~700-word skill. It adds roughly 300–700 tokens of Personal Intelligence and sources, and about 80 output tokens for the plan. That is roughly equal to v3 per letter, still 1 writer call + 1 review call per letter. This must be measured in the approved comparison.
- **Proposed comparison:** 6 synthetic postings (general SWE, full-stack, embedded, robotics, ML, DevOps) × v3 versus v4 = 12 writer calls + 12 review calls on Astra medium.
