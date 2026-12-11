# Cover Letter Studio — baseline results (existing writer)

Run 2026-12-10 21:43 UTC under approval `8ec81433678a7866`, implementation `64cb66c2e45ba6a6`. Writer `letter-generate-v1` + `cover-letter-writer` skill, unchanged; GPT-6.2 Sol medium; tone formal, length standard. 3 calls, 3 sent, 0 refused, 0 retries. Private artifacts (letters, PDFs, raw responses): `docs/m16/m16j/private/affirm/letters/2026-12-10T21-43-50-924Z/` (git-ignored).

## Usage

| Call | Input | Cached | Output | Reasoning | Latency |
|---|---:|---:|---:|---:|---:|
| Affirm | 19,811 | 0 | 1,015 | 280 | 23.0 s |
| GDMSI | 20,331 | 0 | 1,086 | 308 | 19.9 s |
| Rivian–VW | 20,842 | 0 | 1,110 | 318 | 19.4 s |
| **Total** | **60,984** | 0 | **3,211** | 906 | 62 s |

Input was about 8% under the calibrated estimate (65,820). Output was far below the 6,000 reserve per call, so a future plan can reserve about 3,000.

## Results

| | Affirm | GDMSI | Rivian–VW |
|---|---|---|---|
| Words / pages | 266 / 1 | 254 / 1 | 256 / 1 |
| Fact guard | clean | **1 block (false positive)** | **1 block (false positive)** |
| Other checks | 1 warning: ATCO metrics restated word for word | — | — |
| Motivation questions | 1 | 2 | 2 |
| Invented motivation or employer facts | none | none | none |

## Quality review (my reading against the evidence and postings)

**What works**
- Every factual claim traced to a cited evidence item, apart from the one Rivian–VW slip below. Team work stayed team work ("Our team used…", "contributed to").
- No invented motivation. The writer asked questions instead, as intended.
- GDMSI is the strongest. It argues from hardware constraints: the 64 KB heap against the 270 KB structure, SPI drivers, and ParaGuardian integration. It explains why each matters for the role, not just what was done.
- Rivian–VW picks relevant data evidence: ATCO version-history reconstruction, database constraints, testing. It connects each to the posting's work.

**Defects**
1. **The fact guard blocks role and employer wording (high).** "Networking" (from GDMSI's own team description) and "Data engineering" (the job title) are treated as candidate skill claims. Two of three acceptable letters would be blocked from approval. D6 must separate statements about the employer or role from claims about the candidate.
2. **A factual slip the guard missed (medium).** Rivian–VW says the pipeline served "two student rocketry teams"; the evidence says the propulsion and simulation teams of one rocketry team (GDMSI states it correctly). It also calls the Go/Python/Svelte pipeline "Python-based". D6's claim-level check should catch changed counts and scope.
3. **Template-like openings (medium).** All three open with "For the <role> at <company>, I bring experience…" and close with "I would welcome a conversation/the opportunity…". Each also ends a paragraph with "I would bring that same … to …". These are the interchangeable patterns the writing standards rule out.
4. **Résumé restatement (low).** Affirm repeats the ATCO memory and time figures word for word. The check caught it as a warning.
5. **Recipient line prints the board's company name (medium, product data).** GDMSI shows "gdmsi" on the PDF, and production stores "Rivianvw". The body uses the proper names from the posting text. The recipient name needs an editable display name.
6. **Evidence pre-filter (confirmed, low impact here).** None of the three letters needed an omitted item. The filter still decides before the writer, and D1 removes it.

**Verdict:** the direct one-call architecture is adequate; no new pipeline is justified. Fix defects 1–5 through D1, D6, the prompt and skill wording on openings and repetition, and a recipient display name, then re-measure on the same three postings.
