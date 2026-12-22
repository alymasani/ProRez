# M22 Stage 2: GitHub Master Skills discovery

Date: 2026-12-21 · Status: `[V]` offline tests plus one live **read-only** GitHub run. **Uncommitted**; lane OFF (`PROREZ_SKILL_DISCOVERY` unset); migration `20270202000000_skill_discovery` not applied to production.
Model calls: **0**. Database writes: **none** (the live run used the private file store). Per-skill results are in `docs/m22/private/GITHUB_SKILLS.md` (git-ignored).

## Why
- **The gap:** the deep M16E index (`lib/repo-index`, `lib/repo-ai`) covers only *linked* repositories. Before this stage, 3 of about 140 were linked.
- **What the writers saw:** only what had been turned into master evidence by hand.
- **This stage:** adds a light, deterministic scan of **every** repository you own, collaborate on, belong to through an organization, or opened pull requests on. It does not replace the deep index; ambiguous areas can still go to it later.

## Design (reuses existing infrastructure)

| Piece | Reused | New |
|---|---|---|
| GitHub access | `lib/github/client.ts` (GET only, read-only token) | `pushedAt` on listings; `since` on commits; `searchPullRequestRepos` (pull requests on repositories you don't collaborate on) |
| Identity | `lib/github/identity.ts` (`isOwnCommit`; confirmed identities plus the authenticated login) | none |
| File reading | `lib/repo-index/classify.ts` (vendored, generated and sensitive paths are never read) and `extract.ts` (manifests, CI steps, Terraform, RTOS) | `lib/skill-discovery/signals.ts`: path rules, dependency, import and Terraform-provider mapping onto the ATS taxonomy ids; unknown technologies kept as `tech:<name>` |
| Scan | none | `scan.ts`: one repository per call budget: branch, tree, ≤ 24 manifest/CI/infra blobs, ≤ 4 Python or notebook import probes, commit sample, your pull requests and reviews, per-area commit attribution |
| Inventory | `lib/ats/taxonomy.ts` concepts and categories | `inventory.ts`: one entry per skill across all repositories plus the master record |
| Persistence | none | `store.ts`: a private file store (default before the migration) or the Prisma tables `repository_skill_scans` and `skill_inventories` |
| Scheduling | worker process | `worker.ts`: one timer per 24 h (`PROREZ_SKILL_DISCOVERY=github`); one query at start-up, no polling |
| CLI | none | `scripts/skills/github-discovery.ts` (file store by default; `--store db` after the migration) |

### The five separate dimensions (per skill)
- **Discovery:** the repositories and files that use the skill, and how strongly: declared (a manifest), present (files exist) or referenced (used in code or config). Authorship never limits discovery.
- **Involvement:**

  | Level | What the commits show |
  |---|---|
  | `authored` | your commits touch the area that uses the skill, or you wrote most of the history and the signal is at the root |
  | `contributor` | you committed to the repository, but the area can't be attributed |
  | `teammate` | the area was committed by others only |
  | `none` | no commits from you |

- **Proficiency:**

  | Level | Rule |
  |---|---|
  | `demonstrated` | authored code-level evidence in 2 or more repositories, or in 1 plus the record |
  | `working` | authored code-level evidence in 1 repository |
  | `exposure` | a dependency only, or contributor involvement |
  | `none` | none of the above |
  | `unassessed` | the skill is in your record but not on GitHub |

  A declared dependency or a README mention is never more than exposure.
- **Confidence:**
  - `high`: an area-attributed authored signal at code level.
  - `medium`: weaker attribution.
  - `low`: anything else.
- **Résumé eligibility:**

  | Value | Meaning |
  |---|---|
  | `eligible` | your master record already supports it |
  | `needs_confirmation` | GitHub shows it with your involvement, but the record doesn't |
  | `not_eligible` | no personal involvement |

  Nothing becomes eligible without the record.

### Confirmation proposals
There is one concise, involvement-specific question per skill:
- **Authored:** "Your commits touch the X work in A. Add X to your record under <project>?"
- **Contributor:** "You committed to A, which uses X, but GitHub can't tell whether you worked on that part. Did you?"
- **Teammate:** "In A, the X files were committed by teammates only. Did you work on X there, or should it stay off your record?"

Proposals cover job-relevant skills, plus unknown technologies only when they have authored code-level evidence. A skill found only in documentation is listed but never asked about. Discovery **never** writes to the master record.

### Incremental sync and cost
| Situation | GitHub calls |
|---|---:|
| Repository with unchanged `pushed_at` | 0 |
| Only another branch moved | 1 |
| New head | unchanged blobs and attributions reused; only commits since the last scan read |
| Whole run, nothing changed | 9 (enumeration only) |

- A run stops cleanly at `maxCalls` (default 3,000; at most 4,500) or on a GitHub rate limit. The rest resume next run, changed repositories first.
- **Database egress:** `meta()` reads only small columns. Scan JSON loads only for changed repositories, and the inventory is rebuilt only when its input hash changes (scan heads, evidence hash, confirmed identities, links, scan and inventory versions).

## Live run (2026-12-21, read-only GitHub, file store)

| | Value |
|---|---:|
| Repositories found | **139** (134 listed + 5 found only through your pull requests) |
| Scanned | 138 (1 empty, 0 failed, 6 partial because of per-repository budgets) |
| With your commits or pull requests | 46 |
| First full scan | 1,446 GitHub calls, about 7 min |
| Rerun with nothing changed | 9 calls, 5 s |

| Inventory | Count |
|---|---:|
| Skills | 221 (95 job-relevant skills plus 126 other technologies) |
| Already in your record | 74 (26 of them only in the record) |
| **On GitHub with your involvement, not yet in your record** | **78** (20 job-relevant, 58 other technologies) |
| On GitHub without your involvement | 69 |
| Confirmation proposals | 19 (13 authored, 2 contributor, 4 teammate) |
| Involvement | authored 91 · contributor 11 · teammate 20 · none 99 |
| Proficiency | demonstrated 34 · working 7 · exposure 61 · none 93 · unassessed 26 |

- **Main gaps:** the biggest areas the writers can't see yet are CI/CD (GitHub Actions and Jenkins, authored in several repositories), Python testing, Assembly and a few mobile technologies.
- **Teammate work stays out:** the team project's infrastructure-as-code (Terraform, Ansible) is correctly shown as teammate-only and is never credited to you.

## Tests
- **Unit:** `lib/skill-discovery/skill-discovery.test.ts`, **12/12**, with a fake GitHub reader. Covers:
  - package resolution and noise filtering;
  - vendored kernels;
  - notebook imports, Terraform providers and package families;
  - area attribution (authored vs teammate);
  - zero-call and one-call incremental paths;
  - blob reuse and commits since the last scan;
  - empty repositories;
  - the five dimensions;
  - proposals (no auto-confirmation; documentation-only and dependency-only skills don't propose);
  - pull-request coverage;
  - budget stop and resume;
  - a rate-limit stop that keeps earlier scans;
  - the lane configuration.
- **DB:** `tests/db/skill-discovery.db.test.ts`, **2/2**. Covers the migration, the Prisma round trip, a rerun that makes enumeration calls only and doesn't rebuild, no writes to the master record, and per-user isolation.
- **Bugs found by the live run and fixed:** infinite recursion on curated names that spell their own skill (`prisma`), a duplicate `pytest` identifier, CI runner operating systems counted as skills, and scoped sub-packages not collapsed. All four now have regression tests.

## Limitations
- **Commit history is sampled** (the 300 most recent commits per repository at first, then incremental). Older own commits in very large shared repositories can be missed; per-area queries cover the most recent 100 commits of each area.
- **Imports are read only from Python files and notebooks** (the 4 largest per repository). JavaScript and TypeScript usage comes from manifests and path rules. C and C++ usage comes from path rules (FreeRTOS, STM32, CMake) and the extractor.
- **Proficiency is a conservative reading of commit evidence**, not an assessment of skill.
- **How a confirmed skill reaches the writers:**
  - Add it to the project's technologies or an approved accomplishment on `/evidence`. That's free text, so any name works.
  - Catalogue skills can also be added on `/skills`.
  - Jenkins, GitHub Actions, Ansible and pytest are not catalogue skills yet. Adding them to the catalogue would change recommendation vocabulary, so I left that as a decision for you.
- **No AI analysis was run.** Ambiguous areas can go through the existing `lib/repo-ai` analysis once you approve the budget in `ATS_FIXES_REPORT.md` §6.

## Activation and rollback
1. Review the private report and answer the 19 questions (or tell me which to apply).
2. Back up the database, then apply `20270202000000_skill_discovery`.
3. Run `npx tsx --env-file=<env> scripts/skills/github-discovery.ts --store db` once. This is the full scan: about 1,500 GitHub calls, 0 model calls.
4. Set `PROREZ_SKILL_DISCOVERY=github` on the worker and restart it. Optional settings: `PROREZ_SKILL_DISCOVERY_INTERVAL_HOURS` (default 24) and `PROREZ_SKILL_DISCOVERY_MAX_CALLS` (default 3,000).

**Rollback:** unset the flag. If you want the tables gone, drop them (SQL in the migration header). Nothing else reads them.
