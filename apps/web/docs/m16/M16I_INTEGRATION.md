# M16I: structured evidence and résumé integration (as built, 2026-12-06)

Flag: `PROREZ_INTEL_EVIDENCE=legacy` (default) | `structured`. Production default unchanged. Composer flag `PROREZ_INTEL_COMPOSER` (`m14`/`m15`/`m15-master`) unchanged.

## 1. Audit of the M16C flow (what already worked, what did not)

| Stage | Already structured-aware (M16C) | Gap found | M16I change |
|---|---|---|---|
| Load + projection | `loadEvidence` -> `projectStructured` -> `applyProjection`; eligibility via `documentEligibility`; legacy hash byte-identical when nothing projects; semantic hash excludes sources, timestamps, confidence | none | none |
| M14B job-specific retrieval (`scoreAccomplishmentForJob`) | no (matched only `a.text` + entry technologies) | a structured technology or mechanism never scored; recorded metrics not counted as an outcome | scores use approved structured text; bonus for a recorded metric (only when the sentence has no outcome) and a stated mechanism; legacy scores unchanged |
| M14B evidence pack (what the model reads) | yes (`structuredPromptLine`) | none | none |
| Contextual ATS | pack text yes | `validateContext` re-grounded a `direct` match against `acc.text` only, so a term that exists only in approved structured facts was downgraded to contextual | `resolveRef` text includes `structuredText` for structured accomplishments |
| M15 evidence units, facts, limitations | yes (`deriveFacts`, `structuredLimitations`) | none | none |
| M15 retrieval | no (matched and scored `u.text` only) | structured technologies/mechanism ignored; quality ignored recorded metrics, mechanism and confirmed involvement; no redundancy control; no explanation | `retrievalText`, `structuredQuality`, redundancy suppression, `trace` |
| M15 bank + writer | yes (`structuredText` support, `structuredPromptLine` per unit) | none | none |
| Fact guard | yes (corpus + qualifier + attribution verbs) | none | none |
| Skills selection | claimed skills only (`rankSkills`) | by design: AI-extracted technologies are *exposure*, not a skill claim | none (documented; see limitations) |
| Resume Studio provenance | no | structured provenance was invisible | `bullet-provenance` line per bullet and in the ATS panel evidence list (`lib/profile/provenance.ts`) |

Structured facts are never flattened and re-parsed: the unit keeps the typed record (`EvidenceUnit.structured`), the writer prompt line is built from fields, and the guard checks the typed metrics.

## 2. What changed (all gated by the presence of approved structured evidence; legacy units take the old paths)
- `lib/composition/evidence.ts`: `retrievalText(unit)`, structured-aware matching and quality, redundancy suppression (`REDUNDANCY_THRESHOLD` 0.6 source-file Jaccard within one entry, structured units only), `Retrieval.trace` (one record per considered unit: decision, reasons, relevance, quality, utility, matched requirements). Scoring constants, credits and the objective function are untouched.
- `lib/composition/structured-quality.ts`: raises (never lowers) technical depth, impact and ownership from the record (mechanism+technologies, recorded metrics with baseline/result, owner-verified involvement).
- `lib/composition/pipeline.ts`: `diagnostics.retrieval.trace` (bounded to 80).
- `lib/intelligence/evidence.ts`, `lib/intelligence/ats-context.ts`: see audit.
- `components/studio/resume-studio.tsx`, `ats-assistant-panel.tsx`, `lib/profile/provenance.ts`: provenance display.
- `playwright.db.config.ts`: the DB e2e server runs with `PROREZ_INTEL_EVIDENCE=structured` (users with no contributions see legacy behaviour, so every existing DB e2e now also checks legacy compatibility under the flag).

## 3. Bounds
Retrieval 40 units (1 page) / 60 (2 pages) plus protected units (existing rule); bank, writer and diagnostics sizes unchanged; trace capped at 80 records in diagnostics.

## 4. Exclusion guarantees (tested)
Rejected, unapproved, confidential/redacted, repository-disclosure-denied, planned, unknown-status AI, unverified-personal-ownership and removed-source-unconfirmed contributions are not projected, so they are absent from units, retrieval, the pack, the guard corpus and the hash. Approved work whose sources later changed stays eligible (historical). Revocation/confidentiality changes the next read and the cache hash; a repository re-sync does not.

## 5. Tests added
- unit `lib/profile/m16i.test.ts` (14): structured retrieval vs text-only control, retrievalText, quality lift, redundancy, complementarity, trace + bound, exclusions, legacy retrieval unchanged, M14B scoring + pack, provenance text, ATS grounding, M15 composition at 1 and 2 pages.
- unit `lib/studio/codex-resolve.test.ts` (9) and `lib/repo-ai/git-authors.test.ts` (2).
- DB `tests/db/m16i-flow.db.test.ts` (5): DB -> loader -> units -> retrieval, per-user attribution, revocation + hash, rejected/unapproved/historical, re-sync vs corrected metric hash.
- e2e `e2e/m16i-provenance.spec.ts`: provenance visible only for approved structured evidence; confidential never shown; legacy bullet has none.
- Existing: M16C `profile.test.ts` (projection, hash, guard, attribution), M16G lifecycle (protected owner edits: `evidence.test.ts` `planMaterialization` keeps owner-edited), `m16-eligibility.db.test.ts`, M15 `composition.test.ts` (m15 and master bank paths).

## 6. Limitations (honest)
1. **Complementary competencies are not scored in retrieval.** Redundancy uses shared source files only; two accomplishments on different files but the same competency are both kept. Competencies are shown in the trace data (`structured`) but not used. Owner asked not to change the objective; revisit in M17 or M16J findings.
2. **The 40/60 bound is not binding for small candidates** (benchmark candidate: 31 units): everything is retained, relevance-0 units included (the trace now says so). Real selection pressure appears only with the owner's real master record.
3. **Skills section does not gain AI-extracted technologies** (exposure only); an owner-confirmed `user_skills` row is still the only route.
4. **`structuredQuality` thresholds are deterministic heuristics (HYPOTHESIS)**, uncalibrated like the M15 heuristics.
5. **Pilot extraction quality is provisional** (fully supported recall 4/6 < the 75% target); nothing from the pilot is approved, so no real résumé has used GitHub-derived evidence.
6. **Provenance shows source file names, not line ranges or commit**; links to the repository review page are not added.
7. Redundancy and structured matching are unit-tested on synthetic evidence only.
