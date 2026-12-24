# Résumé and cover letter rules

The owner's rules for every document ProRez writes, whichever model, provider or interface writes it. No rule may depend on a particular model. Read this before you change a writer, reviewer, prompt, template or layout step, and before you judge a generated document.

- **These are owner decisions.** Don't relax one to raise a score, fill a page or pass a test. If a new request conflicts with a rule, ask; if the owner changes a rule, update this file in the same change.
- **"Enforced by"** says what makes the rule hold. *Code* corrects the document whatever the model returns. *Check* flags or blocks it. *Prompt* only asks the model, so look for it yourself. **Pending** is not enforced yet: never report it as working.
- Gaps, contradictions and the order to fix them: `apps/web/docs/m22/OWNER_RULES_GAP_REPORT.md`.
- Paths are relative to `apps/web/`. This repository is public: keep personal details out of this file.

Last checked against the code: 2026-12-24. Current provider configuration (not a rule): GPT-6.3 Astra, medium.

## 1. Both documents

| Rule | Enforced by |
|---|---|
| Facts come only from the verified record. Never invent or inflate a skill, number, tool, title, date, outcome, scope or ownership. | Check: `lib/studio/facts.ts`, `lib/studio/letter-claims.ts` |
| Numbers keep their exact value, unit and bound, with one qualifier at most ("3 hours or more", not "at least about 3 hours"). | Prompt; letter check |
| Team work stays team work. Work in progress, prototypes and simulations are described as such. Sole authorship needs its own confirmation. | Check: `facts.ts` |
| Coursework is not professional experience. Registered or unfinished courses are never used. | Code: `lib/coursework/` |
| A missing qualification stays missing. Never disguise it or stuff keywords to raise the ATS score. | Prompt; review |
| **Evidence is matched by meaning, not wording.** A verified fact counts for every phrasing of the same requirement: a current degree programme answers "enrolled", "registered student" and "pursuing a degree". Never report something as missing because the words differ. | Code: `qualification-v3.2` (`ats-context.ts`, `requirement-structure.ts`, `standing.ts`). A named technology must still be named by the evidence; an unconfirmed match is "needs checking", never missing |
| Writing quality comes before scores. | Owner judgement |
| A person approves every document. Nothing is submitted without that approval. | Code |
| Changing a rule affects **future** documents only. Never rewrite existing résumés or letters unless the owner names them. | You |

## 2. Résumé

### Fixed format (Jake's template, one page)

> The visual template and section structure remain fixed. Content selection, bullet wording, bullet allocation, relevant projects, technical skills and eligible coursework adapt to the target role.

| Rule | Enforced by |
|---|---|
| Sections, in this order: **Education, Experience, Projects, Technical Skills**. Nothing else. | Code: `lib/studio/presentation.ts` |
| **No Summary**, unless the owner asks for one for that résumé. | Code: `summaryRequested`, `fresh-generation.ts`, `operations.ts` (a review cannot add one), `restoredContent` (restoring an older version does not bring an AI-written one back) |
| **No Awards section.** Dean's List goes on the degree line; a hackathon placing goes in the project's title. | Code: `presentation.ts` |
| **Certifications** are the last row of Technical Skills, not a section and not under Education. | Code: `presentation.ts` |
| Education is the degree line only: no co-op programme or faculty bullet. An optional Relevant Coursework line (about 2–4 completed courses) appears only when it helps and fits. | Code: `presentation.ts`, `lib/coursework/` (flag `PROREZ_RESUME_COURSEWORK`, **off** on 2026-12-24) |
| Technical Skills rows are **Languages, Frameworks, Developer Tools, Libraries**. The row with the most items comes first; Certifications is always last. No invented row names, and no practices such as "Unit testing". | Code: `lib/studio/skill-rows.ts` |
| Experience is **most recent first**: current roles, then by end date. | Code: `mostRecentFirst` |
| Role titles match the master record exactly (for example "Engineering Co-op", "Data Analytics Intern"). The model never rewords them. | Code; check in `facts.ts` |
| The sponsored capstone belongs under **Experience**, not Projects. | Code: `sectionOfExperience` in `lib/studio/master.ts` |

