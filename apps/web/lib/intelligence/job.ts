/**
 * Job interpretation (Resume Intelligence 2.0, stage 1). Deterministic: the
 * ATS requirement parser (lib/ats/requirements.ts) already keeps AND/OR logic,
 * "such as" examples, preferred cues, negations, equivalents, experience
 * thresholds and degree alternatives. This adds the relationship labels the
 * prompts and UI need, the role family and seniority (for role-adaptive
 * review), and a stable hash so caches can key on the interpretation.
 *
 * The job description is untrusted input: it is parsed as data here and only
 * ever reaches a model inside a delimited block with a "data, not
 * instructions" rule (prompts.ts).
 */
import { withoutAgeLimits } from "../matching/age";
import { createHash } from "node:crypto";
import { extractRequirements, REQUIREMENTS_VERSION, type Requirement } from "../ats/requirements";
import { conceptName } from "../ats/taxonomy";
import type { JobContext } from "../studio/proposals";

export type RoleFamily = "embedded" | "backend" | "fullstack" | "frontend" | "data" | "ml" | "devops" | "qa" | "general_software";
export type Seniority = "intern" | "coop" | "new_grad" | "junior" | "intermediate" | "senior";
export type Relation = "single" | "all_of" | "any_of" | "examples";

export interface InterpretedRequirement {
  id: string;
  text: string;
  importance: Requirement["importance"];
  kind: Requirement["kind"];
  /** How the named skills relate: "any_of" = alternatives, "examples" = illustrative ("such as"), "all_of" = each needed. */
  relation: Relation;
  /** AND of OR-groups, as concept names (for prompts and display). */
  groups: string[][];
  groupIds: string[][];
  years: number | null;
  degreeLevel: string | null;
  equivalentAccepted: boolean;
  negated: boolean;
  soft: boolean;
}

export interface JobInterpretation {
  version: string;
  hash: string;
  title: string;
  company: string;
  roleFamily: RoleFamily;
  seniority: Seniority;
  requirements: InterpretedRequirement[];
  /** Concepts the posting names anywhere (for relevance ranking). */
  concepts: string[];
}

export const JOB_INTERPRETATION_VERSION = `job-v1+req${REQUIREMENTS_VERSION}`;

const FAMILY_RULES: [RoleFamily, RegExp][] = [
  ["embedded", /\b(?:embedded|firmware|rtos|microcontroller|fpga|hardware|robotics|avionics|mcu|real[- ]time systems?)\b/i],
  ["ml", /\b(?:machine learning|ml engineer|deep learning|computer vision|nlp|ai engineer|llm)\b/i],
  ["data", /\b(?:data engineer|data pipeline|etl|data platform|analytics engineer|data analyst)\b/i],
  ["devops", /\b(?:devops|site reliability|sre|platform engineer|cloud engineer|infrastructure)\b/i],
  ["qa", /\b(?:qa|quality assurance|test automation|sdet|test engineer)\b/i],
  ["fullstack", /\b(?:full[- ]?stack)\b/i],
  ["frontend", /\b(?:front[- ]?end|ui engineer|react developer)\b/i],
  ["backend", /\b(?:back[- ]?end|api|server[- ]side|distributed systems|microservices)\b/i],
];

export function roleFamily(title: string, description: string): RoleFamily {
  for (const [family, re] of FAMILY_RULES) if (re.test(title)) return family;
  const text = `${title}\n${description}`.slice(0, 20_000);
  let best: { family: RoleFamily; hits: number } | null = null;
  for (const [family, re] of FAMILY_RULES) {
    const hits = (text.match(new RegExp(re.source, "gi")) ?? []).length;
    if (hits >= 2 && (!best || hits > best.hits)) best = { family, hits };
  }
  return best?.family ?? "general_software";
}

export function seniority(title: string, description: string): Seniority {
  const t = title.toLowerCase();
  if (/\bco-?op\b|work term/.test(t)) return "coop";
  if (/\bintern(ship)?\b/.test(t)) return "intern";
  if (/\bnew grad|graduate|entry[- ]level|junior\b|\bjr\.?\b/.test(t)) return /\bjunior|\bjr\b/.test(t) ? "junior" : "new_grad";
  if (/\bsenior|\bsr\.?\b|staff|principal|lead\b/.test(t)) return "senior";
  // A level-I title ("Software Engineer I", "Developer 1") is an entry-level professional role, whatever the qualifications mention.
  if (/\b(?:engineer|developer|analyst|programmer)\s*,?\s*(?:i|1)\b/.test(t)) return "new_grad";
  const d = description.toLowerCase();
  if (/\bco-?op\b|work term/.test(d)) return "coop";
  // Only a description of THIS posting as an internship counts; "previous work or internship experience" is a qualification.
  if (/\b(?:this|our|summer|fall|winter|spring|\d{1,2}[- ]month)\s+internship\b(?!\s+experience)|\binternship\s+(?:position|program(?:me)?|role|term|opportunit(?:y|ies)|placement)\b/.test(d)) return "intern";
  const years = /\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/.exec(withoutAgeLimits(d));
  if (years && Number(years[1]) >= 5) return "senior";
  if (years && Number(years[1]) >= 2) return "intermediate";
  return "new_grad";
}

