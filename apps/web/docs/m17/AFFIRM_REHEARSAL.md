# Affirm rehearsal: actual résumés, 0 model calls (2026-12-06)

Files (git-ignored, they contain contact details): `docs/m16/m16j/private/affirm/rehearsal/` holds `A.pdf`, `Bp.pdf` (B′), `Cp.pdf` (C′) with `.md` text and `.json` content. A is the stored Affirm résumé. B′ is M15 with the master-sentence bank (verified stored sentences, no writer) on the enriched legacy evidence. C′ is the same on the enriched structured evidence. No interpretation call was made, so relevance used the deterministic matrix only. The live arms B and C (with the AI writer and the ATS interpretation) are what the four approved-hash calls will produce.

Evidence snapshot: local database `prorez_affirm` = read-only copy of the production résumé record (ids preserved) plus the enrichment in `ENRICHMENT_RECONCILIATION.md` (owner answers, supplement, master-file wording, GitHub-supported Fridge tests). 68 bullets (58 production + 10 added), 25 structured contributions, change log in `private/affirm-snapshot-changes.txt`. Applied to the copy only; production is untouched.

| Measure | A (stored) | B′ | C′ |
|---|---|---|---|
| Pages / fill | 1 / 93.5% | 1 / 97.6% | 1 / 99.3% |
| Bullets (employment) | 18 (7) | 14 (8) | 14 (8) |
| Mean chars per employment bullet | 90 | 138 | 138 |
| Named technologies per employment bullet | 1.86 | 1.38 | 1.38 |
| Blocking fact-guard issues (against the enriched record) | 3 (4 in the original run) | 0 | 0 |
| Core accomplishments printed (of 14 markers) | 6 | 8 | 8 |
| Section share (Experience / Projects / Skills / Education) | 34 / 37 / 10 / 11 | 38 / 27 / 11 / 12 | 37 / 29 / 11 / 11 |

What this shows, and does not:
- **Evidence helped.** Employment bullets are 53% longer, the guard blocks nothing, and the static-fire pipeline (new evidence) and the lifecycle-reconstruction bullet now print, even in the zero-call arm.
- **Defects in the deterministic M15 path (real, visible in the files):** (1) some sentences are cut mid-clause to fit ("...exchanges real-time data", "...letting propulsion"); (2) the Skills section is worse than A's: "Technologies: Firestore, Flask, FreeRTOS, Adobe Analytics / Languages: Python, C# / Databases: MySQL", dropping Java, SQL, PostgreSQL, Docker, Git; (3) a stray "AWS" line under the certification; (4) the Kalman filter and apogee predictor, two of the strongest verified bullets, do not print because relevance has no AI interpretation to credit them for a backend posting. Items 1 to 3 are code defects independent of the model; item 4 is expected to improve in B and C.
- **Structured evidence (C′ vs B′)** changes one bullet's wording (WeSave Flask bullet keeps its Firebase clause) and fill; no other visible difference without a writer. Whether structured detail changes the AI-written bullets is exactly what arm C measures.
- Not claimed: that B′ or C′ is better than A. They show the evidence fix works and the master-bank path needs targeted fixes (truncation, skills grouping) before it is useful. The scores above are deterministic counts, not a quality rating.

## Known experimental limitations (recorded before the live run; plan hash `187e7416efbeaf5f`, implementation fingerprint `6462c5bc41285e58`)
1. **Eight-skill limitation.** The M15 search chose an 8-item Skills section in the rehearsal (space trade-off); SQL, PostgreSQL, Docker and Git are not guaranteed to print in B and C. Not changed before generation.
2. **Seniority misclassification.** The job interpreter labels "Software Engineer I, Backend" as `intern`. It affects the ATS interpretation and the writer prompts of the live arms and is the same input the original M14B résumé (A) saw. Not changed before generation.
3. Arm A was generated before the evidence enrichment and the three offline fixes; B, B′ and C use the enriched evidence, so A-versus-B/C differences combine the composer change and the evidence change (B versus C isolates the structured detail; B′ versus B isolates the writer call).
