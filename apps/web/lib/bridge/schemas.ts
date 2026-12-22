/** Validation for everything ProRez Bridge sends (bounded, unknown fields stripped). */
import { z } from "zod";

const s = (max: number) => z.string().max(max).transform((v) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ").trim());
const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/);

export const bridgeJobSchema = z.object({
  url: s(2048), title: s(300), company: s(300), description: s(60_000),
  city: s(200).optional(), province: s(10).optional(), arrangement: s(20).optional(), jobType: s(30).optional(),
  term: s(200).optional(), durationMonths: s(10).optional(),
  confirmSeparateFrom: z.array(id).max(10).optional(),
}).strip();

export const bridgeFitSchema = z.object({
  jobId: id.optional(),
  posting: z.object({ title: s(300), description: s(60_000), jobType: s(30).optional(), city: s(200).optional(), province: s(10).optional(), arrangement: s(20).optional() }).strip().optional(),
}).strip().refine((v) => !!v.jobId !== !!v.posting, { message: "Send either jobId or posting." });

export const bridgePackageSchema = z.object({ jobId: id, letter: z.boolean().optional(), reuseDraft: z.boolean().optional() }).strip();
export const bridgeStatusSchema = z.object({}).strip();
export const bridgeDocumentSchema = z.object({ kind: z.enum(["resume", "cover_letter"]), format: z.enum(["pdf", "docx"]) }).strip();
export const bridgeHistorySchema = z.object({ limit: z.number().int().min(1).max(50).optional() }).strip();
export const packageIdSchema = z.string().uuid();
