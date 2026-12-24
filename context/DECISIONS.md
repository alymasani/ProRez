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
- `[O]` 2026-12-24: qualification matching judges evidence by meaning (`qualification-v3.2`), keeps deterministic checks against unsupported claims, and never reports insufficient information as a missing qualification. Accuracy is the goal, not a higher score. Record: `apps/web/docs/m22/QUALIFICATION_MATCHING_FIX.md`.
- `[O]` 2026-12-12: structure rules are 2–4 bullets per experience entry and one project format per résumé (all inline, or all 2–4 bullets).
- `[O]` 2026-12-23: Technical Skills rows are always Languages, Frameworks, Developer Tools, Libraries, the row with the most items first (then Certifications); the writer never names its own groups. Experience is most recent first (current roles, then end date). When the page has room, another relevant verified project is added.
- `[O]` 2026-12-24: no Awards section; sections are Education, Experience, Projects, Technical Skills. Pages aim for 92.5–95% (up to 98.5% only when nothing lands inside). Projects are all single-bullet or all multi-bullet, multi when space and facts allow. All rules: `context/RESUME_AND_LETTER_RULES.md`.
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
- `[O]` The human approves every document and submits every application by hand. Nothing auto-submits. (Still the current behaviour; the approved target is the 2026-12-24 approval entry below.)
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

## 2026-12-14 owner decisions
- `[O]` Jake's résumé is the default template for new résumés. Existing unapproved Classic drafts and approvals without a saved format snapshot are pinned per application to their current format (`apps/web/scripts/pin-drafts-set-jakes-default.ts`, applied, commit `6d095b2`).
- `[O]` Telegram Option B is approved: one bot and one persistent panel per application, edited in place. Routine progress is silent. A notifying message is sent only for a new opportunity, for review being ready, and for a submission or a real blocker. It ships behind a flag until verified.
- `[O]` **Long-term Quick Apply contract** `[P]` (the target architecture; **not** active):
  - Eventually the owner's only routine input is a binary review of the *completed* application: "Everything looks good" or "Needs improvement".
  - Before asking, ProRez does the portal preflight, prepares the documents, resolves the answers and prepares the application.
  - Explicit approval of that specific completed package will eventually authorize submission on the owner's PC, without a second confirmation.
  - The workflow pauses and asks for the owner whenever there is a security challenge (login, MFA, CAPTCHA), an unresolved material answer, a consent or attestation requirement, a changed application or an unsupported portal.
  - Approval is bound to the employer, the job, the exact answers and the exact document versions (hashes). Any material change invalidates it.
  - This does **not** authorize automatic submission now. Manual submission and every existing safeguard stay in force until the submission feature is separately implemented, security-reviewed and approved.

- `[O]` **M20.1 closure (2026-12-14):** M20.1 implementation is complete (Phase 0 + Phase 1 + 60s event-driven `DIRECT_URL` `LISTEN/NOTIFY` + egress monitoring active with `PROREZ_DB_DIAGNOSTICS=true` and `PROREZ_EGRESS_ALERTS_ENABLED=true`, 67/100/167 MB thresholds). Optional single-writer SQLite/PDF cache activation (`PROREZ_LOCAL_CACHE_ENABLED`, `PROREZ_PDF_CACHE_ENABLED`), the `sync_revisions` migration proposal, and `board_sync_runs` retention cleanup stay **deferred** unless the 7-day Supabase billing observation justifies them. M20 resumes immediately, with **M21 Authorized Quick Apply** as the next major development priority.

## 2026-12-15 cover letter qualification closure & Resume Studio freeze
- `[O]` **Writer v3.1 + Critique v3.1 + Voice Profile v2.0 ACTIVATED (`2026-12-15`):** `PROREZ_LETTER_WRITER=v3`, `PROREZ_LETTER_REVIEW=v3`, `PROREZ_EMPLOYER_INTELLIGENCE=off` live in production. **Resume Studio is frozen** for this milestone (reopen only for genuine production defects, factual/grounding failures, owner feedback from real applications, measurable application outcomes, or performance regressions). Priority returns to **M20 Autofill / M20E / M21 Authorized Quick Apply**.
- `[O]` **Gemini Search Grounding Employer Intelligence stays OFF:** Google's Gemini API Additional Terms of Service (*Grounding with Google Search*) prohibit caching/storing Grounded Results for 30 days, reusing them across applications, or piping them to a third-party model (Astra) without mandatory Google Search Suggestions display. No workarounds permitted; future supplementary employer research requires an appropriately licensed source or owner-curated `employer_notes`.

## 2026-12-18 M22 (implemented offline; activation pending owner)
- `[P]` **Mapping confirmation is approval-bound:** an AI/semantic field mapping becomes `confirmed` only when its question and answer were shown in full in an approved M21 review; DOM read-back is execution evidence only. Owner corrections always win.
- `[P]` **Work authorization / sponsorship opt-in:** stays manual unless `PROREZ_AUTOFILL_WORK_AUTH=on` **and** the owner sets `autofillApproved` for that country with a fresh (≤365 d) confirmation. Never inferred from location, education or name; immigration status, citizenship and compound questions always manual.
- `[P]` **LinkedIn = owner alerts + pasted links only.** No public search API exists; scraping, private APIs, session reuse and bots are prohibited by LinkedIn terms. LinkedIn observations never keep an employer-closed job open. Easy Apply stays owner-assisted.
- `[P]` **Cover letters v4 and reference template** are separate opt-in flags (`PROREZ_LETTER_WRITER/REVIEW=v4`, `PROREZ_LETTER_TEMPLATE=reference`); only owner-confirmed Personal Intelligence reaches the writer. Resume Studio untouched (freeze holds).

