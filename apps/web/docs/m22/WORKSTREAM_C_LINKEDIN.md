# Workstream C: LinkedIn job discovery (2026-12-18)

Status: `[V]` offline, **uncommitted**, flag `PROREZ_LINKEDIN_DISCOVERY` **off**. Two migrations written, **not applied**. No LinkedIn request was made from code. 0 model calls.

## 1. Feasibility (C3)
| Mechanism | Access | Verdict |
|---|---|---|
| Public job search API | does not exist | not possible |
| Talent Solutions / Job Posting API | partner-only, for posting jobs (ATS and job boards); the Job Posting API is not taking new partners | not available to an individual, and not for search |
| Third-party "LinkedIn jobs" data providers | scrape LinkedIn; paid | rejected: rests on scraping, against LinkedIn terms |
| Scraping, private Voyager API, session cookies, browser bots | | **prohibited** by the LinkedIn User Agreement (§8.2) and "Prohibited software and extensions" (help a1341387); risks the owner's account |
| Extension reading LinkedIn pages automatically | same as above | rejected |
| **Owner-configured job alerts (email)** | the owner's own LinkedIn account; LinkedIn sends the emails (help a511279) | **chosen**: unattended once alerts exist, no account automation |
| **Owner-pasted links or text** | none | **chosen** as the assisted path |

Sources: LinkedIn Help a1341387 (prohibited software) and a511279 (job alerts); LinkedIn User Agreement; secondary 2025–2026 guides (elfsight, scrapfly, jobspipe, cleanjobdata) that agree there is no public search API. I did not open the Microsoft Learn partner pages directly, so the partner-access status is `[R]`.

## 2. What was built
- **Provider and source:** enum value `linkedin` (migration `20270131000000_linkedin_source_enum`) and source row `src-linkedin`, disabled and `not_configured` (`20270131000001_linkedin_source`). It is excluded from board registration and polling: nothing ever fetches LinkedIn.
- **Search profiles → links** (`lib/jobs/linkedin/search-urls.ts`): from existing discovery preferences (titles, Canada locations, experience levels, work arrangements). It produces at most 12 LinkedIn search links filtered to the past 24 hours. The owner opens each one and clicks "Set alert". No preferences are hard-coded.
- **Parse** (`parse.ts`): alert email bodies (text or HTML), pasted job links, or pasted card text, at most 50 items per input. It extracts the job id, canonical URL (`https://linkedin.com/jobs/view/<id>`, tracking stripped), title, company, location and Easy Apply marker.
- **Normalize** (`normalize.ts`): Canadian locations only; job type and term inferred, labelled as inferred; provenance per field: `linkedin`, `employer_verified`, `inferred` or `unknown`. A LinkedIn URL is never accepted as the employer application URL.
- **Application method:**
  - `external_supported`: Greenhouse, Lever, Ashby or Workday link given;
  - `external_unsupported`: other employer link;
  - `easy_apply`: owner-assisted only; no automation;
  - `unknown`.
- **Decide** (`decide.ts`), reusing intake `classifyDuplicates`:
  - `already_linked`: same LinkedIn id seen before (idempotent);
  - `attach`: an exact match, or exactly one likely match with no conflict in requisition id or term. The LinkedIn sighting becomes an additional `SourceObservation` on the existing job (one job, two sources);
  - `review`: several candidates or a conflict. Nothing is merged;
  - `create`: a new canonical job with a LinkedIn observation;
  - `skip`: senior roles, outside Canada, unparseable.
- **Ingest** (`service.ts`): runs under the existing intake advisory lock. It supports dry runs and updates source health (last success, counts, error). New jobs go through the normal re-evaluation, so the same eligibility and scoring apply. No model call happens at ingestion.
- **Closure:** Greenhouse/Lever sync and career revalidation ignore the LinkedIn observation when deciding whether a job is still open. Employer closure still expires the job, and a LinkedIn sighting cannot keep a closed job alive.
- **UI:**
  - `/jobs/linkedin` (linked from Add job) holds the search links, a paste-and-import form ("<linkedin link> <employer link>" pairs per line, with dry-run preview), source health and coverage;
  - the Jobs filter gains "Discovery source": LinkedIn, LinkedIn only, Employer sources.
