/**
 * M20 shared protocol between the ProRez backend, the extension service worker, the content script and the side panel.
 * Pure types and constants only: the extension bundles this file, the server validates every inbound value with
 * `schemas.ts` (page content is untrusted, and so is anything the extension relays from it).
 */

export const PROTOCOL_VERSION = 1;

/** Wave 1 providers (lib/jobs/url.ts identities). */
export type Provider = "greenhouse" | "lever" | "ashby";

export type ControlKind =
  | "text" | "email" | "tel" | "url" | "number" | "date" | "month" | "textarea"
  | "select" | "radio_group" | "checkbox" | "checkbox_group" | "combobox" | "file"
  /** A site-specific widget ProRez reports but never operates (e.g. Ashby Yes/No button pair). */
  | "custom";

export interface FieldOption { value: string; label: string }

/** One application field as the content script saw it. Every string is page content (untrusted, bounded). */
export interface FieldDescriptor {
  /** Opaque id assigned by the content script for this scan ("f3"); never a DOM selector. */
  id: string;
  control: ControlKind;
  /** Best question text (label → aria → legend → placeholder). */
  label: string;
  labels: { html?: string; aria?: string; legend?: string; placeholder?: string; describedBy?: string };
  name: string | null;
  domId: string | null;
  autocomplete: string | null;
  /** Nearest section heading ("Education", "Voluntary Self-Identification"). */
  section: string | null;
  options: FieldOption[];
  required: boolean;
  maxLength: number | null;
  /** Whether the field already holds a value (typed by the owner, prefilled by the site or by browser autofill). */
  hasValue: boolean;
  /** Current value (text) or selected option labels; bounded. */
  currentValue: string | null;
  /** Provider-specific identity, e.g. Greenhouse "question_123", Lever "cards[uuid][field0]", Ashby "_systemfield_name". */
  providerKey: string | null;
  /** Repeated section (education #2): group name and index. */
  repeat: { group: string; index: number } | null;
  accept: string | null;
}

/**
 * Read-only description of the form a scan found (M20 Stage 1 readiness). Counts and labels only: no values.
 * "unsupported" lists controls ProRez leaves to the owner by design; "excluded" counts controls it never reads.
 */
export interface FormStructure {
  provider: Provider | null;
  /** M20E: is this the application form, or a sign-in / registration / verification / challenge page? */
  access?: import("./access").AccessReport;
  fields: number;
  required: number;
  optional: number;
  byControl: Partial<Record<ControlKind, number>>;
  unsupported: { fieldId: string; label: string; control: ControlKind; reason: string }[];
  /** Controls skipped by the scanner: honeypot, auth, captcha, hidden, disabled, button-like inputs, unlabelled. */
  excluded: Record<string, number>;
  /** Signs the application continues on later steps (Next/Continue buttons, step indicators). */
  multiStep: { likely: boolean; signals: string[] };
  /** Visible non-CAPTCHA iframes: ProRez reads and fills the top frame only. */
  frames: { embedded: number; sources: string[] };
  fileInputs: number;
  submitControls: number;
}

export type FillValue =
  | { kind: "text"; text: string }
  | { kind: "option"; option: string }
  | { kind: "checked"; checked: boolean }
  | { kind: "document"; document: DocumentKind };

export type DocumentKind = "resume" | "cover_letter";

export type PlanKind =
  /** Deterministic value from verified profile facts, the approved package, or a confirmed Answer Bank answer. */
  | "fill"
  /** Sensitive declaration, consent, attestation or signature: never filled; a confirmed answer may be shown for manual entry. */
  | "sensitive"
  /** No confident mapping or no verified value: left for the owner. */
  | "abstain"
  /** The field already holds a different value: replaced only after explicit owner confirmation. */
  | "existing"
  /** Approved document attachment (owner-triggered). */
  | "document"
  /** Unsupported control (owner fills it). */
  | "manual";