- `[P]` **Bot challenges are a source state, not a rate limit (2026-12-18):** a Cloudflare/CAPTCHA challenge is recorded as `bot_challenge`, retried at most once a day, and never worked around (no browser impersonation, cookie reuse or challenge solving). Missed jobs on such sites are reported as `SOURCE_UNAVAILABLE`.
- `[P]` **Adaptive source health (2026-12-19):** governed providers (Workday first, `PROREZ_SOURCE_GOVERNOR`) get one sync at a time across processes, ≥1 s between requests, a shared daily budget that counts retries and manual syncs, and a five-state health machine. A challenge means a cooldown (72 h, doubling; manual only after three); an explicit 401/403/robots refusal stops automatic syncing at once. No proxies, cookie reuse, browser impersonation or challenge solving. Request volume is not assumed to be the cause of the December blocks; the 14-day dashboard decides.
- `[P]` **LinkedIn → ATS links propose career sites to the existing discovery workflow** (candidate source `manual`, evidence `routed_to_ats`). Registration follows the normal ownership policy; there is no recursive crawling.

- `[V]` **Résumé quality gate (2026-12-21):** an ATS QC layer on top of the frozen Resume Studio (writer, prompts, Astra Medium, Jake's template and composition unchanged). Stage 1 (`resume-quality-v2`, uncommitted): ATS 75/80 apply to the **deterministic** ATS; the qualification match is reported against the full posting and gated through evidence utilization ≥ 0.9 plus no supported mandatory requirement omitted; the gate never changes scoring to reach a threshold. `qualification-v3.1` adds a deterministic backstop (page bullet citing a verified record, concept in both texts; skills list never counts; transferable relations get transferable credit only). Evidence proposals are `needs_review` M16 contributions, never auto-approved (`apps/web/docs/m22/ATS_FIXES_REPORT.md`).

## Project memory
- `[O]` 2026-12-12: project memory lives in `context/` with progressive disclosure.
  - `AGENTS.md` is canonical and `CLAUDE.md` is a thin pointer to it.
  - No memory service, vector store or extra model calls for context.
- `[V]` **GitHub skill discovery (2026-12-21):** discovery is never restricted by authorship; commit attribution only sets involvement. A dependency or README mention is never more than exposure; nothing is résumé-eligible without the master record; ambiguous ownership produces a concise owner question instead of being dropped. Deterministic only (no AI); incremental by `pushed_at`/head/blob sha; separate light scan instead of linking all repos to the deep M16E index (cost: ~1.5k GitHub calls once, ~9 per idle day) (`apps/web/docs/m22/GITHUB_SKILL_DISCOVERY.md`).
- `[O]` 2026-12-21 Owner-confirmed skills are evidence independent of commit authorship; notes keep the involvement kind (coursework · direct implementation · team participation). Boardly infrastructure (Terraform, Ansible, Kubernetes/k3s) is team participation, never sole authorship.
- `[O]` 2026-12-21 Résumé quality gate runs in `report` mode first; `optimize` only after the approved HM benchmark.
- `[V]` 2026-12-21 Master Skills counts only canonical competencies; raw dependencies and build tooling stay in an internal inventory; broader competencies are derived only through hierarchical taxonomy relations.
- `[O]` 2026-12-21 Coursework is its own evidence source: coursework exposure, academic implementation, independent project and professional experience stay distinct; unfinished (registered) courses never count; no framework is inferred from a general course description; transcripts, grades and identifiers stay private.
- `[O]` 2026-12-22 A cover letter may connect a confirmed ambition to a responsibility the posting states; no employer-specific motivation needs separate confirmation. Invented experiences, company affinity and unsupported claims stay prohibited.
- `[O]` 2026-12-22 ProRez Bridge may call the local ProRez API at `http://127.0.0.1:3000` only. ProRez Studio is its default writer; ChatGPT runs only when chosen. Approval and submission stay with the owner.
- `[O]` 2026-12-22 Cover letter writer/reviewer v4.1 and the reference layout activated in production by the owner, with Xsolla as the first real letter.
- `[O]` 2026-12-24 Document governance (all in `context/RESUME_AND_LETTER_RULES.md`; policy approved, enforcement partly `[PEND]`, see `apps/web/docs/m22/OWNER_RULES_GAP_REPORT.md`):
  - **Résumé:** template and structure stay fixed; content adapts to the role. 75% deterministic ATS (80% preferred) is a goal, not a pass mark. Mandatory qualifications come first, but never at the cost of stronger engineering content. Every bullet is distinct.
  - **Cover letter:** prefer 350–400 words without padding (was 250–350), one or two developed experiences, and an opening that fits only this employer.
  - **Reviewers:** judge the document alone, use the record separately, label finding types, and may pass a document unchanged.
  - **Versions:** targeted edits stay targeted; approved manual content wins; material changes cancel approval.
  - **Routes:** every route follows the same rules. The Bridge's ChatGPT route is a gap to close, no longer an accepted exception.
  - **Approval:** one yes/no decision binds the exact résumé, letter and answers. This doesn't enable automatic submission.
- `[O]` 2026-12-24 Résumé suggestions and builder panel:
  - **One project format is an invariant:** all single-bullet or all multi-bullet, whichever suits the job, on every path that writes a résumé.
  - **Suggestions** are changes that can be applied. They never ask for confirmation, never invent work and never break a format rule.
  - **Panel:** suggestions and the custom request box are one list; each item opens to its reason and a highlighted before/after. The Gemini card is removed from the résumé panel.
  - **Master Skills:** the owner confirmed every skill and evidence link that was still unconfirmed. Don't ask about them again.
