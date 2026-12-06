/** Human-readable provenance of approved structured evidence, for the Resume Studio. Pure; the structured record is the only input (nothing is reconstructed from prose). */
import type { StructuredEvidence } from "./types";

const OWNERSHIP_LABEL: Record<string, string> = { authored: "authored", owner_confirmed: "owner-confirmed", team: "team work", reviewed_maintained: "reviewed/maintained", unverified_inferred: "personal role not confirmed" };
const base = (p: string | null | undefined) => (p ? p.split("/").pop() ?? p : "");

export interface Provenance { involvement: string; ownership: string; status: string; verifiedBy: string; metrics: string[]; sources: string[]; sourceCount: number; limitations: string[]; competencies: string[] }
export function provenanceOf(s: StructuredEvidence): Provenance {
  const sources = [...new Set(s.sources.map((x) => base(x.path)).filter(Boolean))];
  return {
    involvement: s.involvement, ownership: OWNERSHIP_LABEL[s.ownership] ?? s.ownership, status: s.implementationStatus,
    verifiedBy: s.verifiedBy === "owner" ? "owner approved" : s.verifiedBy === "deterministic" ? "deterministic" : s.verifiedBy === "owner_legacy" ? "owner (legacy record)" : "unverified",
    metrics: s.metrics.map((m) => m.originalText), sources: sources.slice(0, 4), sourceCount: sources.length, limitations: s.limitations.slice(0, 3), competencies: s.competencies.map((c) => c.id),
  };
}
export function provenanceSummary(s: StructuredEvidence | null | undefined): string {
  if (!s) return "";
  const p = provenanceOf(s);
  const parts = [`${p.involvement}`, p.ownership, p.status, p.verifiedBy];
  if (p.metrics.length) parts.push(`metrics: ${p.metrics.join("; ")}`);
  if (p.sourceCount) parts.push(`${p.sourceCount} source file${p.sourceCount === 1 ? "" : "s"} (${p.sources.join(", ")}${p.sourceCount > p.sources.length ? ", …" : ""})`);
  if (p.limitations.length) parts.push(`limits: ${p.limitations.join("; ")}`);
  return parts.join(" · ");
}
