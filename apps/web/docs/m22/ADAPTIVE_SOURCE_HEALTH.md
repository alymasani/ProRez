# Adaptive source health and traffic policy (Workday first)

Status, 2026-12-19:
- `[V]` Offline only: unit and DB tests with simulated time.
- Committed 2026-12-20, behind `PROREZ_SOURCE_GOVERNOR` (unset, so off).
- Migration `20270201000000_source_health` is not applied to production.
- No live Workday request and no model call were made for this work.

The C16 discovery fixes this builds on are committed separately as `94e231c`:
- bot-challenge classification;
- the Canada facet for Workday sites over the 2,000-posting cap;
- qualifying-title detail priority.

## 1. What it does

A provider with a traffic policy is **governed**. Only Workday has one; the registry is `DEFAULT_TRAFFIC_POLICIES`.

| Rule | Workday default | Where it is enforced |
|---|---|---|
| Scheduled syncs per healthy source | 2 a day, at fixed slots 12 h apart. Each source has its own offset from 00:00 UTC, so 11 sources spread over the day | `staggeredSlot`, `nextScheduledSlot` |
| Concurrency | 1 sync across every process (worker and web "Sync now"), through a lease row | `acquireSlot` / `releaseSlot` (`source_traffic`) |
| Request rate | ≥ 1 s between any two Workday requests, across sources and across syncs. The last request time is stored | `governTransport` |
| Daily budget | 600 requests per UTC day. Pagination, detail pages, robots.txt, every retry attempt and manual syncs all count. A sync does not start with less left than its previous sync used | `acquireSlot`, `governTransport` |
| Retry-After | Waited out in the request if ≤ 30 s. Otherwise the sync stops and the next one is scheduled no earlier than the Retry-After | `withRetries` inside the pacing; `nextSourceHealth` floor |
| Access challenge | The sync stops at the first challenge: no retry and no further request in that sync | `governTransport` (stop set), Workday detail loop |
| Detail requests | Only for titles that can pass the employment filter, at most 20 per sync (3 when recovering) | `limits.detailScope = "qualifying"` |
| Persistence | Health, cooldowns, budget, slot and last request time live in PostgreSQL. The slots come from the board id. A restart changes nothing | `source_health`, `source_traffic` |

Code:
- `lib/ats/source-policy.ts`: pure rules and configuration.
- `lib/ats/source-governor.ts`: database slot and budget, paced transport, health rows, Resume.
- `lib/ats/sync.ts`: the health gate before claiming a run, governed transport and limits, and the health transition in `finish`.
- `lib/monitoring/source-traffic.ts` and `components/boards/governed-sources.tsx`: the dashboard.

Separation: discovery doesn't import M21, Resume Studio or AI code. No AI call is involved.

## 2. State transitions (`nextSourceHealth`)

Every failure is classified first (`classifyHealthOutcome`):
- **challenge:** `bot_challenge`.
- **access_denied:** HTTP 401/403, or `blocked_host`, which covers robots.txt and the network policy.
- **rate_limited:** 429.
- **transient:** network errors, timeouts, 5xx and unexpected errors.
- **parse:** an invalid or oversized response.
- **config:** 404 or an invalid identifier.
- **budget:** ProRez's own budget ran out.
- **neutral:** the sync was cancelled.

A run that succeeds is **success**, or **empty** if it listed no postings.

