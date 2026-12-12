import { skillCatalog, normalizeSkill, skillRelationships } from "../skills/catalog";

/** Bumped when requirement extraction or role inference changes (3: catalogue extended 2026-11-24; 4: software-field
 * titles widened and early-career technical roles recognised from their work, 2026-12-10), so cached analyses refresh. */
export const ANALYSIS_VERSION = 4;
export const recommendationCategories = ["best", "transferable", "growth", "stretch"] as const;
export const recommendationLabels = { best: "Best Matches", transferable: "Transferable Opportunities", growth: "Growth Opportunities", stretch: "Stretch Opportunities", not_relevant: "Outside your focus" };
export const roleCategories = ["software", "embedded", "data_ai", "infrastructure", "qa_automation"] as const;
export const defaultWeights = { direct: 35, transfer: 20, geography: 20, seniority: 15, interests: 10 };
export type Weights = typeof defaultWeights;
type Category = keyof typeof recommendationLabels;
type Role = typeof roleCategories[number];
export interface RecommendationLocation { city: string; province: string | null; arrangement: string; arrangementStated: boolean }
export interface RecommendationJob {
  title: string; summary: string; description: string | null; responsibilities: string[]; qualifications: string[];
  experienceRequirement: string | null; jobType: string; locations: RecommendationLocation[];
}
export interface SkillClaim {
  id: string; skillId: string; verification: string; interest: number; learningGoal: boolean;
  years?: number | null;
  evidence: { id: string; experienceId: string; evidenceType?: string; text: string }[];
}
export interface RecommendationProfile {
  claims: SkillClaim[];
  careerLevel: string;
  roles: string[];
  workAuthorized: boolean | null;
  clearance: boolean;
  weights: Weights;
}
interface SkillRequirement { skillId: string; name: string; priority: "required" | "preferred" | "unknown"; excerpt: string }
type Status = "direct" | "strong_transfer" | "partial_transfer" | "missing" | "gap" | "unknown";

const meter = /\b(?:years?|yrs?)\b/i;
const seniorTitle = /\b(?:senior|sr\.?|staff|principal|director|architect|lead)\b/i;
const technicalTitle = new RegExp(String.raw`\b(?:software|developer|programmer|programming|coding|firmware|embedded|qa automation|devops|site reliability|sre|machine learning|deep learning|artificial intelligence|ai|ml|computer vision|data (?:engineer(?:ing)?|scien(?:ce|tist)|analytics|analyst|platform|infrastructure)|analytics engineer(?:ing)?|cloud (?:engineer(?:ing)?|developer|infrastructure|platform|computing)|security automation|cyber ?security|security engineer(?:ing)?|platform engineer(?:ing)?|robotics|fpga|asic|digital design|hardware (?:design|engineer(?:ing)?)|systems? engineer(?:ing)?|computer (?:engineer(?:ing)?|science)|web (?:developer|development|engineer(?:ing)?|applications?)|front[- ]?end|back[- ]?end|full[- ]?stack|mobile (?:developer|development|engineer(?:ing)?|applications?|apps?)|ios|android|game (?:developer|development|programmer|engineer(?:ing)?)|automation engineer(?:ing)?|test (?:automation|engineer(?:ing)?)|quality engineer(?:ing)?|sdet|application developer|applications? engineer(?:ing)?|it developer)\b`, "i");
const technologyWork = /\b(?:code|coding|programming|software development|software engineering|scripts?|automation|api|firmware|build.*pipelines|python|java(?:script)?|typescript|c\+\+|c#|sql|verilog|vhdl)\b/i;
/** Internship, co-op and new-grad postings with a generic title ("Engineering Intern", "Technology Co-op"). */
const earlyTitle = /\b(?:intern(?:ship)?|co[- ]?op|new grad(?:uate)?|graduate|student)\b/i;
/** Hands-on software work stated in the description: two different signals, so one passing mention of "API" is not enough. */
function softwareWork(text: string): boolean {
  const hits = new Set((text.match(new RegExp(technologyWork.source, "gi")) ?? []).map((m) => m.toLowerCase()));
  return hits.size >= 2;
}

const NON_OS_WINDOW_PREFIX = /\b(?:sliding|time|moving|rolling|fixed|retry|debounce|detection|sampling|cancellation|maintenance|observation|deployment|alert|dispatch|browser|modal|popup|dialog|active|open|multiple)\s+$/i;
const WINDOWS_OS_CI_PATTERN = /\b(?:microsoft\s+windows|windows\s+(?:os|server|10|11|nt|xp|wsl|powershell|kernel|driver|api|sdk)|(?:linux|macos|unix)\s*(?:,|\/|and|or)\s*windows|windows\s*(?:,|\/|and|or)\s*(?:linux|macos|unix))\b/iu;
function matchesWindowsOs(text: string): boolean {
  if (WINDOWS_OS_CI_PATTERN.test(text)) return true;
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_+#])Windows(?![\p{L}\p{N}_+#])/gu)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 24), m.index ?? 0);
    if (!NON_OS_WINDOW_PREFIX.test(before)) return true;
  }
  return false;
}

