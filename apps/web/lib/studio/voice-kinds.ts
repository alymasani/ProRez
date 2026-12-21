/** Voice Profile kinds and Personal Intelligence certainty (client-safe: no Node imports). */
export const VOICE_KINDS = ["identity", "interest", "motivation", "story", "goal",
  // Cover Letter Studio V2 Personal Intelligence kinds (rendered only by the v4 writer's selective retrieval).
  "value", "philosophy", "anecdote", "learning", "aspiration"] as const;
/**
 * Personal Intelligence certainty (CL-V2). Only confirmed facts, confirmed aspirations and documented evidence ever
 * reach a writer; interpretations and inferences wait for the owner to promote them, whatever their status says.
 */
export const VOICE_CERTAINTY = ["confirmed_fact", "confirmed_aspiration", "documented_evidence", "supported_interpretation", "unconfirmed_inference"] as const;
export type VoiceCertainty = (typeof VOICE_CERTAINTY)[number];
export const WRITER_CERTAINTY: ReadonlySet<VoiceCertainty> = new Set(["confirmed_fact", "confirmed_aspiration", "documented_evidence"]);
