/**
 * Engineering competencies (capabilities, not technologies). The migration seeds exactly these rows
 * (`competencies.test.ts` checks the SQL against this list). A technology appearing in a repository
 * never implies a competency; contributions link to these through approved claims only.
 */
export interface CompetencyDef { id: string; name: string; category: string; parentId?: string }

const c = (id: string, name: string, category: string, parentId?: string): CompetencyDef => ({ id, name, category, parentId });

export const competencyCatalog: readonly CompetencyDef[] = [
  c("embedded-systems", "Embedded systems development", "embedded"),
  c("real-time-scheduling", "Real-time scheduling", "embedded", "embedded-systems"),
  c("hardware-integration", "Hardware integration", "embedded", "embedded-systems"),
  c("sensor-acquisition", "Sensor data acquisition", "embedded", "embedded-systems"),
  c("state-estimation", "State estimation and filtering", "embedded"),
  c("control-systems", "Control systems", "embedded"),
  c("communication-protocols", "Communication protocol implementation", "embedded"),
  c("firmware-update", "Firmware update and bootloaders", "embedded", "embedded-systems"),
  c("concurrent-architecture", "Concurrent software architecture", "systems"),
  c("fault-tolerance", "Fault detection and tolerance", "systems"),
  c("persistent-state", "Persistent state management", "systems"),
  c("messaging-pubsub", "Publish-subscribe and message-passing design", "systems"),
  c("operating-systems", "Operating systems internals", "systems"),
  c("memory-optimization", "Memory optimization", "performance"),
  c("performance-optimization", "Performance optimization", "performance"),
  c("profiling-benchmarking", "Profiling and benchmarking", "performance"),
  c("distributed-systems", "Distributed systems", "systems"),
  c("scalability", "Scalable system design", "systems", "distributed-systems"),
  c("reliability-engineering", "Reliability engineering and operations", "operations"),
  c("observability", "Observability and monitoring", "operations"),
  c("api-design", "API design", "backend"),
  c("backend-development", "Backend service development", "backend"),
  c("database-design", "Database design and querying", "backend"),
  c("data-modeling", "Data modeling", "data"),
  c("data-pipelines", "Data pipeline engineering", "data"),
  c("etl-processing", "ETL and batch processing", "data", "data-pipelines"),
  c("stream-processing", "Stream processing", "data", "data-pipelines"),
  c("analytics-reporting", "Analytics and reporting", "data"),
  c("ml-model-development", "Machine learning model development", "ml"),
  c("feature-engineering", "Feature engineering", "ml"),
  c("model-deployment", "Model deployment and serving", "ml"),
  c("computer-vision", "Computer vision", "ml"),
  c("web-frontend", "Web front-end development", "frontend"),
  c("full-stack-development", "Full-stack application development", "frontend"),
  c("mobile-development", "Mobile application development", "frontend"),
  c("ci-cd", "CI/CD pipelines", "devops"),
  c("infrastructure-as-code", "Infrastructure as code", "devops"),
  c("containerization", "Containerization and orchestration", "devops"),
  c("cloud-architecture", "Cloud architecture", "devops"),
  c("networking", "Networking", "systems"),
  c("security-engineering", "Security engineering", "security"),
  c("secure-coding", "Secure coding", "security", "security-engineering"),
  c("cryptography", "Applied cryptography", "security", "security-engineering"),
  c("automated-testing", "Automated testing", "quality"),
  c("hardware-in-the-loop", "Hardware-in-the-loop testing", "quality", "automated-testing"),
  c("simulation", "Simulation and modeling", "quality"),
  c("debugging-diagnostics", "Debugging and diagnostics", "quality"),
  c("algorithms-data-structures", "Algorithms and data structures", "foundations"),
  c("robotics", "Robotics software", "embedded"),
  c("technical-leadership", "Technical leadership", "collaboration"),
  c("code-review", "Code review", "collaboration"),
  c("technical-documentation", "Technical documentation", "collaboration"),
];

export const competencyIds: ReadonlySet<string> = new Set(competencyCatalog.map((x) => x.id));

/** SQL INSERT body for the migration (idempotent). Parents are inserted before children by list order. */
export function competencySeedSql(): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const rows = competencyCatalog.map((x) => `  (${q(x.id)}, ${q(x.name)}, ${q(x.category)}, '', ${x.parentId ? q(x.parentId) : "NULL"})`).join(",\n");
  return `INSERT INTO "competencies" ("id", "name", "category", "description", "parent_id") VALUES\n${rows}\nON CONFLICT ("id") DO NOTHING;`;
}
