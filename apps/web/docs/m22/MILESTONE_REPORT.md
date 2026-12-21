# M22: Intelligent application automation, Personal Intelligence and LinkedIn discovery

Date: 2026-12-18. Scope: the owner's milestone brief, Workstreams A–F.

**Status: implemented and tested offline only.**
- Nothing is committed, migrated in production, or activated.
- 0 live model calls; 0 LinkedIn or employer requests from code; 0 disclosures or submissions.

Workstream reports:
- [WORKSTREAM_A_AUTOFILL.md](WORKSTREAM_A_AUTOFILL.md): resolver v2 hardening and M21.
- [WORKSTREAM_B_COVER_LETTERS.md](WORKSTREAM_B_COVER_LETTERS.md): Personal Intelligence, writer and critique v4, reference template.
- [WORKSTREAM_C_LINKEDIN.md](WORKSTREAM_C_LINKEDIN.md): LinkedIn discovery through owner alerts.

## 1. Status by capability
| Capability | Implemented | Tested offline | Synthetic fixtures | Live | Approved | Active |
|---|---|---|---|---|---|---|
| Approval-bound mapping confirmation | yes | yes | yes | no | no | no (resolver v2 off) |
| Application Profile expansion (relocation ability, internship, graduation, arrangements, staleness) | yes | yes | yes | no | no | form fields usable once committed; answers used only by resolver v2 |
| Work authorization / sponsorship opt-in | yes | yes | yes | no | no | no (`PROREZ_AUTOFILL_WORK_AUTH` off + per-country opt-in) |
| Mapping management page `/settings/mappings` | yes | render tested | n/a | no | no | needs the migration |
| Replay test fix | yes | yes (extension e2e 10/10) | yes | no | n/a | test-only change |
| AI fallback benchmark | script | plan mode | yes | **no (needs approval)** | no | no |
| Personal Intelligence (voice profile extension) | yes | yes | yes | no | no | editor usable once committed; used only by writer v4 |
| Writer and critique v4 | yes | yes (fake provider) | yes | **no (needs approval)** | no | no (prod v3) |
| Reference letter template | yes | yes (real Chromium PDF) | yes | no | no | no |
| LinkedIn discovery (alerts and paste) | yes | yes | yes | no | no | no (flag off; migrations not applied) |
| C16 Workday bot-challenge classification, Canada facet, detail priority | yes | yes | yes | read-only check (Capital One: 5 requests, 61 postings) | no | on commit + worker restart (no flag) |
| C17–C20 coverage diagnosis, source proposal, recall benchmark | yes | yes | yes | no | no | inside LinkedIn ingestion (flag off); benchmark script needs a reference sample |

## 2. Architecture
- **Reused:**
  - autofill resolver v2 and its knowledge base table;
  - the M21 snapshot, authorization and integrity hash;
  - Application Profile JSON in `master_resumes.letter_preferences`;
  - Voice Profile (same storage);
  - letter writer and review pipeline, cache, rubric and skills;
  - studio renderer, PDF and DOCX;
  - intake `classifyDuplicates`, the `SourceObservation` provenance model and intake lock;
  - job filters; source health fields.
- **New:** `semantic/legal.ts`; `m21/review.ts`; mapping actions and page; `personal-intelligence.ts`; `employer-sources.ts`; `letter-v4.ts` plus the v4 skill; `letter-reference.ts`; `lib/jobs/linkedin/*`; `/jobs/linkedin`; import scripts.
- **No new agents, no new services, no embeddings, no new personal-data tables.**
- **Schema:**
  - `autofill_field_mappings` (scope, qualifiers, versions, approvals, execution counters);
  - `source_provider` gains `linkedin`, plus the `src-linkedin` row;
  - letter content gains optional `layout` and `position` fields;
  - voice items gain optional `ref`, `certainty`, `tags` and `title`.
  - All are additive and backward compatible.
- **Data ownership:**

  | Store | Holds |
  |---|---|
  | Master Evidence | accomplishments |
  | Personal Intelligence | motivations and anecdotes; certainty-labelled; only confirmed items reach the writer |
  | Application Profile | verified reusable answers |
  | Answer Bank | per-question answers |
  | Field mappings | question to canonical id only, never values |
  | Employer sources | posting sentences and owner notes |
  | Jobs | canonical jobs plus per-source observations |
  | M21 snapshot | exact approved answers, documents and hash |

## 3. Feature flags (all off or unset; production values unchanged)
| Flag | Workstream |
|---|---|
| `PROREZ_AUTOFILL_RESOLVER=v2`, `PROREZ_AUTOFILL_AI_FALLBACK=on`, `PROREZ_AUTOFILL_WORK_AUTH=on` | A |
| `PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT`, `PROREZ_M21_AUTO_SUBMIT_PROVIDERS` (existing, unchanged) | A |
| `PROREZ_LETTER_WRITER=v4`, `PROREZ_LETTER_REVIEW=v4` (production stays `v3`), `PROREZ_LETTER_TEMPLATE=reference` | B |
| `PROREZ_LINKEDIN_DISCOVERY=on` | C |

