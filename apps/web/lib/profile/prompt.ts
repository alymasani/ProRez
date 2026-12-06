/** Compact rendering of approved structured facts for generation prompts (M14B evidence pack and M15 writer). Empty for legacy evidence. */
import { allowedVerbHint } from "./attribution";
import type { StructuredEvidence } from "./types";

export function structuredPromptLine(s: StructuredEvidence | null | undefined): string {
  if (!s) return "";
  const parts: string[] = [`ownership=${s.ownership}`, `involvement=${s.involvement}`, `status=${s.implementationStatus}`];
  const verbs = allowedVerbHint(s.involvement);
  if (verbs) parts.push(`start the bullet with a verb that fits your involvement (${verbs}); never claim more than "${s.involvement}"`);
  const metrics = s.metrics.map((m) => `"${m.originalText}"${m.qualifier !== "exact" ? ` (${m.qualifier}: keep the qualifier and both ends of any range; do not convert to a percentage)` : ""}`);
  if (metrics.length) parts.push(`metrics: ${metrics.join("; ")}`);
  if (s.technologies.length) parts.push(`technologies used here: ${s.technologies.map((t) => t.name).join(", ")}`);
  if (s.mechanism) parts.push(`mechanism: ${s.mechanism}`);
  if (s.validation) parts.push(`validation: ${s.validation}`);
  if (s.outcome) parts.push(`outcome: ${s.outcome}`);
  if (s.limitations.length) parts.push(`limits: ${s.limitations.join("; ")}`);
  return `{${parts.join(" | ")}}`;
}
