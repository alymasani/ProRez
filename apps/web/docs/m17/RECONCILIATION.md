# M17B input: master record reconciliation (production vs `master_resume.md`)

Read-only comparison (production `experiences` and `resume_accomplishments`, 20 entries, 58 bullets, against the owner's file dated 2026-11-10, parsed with the app's own importer). Nothing was written. Reproducible: the comparison script was a throw-away and is described in section 5.

## 1. Why production averages 91 characters and the file 149 to 163

| Measure | Master file | Production (matched bullets) |
|---|---|---|
| Experience bullets | 163 chars (19) | 101 chars (18 matched) |
| Project bullets | 141 chars (38) | 86 chars (38 matched) |
| Employment (all three entries) | 160 | 91 |

56 of the file's 57 non-education bullets have a production counterpart at similarity at least 0.6, so the content is the same bullets; **the text was condensed, not lost wholesale.** Cause, from `source` and timestamps:
1. **Origin of the condensed text.** 37 of the 58 production bullets have source `experience_backfill`, created 2026-11-24 from the legacy `experiences.achievements` text array (short, hand-condensed lines), before the file was imported. 21 have source `master_import` (2026-11-30).
2. **The importer never upgrades text.** `importMasterResume` treats a file bullet as "the same" as an existing one when the overlap coefficient of significant words is at least 0.6 (`similarity`, min-size denominator, so a short condensed bullet matches its richer original), then updates only verification and note and **never overwrites text** ("Existing text is never overwritten or deleted", by design). So the richer wording in the file was discarded on 2026-11-30 for every bullet that already existed.
3. **The importer discards structured context.** It keeps only the bullet, `⚠ Verify` and `Evidence to add` notes. It drops: `**Status:**` lines (priority, completed or in progress, individual or team: 19 lines), `Confirmed:` sub-lines (1), `*alt:*` alternates (4), `Archived:` metrics and rejected wording (10), `*Note:*` lines (6), `[EMB]`/`[BACK]` category tags, the Skills Inventory with its core/working/limited tiers, Interests, and the Verification Queue. Status and team context have dedicated columns (`status`, `team_context`, `responsibilities`, added by M16) that the importer never fills (all null).

## 2. Field-by-field: what was lost, omitted, outdated or never imported