- **Email import:** `scripts/linkedin/import-alerts.ts <file.eml…>` decodes `.eml` files (quoted-printable or base64), dry run by default; `--apply` requires the flag. Gmail ingestion is left to the planned Gmail milestone.
- **Coverage** (`linkedinCoverage`, one aggregate SQL query): LinkedIn jobs, employer-source jobs, jobs on both, LinkedIn-only, and LinkedIn-only jobs above the recommendation threshold.

## 3. Deduplication and downstream effects (C6, C9, C13)
- One canonical job per opportunity, so there is one Quick Apply package and one application.
- Telegram notifications key on the job, so a second source sends no second notification.
- Master Skills counts jobs, not observations, so duplicates do not inflate skill frequencies.
- Distinct requisitions with the same title, different terms, or several locations go to `review`, not `attach`.

## 4. Tests
- `lib/jobs/linkedin/linkedin.test.ts` (18):
  - parsing (alerts, links, Easy Apply, tracking parameters, caps);
  - locations, terms, methods;
  - all decide outcomes, including same-title distinct requisitions, term conflicts, reposts and multiple locations;
  - search links.
- `tests/db/linkedin-discovery.db.test.ts` (6):
  - LinkedIn-only job created;
  - cross-source attach (one job, two observations);
  - idempotent re-ingest;
  - review instead of merge;
  - flag gate and dry run;
  - coverage counts.
- Repository parity and the render route tests were updated.

## 5. Limitations
- **Not calibrated against a real alert email.** The parser follows the documented and observed structure, but the first real sample may need adjusting. Run the import script in dry-run mode on one `.eml` first.
- LinkedIn-only jobs (no employer link) never expire automatically. The owner closes them, or a later employer link takes over.
- No dedicated test yet covers the closure exclusion in sync and revalidate (the code paths are small and type-checked).
- Unattended runs still need a scheduled email import; until then the owner pastes links or runs the script.
- No coverage baseline was measured. That needs the migration and two weeks of alerts. Then compare LinkedIn-only relevant jobs against employer-board jobs over the same window, and add the missing employer boards found that way to normal discovery.
- Egress: one narrow candidate query per import batch plus targeted upserts. There is no polling and no rebuild of the recommendation workspace.

## 6. Rollout
1. Apply the two migrations, after the owner's approval and a backup.
2. Create the alerts from the generated links.
3. Run a dry-run import on one real alert email and check its parsing.
4. Set `PROREZ_LINKEDIN_DISCOVERY=on`.

Rollback: unset the flag. The observations stay, and the jobs stay canonical.

---

# C16–C22: ATS discovery coverage audit and self-improving source discovery (2026-12-18)

Status: `[V]` audit against production data (read-only queries) plus 6 public Workday listing requests; code `[V]` offline, **uncommitted**. The Workday and bot-challenge fixes take effect for **every** board sync once committed and the worker restarts (no flag). The LinkedIn diagnosis runs only inside LinkedIn ingestion, so it stays behind `PROREZ_LINKEDIN_DISCOVERY`. No migration. 0 model calls.

