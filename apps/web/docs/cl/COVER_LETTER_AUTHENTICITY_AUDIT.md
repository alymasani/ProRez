# Cover Letter Source-Level Authenticity Audit (CL-B → Voice Profile v2.0 Proposal)

Date: 2026-12-15 · Status: `[V]` source-level audit (0 live AI calls; production prompt unchanged).

## 1. Executive Summary

Deterministic guards (`guardLetter`, `letterContentChecks`, `letterStyleChecks`) pass cleanly on recent CL-B cover letters (including Affirm v2, which received a persisted `letter-review-v2` score of **83**), yet the prose still reads like a stiff, self-conscious technical report *about* the candidate rather than natural writing *by* the candidate.

Source inspection of `lib/intelligence/prompts.ts`, `lib/studio/skills/cover-letter-writer-v2/SKILL.md`, `lib/studio/voice-profile.ts`, `lib/intelligence/config.ts`, and the persisted Affirm v2 critique identifies **five structural root causes** behind this blind spot.

---

## 2. Active Writer Prompt & Astra Migration Verification

- **Active production writer (`PROREZ_LETTER_WRITER=v2`):**
  - System prompt: `LETTER_GENERATE_SYSTEM_V2` (`lib/intelligence/prompts.ts:275-280`) + `cover-letter-writer-v2/SKILL.md` (`lib/studio/skills/cover-letter-writer-v2/SKILL.md:1-69`), composed via `withSkill(...)` in `lib/intelligence/pipeline.ts:557`.
  - User prompt: `letterGeneratePromptV2` (`lib/intelligence/prompts.ts:282-293`), injecting `<evidence>`, `<job_posting>`, `<employer_notes>`, `<resume>`, `<voice_profile>`, optional `<owner_request>`, and word target (`250-350` words for `standard`).
- **Astra migration check (`2d6ba55`):** `[V]` Verified via `git show 2d6ba55 --stat`. Commit `2d6ba55` modified only model/effort policy in `lib/intelligence/config.ts`, `lib/studio/providers.ts`, `lib/repo-ai/{analyze,worker}.ts`, and tests/docs. **All cover letter writer, skill, and Voice Profile instructions were preserved 100% verbatim.**

---

## 3. Exact Voice Profile Fields Injected into the Model

`voiceBlock()` (`lib/studio/voice-profile.ts:83-104`) serializes `master_resumes.letter_preferences.voiceProfile` into `<voice_profile>`:

| Section in `<voice_profile>` | Source Field | Current Production State | Audit Finding |
|---|---|---|---|
| `How the candidate describes themselves` | `items[kind="identity"]` | 1 confirmed item (third-person summary) | Written in third-person ("Brings problem narrowing...") — invites stiff self-description. |
| `Confirmed interests` | `items[kind="interest"]` | 1 confirmed item | Abstract ("getting into the technical weeds... underlying engineering mechanisms"). |
| `Confirmed motivations` | `items[kind="motivation"]` | 1 confirmed item | Written as a psychological trait ("Finds satisfaction in persisting through unsuccessful attempts...") — causes verbatim parroting. |
| `Context behind their work` | `items[kind="story"]` | **0 items** | Missing concrete, first-person stories behind key projects. |
| `Career goals` | `items[kind="goal"]` | 1 confirmed item | Abstract ("versatile, adaptable software engineer"). |
| `Writing preferences` | `style.*` | `formality: balanced`, `technicalDetail: deep`, `directness: direct`, `sentenceStyle: "Reflective, technically curious, direct, and cause-and-effect-oriented."`, `vocabulary: "Precise engineering mechanisms and concrete outcomes..."` | **Directly pushes the model toward overly technical, reflective essay prose.** |
| `Phrases the candidate dislikes` | `style.dislikedPhrases` | **`[]` (empty)** | No anti-cliché or anti-stiffness guardrails configured. |
| `AI` | `style.aiMention` | `"natural"` | Fine. |
| **Writing samples** | `samples[]` | **`0` samples** — **AND `voice-profile.ts:101` NEVER injects sample text!** | **Critical code gap:** Even when confirmed samples exist, line 101 only emits `"The candidate has approved N writing sample(s); match the voice described above, not any sample's sentences."` The model never sees a single sentence of the owner's actual cadence. |

