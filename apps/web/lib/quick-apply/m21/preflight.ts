/**
 * M21.1 Portal Preflight: reusable, strictly read-only preflight stage (zero AI calls).
 *
 * Determines before document generation (and before application approval) whether:
 * - the posting remains open;
 * - the employer portal is supported (Wave 1 ATS bindings);
 * - authentication / registration / MFA / CAPTCHA is required;
 * - which documents and fields are required vs optional;
 * - which employer-specific questions are covered by confirmed Answer Bank entries vs missing;
 * - which consent / attestation / sensitive fields require the owner;
 * - which controls are unsupported;
 * - whether automated submission would ever be permitted and technically supported.
 *
 * Database efficiency (M20.1 / Phase 8):
 * - Uses narrow `select` projections only; never hydrates full candidate evidence when no form fields are scanned.
 * - Skips Answer Bank queries completely when no scanned descriptors need resolution.
 */
import type { PrismaClient } from "../../generated/prisma/client";
import type { AccessReport, AccessState } from "../../autofill/access";
import { identityFromUrl, type Binding } from "../../autofill/binding";
import { readApplicationProfile, type ApplicationProfile } from "../../autofill/application-profile";
import { buildFacts, type ProfileFacts } from "../../autofill/facts";
import { employerKey, sensitiveCategory } from "../../autofill/intents";
import type { FieldDescriptor, FillPlan, Provider } from "../../autofill/protocol";
import { resolveFields, type BankEntry } from "../../autofill/resolve";
import { bankFor } from "../../autofill/service";
import { resolvePlan, type ResolveDeps } from "../../autofill/semantic/service";
import { resolverV2Enabled } from "../../autofill/semantic/config";
import type { ResolutionException } from "../../autofill/protocol";
import { unsupportedReason } from "../../autofill/structure";
import { letterRequested } from "../preflight";

export interface PreflightQuestion {
  fieldId: string;
  label: string;
  required: boolean;
  control: FieldDescriptor["control"];
  reason: string;
  category?: string;
  /** Resolver v2: why the question is a genuine exception (unfamiliar, compound, negated, long form, ...). */
  exception?: ResolutionException;
}

export interface PreflightUnsupportedControl {
  fieldId: string;
  label: string;
  control: FieldDescriptor["control"];
  required: boolean;
  reason: string;
}

export interface PortalPreflightInput {
  jobId: string;
  company: string;
  postingUrl: string | null;
  discoveryStatus: string;
  descriptionText?: string | null;
  /** Optional read-only DOM scan from the employer page (never mutates the page). */
  scannedFields?: FieldDescriptor[];
  /** Optional access report from the read-only content classifier. */
  access?: AccessReport | null;
  /** Optional explicit closed-posting detection from a read-only check. */
  closedSignals?: string[];
  /** Optional verified profile facts (loaded only when scannedFields are present). */
  facts?: ProfileFacts;
  /** Optional owner-confirmed Application Profile (preferences + jurisdiction-scoped review references). */
  applicationProfile?: ApplicationProfile | null;
  /** Optional confirmed Answer Bank entries (loaded only when scannedFields are present). */
  answerBank?: BankEntry[];
  /** Optional known available documents. */
  documents?: { resume: boolean; cover_letter: boolean };
  /** Optional plan already resolved by the v2 pipeline (async; knowledge base and AI fallback). */
  resolvedPlan?: FillPlan | null;
  now?: Date;
}

export interface PortalPreflightResult {
  readOnly: true;
  evaluatedAt: string;
  jobId: string;
  postingOpen: boolean;
  shouldGenerateDocuments: boolean;
  portalSupported: boolean;
  provider: Provider | null;
  destinationOrigin: string | null;
  binding: Binding | null;
  authStatus: AccessState | "none";
  captchaPresent: boolean;
  requiredDocuments: {
    resume: boolean;
    coverLetter: boolean;
    additionalFileInputs: number;
  };
  fields: {
    scanned: boolean;
    total: number;
    required: number;
    optional: number;
    employerSpecificCount: number;
    profileCoveredCount: number;
    answerBankCoveredCount: number;
    missingMaterialAnswers: PreflightQuestion[];
    consentAndAttestation: PreflightQuestion[];
    unsupportedControls: PreflightUnsupportedControl[];
  };
  automatedSubmissionPermitted: boolean;
  blockingReasons: string[];
  plan: FillPlan | null;
  fieldLabels: Record<string, string>;
  /** Whether each scanned field is required (used when an answer must be moved back to the owner). */
  fieldRequired?: Record<string, boolean>;
}