### Bullets, projects and page fill

| Rule | Enforced by |
|---|---|
| 2–4 bullets per role. | Code: `lib/intelligence/composition-v2.ts` |
| **One project format per résumé:** every project has one bullet, or every project has 2–4. Never mix them. | Code on every path: `project-format.ts` runs on each generated, tailored, suggested, fitted and reverted version, and again when an AI version is saved |
| Use the multi-bullet format when space and unused verified facts allow it for *every* project shown. | Code: `expandProjects` |
| **Aim for 92.5–95% of the page.** | Code: `pageFillFromEnv`, `fillPage` |
| Below that range, add content in this order: a second bullet for every project, another relevant project (up to 3), the writer's spare experience bullets, a fourth one-line project. | Code: `lib/intelligence/add-project.ts` |
| A two-line bullet is about 3.5% of the page, so some pages can't land inside the range. Up to 98.5% is allowed when nothing lands inside it. | Code: `FILL_OVERSHOOT` |
| **Never pad.** If no suitable verified material is left, the space stays empty. A page the writer already filled above 95% is kept if it fits. | Code |

### Choosing evidence

| Rule | Enforced by |
|---|---|
| Consider all eligible verified evidence: the master record, GitHub evidence, owner-confirmed skills and completed coursework. Never start from an earlier résumé. | Code: generation reads the master record. Coursework reaches the page only through the optional line, which is off |
| Cover mandatory qualifications first, then core responsibilities, then preferred qualifications. | Prompt. Code plans in this order only in the quality gate's `optimize` mode, which is off |
| Use Projects for relevant requirements that Experience can't sufficiently show. | Prompt |
| Choose for the role's engineering needs, not keyword frequency. Never give up stronger engineering content just to add keywords. | Prompt |
| Keep hands-on experience, coursework exposure and familiarity distinct. | Prompt; code gives a skill that is only listed less credit than described work |

### Scores

| Rule | Enforced by |
|---|---|
| Aim for at least **75% deterministic ATS** coverage, preferably 80% or more, where verified evidence supports it. This is a goal, not a pass mark: a good résumé isn't rejected for missing it. | Check: `lib/intelligence/resume-quality.ts` (`report` mode: measured and shown, never enforced). Skills are matched by meaning (`ATS_MATCHING` `meaning-v2`) |
| Report deterministic ATS, qualification match, evidence utilization and hiring manager scores separately. | Code. The review also shows a combined "Overall"; don't use it as a substitute |

### Bullets and wording

| Rule | Enforced by |
|---|---|
| Every bullet shows a distinct contribution, capability or outcome. Several bullets may cover one initiative if each shows different engineering work. | Prompt; review |
| No redundant bullets, including between Experience and Projects. | Code removes near-identical wording (`redundant` in `composition-v2.ts`); same point in different words: Prompt |
| Lead with what was built, owned or changed, why it mattered, how it worked, and the result. | Prompt |
| Quantify an outcome when a verified measurement exists. Never force a metric. | Prompt; check blocks unsupported numbers |
| One or two printed lines. When shortening, keep the technical mechanism and cut generic words first. | Prompt |
| Use the posting's terms only where they accurately describe the work. | Prompt; check: `facts.ts` |
| No first person, filler or empty adjectives. | Prompt |

## 3. Cover letter

> The résumé demonstrates what the owner can do. The cover letter explains why the experiences matter, how they shaped the owner's engineering judgement, why the opportunity interests them and who they aspire to become.

### Content