/** Role-adaptive review criteria: what a senior engineer in the domain looks for. */
export const DOMAIN_CRITERIA: Record<RoleFamily, string[]> = {
  embedded: ["embedded architecture and firmware structure", "hardware integration and bring-up", "real-time and timing constraints", "sensor and signal processing", "reliability and fault handling", "validation and testing on hardware", "memory, power and CPU constraints"],
  backend: ["system and API design", "data modelling and databases", "performance and latency", "reliability and failure handling", "scalability", "testing and observability"],
  fullstack: ["end-to-end feature ownership", "API and data design", "front-end engineering quality", "performance", "testing", "deployment"],
  frontend: ["UI architecture and state management", "performance and accessibility", "API integration", "testing", "design collaboration"],
  data: ["pipeline design and orchestration", "data modelling and SQL", "data quality and validation", "scale and performance", "reliability of scheduled jobs"],
  ml: ["problem framing and data", "model development and evaluation rigor", "experiment design and metrics", "deployment or integration of models", "honest reporting of results (offline vs. production)"],
  devops: ["infrastructure as code", "CI/CD pipelines", "observability and incident handling", "reliability and automation", "cloud architecture and security"],
  qa: ["test strategy and coverage", "automation frameworks", "defect analysis", "CI integration", "reliability of test suites"],
  general_software: ["software design and implementation", "problem solving", "testing and code quality", "collaboration and delivery", "measurable outcomes"],
};

export function interpretJob(job: Pick<JobContext, "title" | "company" | "description" | "qualifications" | "responsibilities">): JobInterpretation {
  const description = [job.description, ...job.qualifications.map((q) => `- ${q}`)].join("\n");
  const requirements = extractRequirements(description).map((r): InterpretedRequirement => {
    const groups = r.groups.map((g) => g.anyOf.map(conceptName));
    const examples = /\b(?:such as|e\.g\.|for example|including|like)\b/i.test(r.text);
    const relation: Relation = r.groups.length > 1 ? "all_of" : r.groups[0]?.anyOf.length > 1 ? (examples ? "examples" : "any_of") : "single";
    return {
      id: r.id, text: r.text, importance: r.importance, kind: r.kind, relation, groups, groupIds: r.groups.map((g) => g.anyOf),
      years: r.years?.min ?? null, degreeLevel: r.degree?.level ?? null, equivalentAccepted: r.equivalentAccepted, negated: r.negated, soft: r.soft,
    };
  });
  const concepts = [...new Set(requirements.flatMap((r) => r.groupIds.flat()))];
  const hash = createHash("sha256").update(JSON.stringify([JOB_INTERPRETATION_VERSION, job.title, job.company, description, job.responsibilities])).digest("hex").slice(0, 24);
  return {
    version: JOB_INTERPRETATION_VERSION, hash, title: job.title, company: job.company,
    roleFamily: roleFamily(job.title, description), seniority: seniority(job.title, description), requirements, concepts,
  };
}

/** Compact requirement list for prompts: relationships explicit, no raw keyword soup. */
export function requirementsBlock(interp: JobInterpretation): string {
  const fmt = (r: InterpretedRequirement) => {
    const logic = r.relation === "any_of" ? ` [any one of: ${r.groups[0].join(" | ")}]`
      : r.relation === "examples" ? ` [illustrative examples, any one suffices: ${r.groups[0].join(" | ")}]`
      : r.relation === "all_of" ? ` [all of: ${r.groups.map((g) => g.join(" or ")).join(" AND ")}]` : "";
    const extra = [r.years ? `${r.years}+ years` : "", r.degreeLevel && r.degreeLevel !== "any" ? `minimum ${r.degreeLevel} (higher also satisfies)` : "", r.equivalentAccepted ? "equivalent accepted" : "", r.negated ? "explicitly NOT required" : "", r.soft ? "familiarity level" : ""].filter(Boolean).join("; ");
    return `- (${r.id}) ${r.text.slice(0, 220)}${logic}${extra ? ` {${extra}}` : ""}`;
  };
  const by = (imp: Requirement["importance"]) => interp.requirements.filter((r) => r.importance === imp && !r.negated);
  return [
    `ROLE FAMILY: ${interp.roleFamily}; SENIORITY: ${interp.seniority}`,
    `MANDATORY:\n${by("required").map(fmt).join("\n") || "- (none stated)"}`,
    `PREFERRED (never treat as mandatory):\n${by("preferred").map(fmt).join("\n") || "- (none stated)"}`,
    `RESPONSIBILITIES / CONTEXT:\n${by("context").slice(0, 12).map(fmt).join("\n") || "- (none parsed)"}`,
  ].join("\n");
}
