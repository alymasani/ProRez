# M20 owner actions

Nothing below has been done on production or on live employer sites. Each item needs your explicit go-ahead.

## 1. Production migration: `20270120000000_m20_autofill`

- **Additive only:**
  - 4 new tables with row security enabled and `anon`/`authenticated` access revoked;
  - composite owner FKs and lineage FKs to `applications` and `job_postings`;
  - one new unique index `application_packages(id, user_id)` on the existing table;
  - 4 new `application_event_type` values and CHECK constraints.
- **Rehearsed** on a throwaway loopback DB: deploy, integrity checks, documented rollback, re-deploy (M20_ACCEPTANCE_RESULTS). The rollback cannot remove enum values; they are harmless.
- **Steps:**
  1. Take a backup.
  2. Run `PROREZ_ALLOW_REMOTE_MIGRATIONS=true node --env-file=.env.supabase.local node_modules/prisma/build/index.js migrate deploy`.
  3. Verify with `migrate status`.
- Before the migration, Autofill stays off anyway (see 2), so nothing reaches the missing tables.

## 2. Enable the extension locally (off by default)

Autofill is **off** unless `PROREZ_EXTENSION_IDS` lists the extension: the API answers 404 `disabled`, no pairing codes can be created, and the settings pages say it is off.

1. After the migration, set `PROREZ_EXTENSION_IDS=bckkegajekbejppafailgbclppmfmbnl` in `.env.supabase.local` (the development ID from the public key in `extension/dev-key.json`) and restart `npm run web:cloud`.
2. Build: `npm run extension:build -- --backend http://127.0.0.1:3000`. Output goes to `extension/dist/` (git-ignored).
3. In Chrome or Edge, go to Extensions, turn on Developer mode, choose "Load unpacked", and select `apps/web/extension/dist`.
4. In ProRez, open Settings, then "ProRez Autofill extension", then "Create pairing code". Paste the code into the side panel.

## 3. Wave 1 Stage 1: live scan-only inspection: **done 2026-12-13** (approved hash `aae5ea64e0095e82`)

Results, defects found and fixes: `M20_ACCEPTANCE_RESULTS.md` § Stage 1. All six postings were reachable. The history below is kept for reference.

ProRez's relevant jobs: Greenhouse 38, Ashby 14, Lever 13 (65 of 74). SmartRecruiters 7 and Workday 2 are Wave 2.

**Ready offline (2026-12-12).** `scripts/m20/stage1-scan.mts` needs no production migration, extension session, database or candidate data.
- It loads each page in Playwright Chromium and evaluates the extension's own scanner (`extension/src/stage1/inspect.ts`) in every frame.
- It plans fills against a synthetic identity.
- It aborts every request that is not GET or HEAD, and blocks page service workers.
- It never types, clicks, uploads or submits.
- Offline test: `npm run test:e2e:stage1` covers Lever-, Ashby-, multi-step- and iframe-style fixtures (5/5 pass).

**Proposed list (2026-12-13, for your approval).** These come from active, relevant jobs on the Wave 1 hosts, all seen in the last sync, with no application started. Company-site embeds are excluded.

| Provider | Employer and role | Application page |
|---|---|---|
| Greenhouse | AON3D, Software Developer Intern | https://job-boards.greenhouse.io/aon3d/jobs/4504702009 |
| Greenhouse | PlayStation (Waterloo Co-op), Software Developer in Test Co-op | https://job-boards.greenhouse.io/waterloocoop/jobs/6230308004 |
| Ashby | Rivian–VW, Software Engineering Intern, Vehicle Controls | https://jobs.ashbyhq.com/rivianvw.tech/a4e49f0a-7e3c-40b1-95a1-28fd907526d0/application |
| Ashby | Feathery, Full Stack Engineer, Early Career | https://jobs.ashbyhq.com/feathery/0814d62d-2742-454a-b8f4-7e302fdf5a24/application |
| Lever | Magnet Forensics, Software Developer Co-op (Winter 2027) | https://jobs.lever.co/magnetforensics/6eba87dc-f110-47b2-8015-31311ca60f52/apply |
| Lever | EQ Bank, Intern, Software Engineer (Winter 2027) | https://jobs.lever.co/eqbank/c924506b-22ad-4906-aea5-61d9b79163f3/apply |

