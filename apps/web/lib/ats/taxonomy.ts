/**
 * Skill concepts for the hybrid ATS engine (ATS-1). Built on the ProRez skill
 * catalogue (lib/skills/catalog.ts) with two explicit, curated relations:
 *
 *   SATISFIES   evidence of A genuinely demonstrates requirement B
 *               (PostgreSQL → SQL, STM32 → embedded systems, Kalman → state estimation).
 *   RELATED     A is related to B but does NOT satisfy it
 *               (C ≠ C++, JavaScript ≠ Java, Docker ≠ Kubernetes).
 *
 * Anything else is unrelated. Transfer strengths used by recommendations are
 * deliberately not reused here: "transferable" is not "meets the requirement".
 */
import { skillCatalog } from "../skills/catalog";

export interface Concept { id: string; name: string; category: string; aliases: string[] }

/** Concepts the catalogue does not hold but postings ask for (matched the same way). */
const EXTRA: Concept[] = [
  { id: "state-estimation", name: "State estimation", category: "Signal processing", aliases: ["state estimation", "state estimator", "state estimators"] },
  { id: "matlab", name: "MATLAB", category: "Languages", aliases: ["MATLAB", "Simulink"] },
  { id: "verilog", name: "Verilog", category: "Hardware", aliases: ["Verilog", "SystemVerilog"] },
  { id: "vhdl", name: "VHDL", category: "Hardware", aliases: ["VHDL"] },
  { id: "can", name: "CAN bus", category: "Embedded", aliases: ["CAN bus", "CANbus", "CAN protocol", "controller area network"] },
  { id: "i2c", name: "I2C", category: "Embedded", aliases: ["I2C", "I²C"] },
  { id: "uart", name: "UART", category: "Embedded", aliases: ["UART", "serial communication"] },
  { id: "rtos", name: "RTOS", category: "RTOS", aliases: ["RTOS", "real-time operating system", "real-time operating systems"] },
  { id: "cloud", name: "Cloud platforms", category: "Cloud", aliases: ["cloud platforms", "cloud computing", "cloud services"] },
  { id: "ros", name: "ROS", category: "Robotics", aliases: ["ROS", "ROS2", "Robot Operating System"] },
  { id: "kotlin", name: "Kotlin", category: "Languages", aliases: ["Kotlin"] },
  { id: "swift", name: "Swift", category: "Languages", aliases: ["Swift"] },
  { id: "ruby", name: "Ruby", category: "Languages", aliases: ["Ruby", "Ruby on Rails"] },
  { id: "php", name: "PHP", category: "Languages", aliases: ["PHP"] },
  { id: "graphql", name: "GraphQL", category: "Backend", aliases: ["GraphQL"] },
  { id: "mongodb", name: "MongoDB", category: "Databases", aliases: ["MongoDB", "Mongo"] },
  { id: "jenkins", name: "Jenkins", category: "DevOps", aliases: ["Jenkins"] },
  { id: "github-actions", name: "GitHub Actions", category: "DevOps", aliases: ["GitHub Actions"] },
  { id: "oop", name: "Object-oriented programming", category: "Engineering methods", aliases: ["object-oriented programming", "object oriented programming", "OOP", "object-oriented design"] },
  { id: "data-structures", name: "Data structures and algorithms", category: "Engineering methods", aliases: ["data structures", "algorithms", "data structures and algorithms"] },
  { id: "pcb", name: "PCB design", category: "Hardware", aliases: ["PCB design", "printed circuit board", "Altium", "KiCad"] },
  { id: "oscilloscope", name: "Lab instruments", category: "Hardware", aliases: ["oscilloscope", "oscilloscopes", "logic analyzer", "logic analyser", "multimeter"] },
  { id: "bash", name: "Shell scripting", category: "Languages", aliases: ["Bash", "shell scripting", "shell scripts"] },
];

export const CONCEPTS: Concept[] = [
  ...skillCatalog.map((s) => ({ id: s.id, name: s.name, category: s.category, aliases: [...s.aliases] })),
  ...EXTRA.filter((e) => !skillCatalog.some((s) => s.id === e.id)),
];
const byId = new Map(CONCEPTS.map((c) => [c.id, c]));
export const conceptName = (id: string) => byId.get(id)?.name ?? id;

