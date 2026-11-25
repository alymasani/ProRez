# Canadian career source rollout

## November 23, 2026 import report

The attached JSON and directory both account for 387 URLs and 383 employer or portal labels. The JSON supplied the import records. The directory supplied the category and geography totals used to cross-check the report. The flat CSV export was absent from the supplied files. CSV support was tested with fixtures.

The preflight compared all identities against the configured local development registry before staging. Five boards matched existing records: Cohere, Fellow AI, Ground News, Mechanical Orchard and StackAdapt. The [source report](canadian-career-source-report-2026-11-23.json) lists every input row and its disposition.

| Disposition | Sources | In the discovery queue or registry |
|---|---:|---:|
| Pending ownership and access evidence | 223 | 223 |
| No approved integration path in this rollout | 134 | 91 |
| Link-only portal pending separate policy review | 25 | 0 |
| Existing registered board | 5 | 5 |
| Duplicate, bad URL or parse failure | 0 | 0 |
| **Total** | **387** | **319** |

The local apply added 295 review candidates and recorded 319 research observations, including observations for 24 existing candidates. A second apply added zero candidates. Both runs registered zero boards and updated zero board settings. The 68 links without a registry candidate are searchable in Board discovery under Link only and remain in the source report. The importer attached research observations to existing discovery candidates while preserving their status, metadata and independent provenance.

No source received a polling approval. The approved, inserted, blocked-by-terms and no-eligible-jobs counts are all zero. Access remains unresolved for the 382 sources that do not already match a registered board. The importer verified zero live catalogues. Eligible job counts are unknown. Research notes and career-page snapshots are evidence for review, and only a successful authorized catalogue check contributes to live coverage.

## Calgary and Alberta evidence

The directory has 58 Calgary entries and 13 from elsewhere in Alberta. The other categories are 281 Canada-wide, 10 international employers with Canadian hiring, 11 aggregators and 14 government or university entries.