---

## 4. Prompt & Profile Instructions Driving Unnatural Prose

1. **Forced introspection:**
   - `SKILL.md:9`: *"how the candidate thinks about it"* + `style.sentenceStyle: "Reflective, technically curious..."` + third-person motivation `"Finds satisfaction in persisting through unsuccessful attempts..."` causes the writer to insert awkward self-narration (*"I find satisfaction in narrowing a problem through unsuccessful attempts until I understand the mechanism..."*).
2. **Excessive technical detail:**
   - `style.technicalDetail: "deep"` + `style.vocabulary: "Precise engineering mechanisms and concrete outcomes"` encourages packing implementation internals (transaction semantics, HMAC/state-machine details, offline providers) into a 260-word letter, making it read like a design doc instead of a human note.
3. **Résumé repetition:**
   - Although `SKILL.md:32-34` warns not to repeat metrics just to fill a sentence, `letter-generate-v2` still receives the entire evidence pack alongside the résumé, and when `<voice_profile>` lacks concrete `story` items, the writer falls back to paraphrasing résumé bullets (e.g., Affirm v2 Paragraph 2 restated two SOAR résumé bullets almost verbatim, triggering the `repeats_resume` warning).
4. **Manufactured employer connections:**
   - `SKILL.md:41` (*"connected to what this role needs"*) without an explicit cap on synthetic bridge sentences leads to mechanical closing clauses on body paragraphs (*"Those distinctions are relevant to Affirm's backend work because..."*, *"I want to bring that approach to Affirm's Software Engineer I, Backend role, where the work includes..."*).

---

## 5. Exact Explanation of Affirm v2's Persisted Critique Score of 83

Persisted `document_checks` record `559da24e-145d-45aa-b8b5-1070048e72ee` (`letter-review-v2`, `gpt-6.2-sol medium`, 262 words, 1 page):

| Category | Weight | Level | Score | Weighted Contribution | Reviewer Rationale Summary |
|---|---:|---:|---:|---:|---|
| `alignment` (Role relevance) | 20% | 4 | 80 | 16.0 | Clear backend connection; production scale/on-call unaddressed |
| `persuasiveness` | 20% | 4 | 80 | 16.0 | Strong opening & ATCO result; middle paragraph reads like a project summary |
| `evidence` (Evidence selection) | 15% | 4 | 80 | 12.0 | Accurate scope; missed backend unit/integration testing example |
| **`authenticity` (Authenticity and motivation)** | **15%** | **5** | **100** | **15.0** | **Rewarded verbatim parroting of `<voice_profile>` motivation ("narrowing a problem through failed attempts") with a perfect 5/5!** |
| `writing_quality` | 10% | 4 | 80 | 8.0 | Concise and technically precise; minor redundancy in simulation paragraph |
| `complements_resume` | 10% | 4 | 80 | 8.0 | Capstone adds context; middle paragraph largely repeats résumé bullets |
| `structure` | 10% | 4 | 80 | 8.0 | Purposeful structure; middle could be sharper |
| **Total** | **100%** | — | — | **83.0** | **`0.15 × 100 + 0.85 × 80 = 83`** |

**Why this is an evaluation blind spot:**
`LETTER_RUBRIC_V2.anchors.authenticity[4]` (Level 5) rewards *"consistent with what the candidate has confirmed"*. Because the reviewer has no writing samples and no penalty for **parroting `<voice_profile>` text**, **forced self-reflection**, or **mechanical employer bridges**, copying the owner's third-person Voice Profile description into first person scored **100/100** on authenticity!

---

## 6. Proposals (`[P]` — Not Yet Activated in Production)

### A. Voice Profile v2.0 Schema Proposal
Extend `voiceProfileSchema` (backward-compatible with `version: 1`) with:
1. **`styleExemplars`** (2–4 short owner-written excerpts, 60–150 words each, from real emails/notes/project write-ups): injected into `<voice_profile>` strictly as **cadence/register reference** (`"Match sentence rhythm, plainness, and level of detail; never reuse phrases or facts from exemplars"`).
2. **`dislikedPatterns`** (beyond single phrases): structural bans such as `forced_introspection` (*"I find satisfaction in..."*, *"I enjoy tracing..."*), `manufactured_bridge` (*"Those distinctions are relevant to X because..."*, *"I want to bring that approach to X's role, where..."*), and `over_engineered_jargon`.
3. **`technicalDepthCap`**: default `"moderate"` (explain the *problem and decision* in plain engineering language, not low-level schema/protocol internals unless the role explicitly asks).
4. **`naturalRegister`**: e.g. `"Plain, collegial engineer-to-engineer note — write like a thoughtful Slack/email message to a senior engineer, not a formal essay."`
5. **`story` items (first-person)**: 3–5 brief owner-written "why this mattered to me" notes tied to top projects, replacing abstract third-person traits.