const aliases = skillCatalog.flatMap((skill) => skill.aliases.map((alias) => {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (skill.id === "windows" && alias.toLowerCase() === "windows") {
    return {
      skill,
      pattern: { test: matchesWindowsOs },
    };
  }
  return {
    skill,
    // Prevent C matching C++ or C#, and require capitalized short tokens.
    pattern: new RegExp(`(?<![\\p{L}\\p{N}_+#])${escaped}(?![\\p{L}\\p{N}_+#])`, alias.length <= 2 ? "u" : "iu"),
  };
}));

function inferredRole(title: string, text: string): Role | null {
  if (/\bdata analyst\b/i.test(title) && !technologyWork.test(text)) return null;
  // A technical title, or an early-career posting (internship, co-op, new grad) whose description is hands-on software work.
  if (!technicalTitle.test(title) && !(earlyTitle.test(title) && softwareWork(text))) return null;
  if (/\b(firmware|embedded|robotics|real.time|systems software|fpga|asic|digital design|hardware|systems? engineer(ing)?|computer engineer(ing)?)\b/i.test(title)) return "embedded";
  if (/\b(data|machine learning|deep learning|artificial intelligence|computer vision|AI|ML|analytics)\b/i.test(title)) return "data_ai";
  if (/\b(cloud|devops|site reliability|SRE|security|platform|infrastructure)\b/i.test(title)) return "infrastructure";
  if (/\b(qa|sdet|test automation|test engineer(ing)?|quality engineer(ing)?)\b/i.test(title)) return "qa_automation";
  return "software";
}

export function analyzeRequirements(job: RecommendationJob) {
  const description = [job.description, job.summary, job.experienceRequirement].filter(Boolean).join("\n").slice(0, 32_000);
  const requirements = new Map<string, SkillRequirement>();
  const minimum: { years: number; excerpt: string }[] = [];
  let degree: string | null = null;
  let authorization: string | null = null;
  let clearance: string | null = null;
  let section: SkillRequirement["priority"] = "unknown";
  const precedence = { unknown: 0, preferred: 1, required: 2 };
  const capture = (text: string, priority: SkillRequirement["priority"]) => {
    const excerpt = text.trim().slice(0, 420);
    if (!excerpt) return;
    for (const { skill, pattern } of aliases) {
      if (!pattern.test(excerpt) || precedence[requirements.get(skill.id)?.priority ?? "unknown"] > precedence[priority]) continue;
      if (!requirements.has(skill.id) || requirements.get(skill.id)?.priority !== priority) {
        requirements.set(skill.id, { skillId: skill.id, name: skill.name, priority, excerpt });
      }
    }
    if (priority === "preferred") return;
    if (meter.test(excerpt) && !/\b(?:nice to have|up to|no (?:prior )?experience|required years of education)\b/i.test(excerpt)) {
      const match = /\b(\d{1,2})\s*(?:\+|[-–]\s*\d{1,2})?\s*(?:years?|yrs?)\b/i.exec(excerpt);
      if (match && (/experience|at least|minimum|required/i.test(excerpt) || priority === "required")) minimum.push({ years: Number(match[1]), excerpt });
    }
    if (/\b(?:degree|bachelor|master.s degree|diploma)\b/i.test(excerpt) && (priority === "required" || /\b(?:must|required|minimum)\b/i.test(excerpt))) degree ??= excerpt;
    if (!/\b(?:no|not)\s+(?:a\s+)?(?:security clearance|clearance)\b|clearance\s+(?:is\s+)?not required/i.test(excerpt) &&
        /\b(?:must (?:obtain|hold|possess)|required|eligible to obtain)\b.*\bclearance\b|\bclearance\b.*\b(?:required|must)\b/i.test(excerpt)) clearance ??= excerpt;
    if (/\b(?:authorized|eligible|legally entitled|right)\b.{0,50}\bwork in canada\b|\bno (?:visa )?sponsorship\b/i.test(excerpt)) authorization ??= excerpt;
  };
  for (const line of description.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/u).slice(0, 300)) {
    const text = line.trim();
    if (/^(?:preferred|nice to have|bonus|assets?)\b/i.test(text)) section = "preferred";
    else if (/^(?:requirements|qualifications|required|what you bring|what we.re looking for|minimum)\b/i.test(text)) section = "required";
    else if (/^(?:responsibilities|what you.ll do|benefits|about us)\b/i.test(text)) section = "unknown";
    const priority = /\b(?:preferred|nice to have|an asset|bonus)\b/i.test(text) ? "preferred"
      : /\b(?:must|required|minimum)\b/i.test(text) ? "required" : section;
    capture(text, priority);
  }
  for (const text of job.qualifications.slice(0, 40)) capture(text, /\b(?:preferred|an asset|nice to have)\b/i.test(text) ? "preferred" : "required");
  for (const text of job.responsibilities.slice(0, 40)) capture(text, "unknown");
  const remoteCanada = description.split(/\r?\n/).some((line) =>
    /^\s*(?:location\s*:\s*)?(?:remote\s*[-–:]?\s*(?:in\s+|\(\s*)?canada\s*\)?|canada\s*[-–:]\s*remote)(?:\s+only)?[.!]?\s*$/i.test(line));
  const locations = remoteCanada
    ? [{ city: "Canada", province: null, arrangement: "remote", arrangementStated: true }, ...job.locations]
    : job.locations;
  return {
    skills: [...requirements.values()],
    responsibilities: job.responsibilities.length ? job.responsibilities.slice(0, 12) : (job.description ?? "").split("\n").filter((line) => /^[\s]*[-•]/.test(line)).slice(0, 12),
    minimum: minimum.sort((a, b) => b.years - a.years)[0] ?? null,
    degree, authorization, clearance, senior: seniorTitle.test(job.title),
    role: inferredRole(job.title, description), descriptionPresent: (job.description?.trim().length ?? 0) >= 80 || job.qualifications.length > 0,
    locations,
  };
}