const CLOSED_STATUSES = new Set(["expired", "dismissed", "closed"]);
const BLOCKING_AUTH: ReadonlySet<AccessState> = new Set([
  "authentication_required",
  "registration_required",
  "verification_required",
  "human_intervention_required",
]);

/** Providers where mandatory bot/CAPTCHA gates on the public form always prevent unattended submission. */
const CAPTCHA_BY_DEFAULT_PROVIDERS = new Set<Provider>(["lever"]);

function isCoverLetterField(f: FieldDescriptor): boolean {
  return f.control === "file" && /\bcover\s*letter\b|\bletter of (?:intent|interest|motivation)\b/i.test(f.label);
}

function isResumeField(f: FieldDescriptor): boolean {
  return f.control === "file" && /\bresum[eé]\b|\bcv\b/i.test(f.label);
}

/**
 * Pure, deterministic portal preflight evaluation (zero network calls, zero AI calls).
 * Safe to run before document generation so closed or unsupported postings never waste AI usage.
 */
export function evaluatePortalPreflight(input: PortalPreflightInput): PortalPreflightResult {
  const now = input.now ?? new Date();
  const binding = input.postingUrl ? identityFromUrl(input.postingUrl) : null;
  const portalSupported = binding !== null;
  const closedSignals = input.closedSignals ?? [];
  const postingOpen = !CLOSED_STATUSES.has(input.discoveryStatus) && closedSignals.length === 0;
  const desc = (input.descriptionText ?? "").trim();
  const descPresent = desc.length > 0;
  const authStatus: AccessState | "none" = input.access?.state ?? "none";
  const captchaPresent = Boolean(
    input.access?.reasons.some((r) => /captcha|challenge/i.test(r))
      || (binding && CAPTCHA_BY_DEFAULT_PROVIDERS.has(binding.provider)),
  );

  const scanned = Array.isArray(input.scannedFields);
  const fields = input.scannedFields ?? [];
  let plan: FillPlan | null = null;
  let profileCoveredCount = 0;
  let answerBankCoveredCount = 0;
  let employerSpecificCount = 0;
  const missingMaterialAnswers: PreflightQuestion[] = [];
  const consentAndAttestation: PreflightQuestion[] = [];
  const unsupportedControls: PreflightUnsupportedControl[] = [];

  if (scanned && fields.length > 0) {
    plan = input.resolvedPlan ?? resolveFields(`preflight:${input.jobId}`, fields, input.facts ?? {}, input.answerBank ?? [], {
      company: input.company,
      employerKey: employerKey(input.company),
      jobId: input.jobId,
      now,
      applicationProfile: input.applicationProfile ?? null,
      documents: input.documents ?? { resume: true, cover_letter: false },
    });

    const byId = new Map(fields.map((f) => [f.id, f]));
    for (const item of plan.items) {
      const f = byId.get(item.fieldId);
      if (!f) continue;

      const unsup = unsupportedReason(f);
      if (unsup) {
        unsupportedControls.push({
          fieldId: f.id,
          label: f.label,
          control: f.control,
          required: f.required,
          reason: unsup,
        });
      }

      if (item.kind === "fill") {
        if (item.provenance?.source === "answer_bank") {
          answerBankCoveredCount += 1;
          employerSpecificCount += 1;
        } else {
          profileCoveredCount += 1;
        }
      } else if (item.kind === "sensitive") {
        consentAndAttestation.push({
          fieldId: f.id,
          label: f.label,
          required: f.required,
          control: f.control,
          reason: item.reason,
          category: sensitiveCategory(f) ?? "sensitive",
        });
      } else if (item.kind === "abstain" || (item.kind === "manual" && f.control !== "file")) {
        employerSpecificCount += 1;
        if (f.required || item.kind === "abstain") {
          missingMaterialAnswers.push({
            fieldId: f.id,
            label: f.label,
            required: f.required,
            control: f.control,
            reason: item.reason,
            ...(item.exception ? { exception: item.exception } : {}),
          });
        }
      }
    }
  }

  const fileFields = fields.filter((f) => f.control === "file");
  const resumeRequired = scanned
    ? fileFields.some((f) => isResumeField(f) && f.required) || (fileFields.length > 0 && fileFields.some(isResumeField))
    : true;
  const coverLetterRequired = scanned
    ? fileFields.some((f) => isCoverLetterField(f) && f.required)
    : letterRequested(desc);
  const additionalFileInputs = fileFields.filter((f) => !isResumeField(f) && !isCoverLetterField(f)).length;

  const blockingReasons: string[] = [];
  if (!postingOpen) {
    blockingReasons.push(
      closedSignals.length
        ? `Posting appears closed (${closedSignals[0]}).`
        : `Posting status is ${input.discoveryStatus}.`,
    );
  }
  if (!portalSupported) {
    blockingReasons.push("Employer portal is not in the supported ATS providers (Greenhouse, Ashby, Lever).");
  }
  if (authStatus !== "none" && BLOCKING_AUTH.has(authStatus)) {
    blockingReasons.push(`Employer portal requires human action (${authStatus.replace(/_/g, " ")}).`);
  }
  if (captchaPresent) {
    blockingReasons.push("Employer portal uses CAPTCHA or anti-bot verification; human submission is required.");
  }
  const missingRequired = missingMaterialAnswers.filter((q) => q.required);
  if (missingRequired.length > 0) {
    blockingReasons.push(`${missingRequired.length} required application question(s) have no confirmed answer.`);
  }
  if (consentAndAttestation.length > 0) {
    blockingReasons.push(`${consentAndAttestation.length} sensitive, legal, or consent field(s) require owner action.`);
  }
  const unsupportedRequired = unsupportedControls.filter((c) => c.required);
  if (unsupportedRequired.length > 0) {
    blockingReasons.push(`${unsupportedRequired.length} required control(s) are unsupported by deterministic autofill.`);
  }

  // Only skip document generation when the posting is closed or lacks a description;
  // unsupported portals (e.g. Workday) can still prepare documents for manual applying unless closed.
  const shouldGenerateDocuments = postingOpen && (descPresent || input.descriptionText === undefined);

  // Automated submission requires a scanned, open, supported portal with zero auth/CAPTCHA/consent/unresolved blockers.
  const automatedSubmissionPermitted =
    postingOpen
    && portalSupported
    && scanned
    && !captchaPresent
    && (authStatus === "none" || authStatus === "form_ready")
    && missingRequired.length === 0
    && consentAndAttestation.length === 0
    && unsupportedRequired.length === 0;

  return {
    readOnly: true,
    evaluatedAt: now.toISOString(),
    jobId: input.jobId,
    postingOpen,
    shouldGenerateDocuments,
    portalSupported,
    provider: binding?.provider ?? null,
    destinationOrigin: binding?.origin ?? null,
    binding,
    authStatus,
    captchaPresent,
    requiredDocuments: {
      resume: resumeRequired,
      coverLetter: coverLetterRequired,
      additionalFileInputs,
    },
    fields: {
      scanned,
      total: fields.length,
      required: fields.filter((f) => f.required).length,
      optional: fields.filter((f) => !f.required).length,
      employerSpecificCount,
      profileCoveredCount,
      answerBankCoveredCount,
      missingMaterialAnswers,
      consentAndAttestation,
      unsupportedControls,
    },
    automatedSubmissionPermitted,
    blockingReasons,
    plan,
    fieldLabels: Object.fromEntries(fields.map((f) => [f.id, f.label])),
    fieldRequired: Object.fromEntries(fields.map((f) => [f.id, f.required])),
  };
}

