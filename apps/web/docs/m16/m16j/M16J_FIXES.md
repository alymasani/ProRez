# M16J readiness: fixes, configuration and what remains

No live call, commit of these changes, production access or default-flag change. (The earlier M16 work was committed and pushed to `main` at the owner's request before this session's changes; everything below is uncommitted.)

## 1. Importer defect (fixed)
- Cause: `matchExperience` (`lib/studio/master.ts`) fell back to substring matching on titles and organisations, so the organisation "Student Organization of Aerospace Research (SOAR), University of Calgary" matched the education record "University of Calgary" and its nine bullets were filed under Education (never retrieved).
- Fix: structural section context. An entry under Education matches only education or certification records; an entry under Experience or Projects never matches one, whatever the institution's name. `matchExperience` is exported.
- Tests: `lib/studio/master-import-match.test.ts` (8): SOAR stays in Experience; university-affiliated roles, a student organisation, a university course project and a teaching assistant never steal the degree; an education entry matches by institution; a certification by title; an education entry never matches an employment record; parsing keeps SOAR's bullets under Experience.
- Existing record: `lib/studio/master-repair.ts` plans the move, `scripts/m16j-fix-misfiled-roles.ts` applies it. **Dry-run by default**; `--apply` on a non-local database refuses unless `FIX_APPROVED_FOR=<owner id>`; one transaction; moves only the owning experience and position (no text, verification or deletion); re-running is a no-op. **Not run against production.** Applied once to the local scratch snapshot database (`prorez_m16j`): 9 accomplishments moved to a new "Avionics Software Engineer" employment record; second run reports nothing to do.
- Every arm reads the same corrected snapshot (the importer, the corrected scratch record and `m16j0-verify.ts` no longer need an in-memory repair).

## 2. Technologies and competencies
- Catalogue additions (`lib/skills/catalog.ts`): `zod` (Zod), `gemini-api` (Gemini Developer API; the alias "Gemini API" moved here from `llm`, with a `gemini-api` to `llm` relationship), `claude-code-cli` (Claude Code CLI). They are vocabulary: no `user_skills` row is created, so no personal proficiency is asserted.
- Linking: repository-analysis materialisation now resolves technology names through catalogue aliases as well as names (`lib/repo-ai/service.ts`), so "Prisma" resolves to Prisma ORM, and links are created at level `exposure`. For the six existing items, `scripts/m16j-link-technologies.ts` (dry-run by default, same approval rule) links them; not run on any database (the pilot database has no skills rows).
- Competencies: unchanged catalogue (seeded by migration; finer entries need one). Circuit breakers map to `fault-tolerance` and `reliability-engineering`; constrained optimization to `algorithms-data-structures`; secure process execution to `secure-coding`. The specifics stay in claim text. Competencies do not change scoring.

## 3. M17 record (not done now)
Retrieval relevance is technology-and-wording based. Items describing capabilities (failover, constrained search, restricted execution) score zero against postings that do not name the same technologies, even when the capability is relevant. That is consistent with the current matcher and is a semantic-relevance limitation, not a bug. The benchmark keeps the current scoring unchanged; the arm-level AI relationship pass is the only route to credit for such items. M17: capability-level matching (competency or embedding based), finer competency catalogue, and a mechanism for the owner to link a capability to a requirement.

## 4. Benchmark configuration (final)
Four arms (A: M14B + legacy; B: M15 + legacy; C: M15 + approved structured; D: C + approved GitHub-derived). Seven primary calls (3 ATS interpretations, A generate, B, C, D writers). Codex, `gpt-6.2-sol`, effort medium, one real job, at most 10 attempts, 300,000 input, **70,000 output** (was 60,000), no automatic repair, escalation, fallback or API billing; independent caches; identical controls. The ledger now checks, **before every call**, that this call plus every planned step not yet sent still fits (attempts, input estimate, typical output), and refuses early rather than starving a later arm. Arm D now needs at least **one** approved GitHub item (was five). Tests: `lib/benchmark/m16j.test.ts` (15).

## 5. Offline retrieval on the corrected snapshot (before your approvals)
Legacy units: 57; **eligible 33** (S0). Excluded: 18 by "entry details are marked to confirm in the master record" (six entries, Group A); 6 by "not verified" (Group B). Education bullets are never retrieved. GitHub-derived units: 6 hypothetical, all ineligible until approved; with all six treated as approved in memory the eligible total would be 39. Resolving every exclusion would give 57 legacy (+ up to 6). Retrieval bound (40 for one page) does not bind at 33 or 39. Plan hash (proxy job, provisional): in `M16J1_PLAN.md`.

## 6. What the real run still needs
A real job posting (none exists on this machine); your review (`OWNER_REVIEW.md`); then regeneration of the snapshot, the offline retrieval check and `plan --job <file>` give the final call sequence, token estimate and hash for your explicit approval.