| From | Outcome | To | Next automatic sync |
|---|---|---|---|
| HEALTHY | success | HEALTHY | next slot (12 h apart) |
| HEALTHY | transient / parse / 429, 1st | HEALTHY | 30 min, doubling; Retry-After is a floor |
| HEALTHY | same, 2nd in a row | DEGRADED | backoff, capped at 24 h |
| DEGRADED | success | HEALTHY | next 12 h slot |
| DEGRADED | failures | DEGRADED | backoff, capped at 24 h |
| any automatic state | challenge | BLOCKED | after a 72 h cooldown, then 144 h, 288 h (cap 14 d). Probes are spread over an hour |
| any state | challenge, 3rd since last HEALTHY | MANUAL_ONLY | none |
| any state | access_denied / config | MANUAL_ONLY | none (never retried automatically) |
| BLOCKED, cooldown over | success | RECOVERING (1 of 2) | next 24 h slot, limited (2 listing pages, 3 details) |
| BLOCKED, cooldown over | ordinary failure | RECOVERING | 24 h |
| RECOVERING | success, 2nd | HEALTHY (challenge count reset) | next 12 h slot |
| RECOVERING / BLOCKED probe | empty | RECOVERING (does not count as a success) | 24 h slot |
| RECOVERING | challenge | BLOCKED with a longer cooldown | cooldown |
| MANUAL_ONLY | owner clicks Resume | RECOVERING | now: one limited probe |
| any state | budget | unchanged | after the UTC reset, spread over 3 h |
| any state | neutral | unchanged | 30 min (none if MANUAL_ONLY) |

Manual "Sync now":
- Refused during a cooldown, so a challenged source isn't probed early by hand.
- Refused while another Workday sync holds the slot.
- Refused when the budget is used up.
- Allowed for a MANUAL_ONLY source.
- Resume doesn't shorten a cooldown.

Turning the policy on: a board with no `source_health` row starts HEALTHY. The exception is a board already failing on a challenge, meaning `bot_challenge`, or `rate_limited` at least 3 times in a row (the old label for a challenge). That board starts BLOCKED with a fresh 72 h cooldown and gets no probe.

Every threshold is configurable:
- `PROREZ_SOURCE_BLOCKED_COOLDOWN_HOURS`, `_MAX_COOLDOWN_HOURS`, `_MANUAL_ONLY_AFTER_BLOCKS`, `_DEGRADE_AFTER_FAILURES`, `_RECOVER_AFTER_SUCCESSES`, `_RETRY_BASE_MINUTES`;
- `PROREZ_WORKDAY_SYNCS_PER_DAY` (1–4), `PROREZ_WORKDAY_MIN_REQUEST_GAP_MS` (≥ 1000), `PROREZ_WORKDAY_DAILY_REQUEST_BUDGET`.

Invalid values stop the worker at start-up.

What this doesn't assume: that our request volume caused the December 6 blocks. The policy is built so the next two weeks give evidence either way (§6).

## 3. Request volume, previous and projected

Measured in production on 2026-12-19 with read-only queries:
- 4,518 counted Workday requests in the last 7 days, about **645 a day**. Almost all of them were Capital One: about 161 pages per sync, 4 syncs a day.
- About 25–45 failed runs a day on the 10 challenged sources. These record no request count, and each one sent at least robots.txt plus one or more attempts; a 429 was retried up to 3 times in the request.
- Before the block: 996 requests on 2026-12-05 and 1,648 on 2026-12-01.
- Requests per successful sync: Capital One 161, Wolters Kluwer 86, Lumentum 76 (60 of them detail pages), Phreesia 9.

| Scenario | Requests per day |
|---|---|
| Before C16 (measured, last 7 days) | ~645 counted + ~100–200 uncounted failed attempts |
| C16 only (committed; takes effect after a worker restart) | Capital One listing drops from 161 to 5 requests per sync. Details are still up to 60 per sync at 4 syncs a day, so not measured; roughly 250–300 |
| **Governor on, today's states** (10 challenged → BLOCKED) | Capital One 2 × ~16 ≈ **30–35**, then at most one limited probe (≤ 6 requests) per challenged source per cooldown: **≤ 50** |
| Governor on, all 11 sources healthy (estimate) | ~16–31 per sync for the measured sources, ~20 assumed for the 7 that never synced: **~425** |
| Hard ceiling | **600** (the budget). Syncs that don't fit wait for the next UTC day |