export interface Provenance {
  source: "profile" | "resume" | "answer_bank" | "package" | "derived";
  /** Answer Bank entry id, profile field name, artifact id. */
  ref: string | null;
  /** Human text for the side panel ("Master profile: email", "Answer Bank (confirmed 2026-12-01, global)"). */
  label: string;
}

export interface PlanItem {
  fieldId: string;
  kind: PlanKind;
  intent: string | null;
  value: FillValue | null;
  /** What the side panel shows (never a sensitive value unless kind === "sensitive" and the owner confirmed it). */
  display: string | null;
  provenance: Provenance | null;
  reason: string;
  /** Present for sensitive fields when a confirmed answer with exactly this context exists: shown, never filled. */
  suggestion?: string | null;
  /** Answer Bank: this question can be saved for reuse once the owner answers it. */
  learnable?: boolean;
  /** Resolver v2: which identification stage mapped the field, and how confident it was (0..1). */
  resolution?: FieldResolution;
  /** Resolver v2: why a field stays with the owner (a genuine exception for review), when it is not routine. */
  exception?: ResolutionException;
  /**
   * A legal answer (work authorization / sponsorship) filled from an Application Profile entry the owner explicitly
   * approved for autofill, behind `PROREZ_AUTOFILL_WORK_AUTH=on`. Always displayed in the review; off by default.
   */
  legalCategory?: "work_authorization" | "sponsorship";
}

/** Identification stages, in order of authority. A later stage runs only when every earlier one found nothing. */
export type ResolutionStage = "deterministic" | "knowledge" | "semantic" | "ai";

export interface FieldResolution {
  stage: ResolutionStage;
  /** Canonical field id (an intent) the field was identified as. */
  canonicalId: string | null;
  confidence: number;
  /** Knowledge-base key the mapping is stored under (normalized question + control class + options signature). */
  mappingKey?: string;
}

export type ResolutionException =
  | "unfamiliar" | "low_confidence" | "ambiguous" | "compound" | "negated" | "long_form" | "duplicate"
  | "owner_rejected" | "no_verified_value" | "other_person";

export interface FillPlan {
  sessionId: string;
  items: PlanItem[];
  counts: Record<PlanKind, number>;
}

/** Result of one field operation, read back from the DOM after re-render. */
export type FillStatus =
  | "filled_verified" | "already_correct" | "option_missing" | "readback_mismatch" | "not_found"
  | "skipped_existing" | "unsupported" | "error";

export interface FieldResult { fieldId: string; status: FillStatus; detail?: string }

export type AttachStatus =
  | "selected" | "upload_pending" | "accepted" | "rejected" | "uncertain" | "manual_required" | "integrity_failed" | "skipped_existing";

export interface AttachResult { fieldId: string; document: DocumentKind; status: AttachStatus; detail?: string; sha256?: string }

export interface ContaminationFinding { fieldId: string; expected: string; actual: string }

/** Session as the backend returns it to the extension (no secrets beyond the session id itself). */
export interface SessionInfo {
  sessionId: string;
  expiresAt: string;
  packageId: string;
  packageRevision: number;
  job: { title: string; company: string };
  binding: { provider: Provider; boardToken: string; postingId: string; origin: string; pathPrefix: string };
  documents: SessionDocument[];
  /** Plain text of the approved cover letter (for pasting into a text box), or null. */
  letterText: string | null;
  warnings: string[];
}

export interface SessionDocument {
  kind: DocumentKind;
  artifactId: string;
  artifactVersion: string;
  format: "pdf" | "docx";
  versionId: string;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  filename: string;
}

/** Maximum document size the extension transfers (bounded, validated binary transport). */
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
/** Raw bytes per runtime message chunk (base64 of 192 KiB ≈ 256 KiB per message). */
export const CHUNK_BYTES = 192 * 1024;
export const MAX_FIELDS = 300;
export const MAX_TEXT = 2000;