## 1. Audit findings (traced from the source response to the Jobs page)
| # | Finding | Evidence | Reason code | Fixed |
|---|---|---|---|---|
| F1 | **10 of 11 Workday boards have read nothing since 2026-12-06.** Workday's Cloudflare front returns HTTP 429 with `cf-mitigated: challenge` (a bot challenge, not a rate limit). ProRez labelled it `rate_limited` and retried with backoff about 4 times a day with no alert. 7 of the 10 boards have never succeeded (they were registered on or after Dec 6). Lumentum (~280 postings) and Phreesia had worked until Dec 5. Only Capital One (wd12) is not challenged. | `board_sync_runs` history; 2 diagnostic requests (both 429, `server: cloudflare`, `cf-mitigated: challenge`) | SOURCE_UNAVAILABLE | **Reported correctly:** new error code `bot_challenge`, retried at most once a day, counted as "blocked" in source health, explained in the board error. **Not bypassed** (project rule: no bot-protection workarounds). Any LinkedIn → Workday job on these tenants is therefore missed for an external reason that ProRez cannot fix by itself. |
| F2 | **Large Workday tenants can never be read completely.** Workday caps `total` at 2,000 and the page budget is 100 pages. Capital One (2,034 postings, about 61 in Canada) used 161 requests per sync, never had a complete snapshot, and stopped at posting 2,000. | 30+ `partial/incomplete` runs | PAGINATION_INCOMPLETE | **Canada facet:** when the unfiltered listing is over budget, the adapter lists the site's own Canadian location facet (country facet preferred, else Canadian values of a location facet). Live check: Capital One took **5 requests instead of ~161**, listed all 61 Toronto postings and 9 eligible internships. The run stays marked incomplete, so a filtered listing never closes anything. |
| F3 | **Detail-request starvation.** Workday fetches at most 60 details per sync, and the five hosted adapters share the same ordering. Postings filtered out on every sync (senior titles, non-Canadian) never get an observation, so they count as "not enriched" forever and take the capped slots each time. A qualifying posting listed only as "N Locations" (location known only from its detail) could be filtered out by location indefinitely. | code (`workday.ts`, `hosted.ts enrichmentOrder`) | LOCATION_FILTER_EXCLUDED (false) | Detail order is now: titles that can qualify (`titleMayQualify`), then not enriched, then likely Canadian. Applied to Workday, Avature, Taleo, BambooHR and iCIMS (SuccessFactors sitemaps have no titles). |
| F4 | Multiple career sites per tenant are already separate identities (`workday.wd5/workday` and `workday_early_career` are both registered), but nothing reported when a LinkedIn job pointed to an unmonitored site of a monitored tenant. | `employer_boards` | CAREER_SITE_NOT_MONITORED | The diagnosis looks up sibling sites by tenant and by employer name. |
| F5 | Other providers: 13 SmartRecruiters boards are refused by robots.txt (respected, correct); 3 Lever boards fail because `robots.txt` for api.lever.co was unreachable; 6 boards stop at page or posting caps (Capital One plus 1 Lever and 4 SmartRecruiters); 11 boards return 404 (7 Greenhouse, 2 Ashby, 2 Lever). 36 of 363 enabled boards have had no successful sync for more than 3 days. | `employer_boards` | SOURCE_UNAVAILABLE / PAGINATION_INCOMPLETE | Reported here; not changed (Lever and SmartRecruiters caps are follow-ups). |
| F6 | Checked and found working: Workday URL and tenant normalization, locale handling, the posting id (lowercase slug plus requisition), duplicate collapse across locales, pacing and robots.txt, completeness gates (absences are reconciled only after complete snapshots), reposts reopening jobs, LinkedIn-created jobs carrying the ATS identity so a later board sync attaches to the same job. | unit, DB tests | n/a | n/a |

## 2. Reason codes and diagnostics (C17, C19): `lib/jobs/coverage/diagnose.ts`
- The codes are the brief's list plus `FOUND`. Each is grouped by area: source coverage, scraper, downstream or unknown.
- **Facts** (≤6 indexed lookups, read-only): job by ATS identity or canonical URL; board by identity; the latest run's entry for this one posting (only that entry leaves the database); sibling sites; discovery candidate.
- **Precedence:**
  1. found: closed / merged into a mismatched job / no profile match;
  2. unrecognised or unsupported ATS;
  3. site not monitored (employer or career site);
  4. site disabled or unavailable since before the sighting;
  5. filter recorded by the last run;
  6. filter predicted from the reference's own title and location, using the same classifiers as board sync and flagged `predicted`;
  7. incomplete listing;
  8. sync older than the sighting (delay);
  9. a complete later sync did not list it.
