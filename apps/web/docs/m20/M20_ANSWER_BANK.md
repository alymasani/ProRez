# M20 Answer Bank (v1, deterministic)

## What lives where

- **Profile facts are not duplicated** into the Answer Bank. These are name, email, phone, location, links, education and current employment. They come from the approved résumé header (preferred) or the master résumé and education records (`lib/autofill/facts.ts`), and each value records its provenance.
- **The Answer Bank** (`answer_bank_entries` and `answer_bank_revisions`) holds the owner's answers to other application questions, for example relocation, notice period, how you heard about us, and employer-specific motivation.

## Model (`prisma/schema.prisma`: `AnswerBankEntry`, `AnswerBankRevision`)

| Field | Meaning |
|---|---|
| `questionOriginal`, `questionNormalized` | As asked, and normalized: lower case, required markers stripped, employer name replaced by `{employer}` |
| `intent` | Canonical intent (deterministic aliases), or `custom` |
| `answerType`, `answer` | `text`, `boolean` or `choice`. The value is stored as JSON |
| `status` | `pending` (captured, unanswered), `draft`, `confirmed`, `retired`. Only `confirmed` is ever used |
| `source`, `provenance` | `owner` for now. AI drafts (M20C) will be `ai_draft` and are never confirmed automatically |
| `sensitivity` | `none`, `personal` or `sensitive` |
| `scope`, `employerKey`, `jobId` | `global`, `employer` or `job`. A CHECK constraint enforces consistency |
| `jurisdiction`, `temporal`, `polarity`, `roleFamily` | Facets that must be equal for a match |
| `confirmedAt`, `expiresAt`, `version` | Confirmation, expiry and version |
| Revisions | Append-only snapshots: created, answered, updated, confirmed, retired |

## Lookup (`lib/autofill/resolve.ts` `findAnswer`)

Every query is filtered by owner and applicable scope (global, plus this employer, plus this job). Then:

1. Only confirmed and unexpired entries count. Expired entries are reported as "reconfirm".
2. **Exact normalized question**, or the same canonical intent with all facets equal.
3. Precedence is job, then employer, then global. A question containing `{employer}` never takes a global answer, and `saveAnswer` refuses to store one globally.
4. Choice fields need an exact option match. A boolean needs a unique yes/no option.
5. **Sensitive entries match only by exact normalized question and are shown, never filled** (see `M20_SECURITY.md`).

Unresolved questions are captured as `pending` job-scoped entries for later review. They are never answered automatically.

## Learning (v1)

- In the side panel, "Needs your answer" offers save for this job, this employer, or all applications. The owner's save confirms the entry.
- In `/settings/answers` the owner can review, reconfirm and retire answers.
- No pgvector, embeddings or new PostgreSQL extensions. Semantic matching is an M20C benchmark question.

## Safety checks (release candidate, 2026-12-12)

Minimal pairs in `lib/autofill/resolve.test.ts`, plus storage checks in `tests/db/m20-autofill.db.test.ts`:

| Property | Verified |
|---|---|
| User isolation | Every lookup filters by owner; revisions carry a composite `(entry_id, user_id)` FK, so another owner's revision is refused by the database |
| Employer and job scope | A question naming the employer never takes a global answer; job-scoped answers need a job (CHECK) |
| Jurisdiction | "authorized to work in Canada" ≠ "…in the US" |
| Polarity | "Do you require sponsorship" ≠ "Do you not require…" |
| Temporal scope | "now" ≠ "in the future" (current vs future sponsorship) |
| Changed answer choices | A stored answer fills only when the exact option still exists; otherwise abstain |
| Expiry and confirmation | Expired and unconfirmed answers are never filled; a confirmed answer needs a confirmation time (CHECK) |
| Version history | Every change writes a revision |
| Sensitive questions | Never filled from the bank; a confirmed answer for exactly that question is only shown as a reminder |

Still exact, canonical and alias matching only: no trigram, pgvector, ONNX or embeddings.
