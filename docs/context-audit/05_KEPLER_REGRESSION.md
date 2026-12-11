# 05 — Kepler Communications Regression Case Study

## 1. Audit Scope & Live Production Blocker `[B]`

- **Repository Search `[V]`:** Zero occurrences of `"Kepler"` exist in `apps/web/docs/**/*.md` or committed test fixtures.
- **Production Database & Exported PDFs `[B]`:** Live read-only queries to Supabase were **blocked** in this sandboxed audit environment (`EPERM` reading `D:\Side Projects\ProRez\prod-ca-2021.crt` outside the workspace + no outbound network). Consequently, the exact Kepler V1/V2 `ResumeArtifact` rows, `DocumentCheck` records, `WorkflowRun` lineage, and original exported PDFs could **not** be directly inspected here.

---

## 2. Source-Level Root Cause Analysis (Confirmed Mechanisms vs Hypotheses)

While live Kepler row lineage is `[B]`, source inspection of the exact generators and guards in the repository reveals **confirmed mechanisms `[V]`** that explain the reported Kepler symptoms (removal of SOAR UKF, ParaGuardian sensor fusion, and ATCO production delivery; introduction of Alternative Agency and a professional summary):

| Reported Symptom | Confirmed Source Mechanism `[V]` | Hypothesis for Kepler V1 → V2 `[H]` |
|---|---|---|
| **Loss of SOAR UKF & ATCO delivery** | 1. **M14B / M15 ATS-link & cap bottleneck:** M14B capped evidence (`7 proj, 55 acc`) and M15 dropped any unit unlinked or context-only in ATS (confirmed on Affirm/GDMSI/Rivian–VW `[R]`).<br>2. **No cross-version evidence-retention guard on independent regenerations:** `fresh_generate` starts from scratch without protecting high-value bullets from V1. | V2 was either generated under an older generator/flag (`m14`/`m15`) OR was an independent `fresh_generate` / AI revision where strong unquantified or context-linked bullets were not locked (`bullet.locked = false`). |
| **Loss of ParaGuardian sensor fusion** | **Fact Guard & Evidence Eligibility (`OWNER_REVIEW_SOAR_ATCO.md`):** ParaGuardian's fusion pipeline is marked *in design / not implemented* (`implementationStatus = 'planned'`) and ParaGuardian is currently **guard-blocked** pending owner confirmation of sole software developer scope. | If V2 ran after `PROREZ_INTEL_EVIDENCE=structured` or stricter fact-guard / attribution rules were enabled, ParaGuardian's unconfirmed/planned fusion claims were deterministically excluded or blocked. |
| **Introduction of Alternative Agency & Professional Summary** | `FRESH_GENERATE_SYSTEM` (v1) and legacy `RESUME_SYSTEM` did not forbid summaries for internships; Direct V2.1 (`resume-fresh-v2.1`) still allows optional summaries unless explicitly suppressed. | Model filled whitespace or responded to a critique recommendation when higher-value SOAR/ParaGuardian/ATCO bullets were excluded. |

---

## 3. Ready-to-Run Read-Only Diagnostic Query for the Owner

To close the `[B]` live lineage gap in <5 seconds from a machine with Supabase access, run this read-only SQL query against `DIRECT_URL`:

```sql
SELECT
  a.id AS application_id,
  jp.company,
  jp.title,
  ra.version,
  ra.source,
  ra.parent_id,
  ra.created_at,
  ra.approved_at,
  ra.content_hash,
  dc.kind AS check_kind,
  dc.provider,
  dc.schema_version,
  dc.created_at AS check_created_at
FROM applications a
JOIN job_postings jp ON jp.id = a.job_id
JOIN resume_artifacts ra ON ra.application_id = a.id
LEFT JOIN document_checks dc ON dc.artifact_id = ra.id
WHERE jp.company ILIKE '%Kepler%'
ORDER BY ra.version ASC, dc.created_at ASC;
```

Once the owner runs this query (and compares `ra.content` JSON + `dc.result` for V1 vs V2), update Section 1 of this file to convert `[B]`/`[H]` into `[V]`.
