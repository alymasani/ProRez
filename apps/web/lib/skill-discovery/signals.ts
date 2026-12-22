/**
 * Deterministic skill signals (Stage 2 GitHub discovery). Turns repository paths and the facts the M16E extractor reads
 * from manifests, CI and infrastructure files into skill identifiers. Pure functions: nothing is executed, installed or
 * sent to a model.
 *
 * A signal says "this repository uses X", never "the owner can do X". Personal involvement, proficiency and résumé
 * eligibility are separate dimensions decided later (inventory.ts) from commit attribution and the master record.
 *
 * Identifiers are the ATS taxonomy's concept ids (lib/ats/taxonomy.ts, built on the skill catalogue), so discovered
 * skills line up with what job postings ask for. A technology the taxonomy does not know is kept as `tech:<name>`
 * rather than dropped: the goal is that no area of the owner's GitHub is invisible.
 */
import { CONCEPTS, mentions } from "../ats/taxonomy";
import { classify, languageOf } from "../repo-index/classify";
import type { FileAnalysis, FileCategory } from "../repo-index/types";

export type SignalSource = "language" | "dependency" | "build" | "ci" | "infra" | "test" | "firmware" | "docs" | "source";
/** declared = named in a manifest; present = files exist; referenced = used in source or configuration text. */
export type SignalLevel = "declared" | "present" | "referenced";
export interface Signal { skill: string; source: SignalSource; level: SignalLevel; path: string | null; detail?: string }

const byId = new Map(CONCEPTS.map((c) => [c.id, c]));
const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export const isTech = (id: string) => id.startsWith("tech:");
/** A tech:* id the taxonomy does know becomes the taxonomy id (one skill, one identifier). */
export function canonical(id: string): string {
  if (!isTech(id)) return id;
  const known = aliasMatch(id.slice(5)); if (known) return known;
  const scoped = /^tech:(@[a-z0-9][\w.-]*)\/[\w.-]+$/.exec(id);
  return scoped ? `tech:${scoped[1]}` : id;
}
/** Signals that never count (applied at extraction and again when building the inventory from stored scans). */
export const countsAsSkill = (s: Pick<Signal, "skill" | "source">) => !((s.source === "ci" || s.source === "infra") && RUNNER_NOISE.has(s.skill));
/** Operating systems named by CI runners or base images (runs-on: windows-latest, FROM ubuntu) are not the owner's skills. */
const RUNNER_NOISE: ReadonlySet<string> = new Set(["windows", "linux"]);
export function skillName(id: string): string { return isTech(id) ? id.slice(5) : byId.get(id)?.name ?? id; }
export function skillCategory(id: string): string { return isTech(id) ? "Other technologies" : byId.get(id)?.category ?? "Other technologies"; }

