/**
 * Optional multimodal visual review (M13C): an interface only, disabled by default.
 *
 * When enabled (PROREZ_INTEL_VISUAL_REVIEW=1) a caller could send page images of the
 * rendered PDF to a vision-capable model and receive layout observations (crowding,
 * uneven whitespace, awkward breaks). No provider is wired in M13: the deterministic
 * DOM and PDF measurements (layout-tools.ts, pdf-layout.ts) remain the source of truth,
 * and nothing here runs or makes a model call unless an implementation is supplied.
 */
export interface VisualObservation { page: number; issue: "crowded" | "uneven_whitespace" | "awkward_break" | "misalignment" | "other"; detail: string; confidence: number }
export interface VisualReviewer {
  /** PNG page images of the rendered document, in order. */
  review(pages: Uint8Array[], context: { template: string; pageTarget: number }): Promise<VisualObservation[]>;
}

export const visualReviewEnabled = (env: Record<string, string | undefined> = process.env) => env.PROREZ_INTEL_VISUAL_REVIEW === "1";

/** Returns observations only when enabled AND an implementation is supplied; otherwise null (no call). */
export async function maybeVisualReview(reviewer: VisualReviewer | null, pages: () => Promise<Uint8Array[]>, context: { template: string; pageTarget: number }, env: Record<string, string | undefined> = process.env): Promise<VisualObservation[] | null> {
  if (!visualReviewEnabled(env) || !reviewer) return null;
  return reviewer.review(await pages(), context);
}