Two fixes take effect on resolver v1 (current production) as soon as the change is committed and the services restart, with no flag:
- tighter v1 rules (false positives such as company phone, email subject line, a bare end date and Workday legal names);
- the M21 snapshot serialization fix.

Both are covered by the suites below.

Also active on commit, with no flag (C16):
- Workday and hosted-adapter challenge pages are reported as `bot_challenge` and retried once a day instead of being treated as rate limits;
- over-budget Workday tenants list their Canada facet;
- capped detail requests go to titles that can qualify.

**Audit finding:** 10 of 11 Workday boards have read nothing since 2026-12-06 because of Workday's Cloudflare challenge. This is the main reason LinkedIn → Workday jobs are missing. See WORKSTREAM_C §C16.

## 4. Regression results (2026-12-18, working tree)
| Suite | Result | Notes |
|---|---|---|
| `tsc --noEmit` | clean | |
| `npm run lint` | 0 errors, 10 warnings | warnings in 4 untouched pre-existing scripts |
| Unit (`vitest run`) | **127 files, 1,679 / 1,679** | |
| DB (`npm run test:db`) | **42 files, 384 passed, 5 skipped, 0 failed** | the first run had 4 repository-parity failures, caused by this change (new source row and fixture `sourceIds`) and fixed; the skips are existing environment-gated tests |
| Extension e2e | **10 passed, 1 skipped, 0 failed** | **fixed pre-existing failure**: replay test; the skip is `m21-dispatcher` (needs a live-like environment) |
| Stage 1 e2e | **11 / 11** | |
| Render e2e | **3 / 3** | new routes included |
| Isolated production build (`PROREZ_NEXT_DIST_DIR=.next-buildcheck`) | **exit 0** | the running `web:cloud` was not touched; the output folder was removed |
| Autofill benchmark (179 synthetic cases) | 160 correct, **0 wrong**, 19 abstained | not fully held out; see A §6 |

New failures introduced: none. Not run: live AI, LinkedIn, employer and Telegram steps (they need approval).

## 5. Expected AI usage
- **Autofill:** 0 calls with AI fallback off. With it on, at most one call per form, about 0.6–1.5k input tokens, and falling as owner-approved mappings accumulate.
- **Letters:** v4 is about the same as v3: 1 writer call + 1 review call per letter, prompt within about ±500 tokens (estimate, not measured).
- **LinkedIn:** 0 calls at ingestion; analysis uses the existing pipeline only for jobs that get recommended.

## 6. Owner decision gates (in order)
1. **Review and commit** this working tree. Stage files by path; the private seed under `docs/cl/private/` stays ignored.
2. **Back up production, then apply three migrations:** `20270130000000_autofill_field_mappings`, `20270131000000_linkedin_source_enum` and `20270131000001_linkedin_source`. They are additive; the enum value cannot be removed later, but it is harmless when unused.
3. **Autofill:** enable `PROREZ_AUTOFILL_RESOLVER=v2` (AI off), then observe Stage 1 across Greenhouse, Lever, Ashby and Workday.
4. **Approve the synthetic AI benchmarks:**
   - autofill, about 2 calls and 2–3k tokens per repetition;
   - letters, v3 versus v4 on 6 synthetic postings: 24 calls.
5. **Personal Intelligence:** supply `ProRez_Personal_Intelligence_Profile.md` (not found), run the importer, and promote items in Settings → Voice.
6. **Letters:** after reviewing the comparison, enable `PROREZ_LETTER_TEMPLATE=reference` and then v4.
7. **LinkedIn:** create alerts, dry-run one real alert email, then enable `PROREZ_LINKEDIN_DISCOVERY`. Then collect 20–30 LinkedIn → Workday references and run `scripts/linkedin/coverage-benchmark.ts`.
7a. **Challenged Workday tenants:** decide per employer whether to rely on LinkedIn/manual links or an employer careers page. Bypassing the challenge is not an option.
8. **Affirm Stage 2:** fill and attach after explicit disclosure approval (independent of all of the above).
9. **M21:** live end-to-end execution only under separate authorization; submission flags stay off.

## 7. Rollback
- Each workstream rolls back by unsetting its flag and restarting the web server and the single worker.
- Existing applications, approved documents and letters are never rewritten: new layout and version fields are opt-in per document.
- Saved mappings can be disabled individually or ignored (resolver v1).
- LinkedIn observations stay attached to canonical jobs, so no duplicates appear when the flag is turned back on.
- Code rollback is `git revert` of the eventual commit. The migrations can stay, because every addition is unused when its flag is off.

## 8. Remaining limitations
- No live validation of anything in this milestone.
- The 0.85 AI threshold is uncalibrated.
- The LinkedIn alert parser is not calibrated against a real email.
- Two inputs were missing: the Personal Intelligence file and the Cover Letter Studio specification.
- No sample v4 letters exist.
- Work authorization stays manual until the owner opts in.
- LinkedIn-only jobs never expire automatically.
- The v4 review does not receive the generation plan (it is stored on the generation run only).
- No baseline for discovery coverage yet.
