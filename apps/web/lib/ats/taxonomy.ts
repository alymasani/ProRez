/**
 * Skill concepts for the hybrid ATS engine (ATS-1). Built on the ProRez skill
 * catalogue (lib/skills/catalog.ts) with two explicit, curated relations:
 *
 *   SATISFIES   evidence of A genuinely demonstrates requirement B
 *               (PostgreSQL → SQL, STM32 → embedded systems, Kalman → state estimation).
 *   RELATED     A is related to B but does NOT satisfy it
 *               (C ≠ C++, JavaScript ≠ Java, Docker ≠ Kubernetes).
 *   TRANSFERS   A is transferable evidence for B, never a demonstration (flight-data replay → software validation):
 *               used only where a scorer awards transferable (half) credit, never as a SATISFIES match.
 *
 * Anything else is unrelated. Transfer strengths used by recommendations are
 * deliberately not reused here: "transferable" is not "meets the requirement".
 */
import { skillCatalog } from "../skills/catalog";
import { isWindowsOsAt } from "../skills/windows-os";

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
  { id: "android", name: "Android development", category: "Mobile", aliases: ["Android", "Android development", "Android SDK", "Android apps"] },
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
  // M12F: verified terminology. pytest demonstrates automated testing; hardware-in-the-loop is a specific
  // technique that only a direct mention supports (hardware tests or simulation are related, not sufficient).
  { id: "pytest", name: "pytest", category: "Testing", aliases: ["pytest"] },
  { id: "hil", name: "Hardware-in-the-loop testing", category: "Testing", aliases: ["hardware-in-the-loop", "hardware in the loop", "HIL testing", "HIL"] },
  // M12: postings ask for these; without a concept the requirement was silently dropped from ATS scoring.
  { id: "kafka", name: "Apache Kafka", category: "Data", aliases: ["Kafka", "Apache Kafka"] },
  { id: "rabbitmq", name: "RabbitMQ", category: "Backend", aliases: ["RabbitMQ"] },
  { id: "databricks", name: "Databricks", category: "Data", aliases: ["Databricks"] },
  { id: "safety-standards", name: "Functional safety standards", category: "Engineering methods", aliases: ["DO-178C", "DO-178", "ISO 26262", "IEC 61508", "functional safety"] },
  { id: "cloudformation", name: "AWS CloudFormation", category: "DevOps", aliases: ["CloudFormation", "AWS CloudFormation"] },
  // 2026-12-21 ATS scoring audit (docs/m22/ATS_SCORING_AUDIT.md §3): competencies postings ask for by their broader name.
  { id: "realtime-systems", name: "Real-time systems", category: "RTOS", aliases: ["real-time systems", "real-time system", "real-time software", "real-time embedded systems", "real time systems"] },
  { id: "microcontrollers", name: "Microcontrollers", category: "Microcontrollers", aliases: ["microcontroller", "microcontrollers", "MCU", "MCUs"] },
  { id: "ble", name: "Bluetooth Low Energy", category: "Embedded", aliases: ["BLE", "Bluetooth Low Energy", "Bluetooth LE"] },
  { id: "comm-protocols", name: "Communication protocols", category: "Embedded", aliases: ["communication protocols", "communication protocol", "communication interfaces", "serial protocols", "serial communication protocols"] },
  { id: "pubsub", name: "Publish-subscribe messaging", category: "Backend", aliases: ["publish-subscribe", "publish/subscribe", "pub/sub", "pub-sub"] },
  { id: "event-driven", name: "Event-driven architecture", category: "Backend", aliases: ["event-driven architecture", "event-driven architectures", "event-driven systems", "event-driven design", "event driven architecture"] },
  { id: "iac", name: "Infrastructure as code", category: "DevOps", aliases: ["infrastructure as code", "infrastructure-as-code", "IaC"] },
  { id: "ansible", name: "Ansible", category: "DevOps", aliases: ["Ansible"] },
  { id: "k3s", name: "k3s", category: "DevOps", aliases: ["k3s", "K3s"] },
  { id: "version-control", name: "Version control", category: "Engineering methods", aliases: ["version control", "version-control", "source control", "version control systems", "source code management"] },
  { id: "programming-language", name: "Programming languages", category: "Languages", aliases: ["programming language", "programming languages", "general-purpose programming language", "general-purpose language", "object-oriented language", "object-oriented languages"] },
  { id: "code-review", name: "Code review", category: "Engineering methods", aliases: ["code review", "code reviews", "pull request reviews", "pull-request reviews", "reviewing pull requests", "peer code review"] },
  { id: "software-validation", name: "Software validation", category: "Testing", aliases: ["software validation", "verification and validation", "software verification", "V&V"] },
  { id: "data-replay", name: "Data replay testing", category: "Testing", aliases: ["flight-data replay", "flight data replay", "data replay", "log replay", "replay testing"] },
  { id: "ai-assisted-dev", name: "AI-assisted development", category: "AI and ML", aliases: ["AI-assisted development", "AI-assisted engineering", "AI-assisted coding", "AI-assisted programming", "AI-assisted software", "AI-assisted development tools", "AI development tools", "AI-assisted tools", "AI coding assistants", "AI coding tools", "coding agents", "GitHub Copilot", "agentic development"] },
];