/** [evidence concept, requirement concept, confidence]: the evidence demonstrates the requirement. */
export const SATISFIES: readonly (readonly [string, string, number])[] = [
  ["postgresql", "sql", 0.95], ["mysql", "sql", 0.95], ["sqlite", "sql", 0.9], ["dynamodb", "cloud", 0.6],
  ["postgresql", "relational-design", 0.8], ["mysql", "relational-design", 0.8],
  ["stm32", "embedded", 0.9], ["freertos", "embedded", 0.9], ["zephyr", "embedded", 0.9], ["arm", "embedded", 0.85],
  ["device-drivers", "embedded", 0.9], ["spi", "embedded", 0.8], ["i2c", "embedded", 0.8], ["uart", "embedded", 0.8], ["can", "embedded", 0.8], ["arduino", "embedded", 0.7],
  ["freertos", "rtos", 0.95], ["zephyr", "rtos", 0.95], ["freertos", "realtime", 0.85], ["zephyr", "realtime", 0.85], ["rtos", "realtime", 0.8],
  ["kalman", "state-estimation", 0.95], ["kalman", "sensor-fusion", 0.85], ["sensor-fusion", "state-estimation", 0.75],
  ["react", "frontend", 0.9], ["next", "react", 0.9], ["next", "frontend", 0.9], ["svelte", "frontend", 0.9], ["vue", "frontend", 0.9], ["css", "frontend", 0.7], ["html", "frontend", 0.7], ["tailwind", "css", 0.85],
  ["django", "backend", 0.9], ["flask", "backend", 0.9], ["fastapi", "backend", 0.9], ["express", "backend", 0.9], ["spring-boot", "backend", 0.9], ["node", "backend", 0.85], ["dotnet", "backend", 0.85], ["rest", "backend", 0.75], ["graphql", "backend", 0.75],
  ["express", "node", 0.9], ["spring-boot", "java", 0.85], ["django", "python", 0.85], ["flask", "python", 0.85], ["fastapi", "python", 0.85], ["pandas", "python", 0.8], ["numpy", "python", 0.8],
  ["pytorch", "ml", 0.9], ["tensorflow", "ml", 0.9], ["scikit-learn", "ml", 0.9], ["opencv", "ml", 0.6],
  ["junit", "unit-testing", 0.9], ["unit-testing", "testing", 0.85], ["playwright", "testing", 0.9], ["selenium", "testing", 0.9], ["junit", "testing", 0.85],
  ["pandas", "data-analysis", 0.85], ["power-bi", "data-analysis", 0.8], ["statistics", "data-analysis", 0.8], ["numpy", "data-analysis", 0.7],
  ["spark", "data-engineering", 0.85], ["airflow", "data-engineering", 0.85],
  ["aws", "cloud", 0.95], ["azure", "cloud", 0.95], ["gcp", "cloud", 0.95], ["firebase", "cloud", 0.6],
  ["github-actions", "ci", 0.9], ["jenkins", "ci", 0.9],
  ["power-automate", "automation", 0.85], ["power-apps", "automation", 0.7],
  ["cpp", "oop", 0.7], ["java", "oop", 0.75], ["csharp", "oop", 0.75],
  ["assembly", "systems", 0.7], ["c", "systems", 0.7], ["cpp", "systems", 0.7], ["concurrency", "systems", 0.6],
  ["typescript", "javascript", 0.8],
];

/** Related but insufficient: listed so the explanation can say why it does not count. */
export const RELATED: readonly (readonly [string, string])[] = [
  ["c", "cpp"], ["cpp", "c"], ["c", "csharp"], ["csharp", "c"], ["cpp", "csharp"], ["javascript", "java"], ["java", "javascript"], ["typescript", "java"],
  ["docker", "kubernetes"], ["kubernetes", "docker"], ["javascript", "typescript"], ["react", "react-native"], ["react-native", "react"],
  ["sql", "postgresql"], ["sql", "mysql"], ["linux", "embedded"], ["python", "ml"], ["arduino", "stm32"], ["freertos", "linux"],
  ["aws", "azure"], ["azure", "aws"], ["gcp", "aws"], ["aws", "gcp"], ["sensor-fusion", "kalman"], ["svelte", "react"], ["vue", "react"], ["react", "vue"],
];

export function satisfiers(requirementId: string): { id: string; confidence: number }[] {
  return SATISFIES.filter(([, to]) => to === requirementId).map(([from, , confidence]) => ({ id: from, confidence }));
}
export function relatedTo(requirementId: string): string[] {
  return RELATED.filter(([, to]) => to === requirementId).map(([from]) => from);
}

const patterns = CONCEPTS.flatMap((c) => c.aliases.map((alias) => {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\ /g, "[\\s-]+").replace(/ /g, "[\\s-]+");
  // Never let C match C++/C#, Java match JavaScript, or a short upper-case token match prose ("go", "can", "ros").
  const short = alias.length <= 3;
  return { id: c.id, alias, re: new RegExp(`(?<![\\p{L}\\p{N}_+#.])${escaped}(?![\\p{L}\\p{N}_+#]|\\.js\\b|-?script\\b)`, short ? "gu" : "giu") };
}));

export interface Mention { id: string; alias: string; index: number }
/** Every concept mention in the text, with its position (whole tokens only). */
export function mentions(text: string): Mention[] {
  const out: Mention[] = [];
  for (const p of patterns) {
    p.re.lastIndex = 0;
    for (let m = p.re.exec(text); m; m = p.re.exec(text)) {
      // "Go" only as a language when written as Go/Golang next to code words; "CAN" only in capitals with bus/protocol context.
      if (p.id === "go" && !/^Go(lang)?$/.test(m[0])) continue;
      if (p.id === "go" && !/\b(?:language|golang|programming|backend|services?|python|java|rust|c\+\+|typescript|,)\b|,\s*$/i.test(text.slice(Math.max(0, m.index - 40), m.index + 40))) continue;
      out.push({ id: p.id, alias: m[0], index: m.index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
export const conceptIds = (text: string) => [...new Set(mentions(text).map((m) => m.id))];
