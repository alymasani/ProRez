import type { PrismaClient } from "../generated/prisma/client";

export function normalizeSkill(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

const entries = [
  ["javascript", "JavaScript", "Languages", ["JS", "ECMAScript"]],
  ["typescript", "TypeScript", "Languages", ["TS"]],
  ["python", "Python", "Languages", []],
  ["go", "Go", "Languages", ["Golang"]],
  ["c", "C", "Languages", ["ANSI C", "C language"]],
  ["cpp", "C++", "Languages", ["C plus plus", "CPP"]],
  ["csharp", "C#", "Languages", ["C Sharp"]],
  ["rust", "Rust", "Languages", []],
  ["java", "Java", "Languages", []],
  ["sql", "SQL", "Databases", []],
  ["postgresql", "PostgreSQL", "Databases", ["Postgres"]],
  ["mysql", "MySQL", "Databases", []],
  ["redis", "Redis", "Databases", []],
  ["relational-design", "Relational database design", "Databases", ["relational modeling", "database modelling"]],
  ["backend", "Backend engineering", "Backend", ["backend development", "back-end development"]],
  ["rest", "REST APIs", "Backend", ["REST API", "RESTful API", "RESTful APIs"]],
  ["node", "Node.js", "Backend", ["NodeJS"]],
  ["dotnet", ".NET", "Backend", ["dotnet", "ASP.NET"]],
  ["django", "Django", "Backend", []],
  ["fastapi", "FastAPI", "Backend", []],
  ["frontend", "Frontend engineering", "Frontend", ["front-end development"]],
  ["react", "React", "Frontend", ["React.js", "ReactJS"]],
  ["next", "Next.js", "Frontend", ["NextJS"]],
  ["vue", "Vue", "Frontend", ["Vue.js", "VueJS"]],
  ["css", "CSS", "Frontend", ["CSS3"]],
  ["aws", "Amazon Web Services", "Cloud", ["AWS"]],
  ["azure", "Microsoft Azure", "Cloud", ["Azure"]],
  ["gcp", "Google Cloud", "Cloud", ["GCP", "Google Cloud Platform"]],
  ["linux", "Linux", "Operating systems", []],
  ["windows", "Windows", "Operating systems", []],
  ["systems", "Systems programming", "Systems", ["system programming"]],
  ["concurrency", "Concurrency", "Systems", ["multithreading", "multithreaded"]],
  ["embedded", "Embedded systems", "Embedded", ["embedded software", "firmware development", "embedded integration"]],
  ["freertos", "FreeRTOS", "RTOS", []],
  ["zephyr", "Zephyr RTOS", "RTOS", []],
  ["realtime", "Real-time scheduling", "RTOS", ["real time scheduling", "real-time task scheduling"]],
  ["stm32", "STM32", "Microcontrollers", []],
  ["arm", "ARM Cortex-M", "Microcontrollers", ["Cortex-M"]],
  ["networking", "Networking", "Networking", ["computer networking"]],
  ["tcp", "TCP/IP", "Networking", []],
  ["security", "Security engineering", "Cybersecurity", ["cybersecurity engineering"]],
  ["security-automation", "Security automation", "Cybersecurity", []],
  ["data-engineering", "Data engineering", "Data", ["data pipelines"]],
  ["spark", "Apache Spark", "Data", []],
  ["airflow", "Apache Airflow", "Data", ["Airflow"]],
  ["ml", "Machine learning", "AI and ML", ["machine learning engineering"]],
  ["pytorch", "PyTorch", "AI and ML", []],
  ["tensorflow", "TensorFlow", "AI and ML", []],
  ["docker", "Docker", "DevOps", ["Docker Compose"]],
  ["kubernetes", "Kubernetes", "DevOps", ["K8s"]],
  ["terraform", "Terraform", "DevOps", []],
  ["ci", "Continuous integration", "DevOps", ["CI/CD", "continuous delivery"]],
  ["git", "Git", "Engineering methods", []],
  ["agile", "Agile development", "Engineering methods", ["Scrum"]],
  ["automation", "Automation", "Automation", ["workflow automation"]],
  ["power-automate", "Power Automate", "Automation", ["Microsoft Power Automate"]],
  ["testing", "Automated testing", "Testing", ["test automation", "QA automation"]],
  ["unit-testing", "Unit testing", "Testing", ["unit tests"]],
  ["playwright", "Playwright", "Testing", []],
  ["selenium", "Selenium", "Testing", []],
  // Added 2026-11-24 from the owner's master resume (bare ambiguous words such as
  // "Excel", "Spring" or "Express" are deliberately not aliases: they match prose).
  ["html", "HTML", "Frontend", ["HTML5"]],
  ["assembly", "Assembly language", "Languages", ["assembly programming", "ARM assembly", "x86 assembly"]],
  ["spi", "SPI", "Embedded", ["Serial Peripheral Interface", "SPI bus"]],
  ["device-drivers", "Device drivers", "Embedded", ["driver development", "peripheral drivers", "ADC drivers"]],
  ["sensor-calibration", "Sensor calibration", "Embedded", ["calibrating sensors"]],
  ["arduino", "Arduino", "Microcontrollers", []],
  ["kalman", "Kalman filtering", "Signal processing", ["Kalman filter", "Kalman filters", "Unscented Kalman Filter", "Extended Kalman Filter", "UKF", "EKF"]],
  ["sensor-fusion", "Sensor fusion", "Signal processing", ["sensor data fusion", "IMU integration", "state estimation"]],
  ["flask", "Flask", "Backend", []],
  ["spring-boot", "Spring Boot", "Backend", ["Spring Framework", "SpringBoot"]],
  ["express", "Express.js", "Backend", ["ExpressJS", "Express framework"]],
  ["prisma", "Prisma ORM", "Backend", ["Prisma"]],
  ["jpa", "JPA", "Backend", ["Java Persistence API", "Hibernate"]],
  ["jwt", "JWT authentication", "Backend", ["JWT", "JSON Web Token", "JSON Web Tokens"]],
  ["svelte", "Svelte", "Frontend", ["SvelteKit"]],
  ["tailwind", "Tailwind CSS", "Frontend", ["TailwindCSS"]],
  ["leaflet", "Leaflet", "Frontend", ["Leaflet.js"]],
  ["winui", "WinUI 3", "Desktop", ["WinUI"]],
  ["mvvm", "MVVM", "Desktop", ["Model-View-ViewModel"]],
  ["react-native", "React Native", "Mobile", []],
  ["sqlite", "SQLite", "Databases", []],
  ["firebase", "Firebase", "Cloud", ["Firestore", "Firebase Auth", "Firebase Authentication"]],
  ["dynamodb", "DynamoDB", "Databases", ["Amazon DynamoDB"]],
  ["data-analysis", "Data analysis", "Data", ["data analytics", "exploratory data analysis"]],
  ["pandas", "Pandas", "Data", []],
  ["numpy", "NumPy", "Data", []],
  ["matplotlib", "Matplotlib", "Data", []],
  ["statistics", "Statistical analysis", "Data", ["statistical analysis", "statistical testing", "hypothesis testing", "ANOVA"]],
  ["power-bi", "Power BI", "Data", ["PowerBI", "Microsoft Power BI"]],
  ["excel", "Microsoft Excel", "Data", ["MS Excel", "Excel spreadsheets", "Excel VBA"]],
  ["adobe-analytics", "Adobe Analytics", "Data", []],
  ["scikit-learn", "scikit-learn", "AI and ML", ["sklearn", "scikit learn"]],
  ["forecasting", "Time-series forecasting", "AI and ML", ["time series forecasting", "Prophet"]],
  ["opencv", "OpenCV", "AI and ML", []],
  ["llm", "LLM APIs", "AI and ML", ["OpenAI API", "large language models", "LLMs"]],
  // Catalogue entries only: a catalogue row is vocabulary, never a claim that the owner is proficient (that needs a user_skills row the owner creates).
  ["gemini-api", "Gemini Developer API", "AI and ML", ["Gemini API", "Google Gemini API", "Gemini Interactions API"]],
  ["claude-code-cli", "Claude Code CLI", "AI and ML", ["Claude Code", "Claude Code command line"]],
  ["zod", "Zod", "Backend", ["Zod schemas", "Zod validation"]],
  ["power-apps", "Power Apps", "Automation", ["PowerApps", "Microsoft Power Apps", "Power Platform", "Microsoft Power Platform"]],
  ["sharepoint", "SharePoint", "Automation", ["Microsoft SharePoint"]],
  ["junit", "JUnit", "Testing", []],
  ["maven", "Maven", "Engineering methods", ["Apache Maven"]],
  ["gradle", "Gradle", "Engineering methods", []],
  ["jupyter", "Jupyter", "Data", ["Jupyter Notebook", "Jupyter Notebooks"]],
  ["solidworks", "SolidWorks", "Mechanical design", []],
] as const;

export const skillCatalog = entries.map(([id, name, category, aliases]) => ({ id, name, category, aliases: [name, ...aliases] }));

/**
 * Catalogue rows that exist only so the owner can hold them as `user_skills` (2026-12-21 owner-confirmed skills).
 * Ids and names match the ATS taxonomy concepts (lib/ats/taxonomy.ts EXTRA), so a claimed skill is recognised by the
 * qualification scanner. Deliberately NOT part of `skillCatalog`: composition scoring (lib/composition/scoring.ts) reads
 * `skillCatalog` aliases and Resume Studio is frozen, so these rows reach the database without changing any score.
 */
export const catalogSupplement = [
  { id: "bash", name: "Shell scripting", category: "Languages" },
  { id: "kotlin", name: "Kotlin", category: "Languages" },
  { id: "swift", name: "Swift", category: "Languages" },
  { id: "android", name: "Android development", category: "Mobile" },
  { id: "uart", name: "UART", category: "Embedded" },
  { id: "iac", name: "Infrastructure as code", category: "DevOps" },
  { id: "ansible", name: "Ansible", category: "DevOps" },
  { id: "k3s", name: "k3s", category: "DevOps" },
  { id: "jenkins", name: "Jenkins", category: "DevOps" },
  { id: "github-actions", name: "GitHub Actions", category: "DevOps" },
  { id: "pytest", name: "pytest", category: "Testing" },
  { id: "microcontrollers", name: "Microcontrollers", category: "Embedded" },
  { id: "realtime-systems", name: "Real-time systems", category: "Embedded" },
  { id: "ble", name: "Bluetooth Low Energy", category: "Embedded" },
  { id: "comm-protocols", name: "Communication protocols", category: "Embedded" },
  { id: "cloud", name: "Cloud platforms", category: "DevOps" },
  { id: "programming-language", name: "Programming languages", category: "Languages" },
] as const;

export const skillRelationships = [
  ["cpp", "systems", "transferable_foundation", .86], ["c", "systems", "transferable_foundation", .86],
  ["freertos", "realtime", "transferable_foundation", .95], ["freertos", "concurrency", "transferable_foundation", .82],
  ["freertos", "linux", "distinct", 0], ["c", "cpp", "distinct", 0],
  ["stm32", "embedded", "transferable_foundation", .88], ["arm", "embedded", "transferable_foundation", .76],
  ["python", "automation", "transferable_foundation", .7], ["go", "backend", "transferable_foundation", .75],
  ["postgresql", "relational-design", "transferable_foundation", .85],
  ["power-automate", "automation", "transferable_foundation", .85], ["pytorch", "ml", "transferable_foundation", .84],
  ["tensorflow", "ml", "transferable_foundation", .84], ["backend", "kubernetes", "transferable_foundation", .35],
  ["docker", "kubernetes", "transferable_foundation", .55], ["javascript", "typescript", "closely_related", .68],
  ["react", "next", "transferable_foundation", .76], ["unit-testing", "testing", "closely_related", .74],
  ["flask", "fastapi", "closely_related", .8], ["flask", "backend", "transferable_foundation", .75], ["fastapi", "flask", "closely_related", .8],
  ["spring-boot", "backend", "transferable_foundation", .78], ["express", "node", "closely_related", .82], ["express", "backend", "transferable_foundation", .72],
  ["kalman", "sensor-fusion", "transferable_foundation", .85], ["spi", "embedded", "transferable_foundation", .8], ["device-drivers", "embedded", "transferable_foundation", .85],
  ["pandas", "data-analysis", "transferable_foundation", .85], ["power-bi", "data-analysis", "transferable_foundation", .75],
  ["power-apps", "automation", "transferable_foundation", .8], ["junit", "unit-testing", "closely_related", .85], ["sqlite", "sql", "transferable_foundation", .7],
  ["scikit-learn", "ml", "transferable_foundation", .8], ["svelte", "frontend", "transferable_foundation", .7], ["react", "frontend", "transferable_foundation", .8],
  ["gemini-api", "llm", "closely_related", .9], ["claude-code-cli", "llm", "transferable_foundation", .6], ["zod", "typescript", "transferable_foundation", .55],
  ["playwright", "testing", "transferable_foundation", .9], ["selenium", "testing", "transferable_foundation", .81],
] as const;

export async function ensureSkillCatalog(db: PrismaClient) {
  // Additive: new catalogue entries reach existing databases (all inserts skip duplicates).
  const ids = [...skillCatalog.map(({ id }) => id), ...catalogSupplement.map(({ id }) => id)];
  const [skills, relationships] = await Promise.all([
    db.skill.count({ where: { id: { in: ids } } }),
    db.skillRelationship.count(),
  ]);
  if (skills === ids.length && relationships >= skillRelationships.length) return;
  await db.$transaction(async (tx) => {
    await tx.skill.createMany({ data: [...skillCatalog, ...catalogSupplement].map(({ id, name, category }) => ({ id, name, category })), skipDuplicates: true });
    const aliases = new Map(skillCatalog.flatMap((skill) => skill.aliases.map((alias) => [normalizeSkill(alias), skill.id] as const)));
    await tx.skillAlias.createMany({ data: [...aliases].map(([alias, skillId]) => ({ alias, skillId })), skipDuplicates: true });
    await tx.skillRelationship.createMany({
      data: skillRelationships.map(([fromId, toId, type, strength]) => ({ fromId, toId, type, strength })),
      skipDuplicates: true,
    });
  });
}
