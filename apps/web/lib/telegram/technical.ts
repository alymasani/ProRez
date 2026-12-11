/**
 * Technical internship eligibility for Telegram alerts (maintenance patch, 2026-12-10).
 *
 * When the owner turns on `technicalInternships`, a Canadian internship or co-op in a software or computing field
 * alerts even if the recommendation engine has not scored it, scored it low, or filed it as "outside your focus".
 * Deterministic: title first, then the description. Not every engineering internship qualifies: a computing signal
 * is required, and titles from other engineering disciplines need a strong computing description to count.
 */

export const technicalAreas = [
  "software", "embedded", "fpga", "computer_engineering", "systems", "data", "ai_ml", "robotics",
  "security", "cloud_devops", "testing", "research",
] as const;
export type TechnicalArea = typeof technicalAreas[number];

export const areaLabels: Record<TechnicalArea, string> = {
  software: "Software development", embedded: "Embedded systems and firmware", fpga: "FPGA and digital design",
  computer_engineering: "Computer engineering", systems: "Systems engineering (computing)", data: "Data engineering and analytics",
  ai_ml: "AI and machine learning", robotics: "Robotics and autonomous systems", security: "Cybersecurity",
  cloud_devops: "Cloud, DevOps and infrastructure", testing: "Software testing and automation", research: "Technical research",
};

/** The recommendation engine's role category for each area (for the owner's role-category filter). */
export const areaRole: Record<TechnicalArea, string> = {
  software: "software", embedded: "embedded", fpga: "embedded", computer_engineering: "embedded", systems: "embedded",
  data: "data_ai", ai_ml: "data_ai", robotics: "embedded", security: "infrastructure", cloud_devops: "infrastructure",
  testing: "qa_automation", research: "software",
};

export interface TechnicalJob {
  title: string; jobType: string; description: string | null; summary: string;
  responsibilities: readonly string[]; qualifications: readonly string[];
}

const re = (source: string) => new RegExp(String.raw`\b(?:${source})\b`, "i");
const early = re(String.raw`intern(?:ship)?s?|co[- ]?op|work[- ]term|placement|student`);

/** Ordered: the first matching title area wins. `confirm` = the description must also show computing work. */
const titleAreas: { area: TechnicalArea; title: RegExp; confirm?: boolean }[] = [
  { area: "fpga", title: re(String.raw`fpga|asic|digital (?:design|logic|hardware)|rtl|verilog|vhdl`) },
  { area: "embedded", title: re(String.raw`embedded|firmware|microcontroller|real[- ]time software|systems software`) },
  { area: "robotics", title: re(String.raw`robotics?|autonomous|autonomy|mechatronics software|perception|motion planning`) },
  { area: "ai_ml", title: re(String.raw`machine learning|deep learning|artificial intelligence|ai|ml|computer vision|nlp|llm|generative ai`) },
  { area: "data", title: re(String.raw`data (?:engineer(?:ing)?|scien(?:ce|tist)|analytics|analyst|platform|infrastructure|pipelines?)|analytics engineer(?:ing)?|business intelligence|bi developer`) },
  { area: "security", title: re(String.raw`cyber ?security|security (?:engineer(?:ing)?|analyst|automation|operations|research)|information security|appsec|penetration test(?:ing|er)?`) },
  { area: "cloud_devops", title: re(String.raw`cloud (?:engineer(?:ing)?|developer|infrastructure|platform|computing)|devops|site reliability|sre|platform engineer(?:ing)?|infrastructure engineer(?:ing)?`) },
  { area: "testing", title: re(String.raw`qa|quality assurance|test automation|software test(?:ing|er)?|sdet|automation test(?:ing)?|verification engineer(?:ing)?|test engineer(?:ing)?`) },
  { area: "computer_engineering", title: re(String.raw`computer engineer(?:ing)?|electrical (?:and|&) computer`) },
  { area: "software", title: re(String.raw`software|developer|programmer|programming|coding|web (?:developer|development|engineer(?:ing)?|applications?)|front[- ]?end|back[- ]?end|full[- ]?stack|mobile (?:developer|development|engineer(?:ing)?|apps?)|ios|android|game (?:developer|development|programmer)|application developer|applications? engineer(?:ing)?|computer science|computing science`) },
  { area: "systems", title: re(String.raw`systems? engineer(?:ing)?|systems? integration|systems? design`), confirm: true },
  { area: "research", title: re(String.raw`research(?:er)?|r&d`), confirm: true },
];