- The list is in the git-ignored `docs/m20/private/stage1/urls.json`.
- Its approval hash, computed offline with no network access, is **`aae5ea64e0095e82`**.
- Alternates: DoorDash Canada SWE Intern (Greenhouse; you have an application workspace for it), BIS Safety Junior Data Analyst (Lever).
- To change the list, edit the file and run `plan` again; the hash will change.
- Greenhouse embeds on company sites are refused by the script: it accepts only the four Wave 1 ATS hosts. An embed needs its own approval and a one-line host change.

**Steps**
1. `node node_modules/tsx/dist/cli.mjs scripts/m20/stage1-scan.mts plan urls.json` prints the list's approval hash, without any network access.
2. You approve that hash.
3. `PROREZ_M20_STAGE1_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/m20/stage1-scan.mts run urls.json`. It refuses to run without the matching hash.

**Allowed:** loading the public page (GET) and reading field descriptors.

**Not allowed:** typing, selecting, attaching, clicking, creating accounts, submitting or sending any data. A CAPTCHA or bot wall ends the check for that posting, with no workaround.

**Recorded per posting:** in the git-ignored `docs/m20/private/stage1/<time>/scan.json` and `matrix.md`.
- Provider, and field counts by control.
- Required versus optional fields.
- Planned kinds (fill, document, sensitive, abstain, manual) for the synthetic identity.
- Unsupported controls with reasons.
- Excluded controls (honeypot, auth, captcha, hidden).
- Multi-step signals, embedded frames and form fields found only in child frames.
- Blocked write requests and errors.

Only aggregate counts go into the repository.

## 4. Wave 1 Stage 2: live fill-and-attach (separate authorization) `[PEND]`

**Offline readiness, done 2026-12-14** `[V]`:
- `npm run test:e2e:extension`: 10/10, including the new `e2e-extension/stage2.spec.ts`.
- Through the real extension and backend, against a synthetic page that reproduces every Stage 1 live pattern:
  - consent, attestations and Yes/No buttons are never filled;
  - CSS-only required markers are read;
  - the owner, not ProRez, advances to the second step, and a rescan fills it;
  - stop and restart work;
  - pause and resume across a navigation keep the same approved résumé;
  - 0 submits and 0 employer writes.
- The vertical slice already covers the exact-bytes PDF attach, the submit guard, Answer Bank learning and scope, a service-worker restart and approval withdrawal (`autofill.spec.ts`, `adversarial.spec.ts`, `tests/db/m20-autofill.db.test.ts`).

**Live Stage 2 plan, for approval. Nothing has run.**

1. **Prerequisites:**
   - the production migration `20270120000000_m20_autofill` (§1);
   - `PROREZ_EXTENSION_IDS` set (§2);
   - one Wave 1 posting per provider that **you intend to apply to anyway**, each with an **approved** package (approve it in ProRez first; no new generation is needed if one exists).
2. **What you approve per posting** (I list it before running, with an approval hash like Stage 1):
   - the exact URL;
   - every field that would be filled, with which of your profile values (name, email, phone, location, LinkedIn, school, and confirmed Answer Bank answers);
   - the approved résumé (and letter) artifact id, version and file SHA-256.
3. **Disclosure warning:**
   - Filling and attaching happen in **your** Chrome with the paired extension.
   - Greenhouse, Lever and Ashby may upload the file **as soon as it is attached**, and some pages autosave typed values.
   - That discloses the data to the employer **before** any submission. The submit guard blocks form submission, not the page's own uploads or autosaves.
4. **Run:** you open the posting and press Start, Fill and Attach in the side panel. I observe the panel's report (statuses only) and the session telemetry. Sensitive, consent, attestation, custom and unsupported fields are left to you.
5. **Stop without submitting:** close the tab, or submit yourself only if you really want to apply. ProRez records a submission only when you confirm it.
6. **Stop conditions:** any wrong fill, any field filled that was planned as abstain, sensitive or manual, any submit attempt, or a CAPTCHA or sign-in wall. When any of these happens, the session is stopped and the defect is fixed offline first.

## 5. Later approvals (not needed for M20A/B)

- **M20C:** use of the existing Codex Sol Medium provider for AI answer drafts. Synthetic data first.
- **M20D:** Tailscale Serve evaluation. No Serve, Funnel, tunnels or firewall changes without approval.
- **Push** to GitHub, when you ask for it. (M20A/B was committed locally on 2026-12-12 as `baab332`.)
