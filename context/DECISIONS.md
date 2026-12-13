# Owner decisions

These decisions are current. Each one gives its date and the record it comes from. When the owner overrides a decision, replace the entry and mark the old one `[D]` with the date.

## Models and AI
- `[O]` 2026-12-12: **GPT-6.3 Astra is the preferred Codex model.**
  - Medium effort for résumé and letter writing, both critiques and targeted revisions.
  - Low effort (provisional) for ATS interpretation, requirement extraction and GitHub evidence.
  - High effort is reserved for future project planning.
  - Sol (`gpt-6.2-sol`) stays selectable.
  - Only résumé generation was benchmarked; the other operations are provisional.
  - Record: `benchmarks/astra-vs-sol/BENCHMARK_REPORT.md`, `apps/web/docs/benchmarks/astra-adoption-2026-12-12.md`.
- `[O]` Master Skills and job recommendations stay deterministic. Don't add AI calls to match a model plan.
- `[O]` No silent fallback to another model or a metered API (`PROREZ_STUDIO_FALLBACK=none`).

## Résumé generation
- `[O]` 2026-12-09: **Direct V2.1 is the writing architecture.** M15 composition is frozen (`[D]` for generation work). Record: `apps/web/docs/m17/DIRECT_GENERATION_RESULTS.md` §7.
- `[O]` 2026-12-10: critique uses `hiring-review-v3.1` (frozen) and `qualification-v3` (percentages labelled provisional); combined critique is deferred. Record: `apps/web/docs/m17/QUALIFICATION_V3_RESULTS.md`.
- `[O]` 2026-12-12: structure rules are 2–4 bullets per experience entry and one project format per résumé (all inline, or all 2–4 bullets).
  - These are soft preferences under quality: writing quality, facts and relevance come first.
  - Fill pages by choosing content, never by padding.
  - Record: `apps/web/docs/benchmarks/direct-v21-structure-2026-12-12.md`.
- `[O]` Jake's résumé is the only visual template. Future templates must plug in without changes to the intelligence engine.
  - 2026-12-12: templates declare limits in `TEMPLATE_CAPABILITIES` (`lib/studio/format.ts`); composition reads them. Record: `apps/web/docs/benchmarks/composition-v2-2026-12-12.md`.
- `[O]` 2026-12-13: four structural profiles as preferred allocations (balanced 3-3-3/2-2, experience-focused 4-3-3-2/2, project-focused 3-2/3-3-3, specialist 4-4-3/optional). Preferences, never quotas; 2–4 experience bullets is the hard bound; writing quality comes first. New profiles register without writer changes.
- `[O]` 2026-12-13: confirming each accomplishment is not sole authorship; sole-authorship wording needs its own confirmation.
- `[I]` 2026-12-12: composition only selects and orders written bullets; it never rewrites them. Cuts go by value (duplicates, low value, project format, experience minimum) and coverage, never by position or length. Behind `PROREZ_INTEL_COMPOSITION=structure-v2`; prompt change behind `PROREZ_INTEL_STRUCTURE_PROMPT=structure-pref-v1`. Activation waits for live validation.
- `[O]` ParaGuardian: the owner was the sole software developer (confirmed 2026-12-10, `apps/web/docs/cl/CL2_IMPLEMENTATION.md`). SOAR optimisation work by a teammate is not the owner's and must not be attributed to ParaGuardian.

## Applications
- `[O]` The human approves every document and submits every application by hand. Nothing auto-submits.
- `[O]` M20 Autofill: deterministic profile facts first, then confirmed Answer Bank answers, then AI drafts (M20C only).
  - Sensitive, legal and consent fields are never filled automatically.
  - Autofill stays off until the owner enables it.
  - Record: `apps/web/docs/m20/M20_PLAN.md`.
- `[O]` Keep manual Simplify use possible. Don't depend on an undocumented Simplify integration.
- `[O]` M21 (Gmail) is out of scope until it is started.

## 2026-12-13 owner decisions
- `[O]` Composition v2 activated in production with the **original** writer prompt; `structure-pref-v2` stays off. Minimum bullet counts apply only to legitimately selected entries; no filler.
- `[O]` M20 Stage 1 scan-only approved for the six postings of hash `aae5ea64e0095e82` (done). Stage 2 needs a separate approval.
- `[O]` Telegram: audit before redesign; no second bot without approval.
- `[O]` Employer authentication stays human: no stored passwords, no cookie transfer, no MFA codes through ProRez, no CAPTCHA bypass.

## Project memory
- `[O]` 2026-12-12: project memory lives in `context/` with progressive disclosure.
  - `AGENTS.md` is canonical and `CLAUDE.md` is a thin pointer to it.
  - No memory service, vector store or extra model calls for context.