| Employer | Evidence observed | Open question |
|---|---|---|
| Neo Financial | The [official careers page](https://www.neofinancial.com/company/careers) links to [careers.neofinancial.com](https://careers.neofinancial.com/), which resolves to the [Neo Financial Ashby board](https://jobs.ashbyhq.com/neofinancial). Observed November 23, 2026. | Authorization to poll and retain postings. Ashby documents an [opt-in feed for ingestion partners](https://developers.ashbyhq.com/docs/dedicated-partner-job-feeds). |
| Garmin Canada | An [official Cochrane embedded software posting](https://careers.garmin.com/jobs/18685?lang=en-us&previousLocale=en-US) describes work across experience levels. | Confirm early-career eligibility and an approved source that exposes complete postings. The manifest URL identifies a single job. |
| Pason | Its [official student page](https://pason.com/careers/interns-and-students/) describes Calgary software internships and co-ops. | Confirm a current opening and approved catalogue access. |
| Helcim | Its [official careers page](https://www.helcim.com/careers/) describes junior hiring and software development in Calgary. | Confirm a current opening and an approved automated interface. |
| Benevity | Its [official careers page](https://benevity.com/join-the-team) publishes openings. | Prove the exact manifest Ashby tenant and obtain access evidence. |
| Blackline Safety | Its [official careers page](https://www.blacklinesafety.com/careers) publishes job information. | Confirm the Workable tenant and an approved interface. |
| Jobber | Its [official careers page](https://www.getjobber.com/about/careers/) shows software openings, including intermediate and senior roles. | Confirm the exact Ashby tenant and a current early-career posting under approved access. |

The approved-feed report ranks Calgary and other Alberta jobs first and counts Cochrane, Edmonton, other Alberta, Canadian remote and the rest of Canada. It records internship, co-op, new-grad and junior categories, exclusion reasons and description length. The Jobs sort menu also offers **Calgary & Alberta first**.

## Integration

| Area | Existing implementation used |
|---|---|
| Candidate records and provenance | `DiscoveryCandidate` and `DiscoveryEvidence` in `prisma/schema.prisma`, `upsertCandidate` and `recordEvidence` in `lib/discovery/candidates.ts`, and the Boards discovery panel. |
| Company and board identity | Verified-domain unique key on `Company`. Unique provider and board token and a separate unique URL on `EmployerBoard`. Transactional `registerCandidate` in `lib/discovery/register.ts`. |
| Milestones 3C, 3D and 3E | `lib/discovery/run.ts` and `verify.ts` keep the ordinary search and verification lanes. `lib/careers/importer.ts` is the existing career URL importer. Manifest candidates support manual approval after a public feed or listing check. Ownership and access evidence is optional for manual approval. |
| Providers | `lib/ats/registry.ts` wires Greenhouse, Lever, Ashby, SmartRecruiters, Workday, the generic importer, BambooHR, Taleo, SuccessFactors, Avature and iCIMS. This rollout admits approved boards on the first four adapters, using their published read-only APIs. |
| Worker and matching | The Milestone 3B worker calls `syncBoard`. The existing observations, snapshots, URL and job deduplication and profile reevaluation handle ingestion. `lib/ats/manifest-postings.ts` adds the Canadian early-career software and usable-description gates for approved manifest boards. |
| Job detail | The existing description component renders complete provider text, including duties and qualifications. Ashby compensation and exact Ashby and Lever application links are retained in the provider metadata when available. The existing salary display continues to use its normalized salary fields. |

Provider documentation: [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html), [Lever Postings API](https://github.com/lever/postings-api), [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api), [SmartRecruiters Posting API](https://developers.smartrecruiters.com/docs/posting-api).

Workday and hosted ATS variants without a supported public import route stay in review for this rollout. Workable and Jobvite have no adapter in the current registry. The existing Workday browser CXS adapter was left out of manifest admission. Aggregators and government or university portals stay link-only until their individual feed and access policy is established. The importer retains marketing pages as separate research entries. It only treats URLs as aliases when a canonical provider target can be established, such as a board URL and a posting on that same board. Different career sites and tenants are kept separate. The current registry's provider/token unique key can collide for two different Lever regions that share the same token. A collision remains in review.

No migration or worker environment changes are required. Manual approval uses the existing board schedule. Approval with cited evidence uses the reviewed minimum polling interval and request cap, and the first scheduled sync waits one interval after admission. Both manual and scheduled requests respect that interval and provider retry windows. The adapter wrapper checks robots rules for API requests and paces page requests within the approved budget. The worker applies its existing global and per-provider concurrency settings and complete-snapshot closure policy. Posting-page revalidation is bypassed for these boards because reviewed permission applies to the API.

## Approve from Employer boards

In **Board discovery**, search for an employer or board URL. Results are paginated across the full queue and include company pages that need another extraction check. Select **Approve** to check the public feed or careers page and register it on the normal sync schedule. Use **All** to also include previously rejected or registered candidates. **Link only** shows manifest entries that do not have a registry candidate.

The **Add optional ownership and access evidence** form is available on supported ATS candidates. It checks that the official employer page links to the exact board and records the cited permission and chosen limits. Public company pages can be approved before their first sync. Sync attempts extraction separately and reports zero readable jobs or an access error in the board history. The queue also exposes eligible directory entries before staging. Portals without a compatible public source remain available as links.

## Commands

From `apps/web`:

```sh
npm run discovery -- career-manifest <manifest.json> --dry-run --with-registry
npm run discovery -- career-manifest <manifest.json> --apply
npm run discovery -- career-manifest <manifest.json> --verify-only --with-registry --reviews <reviews.json> --limit 3
npm run discovery -- career-manifest <manifest.json> --apply --approved-only --reviews <reviews.json> --limit 3
```

Dry run is the default and sends no outbound website or provider requests. `--with-registry` reads local database matches. Plain `--apply` stages research and sends no website or provider requests. Verification checks only entries with a separate trusted review file, starting with higher manifest priorities. `--limit` defaults to 5, with a maximum of 25. Use `--offset` to advance through the ordered review batch. Each command prints a JSON report for all input rows.

For each approved review, supply `sourceId`, `reviewer`, `reviewedAt` (ISO timestamp), `access: "approved"`, `policyEvidenceUrls`, `accessBasis`, independently verified `officialDomain`, `officialCareersUrl`, exact `canonicalBoardUrl`, `minPollMinutes` and `maxRequestsPerSync`. The access basis should cover the exact interface, storage of full job text, eligibility for employer or partner use, and the employer proof page. A blocked review uses the common identity, reviewer, timestamp and policy fields with `access: "blocked"`. Research URLs and provenance from a directory do not act as review inputs.

In an approved batch, ProRez checks the employer page with its robots-aware, DNS-vetted fetcher. The employer page must link or redirect to the exact board before the adapter runs. Cross-domain intermediary redirects, incomplete catalogues and postings without usable HTTPS URLs or descriptions prevent promotion under the applicable checks. An empty, complete catalogue can still be scheduled after ownership and access pass. The CLI records attempted checks and retry times for previously staged candidates when running with `--apply --approved-only`. A live canary can use Neo Financial once access evidence is established. No authorized live canary was available for this rollout.

## Verification

| Command from `apps/web` | Result |
|---|---|
| `npm run lint` | Passed. |
| `npx tsc --noEmit --incremental false` | Passed. |
| `npm test -- --reporter=dot` | 410 passed. The initial sandboxed run blocked loopback access for two browser egress tests. The full rerun passed with loopback access. |
| `npm run test:db` | 156 passed against disposable PostgreSQL. The fixture canary stages twice, checks the manual and automatic approval gates, registers concurrently, drains the existing worker, checks the saved description and verifies that a rerun preserves the board and job. |
| `npm run test:e2e:db -- e2e/job-description.spec.ts e2e/discovery.spec.ts --project=desktop` | Three passed and two fixture-mode tests skipped by design. |
| `npm run build` | Passed. Initial Turbopack attempts encountered a sandbox port restriction. |
| `npm run build -- --webpack` | Passed as an alternative while diagnosing the port restriction. |

The Postgres suites emitted the driver’s deprecation warning for overlapping `client.query()` calls. The worker and browser tests used fixtures. Live verification remains open pending source-specific access evidence.
