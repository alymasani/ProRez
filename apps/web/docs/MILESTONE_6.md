# Milestone 6: Application Preparation Studio (6A–6C)

Prepare a factual, tailored résumé and cover letter for a real job, check and export them, apply on the employer's site, and record the submission. ProRez never submits applications.

## Flow
Job page → **Prepare application** → `/jobs/[jobId]/apply` (tabs: Overview, Résumé, Cover letter, Checks, Apply & track).
1. Opening the workspace creates (or adopts) the job's `applications` row and résumé **v1** from the master record (deterministic ranking against the job's extracted skills; no AI).
2. Résumé: **Generate tailored proposal** (Claude Code, worker) → per-change accept/reject with editable text and evidence shown → **Apply** = new version. Section regeneration (summary, skills, one entry's bullets), manual editor (include/order entries, edit/drop/add bullets, add master bullets or entries, skills, awards, page limit), revision history with **Restore as new version** (undo).
3. Evidence check → **Approve** (each flagged claim must be fixed or individually confirmed; the confirmation is recorded) → **Export PDF and DOCX**.
4. Cover letter: generate (tone, length, writing preferences; reuses last preferences; no new résumé run), edit paragraphs, regenerate one paragraph, approve, export.
5. Checks: deterministic ATS readability, heuristic requirement coverage (clearly labelled), on-demand AI alignment (Claude Code or GPT).
6. Apply & track: employer link, requisition ID, downloads, **Record as submitted** (pins the exact approved versions), status updates, history.

Master résumé: `/resumes/master` (contact/summary, per-accomplishment text/verification/archive, add bullets, Markdown/TXT import).

## Architecture (reuse first)
| Need | Reused | Added |
|---|---|---|
| Workspace | `applications` (one per job) | `user_id`, `application_url`, `requisition_id`, `submitted_resume_id`, `submitted_cover_letter_id` (FK RESTRICT; trigger pins them; must be approved versions of this job) |
| Document versions | `resume_artifacts`, `cover_letter_artifacts` (one row = one version) | `content` (zod-validated JSON), `content_hash`, `source`, `parent_id`, `job_description_hash`, `approved_at`, `approval`; trigger makes content immutable and approval set-once |
| Tasks | `workflow_runs` | `task`, `payload`, `result`, `dedupe_key` (partial unique index on open runs), lease, `attempts`, `cancel_requested` |
| History | `application_events` (append-only) | `source` (manual/system/email/import), free-text `stage`, `metadata` for future Gmail tracking |
| Exports | `career_documents` + immutable versions + private storage + `/documents/[id]/download` | `source=generated`, export metadata |
| Evidence | `experiences`, `user_skills`, `skill_evidence` | `master_resumes` (header/summary/awards/letter prefs), `resume_accomplishments` (bullet + verification; backfilled from `experiences.achievements`, mirrored back) |
| Analysis cache | — | `document_checks` keyed by (version, kind, provider, job-description hash, schema version) |
| AI | M5 `runClaude` (no tools, stripped env, budget/timeout), `project_ai_usage` ledger + daily/monthly budget | `lib/studio/providers.ts` (Claude Code, OpenAI), worker lane `lib/studio/worker.ts` |

Migration `20261230000000_milestone6_application_studio` (additive; RLS on new tables, no anon/authenticated grants).

Code: `lib/studio/` — `content` (schemas), `master` (evidence, base résumé, importer), `facts` (fact guard), `ats` (deterministic checks), `alignment` (heuristic), `proposals` (prompts, output schemas, change review), `render`/`docx`/`pdf` (one block model → HTML preview, Chromium PDF, OOXML DOCX), `service`, `worker`, `load`, `forms`. UI: `app/jobs/[jobId]/apply`, `components/studio/`, `app/resumes/master`.

## Factuality and security
- **Fact guard** (`facts.ts`, runs on every version): blocks numbers absent from the cited evidence, skills not claimed or evidenced, AI text without evidence or citing another experience, unverified (Project Builder) evidence, accomplishments/entries/awards the master marks "verify"/"to confirm" (also when a bullet restates a flagged award), skills/awards not in the master, AI/tool branding. Manual edits prune citations whose content was removed.
- Prompts: job text in a delimited untrusted block; evidence by alias (A1/E1), mapped back and validated; no tools; zod-validated output; unknown citations dropped and reported.
- Deterministic ATS failures (bad contact, placeholders like "to confirm", icons) block approval. Export re-checks the real files (≥97% text recall, reading order, contact, page count, ligatures, metadata, DOCX text). Over the page limit → one automatic compact-text retry (formatting only), else refused.
- Chromium runs only in the worker (JS off, network aborted). Generation and export are user-initiated, never on page load. No paid fallback: GPT only with `OPENAI_API_KEY` on the worker.

## AI workers, writing skills and templates (follow-up, 2026-11-30)
- **Default worker: GPT-6 Luna** (`codex` provider, `lib/studio/providers.ts`): `codex exec -m gpt-6-luna` headless on the owner's ChatGPT plan (Codex login in `~/.codex`; $0 recorded per call, tokens recorded). Hardening: every tool feature disabled (`shell_tool`, `code_mode_host`, browser, computer use, apps, plugins, multi-agent, …; `web_search="disabled"`), `-s read-only`, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, empty temp working dir, minimal env (PATH/HOME/LANG only; no app secrets). Verified live: a prompt asking it to run a shell command could not (tool refused). Output: `--output-schema` (strict form of the zod schema; size limits moved into descriptions) then zod + the fact guard, as for every provider. Claude Code and GPT (API) remain selectable.
- **Writing skills** (`lib/studio/skills/{resume-writer,cover-letter-writer}/SKILL.md`, loader `lib/studio/writing-skills.ts`): read by the worker on every tailoring/letter task and appended to the system prompt for all providers; the fact rules come first and win. Edit the files to change how documents are written.
- **Templates** (`TEMPLATES` in `lib/studio/render.ts`): Jake's Résumé (CMU Serif), Modern (Source Sans 3), Classic (EB Garamond); fonts OFL in `public/fonts/`. Chosen on top of the Résumé tab, saved in `master_resumes.letter_preferences.template` (merged; no migration), applied to previews, PDF, DOCX (Times New Roman / Calibri / Garamond) and the cover letter. Exports are per version *and* template (`structured.template`; dedupe key includes it).
- **Preview**: separate Letter sheets with a gap, paginated in the browser like the PDF (keep-with-next for headings/entry titles), in a one-page-tall scrolling window; warns when a résumé exceeds its page limit (one page recommended).
- **Speed**: all workspace tabs render once and switch client-side (`components/studio/workspace-tabs.tsx`, URL kept via `history.replaceState`); `loadWorkspace` runs its reads in two parallel batches (~750 ms warm → about 3 round trips).
- Live check (read-only script, Lumentum job): Luna tailoring 19 s, 7 changes, 0 discarded, guard flagged exactly the 3 records marked "to confirm"; Luna letter 13 s, specific and grounded.

## Configuration
Codex: the OpenAI VS Code extension's bundled CLI is auto-detected (or `PROREZ_CODEX_BIN`); `PROREZ_STUDIO_CODEX_MODEL` (gpt-6-luna), `PROREZ_STUDIO_CODEX_EFFORT` (medium), `PROREZ_STUDIO_CODEX_TIMEOUT_SECONDS` (300).
Worker: `npm run worker:cloud` (studio lane on by default; `PROREZ_STUDIO_ENABLED=false` disables). Claude Code CLI logged in (auto-detected; `PROREZ_CLAUDE_BIN`). Playwright Chromium installed. Optional: `OPENAI_API_KEY`, `PROREZ_OPENAI_MODEL` (gpt-5-mini), `PROREZ_STUDIO_CLAUDE_MODEL` (sonnet), `PROREZ_STUDIO_CALL_BUDGET_USD` (0.75), `PROREZ_STUDIO_TIMEOUT_SECONDS` (420). Budgets: `PROREZ_AI_DAILY_BUDGET_USD`/`MONTHLY`.

## Tests & Research
- Research audit & manual external scanner protocol: `docs/RESUME_STUDIO_RESEARCH.md`.
- Unit (mocked AI + real Chromium PDF + native PDF/DOCX cross-check): guard, locks/protected fields (`integrity.ts`), ATS checks, separated assessments (`lib/ats/quality.ts`, `fit.ts`, `analyze.ts`), base résumé, importer, render/DOCX, forms, providers (mock fetch / mock CLI + token telemetry / OpenAI-compatible base URL), Luna/skills/templates (`luna.test.ts`), 40-posting + 4-holdout 4-arm benchmark (`benchmark.test.ts`), and 15 adversarial cases (`adversarial.test.ts`).
- DB (`tests/db/studio.db.test.ts`, fake AI provider, real Chromium + local store): full flow, dedupe, per-change decisions, guarded approval, immutability triggers, export + private download, cross-account denial, pinned submission, repeat-submission refusal, provider failure, malformed output, queued/running cancellation, unapproved-export refusal, description supplement.
- Browser (`e2e/application-studio.spec.ts`, no AI, no worker).

## Live acceptance (2026-11-30, Supabase, real data) — see CONTEXT.md for results.