/** Extra aliases for catalogue concepts (case-sensitive when the alias starts with an upper-case acronym). */
const ALIAS_EXTRA: Record<string, string[]> = {
  spark: ["Spark", "Apache Spark", "PySpark"],
  "device-drivers": ["device driver", "device drivers", "SPI drivers", "I2C drivers", "UART drivers", "sensor drivers", "firmware drivers"],
  // "CAN" alone is prose; CAN followed by a protocol noun is the bus.
  can: ["CAN message", "CAN messages", "CAN traffic", "CAN frame", "CAN frames", "CAN controller", "CAN driver", "CAN drivers", "CAN peripheral", "CAN peripherals", "CAN interface"],
  arm: ["ARM Cortex", "Cortex-M4", "Cortex-M7", "Cortex-M33", "Cortex-M0", "Cortex-M3"],
};

/**
 * Part numbers (STM32H743, Cortex-M7): a family name followed by a model suffix. The general boundary rule forbids a
 * letter or digit after an alias (so "C" never matches "C++" or "CAN"), which also hid every STM32 part number.
 */
const PART_PATTERNS: readonly { id: string; re: RegExp }[] = [
  { id: "stm32", re: /(?<![\p{L}\p{N}_])STM32[A-Z]{1,2}\d{1,3}[A-Z0-9]{0,6}(?![\p{L}\p{N}_])/gu },
  { id: "arm", re: /(?<![\p{L}\p{N}_])(?:ARM\s+)?Cortex-[AMR]\d{1,2}\+?(?![\p{L}\p{N}_])/gu },
];

export const CONCEPTS: Concept[] = [
  ...skillCatalog.map((s) => ({ id: s.id, name: s.name, category: s.category, aliases: [...s.aliases] })),
  ...EXTRA.filter((e) => !skillCatalog.some((s) => s.id === e.id)),
].map((c) => (ALIAS_EXTRA[c.id] ? { ...c, aliases: [...new Set([...c.aliases, ...ALIAS_EXTRA[c.id]])] } : c));
const byId = new Map(CONCEPTS.map((c) => [c.id, c]));
/**
 * Concepts that describe a capability ("version control") rather than name one thing ("Git"). Evidence can show a
 * capability in other words; a named technology must be named, or be shown by a curated equivalent (SATISFIES).
 */
const GENERAL_CONCEPTS = new Set([
  "programming-language", "bash", "relational-design", "backend", "rest", "pubsub", "event-driven", "frontend", "cloud", "systems", "concurrency", "embedded", "device-drivers",
  "sensor-calibration", "comm-protocols", "rtos", "realtime", "realtime-systems", "microcontrollers", "networking", "security", "security-automation", "data-engineering", "data-analysis",
  "statistics", "ml", "forecasting", "llm", "ai-assisted-dev", "ci", "iac", "agile", "oop", "data-structures", "version-control", "code-review", "automation", "testing", "unit-testing",
  "software-validation", "data-replay", "sensor-fusion", "state-estimation", "pcb", "oscilloscope",
]);
export const isGeneralConcept = (id: string) => GENERAL_CONCEPTS.has(id);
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
  ["pytest", "testing", 0.9], ["pytest", "unit-testing", 0.8], ["pytest", "python", 0.85],
  // 2026-12-21 audit: valid hierarchical relations (a specific technology demonstrates the broader competency).
  ["stm32", "arm", 0.85], ["stm32", "microcontrollers", 0.9], ["arm", "microcontrollers", 0.9], ["arduino", "microcontrollers", 0.75],
  ["freertos", "realtime-systems", 0.85], ["zephyr", "realtime-systems", 0.85], ["rtos", "realtime-systems", 0.85], ["realtime", "realtime-systems", 0.85],
  ["spi", "comm-protocols", 0.9], ["i2c", "comm-protocols", 0.9], ["uart", "comm-protocols", 0.9], ["can", "comm-protocols", 0.9], ["ble", "comm-protocols", 0.85], ["tcp", "comm-protocols", 0.85],
  ["ble", "embedded", 0.7],
  ["pubsub", "event-driven", 0.85], ["kafka", "event-driven", 0.85], ["rabbitmq", "event-driven", 0.85], ["kafka", "pubsub", 0.85], ["rabbitmq", "pubsub", 0.85],
  ["terraform", "iac", 0.95], ["cloudformation", "iac", 0.95], ["ansible", "iac", 0.85],
  ["k3s", "kubernetes", 0.9],
  ["git", "version-control", 0.95],
  ["python", "programming-language", 0.9], ["java", "programming-language", 0.9], ["c", "programming-language", 0.9], ["cpp", "programming-language", 0.9], ["csharp", "programming-language", 0.9],
  ["kotlin", "programming-language", 0.9], ["swift", "programming-language", 0.9], ["go", "programming-language", 0.9], ["rust", "programming-language", 0.9], ["typescript", "programming-language", 0.9], ["javascript", "programming-language", 0.9], ["kotlin", "programming-language", 0.9], ["swift", "programming-language", 0.9],
  ["claude-code-cli", "ai-assisted-dev", 0.85],
];