- **LinkedIn ingestion:** every LinkedIn job with a verified employer link is diagnosed before it is imported. The result is kept in the LinkedIn observation payload (no migration), shown per job in the import preview, and counted on `/jobs/linkedin` → "Why boards missed them".

## 3. Self-improving discovery (C18)
When the diagnosis is `EMPLOYER_NOT_MONITORED` or `CAREER_SITE_NOT_MONITORED` and the provider has an adapter, the career site goes to the **existing** discovery workflow:
- `upsertCandidate`, with source `manual` and evidence `routed_to_ats` (`dedupeKey linkedin|<id>`).
- Verification then runs as usual:
  - enumeration is tested with the existing adapter, and an equivalent registered board is linked;
  - registration is automatic only when the employer's own site proves ownership; otherwise the candidate goes to `pending_review`;
  - bounded batches; the board's normal schedule then provides incremental sync.

It is idempotent (one candidate per site, evidence per LinkedIn job). There is no recursion and no crawling: only the one site named by the link is proposed. A rejected candidate is not proposed again. A challenged Workday site fails verification honestly.

## 4. Recall benchmark (C20)
- `lib/jobs/coverage/benchmark.ts` with `scripts/linkedin/coverage-benchmark.ts <reference.json> [--out …]` (read-only).
- References: employer, title, verified ATS URL, requisition id, location, seen and posted dates, and owner-confirmed availability. They are stored under the git-ignored `benchmarks/discovery-coverage/inputs/`.
- Metrics: discovery recall, employer and career-site coverage, ingestion success, incorrect-filtering, incorrect-deduplication and recommendation-filtered rates, incremental opportunities, discovery latency, source reliability, and reasons by area.
- Raw job counts are not used.
- **Not run:** no reference sample exists yet. It needs about 20–30 LinkedIn Workday jobs collected by the owner. Expected result on today's data: most Workday references will be `SOURCE_UNAVAILABLE` (F1).

## 5. Tests (C21)
- `lib/jobs/coverage/coverage.test.ts` (14):
  - listings past the 2,000 cap through the facet;
  - country facet preferred; fallback; small boards unchanged;
  - multi-page filtered listings; starvation; identical titles with distinct requisitions;
  - shared hosted ordering;
  - bot-challenge detection, transport mapping and scheduling;
  - every reason code; helpers; benchmark metrics.
- `tests/db/discovery-coverage.db.test.ts` (5):
  - an unmonitored employer is proposed once (idempotent across jobs and re-imports);
  - dry run writes nothing;
  - sibling site detected;
  - bot-challenged site reported as `SOURCE_UNAVAILABLE`;
  - a filter recorded by a run is read from its details;
  - a later sync of the proposed site attaches to the LinkedIn-created job (one canonical job).
- Existing Workday, ATS, careers and discovery suites: unchanged and passing.

## 6. Cost and egress
- **AI:** none. Identification, pagination, normalization and diagnosis are deterministic.
- **Workday traffic:** Capital One drops from ~161 to ~5 requests per sync. Challenged boards drop from ~4 runs a day to 1, and each run makes one request.
- **Database:** fewer failed-run rows. The diagnosis adds ≤6 small queries per LinkedIn item that has an employer link, at import time only (≤50 items). There is no polling and no full scan.

## 7. Remaining gaps and owner decisions
- **F1 is outside ProRez's control.** Permitted options:
  1. Owner-assisted: LinkedIn alert or pasted links with the employer link. The job is created and attached once a board becomes readable.
  2. The employer's own careers page or a non-Workday feed, if one exists (checked per employer).
  3. Leave the boards on the once-a-day probe.
  - Not permitted: browser impersonation, solving challenges, or reusing cookies.
- Lever 2,000-posting and SmartRecruiters 10-page caps are not yet addressed (both reported as `PAGINATION_INCOMPLETE`).
- The diagnosis reads only the latest run's ≤200 detail entries. For older or larger runs it falls back to the `predicted` filter result.