/** Package names that do not spell their technology (checked before the taxonomy). Values are taxonomy aliases or names. */
const DEP_NAMES: Record<string, string> = {
  torch: "PyTorch", torchvision: "PyTorch", "pytorch-lightning": "PyTorch", lightning: "PyTorch",
  keras: "TensorFlow", "tensorflow-gpu": "TensorFlow", "tf-keras": "TensorFlow", "@tensorflow/tfjs": "TensorFlow",
  sklearn: "scikit-learn", "opencv-python": "OpenCV", "opencv-python-headless": "OpenCV", "opencv-contrib-python": "OpenCV", "opencv4nodejs": "OpenCV",
  "react-dom": "React", "react-router-dom": "React", "react-router": "React", "@vitejs/plugin-react": "React", next: "Next.js", "@sveltejs/kit": "Svelte",
  tailwindcss: "Tailwind CSS", "@tailwindcss/postcss": "Tailwind CSS", "@prisma/client": "Prisma", prisma: "Prisma",
  pg: "PostgreSQL", postgres: "PostgreSQL", psycopg2: "PostgreSQL", "psycopg2-binary": "PostgreSQL", psycopg: "PostgreSQL", asyncpg: "PostgreSQL", "@neondatabase/serverless": "PostgreSQL", "@supabase/supabase-js": "PostgreSQL",
  mysql2: "MySQL", pymysql: "MySQL", "mysql-connector-python": "MySQL", ioredis: "Redis", "sqlite3": "SQLite", "better-sqlite3": "SQLite",
  "firebase-admin": "Firebase", "@react-native-firebase/app": "Firebase", "aws-sdk": "AWS", boto3: "AWS", botocore: "AWS", "aws-cdk-lib": "AWS",
  openai: "LLM APIs", "@anthropic-ai/sdk": "LLM APIs", anthropic: "LLM APIs", langchain: "LLM APIs", "@langchain/core": "LLM APIs", "@google/genai": "Gemini API", "google-generativeai": "Gemini API", "google-genai": "Gemini API",
  jsonwebtoken: "JWT", pyjwt: "JWT", jose: "JWT", "selenium-webdriver": "Selenium", "@playwright/test": "Playwright", "react-leaflet": "Leaflet",
  pyspark: "Apache Spark", "apache-airflow": "Airflow", prophet: "Prophet", "spring-boot-starter-web": "Spring Boot", "spring-boot-starter": "Spring Boot",
  "spring-boot-starter-data-jpa": "JPA", "hibernate-core": "JPA", "junit-jupiter": "JUnit", "junit-jupiter-api": "JUnit", junit: "JUnit", "express-session": "Express.js", express: "Express.js",
  "react-native": "React Native", expo: "React Native", "jupyter": "Jupyter", notebook: "Jupyter", ipykernel: "Jupyter", "@types/node": "Node.js",
  "nodemailer": "Node.js", "socket.io": "tech:socket.io", "kafkajs": "Kafka", "kafka-python": "Kafka", "confluent-kafka": "Kafka", "amqplib": "RabbitMQ", pika: "RabbitMQ",
  "paho-mqtt": "tech:mqtt", mqtt: "tech:mqtt", "pyserial": "UART", "serialport": "UART", "bleak": "BLE", "react-native-ble-plx": "BLE", "@abandonware/noble": "BLE",
  "github.com/gin-gonic/gin": "tech:gin", "github.com/gorilla/mux": "tech:gorilla-mux", "stm32cube": "STM32", "freertos": "FreeRTOS", "freertos-kernel": "FreeRTOS",
};
/** Tooling noise: declared everywhere, says nothing about what the project does. */
const NOISE = /^(@types\/|@typescript-eslint\/|eslint|prettier|@babel\/|babel-|postcss|autoprefixer|nodemon|ts-node|tsx$|concurrently|dotenv|rimraf|cross-env|husky|lint-staged|@vitejs\/|vite-plugin|webpack|@next\/|typescript$|setuptools|wheel|pip$|black$|flake8|isort|mypy|pylint|ruff|@eslint\/|globals$|tslib|core-js|regenerator|@testing-library\/jest-dom|web-vitals|@jridgewell|@esbuild|esbuild|sass$|clsx|classnames|lucide|@radix-ui\/|date-fns|lodash|uuid|nanoid|axios|node-fetch|cors|body-parser|morgan|cookie-parser|chalk|commander|yargs|debug$|tqdm|requests$|python-dotenv|six$|typing-extensions|certifi|urllib3|idna|charset-normalizer|packaging|pyyaml|toml$|attrs$|click$|jinja2|markupsafe|itsdangerous|werkzeug|pydantic-core|annotated-types|sniffio|anyio|h11|httpcore|zipp|importlib|filelock|fsspec|sympy|networkx|mpmath|nvidia-|triton|pillow$|kiwisolver|cycler|fonttools|contourpy|pyparsing|python-dateutil|pytz|tzdata|joblib|threadpoolctl|scipy|@emotion\/|@mui\/icons|@heroicons|react-icons|framer-motion|zustand|swr$|@tanstack\/|class-variance-authority|cmdk$|embla-carousel|input-otp|react-day-picker|next-themes|@floating-ui\/|@hookform\/|react-hook-form|vaul$|sonner$|react-resizable-panels|@fontsource|react-feather|react-native-feather|pyhamcrest|py$|url$|crc$|cobs$|@vercel\/analytics|@vercel\/speed-insights|svelte-check|svelte-preprocess|@sveltejs\/adapter-|vite$|tw-animate-css|loguru|colorama|rich$|termcolor|argparse|typing$|dataclasses$|enum34|future$|pathlib$)/;