### B. Proposed Writer Instructions (`cover-letter-writer-v3` `[P]`)
- **Voice over trait parroting:** Treat `<voice_profile>` items as background truth, NEVER as sentences to paraphrase into the letter. Never write *"I find satisfaction in..."* or echo personality traits verbatim.
- **Plain engineer-to-engineer register:** Prefer plain explanations of what broke, what trade-off you chose, and why it worked over dense mechanism summaries.
- **Zero manufactured bridges:** Let concrete work speak for itself; at most ONE natural tie to the role's actual work in the whole letter (never append *"This is relevant to [Company] because..."* to body paragraphs).
- **Strict non-repetition:** Never restate a résumé bullet's fact list; if referencing a `(shown)` item, open with the constraint, mistake, or decision that is *not* on the résumé.

### C. Proposed Critique Dimensions (`letter-review-v3` `[P]`)
Split `authenticity` (15%) into two explicit dimensions and add two deterministic/rubric detectors:
1. **`human_naturalness` (10%)**: Does this read like a real person writing to a teammate, or an LLM summarizing a dossier? Penalize verbatim `<voice_profile>` parroting, forced introspection, and stiff essay cadence.
2. **`voice_fidelity` (5%)**: Consistency with confirmed motivations, disliked patterns, and cadence of `styleExemplars`.
3. **New issue kinds**: `forced_introspection`, `manufactured_bridge`, `voice_parroting`, `over_technical_summary`.

### D. Staged Live Qualification Benchmark Plan (Not Executed Until Owner Authorizes)
Offline deterministic suite implemented in `apps/web/lib/intelligence/letter-authenticity-benchmark.test.ts` (0 AI calls), covering all 3 role families (**Backend/Full-Stack**, **ML/Data Engineering**, **Embedded Systems**) plus the Affirm failure fixture. Live runner: `apps/web/scripts/m21/run-letter-qualification.mts` (strictly dry-run by default; requires `--authorize-stage1` or `--authorize-stage2`).

- **Stage 1 (4 calls — Backend role: Affirm Software Engineer I, Backend, Résumé v6):**
  - 1 letter via Writer v2 + 1 letter via Writer v3 (identical `gpt-6.3-astra medium`, identical evidence, Résumé v6, job posting, and Voice Profile v2.0).
  - Both evaluated by Critique v3 (2 calls).
  - Output: anonymized `BLIND_AB_REVIEW.md` (with separate `sealed-key.json`) in git-ignored `docs/cl/private/` for blind owner review.
  - Estimated tokens: **~92k input / ~7k output** across 4 calls.
- **Stage 2 (8 calls — ML/Data + Embedded, gated on Stage 1 improvement & explicit approval):**
  - Extends identically to 1 ML/Data role + 1 Embedded role (4 writer + 4 critique v3 = **8 calls**, ~184k input / ~14k output).
- **Documented unavoidable differences in how Writer v2 vs Writer v3 consume Voice Profile v2.0:**
  1. Both receive the **exact same `<voice_profile>` block** produced by `voiceBlock()` (including approved owner samples, rejected examples, `technicalDepthCap`, `naturalRegister`, and `dislikedPatterns`).
  2. **Word target:** Writer v2 uses `250-350` words (`LETTER_WORD_TARGETS.standard`); Writer v3 targets `200-300` words to discourage padding and filler.
  3. **Prompt/skill interpretation of `<voice_profile>`:** Writer v2's `cover-letter-writer-v2/SKILL.md` instructs *"how the candidate thinks about it"* and *"Follow `<voice_profile>` writing preferences"* without explicit anti-parroting or sample-rhythm rules; Writer v3's `cover-letter-writer-v3/SKILL.md` explicitly treats motivations as background truth (never to parrot), bans forced introspection and manufactured employer bridges, and directs the model to match the rhythm of approved samples while avoiding rejected examples.
