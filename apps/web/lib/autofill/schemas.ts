/**
 * M20 validation of everything the extension sends. Field descriptors are page content relayed by the extension:
 * bounded, typed and stripped of anything unexpected before the resolver sees them. They are never rendered as HTML
 * and never sent to a model by the deterministic path.
 */
import { z } from "zod";
import { MAX_FIELDS, MAX_TEXT } from "./protocol";

const str = (max = 300) => z.string().max(MAX_TEXT).transform((s) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max));
const optStr = (max = 300) => str(max).optional();
const nullStr = (max = 300) => str(max).nullable();

export const descriptorSchema = z.object({
  id: z.string().regex(/^f\d{1,4}$/),
  control: z.enum(["text", "email", "tel", "url", "number", "date", "month", "textarea", "select", "radio_group", "checkbox", "checkbox_group", "combobox", "file", "custom"]),
  label: str(500),
  labels: z.object({ html: optStr(500), aria: optStr(500), legend: optStr(500), placeholder: optStr(200), describedBy: optStr(500) }).strip(),
  name: nullStr(200), domId: nullStr(200), autocomplete: nullStr(60), section: nullStr(200),
  options: z.array(z.object({ value: str(200), label: str(200) }).strip()).max(250),
  required: z.boolean(),
  maxLength: z.number().int().min(0).max(1_000_000).nullable(),
  hasValue: z.boolean(),
  currentValue: nullStr(500),
  providerKey: nullStr(200),
  repeat: z.object({ group: str(100), index: z.number().int().min(0).max(100) }).strip().nullable(),
  accept: nullStr(200),
}).strip();

export const urlSchema = z.string().max(2048).url();
export const seqSchema = z.number().int().positive().max(1_000_000_000);

export const createSessionSchema = z.object({ packageId: z.string().uuid(), url: urlSchema, tabId: z.number().int().min(0), frameId: z.number().int().min(0) }).strict();
export const resolveSchema = z.object({ url: urlSchema, seq: seqSchema, fields: z.array(descriptorSchema).max(MAX_FIELDS) }).strict();
export const documentSchema = z.object({ url: urlSchema, seq: seqSchema, kind: z.enum(["resume", "cover_letter"]), format: z.enum(["pdf", "docx"]) }).strict();
export const reportSchema = z.object({
  url: urlSchema, seq: seqSchema,
  fields: z.array(z.object({ fieldId: z.string().max(10), status: z.enum(["filled_verified", "already_correct", "option_missing", "readback_mismatch", "not_found", "skipped_existing", "unsupported", "error"]), detail: optStr(200) }).strip()).max(MAX_FIELDS).optional(),
  attachments: z.array(z.object({ fieldId: z.string().max(10), document: z.enum(["resume", "cover_letter"]), status: z.enum(["selected", "upload_pending", "accepted", "rejected", "uncertain", "manual_required", "integrity_failed", "skipped_existing"]), detail: optStr(200), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strip()).max(10).optional(),
  contamination: z.number().int().min(0).max(MAX_FIELDS).optional(),
  blockedSubmits: z.number().int().min(0).max(1000).optional(),
}).strict();
export const accessSchema = z.object({
  url: urlSchema.optional(), seq: seqSchema,
  state: z.enum(["form_ready", "authentication_required", "registration_required", "verification_required", "human_intervention_required", "no_form", "paused"]),
  reasons: z.array(z.string().max(120)).max(6).optional(),
}).strict();
export const closeSchema = z.object({ url: urlSchema.optional(), seq: seqSchema, reason: z.string().max(200).optional() }).strict();
export const matchSchema = z.object({ url: urlSchema }).strict();
export const pairSchema = z.object({ code: z.string().min(6).max(20), label: z.string().max(80).optional() }).strict();
export const saveAnswerSchema = z.object({
  url: urlSchema, seq: seqSchema,
  question: z.string().min(2).max(500),
  answer: z.union([z.string().max(MAX_TEXT), z.boolean()]),
  scope: z.enum(["global", "employer", "job"]),
  options: z.array(z.string().max(200)).max(250).optional(),
}).strict();