| Area | Finding | Class |
|---|---|---|
| ATCO bullet 4 (SharePoint: 7–8 sites created, 11–12 maintained, 50–200+ users) | **Absent from production.** Present in the 2026-11-10 file, so either the 11-30 import ran on an older file or it was deleted afterwards; the data cannot distinguish. | omitted |
| ATCO dashboard bullet | Production lacks "delivered a cross-team dashboard in 2 days versus 2 weeks" (numbers `2 days`, `2 weeks`). The flagged question is about exactly that sentence. | lost (and flagged) |
| SOAR apogee predictor | Production lacks "roughly 270 KB heap-based search structure" (the before figure) and "scenario-matching approach". | lost |
| SOAR UKF, drivers, calibration, data-acquisition, simulation pipeline, Flask backend | Mechanism clauses dropped ("predicts apogee before peak altitude to support recovery decisions", "on an on-premises server, letting propulsion and simulation teams replay historical flight data and run validation tests", "plots live sensor readings on a rolling window and archives them to Excel", "returns calibrated readings and charts"). | lost (condensed) |
| Alternative Agency | Client context dropped ("Nissan South Africa", "identifying user trends to inform targeted marketing", "Ford in Saudi Arabia"). | lost (condensed) |
| Capstone / ParaGuardian | Filed as a **project** in production (file: Experience). Bullets 87–90% similar; sensor-fusion detail ("terrain", "within embedded memory and compute limits") shortened. | reclassified, condensed |
| Education: expected graduation | Production **May 2027**, file **Jan. 2028 (expected)**. The Affirm résumé printed May 2027. One of them is outdated; the data cannot say which. | **conflict: owner decision** |
| Education bullet | File: "Expected Jan. 2028, GPA 3.6, Dean's List"; production: "Expected May 2027 …". | conflict (same) |
| Awards | Production holds 3 awards, two flagged (Dean's List years; 1st overall or in a category). Consistent with the file. | current |
| Technologies | Production SOAR has 11 technologies, file heading 5 (production is richer: Flask, Go, LabJack, Pandas, Pocketbase, Svelte). Eleet lacks "Windows APIs". | production richer / one omitted |
| Dates | Production holds structured start and end for the six dated entries; the six "Date to confirm" entries and Eleet/Hero have none (consistent). | current |
| Entry descriptions | Production descriptions are short owner-style summaries (for example "Hackathon prototype; personal scope to confirm."). They cannot carry the file's status line. | never imported |
| Skills Inventory tiers | Not in `evidence.skills` structure; core, working and limited tiers and the `?` markers were not imported. | never imported |
| Summary / headline | Master summary empty, headline empty in production. | not provided |
| Verification states | 52 verified, 6 `needs_verification`: identical to the file's flags for the matched bullets except one: the file's "Member of the SOAR team … 1st" bullet is *verified* in production (flag lives on the award). | current |
| Owner edits | None detected: no production bullet is `source = manual`. | n/a |

## 3. Verdict
- Did the importer discard technical context? **Yes, in two ways**: it keeps the older, shorter text whenever a bullet already exists, and it ignores the structured sub-lines (status, scope, confirmed facts, alternates, archived metrics).
- The loss is recoverable: the richer wording is intact in the file (and every dropped sub-line is still in it).
- Not every difference is an upgrade: "about 4–5x memory" in the file's `alt:` line does not follow from "2–3 GB to under 600 MB" (that is at least 3.3x to 5x and "under 600 MB" is a bound). Do not import derived ratios as facts without checking them (section 4 of the review document).

## 4. Non-destructive reconciliation plan (proposal; nothing executed)

Principles: never overwrite or delete; preserve verification states and any owner edit; additive and reversible; every change visible for review.
1. **Detect, do not apply.** A dry-run reconciler compares each production bullet with its file counterpart and produces a proposal per bullet: `keep`, `richer_available` (file text longer and containing all facts of the production text), `missing_in_production`, `conflict`, `production_only`. Output is a review report; no writes.
2. **Richer text goes to the structured layer, not over the bullet.** For `richer_available`, store the file wording as a **proposed expansion** on the legacy-linked contribution (`detail.proposedWording` with its provenance "master file 2026-11-10") and surface it in the Evidence tab for one-click accept or reject. Accepting writes the new text through the existing `updateAccomplishment` path (keeping `verification` and `note`; a text change on a `verified` bullet drops it to `needs_verification` unless the owner re-confirms). The original text is retained in the contribution's correction history.
3. **Missing bullets** (ATCO SharePoint) are inserted as new accomplishments with `needs_verification` until the owner confirms them (they carry the owner's own "Confirmed:" note).
4. **Structured sub-lines** (status, team context, confirmed facts, archived metrics, alternates, category tags) are imported into the M16 columns and into `add_context` entries, labelled "from master file, not independently verified"; archived and rejected wording is stored as `rejected_wording` so the writer never reuses it.
5. **Conflicts** (graduation date, entry classification of the capstone) are listed for the owner; no value is chosen automatically.
6. **Importer fix going forward:** compare by facts (numbers and named technologies), not by overlap coefficient; when the incoming bullet is a strict superset of facts, propose the expansion instead of dropping it; preserve sub-lines. Add tests with the ATCO, SOAR and Alternative Agency cases above.
7. **Safety:** run on a restored copy of the production dump first (the pre-M16 dump restores cleanly, section 4 of `PRODUCTION_BACKFILL_PREP.md`); each change is one transaction per entry with a summary of counts; re-runs are no-ops.

## 5. Method
Production rows were read with the app's Prisma client (SELECT only) into a scratch JSON; the file was parsed with `parseMasterMarkdown`; each file bullet was matched to the most similar production bullet in the same entry (matched at similarity at least 0.6, as the importer does); lost numbers and words are the set differences. The scratch script and data were deleted or kept only in the session scratchpad.