/** [evidence concept, requirement concept, confidence ≤ 0.5]: transferable only, never counted as demonstrating it. */
export const TRANSFERS: readonly (readonly [string, string, number])[] = [
  ["data-replay", "software-validation", 0.5], ["hil", "software-validation", 0.5], ["testing", "software-validation", 0.5],
  ["docker", "kubernetes", 0.5], ["embedded", "realtime-systems", 0.5], ["llm", "ai-assisted-dev", 0.5],
];
export function transfers(requirementId: string): { id: string; confidence: number }[] {
  return TRANSFERS.filter(([, to]) => to === requirementId).map(([from, , confidence]) => ({ id: from, confidence }));
}

/** Related but insufficient: listed so the explanation can say why it does not count. */
export const RELATED: readonly (readonly [string, string])[] = [
  ["c", "cpp"], ["cpp", "c"], ["c", "csharp"], ["csharp", "c"], ["cpp", "csharp"], ["javascript", "java"], ["java", "javascript"], ["typescript", "java"],
  ["docker", "kubernetes"], ["kubernetes", "docker"], ["javascript", "typescript"], ["react", "react-native"], ["react-native", "react"],
  ["sql", "postgresql"], ["sql", "mysql"], ["linux", "embedded"], ["python", "ml"], ["arduino", "stm32"], ["freertos", "linux"],
  ["aws", "azure"], ["azure", "aws"], ["gcp", "aws"], ["aws", "gcp"], ["sensor-fusion", "kalman"], ["svelte", "react"], ["vue", "react"], ["react", "vue"],
  ["testing", "hil"], ["pytest", "hil"], ["embedded", "hil"],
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
  const short = alias.length <= 3 || /^[A-Z]{2,}\s/.test(alias);
  return { id: c.id, alias, re: new RegExp(`(?<![\\p{L}\\p{N}_+#.])${escaped}(?![\\p{L}\\p{N}_+#]|\\.js\\b|-?script\\b)`, short ? "gu" : "giu") };
}));

export interface Mention { id: string; alias: string; index: number }
/** Every concept mention in the text, with its position (whole tokens only). */
export function mentions(text: string): Mention[] {
  const out: Mention[] = [];
  for (const p of PART_PATTERNS) {
    p.re.lastIndex = 0;
    for (let m = p.re.exec(text); m; m = p.re.exec(text)) out.push({ id: p.id, alias: m[0], index: m.index });
  }
  for (const p of patterns) {
    p.re.lastIndex = 0;
    for (let m = p.re.exec(text); m; m = p.re.exec(text)) {
      // "Go" only as a language when written as Go/Golang next to code words; "CAN" only in capitals with bus/protocol context.
      if (p.id === "go" && m[0] !== "Go" && !/^golang$/i.test(m[0])) continue;
      // "Windows" only as the operating system (same rule as skillMentions): not "timestamp windows" or "sliding windows".
      if (p.id === "windows" && !isWindowsOsAt(text, m.index, m[0].length)) continue;
      if (p.id === "go" && !/\b(?:language|golang|programming|backend|services?|python|java|rust|c\+\+|typescript|,)\b|,\s*$/i.test(text.slice(Math.max(0, m.index - 40), m.index + 40))) continue;
      out.push({ id: p.id, alias: m[0], index: m.index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
export const conceptIds = (text: string) => [...new Set(mentions(text).map((m) => m.id))];
