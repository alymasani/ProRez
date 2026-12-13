# M20 owner actions

Nothing below has been done. Each item needs your explicit go-ahead.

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

## 3. Wave 1 Stage 1: live scan-only inspection (needs your go-ahead on the posting list)

ProRez's relevant jobs: Greenhouse 38, Ashby 14, Lever 13 (65 of 74); SmartRecruiters 7 and Workday 2 are Wave 2.

- **Scope:** 2 Greenhouse, 2 Ashby, 2 Lever public postings that you choose (or I pick from your relevant jobs and list them for you first). Include one Greenhouse embed on a company site if one exists.
- **How, without the production migration:** the local e2e server on the disposable `prorez_e2e` database with the synthetic person (no real data), a synthetic package bound to each posting's identity, the development extension in Playwright Chromium, then **Scan only**. The seed and harness currently build Greenhouse URLs only; Ashby and Lever need a small generalisation first.
- **Allowed:** loading the public page (GET) and reading field descriptors in the browser.
- **Not allowed:** typing, selecting, attaching, clicking any button, creating accounts, submitting, sending any personal data. CAPTCHA or bot walls end the check for that posting (no workaround).
- **Recorded per posting (kept outside Git):** provider, field count by control type, plan kinds (fill, abstain, sensitive, manual), labels the resolver could not read, upload control type, embedded frames, shadow roots, and errors. Only aggregate counts go into the repository.
- **Matrix filled in:** detection, binding (posting identity), scan coverage, sensitive classification, file control found, unsupported widgets.

## 4. Wave 1 Stage 2: live fill-and-attach (separate authorization)

- **Before asking, I will list for each posting:** the exact URL, the fields that would be filled with which of your profile values, the exact approved résumé (and letter) artifact and file hash, and the fact that attaching may upload immediately (disclosure to that employer).
- **Then:** fill the deterministic fields and attach the approved résumé, verify, and close the tab **without submitting**.
- Choose postings you intend to apply to anyway.

## 5. Later approvals (not needed for M20A/B)

- **M20C:** use of the existing Codex Sol Medium provider for AI answer drafts. Synthetic data first.
- **M20D:** Tailscale Serve evaluation. No Serve, Funnel, tunnels or firewall changes without approval.
- **Commit** of the staged M20 work (see the handoff for the file list) and any **push**, when you ask for it.