const metro = new Set(["airdrie", "cochrane", "chestermere", "okotoks", "rocky view county"]);
export function geographyTier(locations: readonly RecommendationLocation[]): number {
  const tiers = locations.map((location) => {
    const city = location.city.toLowerCase().trim();
    const remote = location.arrangement === "remote";
    if (remote && !location.arrangementStated) return 8;
    if (location.province === "AB" && city === "calgary" && !remote) return location.arrangement === "hybrid" ? 3 : 1;
    if (location.province === "AB" && metro.has(city) && !remote) return 2;
    if (location.province === "AB") return remote ? 4 : 5;
    if (!location.province) return remote && location.arrangementStated && /\bcanada\b/i.test(city) ? 6 : 8;
    return 7;
  });
  return Math.min(8, ...tiers);
}

const transfers = skillRelationships.filter((entry) => ["equivalent", "closely_related", "transferable_foundation"].includes(entry[2]));
function confirmed(claim: SkillClaim) {
  return claim.verification === "user_confirmed" ||
   (claim.verification === "document_supported" && claim.evidence.some((e) => e.evidenceType === "document")) ||
   (claim.verification === "project_supported" && claim.evidence.some((e) => e.evidenceType === "project"));
}

export function rankJob(job: RecommendationJob, profile: RecommendationProfile) {
  const analysis = analyzeRequirements(job);
  const claims = new Map(profile.claims.map((claim) => [claim.skillId, claim]));
  const matches = analysis.skills.map((requirement) => {
    const direct = claims.get(requirement.skillId);
    let status: Status = requirement.priority === "unknown" ? "unknown" : "missing";
    let evidence: SkillClaim | undefined;
    let strength = 0;
    if (direct && confirmed(direct)) {
      status = "direct";
      strength = 1;
      evidence = direct;
    } else if (direct?.verification === "rejected") status = "gap";
    else {
      for (const [from, to, , weight] of transfers) {
        const claim = claims.get(from);
        if (to !== requirement.skillId || !claim || !confirmed(claim) || weight <= strength) continue;
        strength = weight;
        evidence = claim;
        status = weight >= .75 ? "strong_transfer" : "partial_transfer";
      }
    }
    return { ...requirement, status, strength, userSkillId: evidence?.id ?? null, fromSkill: skillCatalog.find((s) => s.id === evidence?.skillId)?.name ?? null, evidence: evidence?.evidence.slice(0, 4) ?? [] };
  });

  const minimum = analysis.minimum;
  const experienceGap = minimum && !profile.claims.some((claim) => confirmed(claim) && (claim.years ?? 0) >= minimum.years)
    ? `Experience requirement needs review: ${minimum.excerpt}`
    : null;
  const hardExperienceGap = minimum && minimum.years >= (profile.careerLevel === "intermediate" ? 7 : 4);
  const hard = [
    analysis.senior && "The title indicates a senior or leadership role.",
    hardExperienceGap && experienceGap,
    analysis.clearance && !profile.clearance && `Clearance needs review: ${analysis.clearance}`,
    analysis.authorization && profile.workAuthorized !== true && `Employment eligibility needs review: ${analysis.authorization}`,
  ].filter((gate): gate is string => typeof gate === "string");
  const gates = [
    ...hard, ...(!hardExperienceGap && experienceGap ? [experienceGap] : []),
    ...(analysis.degree ? [`Education requirement: ${analysis.degree}`] : []),
  ];
  const geoTier = geographyTier(analysis.locations);
  const required = matches.filter((match) => match.priority === "required");
  const denominator = required.length || matches.length || 1;
  const decisive = required.length ? required : matches;
  const direct = decisive.filter((match) => match.status === "direct").length / denominator;
  const transfer = decisive.filter((match) => match.status.endsWith("_transfer")).reduce((sum, match) => sum + match.strength, 0) / denominator;
  const earlyRole = !analysis.senior && !/\b(intermediate|mid[ -]level)\b/i.test(job.title) &&
    ["internship", "co_op", "new_grad", "junior"].includes(job.jobType);
  const seniority = hard.length ? 0 : earlyRole ? 1 : profile.careerLevel === "intermediate" ? .75 : .45;
  const interests = profile.roles.includes(analysis.role ?? "") || matches.some((m) => {
    const claim = claims.get(m.skillId);
    return claim && (claim.interest === 3 || claim.learningGoal);
  }) ? 1 : .5;
  const components = { direct, transfer, geography: Math.max(0, (8 - geoTier) / 7), seniority, interests, role: analysis.role };
  const weights = profile.weights;
  const weightSum = Object.values(weights).reduce((sum, weight) => sum + weight, 0) || 100;
  const raw = (direct * weights.direct + transfer * weights.transfer + components.geography * weights.geography + seniority * weights.seniority + interests * weights.interests) / weightSum * 100;
  const hasFit = matches.some((m) => m.status === "direct" || m.status.endsWith("_transfer"));
  let category: Category = "not_relevant";
  if (analysis.role && geoTier < 8 && hasFit) {
    if (hard.length) category = "stretch";
    else if (analysis.descriptionPresent && required.length > 0 && direct >= .8 &&
      required.every((m) => m.status === "direct" || m.status === "strong_transfer") && !analysis.degree) category = "best";
    else if (analysis.descriptionPresent && transfer >= .18 && direct + transfer >= .45) category = "transferable";
    else if (direct + transfer >= .25) category = "growth";
    else category = "stretch";
  }
  const cap = category === "stretch" ? 45 : !analysis.descriptionPresent ? 50 : 100;
  const score = Math.round(Math.min(cap, raw) * 10) / 10;
  const matchCount = matches.filter((m) => m.status === "direct").length;
  const transferCount = matches.filter((m) => m.status.endsWith("_transfer")).length;
  const explanation = !analysis.descriptionPresent ? "The source supplied limited job requirements." :
    `${matchCount} direct and ${transferCount} transferable skill matches.${hard.length ? " Eligibility needs review." : ""}`;
  const locations = analysis.locations.slice(0, 10).map(({ city, province, arrangement, arrangementStated }) => ({
    city, province, arrangement, arrangementStated,
  }));
  return { category, score, components, requirements: { ...analysis, locations, skills: matches }, gates, geoTier, explanation };
}

export function skillForAlias(value: string) {
  const normalized = normalizeSkill(value);
  return skillCatalog.find((skill) => skill.aliases.some((alias) => normalizeSkill(alias) === normalized))?.id ?? null;
}

/** Catalogue skills mentioned in free text (same matching rules as requirement extraction). */
export function skillMentions(text: string): { skillId: string; name: string }[] {
  const found = new Map<string, string>();
  for (const { skill, pattern } of aliases) if (!found.has(skill.id) && pattern.test(text)) found.set(skill.id, skill.name);
  return [...found].map(([skillId, name]) => ({ skillId, name }));
}