- **Evaluation Criteria:**
  1. **Primary gate:** Anonymized A/B owner preference (never adopt solely because an AI critique score increases).
  2. **Safety gate:** 0 fact-guard blocks, 0 scope regressions, 0 invented motivations.
  3. **Authenticity gate:** ≥70% reduction in offline authenticity penalties.
- **Adoption & Rollback:** Flip `PROREZ_LETTER_WRITER=v3` and `PROREZ_LETTER_REVIEW=v3` in `.env.supabase.local` only after owner sign-off; instant one-line rollback to `v2` at any time.

---

## 7. Stage 1 Findings, v3.1 Refinements & Evidence-Context Token Audit

### Stage 1 Result (2026-12-15, Affirm Backend, 4 Calls, 84,995 in / 4,357 out)
- **Blind owner preference:** **Letter B (Writer v3)** preferred over Letter A (Writer v2) for naturalness, sentence variation, and clearer decision explanations; Critique v3 aligned (**76 vs 71**).
- **Remaining defects found in both Stage 1 letters (now addressed in v3.1):**
  1. **Technical case-study drift:** Letter B spent 3 of 5 paragraphs on ParaGuardian's SMS alert architecture, crowding out who the candidate is as an engineer.
  2. **Invented employer-specific technical motivation:** Both letters fabricated a specific technical curiosity about Affirm's payment retry logic, and Critique v3 erroneously rewarded it under `alignment`.
  3. **Under-expressed personal warmth & energy:** Over-strict anti-self-narration wording stripped out natural enthusiasm for hard debugging, breakthroughs, and growth.
- **Minimal 3-call v3 vs v3.1 follow-up (`--authorize-stage1-v31`, not yet executed):** Reuses the saved Stage 1 Writer v3 letter (0 regeneration calls for v3), generates **1** new Affirm letter with Writer v3.1, and evaluates both with Critique v3.1 (**3 calls total**, estimated **~65k input / ~4k output tokens**).
- **3-Arm Affirm Qualification Plan with Employer Intelligence (`--authorize-stage1-v31-ei`, not yet executed):**
  - Compares (1) reused Stage 1 **Writer v3** (0 writer calls), (2) **Writer v3.1 (JD-only)** (1 Astra call), and (3) **Writer v3.1 + Employer Intelligence** (1 Gemini Google Search grounded call + 1 Astra call), all scored by **Critique v3.1** (3 Astra calls) → anonymized **Letter A / B / C** blind review.
  - **Estimated cost & latency:** 1 Gemini grounded call (within 5,000/month free grounding quota; \$0 on free tier, ~1–3s) + 5 Astra Medium calls (~109k input / ~6.2k output tokens; ~90–140s total; ChatGPT Codex plan, \$0 per-call).
  - **Grounding compliance:** `groundingMetadata.searchEntryPointHtml` and `groundingChunks` are persisted in Supabase for ProRez's review UI and never inserted into exported cover letters.

### ~18k-Token Evidence Context Audit (Documented Only — Retrieval Unchanged During v3.1 Isolation)
In Stage 1, each writer call consumed **~20.5k input tokens** (`20,524` for v3; `20,798` for v2):
- `pipeline.ts:556` calls `evidencePack(..., { maxProjects: 1_000, maxAccomplishments: 10_000, relevanceLabels: false })`, injecting **all 21 experiences/projects** and every accomplishment verbatim (~14–16k tokens), plus the full résumé (~1.5k), full job description (~1.5k), system+skill (~1.5k), and Voice Profile (~1.1k).
- **Future reduction levers (to evaluate ONLY after v3.1 prompt qualification isolates prompt gains):**
  1. Compact inactive/low-relevance side projects (e.g. coursework projects outside the top ~8–10 relevant records) to 1-line title + stack summaries while keeping full accomplishments for all employment, capstone, and top-relevant projects (~40–50% token reduction).
  2. Avoid duplicating verbatim résumé bullets already present in `<resume>` when marked `(shown)` (reference by alias + summary instead of full text).
  3. Keep full retrieval available when the owner explicitly requests a specific project in `<owner_request>`.