/** Exact alias: the whole name is one taxonomy mention (so "react-native" is React Native, not React). */
function aliasMatch(raw: string): string | null {
  const key = norm(raw).replace(/[-_\s.]/g, "");
  const spaced = raw.replace(/[-_]/g, " ");
  const hit = (text: string) => mentions(text).find((m) => norm(m.alias).replace(/[-_\s.]/g, "") === key)?.id ?? null;
  // Proper-noun aliases ("Zod", "Stripe") match case-sensitively; package names are lower-case, so retry capitalised.
  return hit(spaced) ?? (key.length >= 3 ? hit(spaced.charAt(0).toUpperCase() + spaced.slice(1)) : null);
}

/** Resolves a name (dependency, tool, heading) to a skill id: curated names, then an exact taxonomy alias match. */
export function resolveSkill(raw: string, opts: { allowTech?: boolean } = {}): string | null {
  const name = norm(raw).replace(/^(?:org|com|io)\.[\w.-]+:/, ""); // maven group:artifact → artifact
  if (!name || name.length > 80) return null;
  const curated = DEP_NAMES[name];
  if (curated) return curated.startsWith("tech:") ? curated : aliasMatch(curated); // never recurse: "prisma" → "Prisma" → "prisma"
  if (/^@aws-sdk\//.test(name)) return "aws";
  if (/^@azure\/|^azure-/.test(name)) return "azure";
  if (/^@google-cloud\/|^google-cloud-/.test(name)) return "gcp";
  if (/^spring-boot-starter/.test(name)) return "spring-boot";
  // Package families collapse onto their technology, so one framework is one skill (not twenty sub-packages).
  if (/^(expo(-[\w-]+)?|@expo\/[\w-]+|@react-navigation\/[\w-]+|react-native-[\w-]+|@react-native[\w-]*\/[\w-]+|jest-expo)$/.test(name)) return "react-native";
  if (/^(@sveltejs\/[\w-]+|svelte-[\w-]+|@skeletonlabs\/[\w-]+)$/.test(name)) return "svelte";
  if (/^(@tailwindcss\/[\w-]+|tailwind-merge|tailwindcss-animate|tailwind-variants)$/.test(name)) return "tailwind";
  if (/^(react-scripts|@testing-library\/react)$/.test(name)) return name === "react-scripts" ? "react" : "tech:testing-library";
  if (/^@testing-library\//.test(name)) return "tech:testing-library";
  if (/^(jest|ts-jest|babel-jest|@jest\/[\w-]+)$/.test(name)) return "tech:jest";
  if (/^(nunit|nunit3testadapter|nunit\.[\w.]+|microsoft\.net\.test\.sdk|xunit[\w.]*|mstest[\w.]*)$/.test(name)) return "tech:nunit-xunit";
  if (/^(behave|behave2cucumber|cucumber[\w-]*|@cucumber\/[\w-]+|pytest-bdd)$/.test(name)) return "tech:bdd";
  if (/^(selenium\.[\w.]+|webdriver-manager|chromedriver)$/.test(name)) return "selenium";
  if (/^(@google\/generative-ai)$/.test(name)) return "gemini-api";
  if (/^(@stripe\/[\w-]+|stripe)$/.test(name)) return "tech:stripe";
  if (/^(chart\.js|react-chartjs-2|recharts|d3|plotly|seaborn|bokeh)$/.test(name)) return "tech:data-visualization";
  if (/^@nestjs\//.test(name)) return "tech:nestjs";
  const whole = aliasMatch(raw);
  if (whole) return whole;
  if (opts.allowTech === false || NOISE.test(name)) return null;
  // An unrecognised scoped package stands for its scope (@deck.gl/core, @deck.gl/layers → one "@deck.gl" technology).
  const scoped = /^(@[a-z0-9][\w.-]*)\/[\w.-]+$/.exec(name);
  if (scoped) return `tech:${scoped[1]}`;
  return /^[a-z0-9][a-z0-9._-]{1,60}$/.test(name) ? `tech:${name}` : null;
}

const BASE = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const EXT = (p: string) => { const b = BASE(p); const i = b.lastIndexOf("."); return i <= 0 ? "" : b.slice(i + 1).toLowerCase(); };

/** Language → skill. Data formats (json, yaml, markdown, toml) are not skills. */
const LANGUAGE_SKILL: Record<string, string> = {
  typescript: "typescript", javascript: "javascript", python: "python", c: "c", cpp: "cpp", csharp: "csharp", go: "go", sql: "sql", assembly: "assembly",
  java: "java", kotlin: "tech:kotlin", rust: "rust", ruby: "tech:ruby", php: "tech:php", shell: "tech:shell", powershell: "tech:powershell", protobuf: "tech:protobuf",
  terraform: "terraform", dockerfile: "docker", cmake: "tech:cmake", make: "tech:make",
};
const EXT_SKILL: Record<string, string> = { html: "html", htm: "html", css: "css", scss: "css", vue: "vue", svelte: "svelte", ipynb: "jupyter", m: "", xaml: "tech:xaml", dart: "tech:dart", swift: "tech:swift", r: "tech:r", v: "verilog", sv: "verilog", vhd: "vhdl", vhdl: "vhdl", ino: "arduino", sol: "tech:solidity" };

/** File-presence rules (path only, no content). Each returns skill names or ids. */
const PATH_RULES: readonly { re: RegExp; skills: string[]; source: SignalSource }[] = [
  { re: /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i, skills: ["github-actions", "ci"], source: "ci" },
  { re: /(^|\/)Jenkinsfile$/, skills: ["jenkins", "ci"], source: "ci" },
  { re: /(^|\/)\.gitlab-ci\.ya?ml$|(^|\/)azure-pipelines\.ya?ml$|(^|\/)\.circleci\/config\.ya?ml$/i, skills: ["ci"], source: "ci" },
  { re: /(^|\/)(Dockerfile(\.[\w-]+)?|[\w-]+\.dockerfile)$/i, skills: ["docker"], source: "infra" },
  { re: /(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/i, skills: ["docker"], source: "infra" },
  { re: /\.tf$/i, skills: ["terraform", "iac"], source: "infra" },
  { re: /(^|\/)ansible\.cfg$|(^|\/)playbooks?\/[^/]+\.ya?ml$|(^|\/)roles\/[^/]+\/tasks\/[^/]+\.ya?ml$|(^|\/)ansible\/[^/]+\.ya?ml$/i, skills: ["ansible", "iac"], source: "infra" },
  { re: /(^|\/)(k8s|kubernetes|manifests|helm|charts)\/.+\.ya?ml$|(^|\/)(Chart|kustomization)\.ya?ml$/i, skills: ["kubernetes"], source: "infra" },
  { re: /(^|\/)[^/]*k3s[^/]*$/i, skills: ["k3s"], source: "infra" },
  { re: /(^|\/)FreeRTOSConfig\.h$|(^|\/)FreeRTOS(-Kernel)?\//, skills: ["freertos"], source: "firmware" },
  { re: /(^|\/)zephyr\/|(^|\/)prj\.conf$/i, skills: ["zephyr"], source: "firmware" },
  { re: /\.ioc$|(^|\/)stm32[\w]*\.(c|h|ld|s)$|(^|\/)STM32[\w]*_FLASH\.ld$/i, skills: ["stm32", "embedded"], source: "firmware" },
  { re: /(^|\/)platformio\.ini$/i, skills: ["tech:platformio", "embedded"], source: "build" },
  { re: /(^|\/)prisma\/schema\.prisma$/, skills: ["prisma"], source: "build" },
  { re: /(^|\/)playwright\.config\.\w+$/, skills: ["playwright", "testing"], source: "test" },
  { re: /(^|\/)(jest|vitest)\.config\.\w+$/, skills: ["unit-testing"], source: "test" },
  { re: /(^|\/)cypress(\.config\.\w+|\/)/, skills: ["tech:cypress", "testing"], source: "test" },
  { re: /(^|\/)(pytest\.ini|conftest\.py)$/, skills: ["tech:pytest", "unit-testing"], source: "test" },
  { re: /(^|\/)AndroidManifest\.xml$/, skills: ["tech:android"], source: "build" },
  { re: /(^|\/)pubspec\.yaml$/, skills: ["tech:flutter"], source: "build" },
  { re: /(^|\/)(vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|Procfile)$/i, skills: ["tech:paas-deployment"], source: "infra" },
  { re: /(^|\/)serverless\.ya?ml$/i, skills: ["aws", "tech:serverless"], source: "infra" },
  { re: /(^|\/)\.sln$|\.csproj$/i, skills: ["dotnet"], source: "build" },
  // Protocol and driver source files (vendored HAL drivers are skipped above): a project's own BLE, SPI, I2C, UART or CAN code.
  // A name must be its own word: CamelCase (HalSpiDevice) or snake_case (i2c_bus), never part of another (Spinlock, scan_x).
  { re: /(^|\/)(?:[Bb]luetooth|[Bb][Ll][Ee])\/[^/]+\.(?:c|cc|cpp|h|hpp|kt|java|swift|py|ts)$|(^|\/)(?:Ble(?=[A-Z_])|BLE(?=_|[A-Z][a-z])|Bluetooth)\w*\.(?:c|cc|cpp|h|hpp|kt|java|swift)$/, skills: ["ble"], source: "firmware" },
  { re: /(^|\/)(?:\w*(?:Spi|SPI)(?![a-z])\w*|(?:\w*_)?spi(?:_\w*)?)\.(?:c|cc|cpp|h|hpp)$/, skills: ["spi"], source: "firmware" },
  { re: /(^|\/)(?:\w*(?:I2c|I2C)(?![a-z])\w*|(?:\w*_)?i2c(?:_\w*)?)\.(?:c|cc|cpp|h|hpp)$/, skills: ["i2c"], source: "firmware" },
  { re: /(^|\/)(?:\w*(?:Uart|UART)(?![a-z])\w*|(?:\w*_)?uart(?:_\w*)?)\.(?:c|cc|cpp|h|hpp)$/, skills: ["uart"], source: "firmware" },
  { re: /(^|\/)(?:\w*(?:CanBus|CANBus|Fdcan|FDCAN)\w*|(?:\w*_)?can(?:_\w*)?)\.(?:c|cc|cpp|h|hpp)$/, skills: ["can"], source: "firmware" },
  { re: /(^|\/)pom\.xml$/, skills: ["maven"], source: "build" },
  { re: /(^|\/)build\.gradle(\.kts)?$/, skills: ["gradle"], source: "build" },
];

/** Paths whose content is worth reading for signals (bounded by the scanner's blob budget). */
export function isEvidenceFile(path: string, category: FileCategory): boolean {
  if (category === "dependencies" || category === "ci") return true;
  if (category === "infrastructure") return /\.(ya?ml|tf|hcl|cfg)$|Dockerfile/i.test(path);
  if (/(^|\/)(CMakeLists\.txt|FreeRTOSConfig\.h|platformio\.ini|schema\.prisma)$/.test(path)) return true;
  return /^README(\.\w+)?$/i.test(path);
}
/** Lower is read first: manifests and pipelines carry the most signal per byte; READMEs last. */
export function evidencePriority(path: string, category: FileCategory): number {
  const depth = path.split("/").length;
  const base = category === "dependencies" ? 0 : category === "ci" ? 1 : category === "infrastructure" ? 2 : /README/i.test(path) ? 6 : 3;
  return base * 10 + Math.min(depth, 9);
}

export interface TreeFile { path: string; blobSha: string; size: number }
export interface TreeSummary { languages: Record<string, number>; signals: Signal[]; evidence: (TreeFile & { category: FileCategory })[]; sourceDirs: Record<string, string> }

/** Path-only pass over the whole tree: languages by bytes, presence rules and candidate evidence files. */
export function summarizeTree(files: readonly TreeFile[]): TreeSummary {
  const languages: Record<string, number> = {}; const dirBytes = new Map<string, Map<string, number>>();
  const signals: Signal[] = []; const evidence: TreeSummary["evidence"] = []; const seen = new Set<string>();
  const add = (raw: Signal) => { const s = { ...raw, skill: canonical(raw.skill) }; const k = `${s.skill}|${s.source}|${s.path ?? ""}`; if (!seen.has(k)) { seen.add(k); signals.push(s); } };
  const vendoredRule = new Set(["freertos", "stm32"]);
  for (const f of files) {
    const category = classify(f.path);
    // Presence rules also see vendored kernels (FreeRTOS, STM32 HAL): a vendored kernel means the project uses it, not that its code was written here.
    for (const r of PATH_RULES) if (r.re.test(f.path)) for (const s of r.skills) {
      if ((category === "vendored" || category === "generated") && !r.skills.some((x) => vendoredRule.has(x))) continue;
      const id = s.startsWith("tech:") || byId.has(s) ? s : resolveSkill(s, { allowTech: false }); if (id) add({ skill: id, source: r.source, level: "present", path: f.path });
    }
    if (category === "vendored" || category === "generated" || category === "binary" || category === "sensitive") continue;
    if (isEvidenceFile(f.path, category)) evidence.push({ ...f, category });
    const lang = languageOf(f.path); const ext = EXT(f.path);
    const skill = (lang && LANGUAGE_SKILL[lang]) || EXT_SKILL[ext] || null;
    if (skill && ["source", "firmware", "test", "build", "infrastructure", "other"].includes(category)) {
      languages[skill] = (languages[skill] ?? 0) + f.size;
      const top = f.path.includes("/") ? f.path.split("/").slice(0, f.path.split("/").length > 2 ? 2 : 1).join("/") : ".";
      const m = dirBytes.get(skill) ?? new Map<string, number>(); m.set(top, (m.get(top) ?? 0) + f.size); dirBytes.set(skill, m);
    }
  }
  const total = Object.values(languages).reduce((a, b) => a + b, 0) || 1;
  const sourceDirs: Record<string, string> = {};
  for (const [skill, bytes] of Object.entries(languages)) {
    // A language counts when it is a meaningful share of the code (≥ 3 %) or at least 4 KB: one stray script is not a skill.
    if (bytes / total < 0.03 && bytes < 4_000) continue;
    const dirs = [...(dirBytes.get(skill) ?? new Map()).entries()].sort((a, b) => b[1] - a[1]);
    sourceDirs[skill] = dirs[0]?.[0] ?? ".";
    add({ skill, source: "language", level: "present", path: sourceDirs[skill] === "." ? null : sourceDirs[skill], detail: `${Math.round((bytes / total) * 100)} % of code bytes` });
  }
  return { languages, signals, evidence: evidence.sort((a, b) => evidencePriority(a.path, a.category) - evidencePriority(b.path, b.category)), sourceDirs };
}

/** Content pass over one evidence file, using the M16E extractor's observations (dependencies, CI steps, deploy configs, RTOS, headings). */
export function fileSignals(path: string, category: FileCategory, analysis: FileAnalysis): Signal[] {
  const out: Signal[] = []; const seen = new Set<string>();
  const add = (raw: string | null, source: SignalSource, level: SignalLevel, detail?: string) => {
    const skill = raw ? canonical(raw) : null;
    if (!skill || seen.has(`${skill}|${source}`) || ((source === "ci" || source === "infra") && RUNNER_NOISE.has(skill))) return; seen.add(`${skill}|${source}`); out.push({ skill, source, level, path, ...(detail ? { detail: detail.slice(0, 80) } : {}) }); };
  const text = (s: string, source: SignalSource, level: SignalLevel) => { for (const m of mentions(s)) add(m.id, source, level, s); };
  for (const o of analysis.observations) {
    switch (o.kind) {
      case "dependency": add(resolveSkill(o.name), "dependency", "declared", o.name); break;
      case "ci_workflow": case "ci_step": text(`${o.name} ${o.detail ?? ""}`, "ci", "referenced"); break;
      case "deploy_config": {
        text(`${o.name} ${o.detail ?? ""}`, "infra", "referenced");
        // Terraform providers/resources name their cloud: provider aws, resource aws_instance.web, google_*, azurerm_*, kubernetes_*.
        const cloud = /^(?:provider\s+)?(aws|google|azurerm|kubernetes|helm)(?:_|$)/.exec(o.name)?.[1];
        if (cloud) add(cloud === "aws" ? "aws" : cloud === "google" ? "gcp" : cloud === "azurerm" ? "azure" : "kubernetes", "infra", "referenced", o.name);
        break;
      }
      case "rtos_config": case "rtos_primitive": add("freertos", "firmware", "referenced", o.name); add("rtos", "firmware", "referenced"); break;
      case "peripheral": case "interrupt": text(o.name, "firmware", "referenced"); add("embedded", "firmware", "referenced"); break;
      case "api_route": add("rest", "source", "referenced", o.name); break;
      case "db_object": add("relational-design", "source", "referenced", o.name); break;
      // Headings are documentation, not implementation: kept at the weakest level.
      case "doc_heading": if (category === "docs") text(o.name, "docs", "present"); break;
      default: break;
    }
  }
  // Imports name libraries the code actually uses (stronger than a manifest line). Python/notebook probe files only.
  for (const i of analysis.imports) {
    if (i.relative) continue;
    const top = i.spec.split(/[./]/)[0];
    const id = IMPORT_NAMES[top] ?? resolveSkill(top, { allowTech: false });
    if (id) add(id, "source", "referenced", `import ${top}`);
  }
  return out;
}

/** Python import names that differ from their package or skill name. */
const IMPORT_NAMES: Record<string, string> = {
  cv2: "opencv", sklearn: "scikit-learn", torch: "pytorch", torchvision: "pytorch", tensorflow: "tensorflow", keras: "tensorflow", tf: "tensorflow",
  numpy: "numpy", np: "numpy", pandas: "pandas", matplotlib: "matplotlib", serial: "uart", bleak: "ble", rclpy: "tech:ros", rospy: "tech:ros",
  fastapi: "fastapi", flask: "flask", django: "django", selenium: "selenium", pytest: "tech:pytest", boto3: "aws", openai: "llm", anthropic: "llm",
  pyspark: "spark", airflow: "airflow", transformers: "tech:huggingface-transformers", ultralytics: "tech:yolo", PIL: "", scipy: "", jupyter: "jupyter",
};

/** Code cells of a Jupyter notebook as plain Python (outputs and markdown dropped). Malformed JSON yields "". */
export function notebookCode(raw: string): string {
  try {
    const nb = JSON.parse(raw) as { cells?: { cell_type?: string; source?: string | string[] }[] };
    return (nb.cells ?? []).filter((c) => c.cell_type === "code").map((c) => (Array.isArray(c.source) ? c.source.join("") : c.source ?? "")).join("\n");
  } catch { return ""; }
}