/** Distinct computing signals in the description; two are needed to confirm, three for a generic title. */
const computing = [
  String.raw`software (?:development|engineering|design)`, String.raw`programming`, String.raw`coding`, String.raw`python`,
  String.raw`java`, String.raw`javascript`, String.raw`typescript`, String.raw`c\+\+`, String.raw`c#`, String.raw`golang`, String.raw`rust`,
  String.raw`sql`, String.raw`embedded`, String.raw`firmware`, String.raw`fpga`, String.raw`verilog`, String.raw`vhdl`, String.raw`microcontrollers?`,
  String.raw`machine learning`, String.raw`deep learning`, String.raw`data pipelines?`, String.raw`etl|elt`, String.raw`pandas`, String.raw`pytorch|tensorflow`,
  String.raw`linux`, String.raw`docker|kubernetes`, String.raw`aws|azure|gcp`, String.raw`ci/?cd`, String.raw`git`, String.raw`apis?`, String.raw`react|angular|vue`,
  String.raw`node(?:\.js)?`, String.raw`ros2?`, String.raw`matlab|simulink`, String.raw`scripting|scripts`, String.raw`algorithms?`, String.raw`unit tests?|test automation`,
].map((s) => new RegExp(String.raw`(?<![\w+#])(?:${s})(?![\w+#])`, "i"));

/** Other engineering disciplines and non-technical roles: these need three computing signals and a software title word to count. */
const otherDiscipline = re(String.raw`mechanical|civil|structural|chemical|process|environment(?:al)?|sustainability|geotechnical|mining|petroleum|construction|manufacturing|industrial|electrical|biomedical|materials|marketing|sales|finance|accounting|human resources|hr|coordinator|recruit(?:er|ing)|operations|supply chain|legal|communications`);

function descriptionText(job: TechnicalJob): string {
  return [job.description, job.summary, ...job.responsibilities, ...job.qualifications].filter(Boolean).join("\n").slice(0, 32_000);
}
function computingSignals(text: string): number {
  return computing.filter((p) => p.test(text)).length;
}

export function isEarlyCareer(job: Pick<TechnicalJob, "title" | "jobType">): boolean {
  return job.jobType === "internship" || job.jobType === "co_op" || early.test(job.title);
}

/** The technical area of a Canadian-eligible internship or co-op, or null when it is not a software or computing role. */
/** Design, analog-circuit and similar titles that mention AI or engineering but are not software or computing work. */
const nonComputingTitle = re(String.raw`product design(?:er)?|ux|ui/ux|user experience|graphic|visual design|industrial design|analog|mixed[- ]signal|rf|power electronics|pcb layout`);
const computingTitleWord = re(String.raw`software|developer|programm(?:er|ing)|firmware|embedded|data|machine learning|fpga|digital design|ui programming`);

export function technicalInternship(job: TechnicalJob): { area: TechnicalArea; basis: "title" | "description" } | null {
  if (!isEarlyCareer(job)) return null;
  if (nonComputingTitle.test(job.title) && !computingTitleWord.test(job.title)) return null;
  const text = descriptionText(job);
  const signals = computingSignals(text);
  for (const { area, title, confirm } of titleAreas) {
    if (!title.test(job.title)) continue;
    if (confirm && signals < 2) return null;
    // "Electrical Engineering Intern - Embedded Firmware" still counts; "Mechanical Engineering Intern" never reaches here.
    return { area, basis: confirm ? "description" : "title" };
  }
  // Generic or other-discipline titles ("Engineering Intern", "Technology Co-op"): only hands-on computing work counts.
  if (otherDiscipline.test(job.title)) return null;
  if (signals >= 3 && /\b(?:engineer(?:ing)?|technology|technical|technologist|it|digital|innovation|analytics)\b/i.test(job.title)) {
    return { area: /\b(?:machine learning|deep learning|pytorch|tensorflow)\b/i.test(text) ? "ai_ml" : /\b(?:fpga|verilog|vhdl)\b/i.test(text) ? "fpga" : /\b(?:embedded|firmware|microcontroller)/i.test(text) ? "embedded" : "software", basis: "description" };
  }
  return null;
}
