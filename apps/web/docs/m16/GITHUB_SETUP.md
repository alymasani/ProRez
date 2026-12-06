# GitHub read-only connection setup (owner actions)

ProRez reads repositories with a **dedicated fine-grained, read-only personal access token**, separate from the M5 publishing token (`GITHUB_TOKEN`/`GH_TOKEN`). The loader refuses to reuse a publishing token. Never paste a token into a chat, issue or commit.

## 1. Create a token (one per owner/organisation)
1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
2. Resource owner: your account, or the organisation (an org may require admin approval of the token).
3. Expiration: 90 days or less; set a reminder.
4. Repository access: **Only select repositories** (recommended) and pick the ones ProRez may read.
5. Permissions, Repository: **Contents: Read-only** and **Metadata: Read-only**. Nothing else. No write, no admin, no account permissions.
6. Generate and copy the token once.

## 2. Store it (never committed; `.env*` is git-ignored)
Add to `apps/web/.env.worker.local` (loaded by `npm run worker:cloud`; add it to the web script's env file too if the web app lists repositories):

```
PROREZ_GITHUB_PERSONAL_TOKEN=<token>
PROREZ_GITHUB_PERSONAL_OWNER=<your-github-login>        # optional label
# another connection, e.g. an organisation:
PROREZ_GITHUB_ACMEORG_TOKEN=<token>
PROREZ_GITHUB_ACMEORG_OWNER=acme
```
The connection name is the lower-cased middle part (`personal`, `acmeorg`). Restart the worker (one worker only).

## 3. Per-repository decisions (made in the app, never implied)
- **Access**: the token can see the repository.
- **Analysis**: local deterministic analysis is the default. Sending repository content to any external AI provider (Gemini included) needs a per-repository, per-provider grant, for public and private repositories alike.
- **Résumé disclosure**: `undecided` by default; contributions from a repository can appear in résumés only when you set `allowed`.
Secrets in repository content are redacted before storage or analysis; `.env`, key and credential files are never read.

## 4. Identity confirmation
ProRez proposes candidate names, emails and GitHub logins (local git config, authenticated login, author histories). Nothing counts as yours until you confirm it; you can confirm several names/emails/accounts.

## Status
Client, loader, consent, secret filter and identity logic are IMPLEMENTED, unit-tested with a fake `fetch`, and VERIFIED live read-only (2026-12-05; see HANDOFF.md). The token currently lives in `.env.supabase.local`.