/**
 * DB-backed portal preflight with narrow M20.1-compliant projections:
 * - Reads only minimal job fields when no DOM scan is supplied (1 tiny query).
 * - Loads master profile header + confirmed Answer Bank rows ONLY when scanned fields need deterministic resolution.
 */
export async function runPackagePortalPreflight(
  db: PrismaClient,
  userId: string,
  jobId: string,
  opts: {
    scannedFields?: FieldDescriptor[];
    access?: AccessReport | null;
    closedSignals?: string[];
    documents?: { resume: boolean; cover_letter: boolean };
    now?: Date;
    /** Resolver v2 dependencies (env, AI identifier test seam). */
    resolve?: ResolveDeps;
  } = {},
): Promise<PortalPreflightResult | null> {
  const job = await db.jobPosting.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      company: true,
      postingUrl: true,
      discoveryStatus: true,
      isDemo: true,
      description: true,
    },
  });
  if (!job || job.isDemo) return null;

  let facts: ProfileFacts = {};
  let applicationProfile: ApplicationProfile | null = null;
  let answerBank: BankEntry[] = [];
  const hasFields = Array.isArray(opts.scannedFields) && opts.scannedFields.length > 0;

  if (hasFields) {
    const [master, experiences, bankRows] = await Promise.all([
      db.masterResume.findUnique({
        where: { userId },
        select: { fullName: true, email: true, phone: true, location: true, links: true, letterPreferences: true },
      }),
      db.experience.findMany({
        where: { userId, kind: { in: ["education", "employment"] } },
        select: { id: true, kind: true, organization: true, title: true, role: true, endDate: true, isCurrent: true },
        orderBy: [{ isCurrent: "desc" }, { endDate: "desc" }],
        take: 25,
      }),
      bankFor(db, userId, employerKey(job.company), job.id),
    ]);

    const links = Array.isArray(master?.links)
      ? (master.links as { label?: unknown; url?: unknown }[])
          .filter((l) => typeof l?.url === "string")
          .map((l) => ({ label: typeof l.label === "string" ? l.label : "", url: l.url as string }))
      : [];

    applicationProfile = readApplicationProfile(master?.letterPreferences);

    facts = buildFacts({
      master: master
        ? { fullName: master.fullName, email: master.email, phone: master.phone, location: master.location, links }
        : null,
      applicationProfile,
      resumeHeader: null,
      education: experiences.filter((e) => e.kind === "education"),
      employment: experiences.filter((e) => e.kind === "employment"),
    });

    answerBank = bankRows;
  }

  // Resolver v2 (flagged): knowledge base, semantic matching and the optional batched AI fallback all run here,
  // before the snapshot and the owner's binary Telegram review. v1 resolves synchronously inside the evaluation.
  let resolvedPlan: FillPlan | null = null;
  if (hasFields && resolverV2Enabled(opts.resolve?.env ?? process.env)) {
    const now = opts.now ?? new Date();
    const r = await resolvePlan(db, userId, `preflight:${job.id}`, opts.scannedFields!, facts, answerBank, {
      company: job.company, employerKey: employerKey(job.company), jobId: job.id, now, applicationProfile,
      scope: { host: (() => { try { return new URL(job.postingUrl ?? "").hostname; } catch { return null; } })() },
      documents: opts.documents ?? { resume: true, cover_letter: false },
    }, opts.resolve);
    if (r.version === "v2") resolvedPlan = r.plan;
  }

  return evaluatePortalPreflight({
    jobId: job.id,
    company: job.company,
    postingUrl: job.postingUrl,
    discoveryStatus: job.discoveryStatus,
    descriptionText: job.description,
    scannedFields: opts.scannedFields,
    access: opts.access ?? null,
    closedSignals: opts.closedSignals,
    facts,
    applicationProfile,
    answerBank,
    documents: opts.documents,
    resolvedPlan,
    now: opts.now,
  });
}