| Rule | Enforced by |
|---|---|
| The first paragraph answers **why this employer and this role**: one specific thing the team builds or owns, and what the owner wants to do or learn there. | Prompt; review |
| The opening is specific enough that swapping in an unrelated company would make it wrong. | Review: `companySubstitution` test |
| **No default opening project.** Don't start letter after letter with ProRez or any other project, and don't tell a project's story and then attach the employer. | Prompt; check compares recent openings |
| Personal reasons come from the saved Personal Intelligence profile. Connect a confirmed ambition to a specific responsibility of the team, not just the employer's industry. | Prompt; check |
| Prefer **one or two well-developed experiences** over several superficial ones. | Prompt (partly): no limit is stated to the writer |
| Never invent admiration, product use or a history with the company. No generic praise. | Check: `COMPANY_AFFINITY` |
| Quote an employer only word for word from the posting or a verified source. | Check: blocks |
| Each middle paragraph makes one point: what was hard, what was chosen and why. At most one sentence on mechanism. | Prompt; review |
| Assume the reader has the résumé. Don't repeat its background, metrics or implementation details without a reason; use the experience to explain decisions, motivations, challenges and lessons. | Prompt; review |
| The closing offers only what the body has shown, and says how the role fits the owner's growth. | Check |
| Skills the owner wants to learn are written as goals, never as experience. | Prompt; review |
| Never manufacture a weakness, motivation or learning goal to make up for a missing qualification. | Prompt; review |
| Prefer **350–400 words**. Never pad to reach it. | Prompt and check: `LETTER_WORD_TARGETS`, `letter-review-v4.3` |

### Voice

A reflective, technically curious engineering student describing real work in plain first person.

- No buzzwords, stacked adjectives, exclamation marks or "not X but Y" contrasts. At most one dash used as punctuation.
- No stock openings ("I am writing to", "I've always been passionate", "I am thrilled to apply").
- No imagined scenarios and no rhetorical questions.
- The owner's sample letters set the tone. Never copy their sentences.

### Format (reference template, one page)

| Rule | Enforced by |
|---|---|
| Times New Roman; name and rule at the top; email and phone on the left, location and links on the right; then date, bold position title and greeting. | Code: `lib/studio/letter-reference.ts` |
| Body is **left-aligned**, 12 pt (11 pt for long letters), with a blank line between paragraphs. | Code |
| Sign-off is "Sincerely,", the name **once**, then the owner's saved sign-off line. The name isn't repeated in large type at the bottom. | Code: `signOffLine` |

### Cost

- Two routine model calls: write and review.
- Shorten prompts by removing duplicates and boilerplate, never by hiding relevant evidence from the writer.
- No live benchmark without the owner's approval of the call budget.

## 4. Reviewers

| Rule | Enforced by |
|---|---|
| Judge qualifications **only from what the document shows**. | Code for scoring (`ats-context.ts`); prompt for the hiring review |
| Use the verified master record separately, to find missed evidence and check facts. | Prompt; code reports page and record coverage separately |
| Never ask the owner to confirm something, and never suggest work the record does not hold. A suggestion must be a change that can be applied and improves this résumé. | Code: `suggestions.ts` hides the rest; prompt |
| Label each finding: **factual error, mandatory rule violation, actionable improvement** or **stylistic preference**. | **Pending**: reviews have priorities and blocking flags, not these four labels |
| Point to specific content and explain the proposed change. | Check: findings carry locators |
| Never suggest a change just to justify the review. A document may pass with no changes. | Prompt (partly): "ready" is a valid verdict, but reviewers aren't told that zero findings is fine |
| Never recommend fabrication or keyword stuffing. | Prompt; fact check |
| Never recommend breaking an owner format rule. | Code drops a Summary, an Awards section, wrong skill rows, mixed project formats, section reorders and out-of-date-order experience (`suggestions.ts`). The résumé reviewer is told the format is fixed |
| Version every rubric, and don't compare scores across versions as if they were the same. | Code: rubric ids are stored with each review |

## 5. Editing and versions

