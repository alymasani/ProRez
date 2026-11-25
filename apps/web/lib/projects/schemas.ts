/**
 * Validated shapes for proposals and blueprints (Milestone 5B/5C). Every
 * provider's output, local or AI, must parse with these before it is stored
 * or shown, so malformed or prompt-injected output cannot reach the database.
 */
import { z } from "zod";

const text = (max = 2000) => z.string().trim().min(1).max(max);
const list = (max = 20, len = 600) => z.array(text(len)).max(max);

export const RUNTIMES = ["node", "python", "go", "rust"] as const;
export const TIERS = ["standard", "advanced", "flagship"] as const;
export type Tier = (typeof TIERS)[number];

export const proposalSchema = z.object({
  archetypeId: z.string().max(80).nullable(),
  title: text(160),
  pitch: text(600),
  problem: text(1200),
  primaryDomain: text(80),
  runtime: z.enum(RUNTIMES),
  targetRequirementIds: z.array(z.string().regex(/^req-[0-9a-f]{10}$/)).max(40),
  skillGapsAddressed: z.array(z.string().max(80)).max(20),
  existingSkillsLeveraged: z.array(z.string().max(80)).max(20),
  newTechnologies: list(12, 160),
  users: text(600),
  challenges: list(12),
  deliverables: list(15),
  architecture: z.array(z.object({ name: text(80), responsibility: text(400) })).min(2).max(12),
  complexity: z.enum(TIERS),
  externalDependencies: list(12, 200),
  paidServices: list(8, 200),
  hardware: list(8, 200),
  risks: list(10),
  portfolioValue: text(800),
});
export type Proposal = z.infer<typeof proposalSchema>;

export const scoreSchema = z.object({
  jobRelevance: z.number().min(0).max(1),
  gapCoverage: z.number().min(0).max(1),
  engineeringDepth: z.number().min(0).max(1),
  differentiation: z.number().min(0).max(1),
  feasibility: z.number().min(0).max(1),
  learningValue: z.number().min(0).max(1),
});
export type ProposalScores = z.infer<typeof scoreSchema>;

const milestoneSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  title: text(160),
  objective: text(1200),
  deliverables: list(15),
  modules: list(12, 120),
  dependsOn: z.array(z.string().max(42)).max(10),
  acceptance: list(12),
  tests: list(15),
  risks: list(8),
  evidence: text(600),
  requirementIds: z.array(z.string().regex(/^req-[0-9a-f]{10}$/)).max(40),
});
export type BlueprintMilestone = z.infer<typeof milestoneSchema>;

export const blueprintSchema = z.object({
  schemaVersion: z.literal(1),
  title: text(160),
  summary: text(2000),
  tier: z.enum(TIERS),
  runtime: z.enum(RUNTIMES),
  architecture: z.object({
    overview: text(3000),
    components: z.array(z.object({ name: text(80), responsibility: text(600), interfaces: list(8, 300) })).min(2).max(16),
    dataFlow: text(2000),
    dataModels: list(20, 400),
    apis: list(20, 400),
    persistence: text(1200),
    concurrency: text(1200),
    security: text(1200),
    observability: text(1200),
    errorHandling: text(1200),
    recovery: text(1200),
    performance: text(1200),
    deployment: text(1200),
  }),
  stack: z.array(z.object({ technology: text(80), purpose: text(300) })).min(1).max(20),
  decisions: z.array(z.object({ decision: text(200), choice: text(200), alternatives: list(6, 200), tradeoffs: text(1200), constraints: text(600), testing: text(600) })).min(1).max(15),
  milestones: z.array(milestoneSchema).min(1).max(12),
  testPlan: z.object({ unit: list(), integration: list(), e2e: list(), failure: list(), performance: list(), security: list(), fixtures: list(), ci: list() }),
  deliverables: list(20),
  commands: z.object({ install: z.string().max(400).nullable(), build: z.string().max(400).nullable(), lint: z.string().max(400).nullable(), test: z.string().max(400) }),
  externalServices: list(10, 200),
  networkPermission: z.enum(["none", "registry"]),
  limitations: list(12),
  requirementTrace: z.array(z.object({ requirementId: z.string().regex(/^req-[0-9a-f]{10}$/), skill: text(80), milestoneKeys: z.array(z.string().max(42)).max(12) })).max(40),
});
export type Blueprint = z.infer<typeof blueprintSchema>;

export const buildConstraintsSchema = z.object({
  objectives: z.string().trim().max(1500).default(""),
  includeTechnologies: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  avoidTechnologies: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  /** prefer_new (default): penalise projects close to existing work; neutral; allow_reuse. */
  novelty: z.enum(["prefer_new", "neutral", "allow_reuse"]).default("prefer_new"),
  proposalCount: z.number().int().min(1).max(5).default(3),
  weights: z.object({
    jobRelevance: z.number().min(0).max(100), gapCoverage: z.number().min(0).max(100), engineeringDepth: z.number().min(0).max(100),
    differentiation: z.number().min(0).max(100), feasibility: z.number().min(0).max(100), learningValue: z.number().min(0).max(100),
  }).partial().default({}),
});
export type BuildConstraints = z.infer<typeof buildConstraintsSchema>;

export const DEFAULT_RUBRIC = { jobRelevance: 25, gapCoverage: 25, engineeringDepth: 20, differentiation: 15, feasibility: 10, learningValue: 5 } as const;