Database load drops too:
- Workday sync runs fall from about 45 a day to about 2 a day plus probes.
- Each governed sync adds two small writes (slot and health).
- The dashboard adds three bounded queries, over governed boards only, and only while the flag is on.

## 4. Manual discovery fallback

**Kept unchanged:**
- LinkedIn alert import, behind `PROREZ_LINKEDIN_DISCOVERY`.
- Pasted job links.

When a LinkedIn or pasted job points to a blocked Workday site, the job is created at once. It attaches to that site's postings if the site becomes readable later.

**Designed, not implemented: user-initiated Chrome page import**
- **Trigger:** you click "Import jobs on this page" in the existing ProRez extension, on a careers page you opened yourself. It never runs on a schedule, in the background, or on pages you didn't open.
- **Access:** `activeTab` on that click and a one-off `chrome.scripting.executeScript`. No new host permission. The extension sends no request to the employer site and reads no cookies.
- **What it reads:** only what is already rendered:
  - Workday listing rows: `[data-automation-id="jobTitle"]` links, location text and posted-on text;
  - on a job page, its JSON-LD `JobPosting`;
  - elsewhere, links that `recognizeAtsUrl` recognises.

  No scrolling, clicking or paging. To import more, you page manually and click again; the import is idempotent.
- **Path:** an extension request to a new authenticated endpoint, `POST /api/extension/page-import`, using the extension pairing that already exists. The payload is the page URL and up to 200 items `{url, title, locationText, postedOn}`, capped at 100 KB.
- **Server side:**
  - validate each URL with `recognizeAtsUrl` / `detectAtsPosting`;
  - apply the same location and employment filters as board sync (`normalizePosting`);
  - ingest with the same identity `(provider, board token, posting id)`, so a later board sync attaches to the job instead of duplicating it;
  - record the source as a page import;
  - if the page's career site isn't registered, propose it through the existing discovery-candidate path (as LinkedIn does).
  - The server never fetches a page from the blocked site. Descriptions come from a job page you import, or from the board once it recovers.
- **Tests to write:**
  - saved Workday listing and detail HTML fixtures;
  - idempotency;
  - filters;
  - the 200-item and 100 KB caps;
  - refusal without a valid pairing.

## 5. Tests (offline)

**Unit, `lib/ats/source-policy.test.ts` (29):**
- configuration and validation;
- outcome classification (14 cases);
- staggered slots: fixed per source, the same after a restart, at most 2 in any 24 h, spread across sources;
- every state transition;
- pacing of 1 s, including across syncs;
- retries paced and counted;
- the budget stopping a sync;
- short and long Retry-After;
- stopping on a challenge or a 403;
- a Workday sync that meets a challenge on a detail page sends nothing after it;
- non-qualifying titles getting no detail requests.

**DB, `tests/db/source-health.db.test.ts` (13, real PostgreSQL, simulated clock):**
- healthy scheduling and request recording;
- the 1 s gap across sources;
- non-governed providers untouched;
- challenge → 72 h cooldown → a restarted worker syncs nothing → Sync now refused with no request → limited probe → RECOVERING → HEALTHY;
- a board already challenged when the policy starts is paused without a probe;
- 403 → MANUAL_ONLY → Resume;
- degraded backoff;
- the budget shared between manual and scheduled syncs, refusal, and reset at a new UTC day;
- budget exhaustion mid-sync;
- two workers draining at once never running two Workday syncs;
- Sync now refused while the slot is held, and a crashed holder's slot reclaimed after its lease;
- six concurrent slot claims with exactly one winner;
- the dashboard view;
- Resume not cutting a cooldown short.

The regression results are in the final report.

## 6. Activation (owner) and rollback