| Rule | Enforced by |
|---|---|
| A targeted edit leaves unrelated content and formatting alone. Permission to rewrite one bullet isn't permission to rewrite the document. | Code: `operations.ts`, `applyTargetedPresentationRules` (an older résumé keeps its own format) |
| Owner-approved manual content wins over unsolicited AI changes, subject to facts and these rules. | Code: locks hold, and AI edits need the owner's acceptance |
| Word and PDF contain equivalent content. | Check: `crossValidatePdf`, `crossValidateDocx` |
| Saved versions never change; an edit creates a new version. | Code: database trigger |
| Review, approval and submission refer to the same exact versions. | Code for documents (id and content hash); **Pending** for application answers |
| Material changes cancel the application's approval. | Code for documents; **Pending** for answers |
| Validate the rendered document, not only its data. | Code: rendered and measured during generation |
| New rules apply to future documents only. | You |

## 6. Every generation route

> All document generation routes must comply with the same owner rules, regardless of model, provider or generation interface.

**Pending as a whole.** The target is one shared validation, formatting and rendering pipeline. An outside AI may write content, but must not decide the final formatting or skip fact checks and approval.

| Route | Today | Why |
|---|---|---|
| ProRez Studio, Quick Apply and Telegram | **Compliant**, except the Pending rules here | Full pipeline |
| Bridge using ProRez Studio | **Compliant**, same exceptions | Same pipeline |
| Manual edits in Studio | **Partially compliant** | Facts are checked at approval; format rules aren't applied |
| Starter résumé built from the master record | **Partially compliant** | Format is applied, but it can still include a Summary |
| Bridge using ChatGPT | **Unverified** | ChatGPT writes and formats its own files. No ProRez fact check, format, rendering or approval applies |
| Versions saved before a rule existed | **Unverified** against that rule | Kept as they were, on purpose |

Never describe an unverified output as following these rules.

## 7. Application approval

| Rule | Status |
|---|---|
| The owner reviews the complete package and makes **one yes/no decision**. | **Pending**: today it takes a document approval and then a second one |
| Approval covers the exact résumé, cover letter and proposed answers. | Code for documents; **Pending** for answers |
| No second routine approval for an unchanged package. | **Pending** |
| Exceptions come back to the owner: material changes, unresolved required answers, mandatory human verification and unsupported portals. | **Pending** end to end |
| Nothing is submitted without valid approval. | Code: automatic submission is off, so the owner submits by hand |

Details and milestones: `apps/web/docs/m21/AUTO_APPLY_AUDIT.md`.

## 8. Check a generated document

**Résumé**
- [ ] Exactly four sections, in order; no Summary, no Awards
- [ ] Certification on the last Technical Skills row; only the approved row names; longest row first
- [ ] Roles most recent first, with the exact titles
- [ ] 2–4 bullets per role; one project format throughout
- [ ] One page, 92.5–95% full, or a known reason why not
- [ ] Every bullet makes its own point; nothing is repeated between Experience and Projects
- [ ] Every number and tool traces to the record; no blocking fact-check issue
- [ ] Each "missing" qualification is really missing, not just worded differently

**Cover letter**
- [ ] First paragraph names something specific this team does and why the owner wants it
- [ ] Opening differs from the last few letters
- [ ] No invented affinity, praise or motivation
- [ ] One or two experiences, explained through decisions rather than repeated from the résumé
- [ ] About 350–400 words, without padding
- [ ] Name appears once in the sign-off; left-aligned; one page

If a document breaks a rule marked *Code*, there is a bug: find the path that skipped the rule instead of editing that one document. Check first that the worker was restarted after the last change.

**Known trap.** The base résumé prompt still mentions other section orders, awards and a 90–97% page. An owner-format block (`SKILL_ROWS_RULE` in `fresh-generation.ts`) overrides it, and code enforces the result. Put new format rules in code first, then in that block.

## 9. When a rule changes

1. Enforce it in code where possible, and add a test.
2. Update this file, and add a dated `[O]` line to `context/DECISIONS.md`.
3. Replay it on saved résumés without saving anything, and look at the rendered page.
4. Restart the worker, with the owner's approval, so new documents use it.