**Activation:**
1. Review the commit (local, not pushed; files in §8).
2. Back up the production database. Apply `20270201000000_source_health`; the tables are additive and nothing else reads them.
   - `prisma migrate deploy` also applies any other pending migration. The M22 migrations may still be pending: `20270130000000_autofill_field_mappings` and the two LinkedIn ones.
   - To apply only this one: run its `migration.sql`, then `npx prisma migrate resolve --applied 20270201000000_source_health`.
3. Set `PROREZ_SOURCE_GOVERNOR=workday` for both the worker and `web:cloud`. Leave the defaults otherwise.
4. Restart the single `worker:cloud` and `web:cloud`. The worker logs `source_governor providers=workday budgets=workday=600/day`.
5. On the Boards page: Source health → "Traffic-managed sources" shows the 11 Workday sources. Expect Capital One HEALTHY and the 10 challenged sources BLOCKED with cooldowns about 72 h out.

**Rollback:**
1. Unset `PROREZ_SOURCE_GOVERNOR` and restart both processes. Scheduling returns to the committed C16 behaviour: challenged sources are retried once a day.
2. Sources left MANUAL_ONLY have `next_sync_at = NULL` and stay paused under the old scheduler. Disable and re-enable them on the Boards page, or run:
   `UPDATE employer_boards SET next_sync_at = now() WHERE id IN (SELECT board_id FROM source_health WHERE state = 'manual_only');`
3. Optional: drop the two tables (the SQL is in the migration header). Applications, documents and jobs aren't touched by either direction.

## 7. 14-day monitoring plan (Boards → Source health → Traffic-managed sources)

| Day | Check | Expected |
|---|---|---|
| 0 | After activation | Capital One HEALTHY; 10 BLOCKED with cooldowns about 72 h out; "requests today" well under 600 |
| 1–2 | Daily | Capital One: 2 green days with ~15–35 requests; Workday total ≤ ~50 a day; no strip activity for the BLOCKED sources (no probes) |
| 3–4 | First probes after 72 h | Each challenged source shows one day: green → RECOVERING, or red → BLOCKED for 144 h |
| 4–6 | Second limited sync of recovering sources | RECOVERING → HEALTHY; normal syncs 2 a day from then on |
| 9–10 | Second probes of re-challenged sources | Green → RECOVERING. Red again → MANUAL_ONLY (third challenge) |
| 14 | Decision | Classify each source: HEALTHY (keep), RECOVERING (wait), MANUAL_ONLY (use LinkedIn alerts or pasted links; consider building the page import in §4). Confirm Capital One's eligible jobs match the pre-activation count, and that Workday sync runs and requests per day fell as projected |

**Reading the evidence:**
- **Several sources recover after traffic is reduced:** that supports the volume explanation.
- **None recover:** volume wasn't the cause, or not the only one. The challenge then applies to clients like ours whatever the volume, and those employers move to manual discovery.

In both cases, the decision is made from the dashboard, not by assumption.

## 8. Files

**New:**
- `lib/ats/source-policy.ts`, `lib/ats/source-governor.ts`
- `lib/monitoring/source-traffic.ts`, `components/boards/governed-sources.tsx`
- `prisma/migrations/20270201000000_source_health/`
- `lib/ats/source-policy.test.ts`, `tests/db/source-health.db.test.ts`
- this report

**Changed:**
- `lib/ats/sync.ts`: health gate, governed transport, `finish`.
- `lib/ats/worker.ts` and `scripts/sync-worker.ts`: pass the policies.
- `app/boards/actions.ts`: Sync now passes the policies; new Resume action.
- `lib/ats/http.ts`: `withRetries` exposes `unwrapped`.
- `lib/ats/types.ts`: `detailScope`.
- `lib/ats/providers/workday.ts`: `detailScope`; stop details on a challenge, 401/403 or an exhausted budget.
- `lib/monitoring/health.ts`, `lib/data.ts`, `components/boards/source-health-panel.tsx`: the dashboard section.
- `prisma/schema.prisma`: `SourceHealth`, `SourceTraffic`.
