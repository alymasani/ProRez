/**
 * Deterministic per-file extraction. Pure text pattern matching: nothing is executed, imported or installed.
 * Patterns avoid nested quantifiers (no catastrophic backtracking) and lines over 2000 chars are skipped (minified).
 * Observations are facts about text; they never assert use, success, completeness or personal ownership.
 */
import { containsSecret, redactSecrets } from "../github/secrets";
import type { FileAnalysis, FileCategory, Observation, ObservationKind, EvidenceLevel, SourceRef, Symbol } from "./types";

const MAX_LINE = 2000;
const clip = (s: string, n = 120) => s.replace(/\s+/g, " ").trim().slice(0, n);
const CAVEAT: Partial<Record<ObservationKind, string>> = {
  dependency: "declared in a manifest; not proof it is used",
  import: "import statement present; not proof the code path runs",
  test_case: "test source present; not proof it was run or passed",
  doc_heading: "documented; not proof of implementation",
  ci_workflow: "workflow defined; not proof it ran or passed",
  ci_step: "configured step; not proof it ran or passed",
  deploy_config: "configuration present; not proof of deployment",
  rtos_config: "configuration value in source; not measured behaviour",
  rtos_primitive: "created in source; not proof of runtime behaviour",
  peripheral: "initialised or declared in source; not proof of working hardware",
  api_route: "route declared; not proof it is served or correct",
  api_definition: "definition present; not proof of implementation",
};

export interface ExtractOptions { maxObservations: number; knownSecrets?: readonly string[] }

class Collector {
  symbols: Symbol[] = []; imports: FileAnalysis["imports"] = []; observations: Observation[] = []; truncated = false;
  constructor(private ref: (line: number) => SourceRef, private max: number) {}
  obs(kind: ObservationKind, name: string, line: number, evidence: EvidenceLevel, detail?: string) {
    const n = clip(name); if (!n || containsSecret(n) || (detail && containsSecret(detail))) return;
    if (this.observations.length >= this.max) { this.truncated = true; return; }
    this.observations.push({ kind, name: n, ...(detail ? { detail: clip(detail) } : {}), evidence, ...(CAVEAT[kind] ? { caveat: CAVEAT[kind] } : {}), ref: this.ref(line) });
  }
  sym(s: Symbol) { if (this.symbols.length < this.max && s.name && !containsSecret(s.name)) this.symbols.push({ ...s, name: clip(s.name, 100) }); else this.truncated = true; }
  imp(spec: string, line: number, relative: boolean) { if (this.imports.length < this.max * 2 && spec && !containsSecret(spec)) this.imports.push({ spec: clip(spec, 200), line, relative }); }
}

type LineFn = (c: Collector, line: string, n: number, ctx: { path: string; lines: string[] }) => void;

// ---------- language handlers ----------
const tsLine: LineFn = (c, l, n, { path }) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*import\s+(?:type\s+)?(?:[\w*${},\s]+?\s+from\s+)?["']([^"']+)["']/.exec(l)) || (m = /^\s*export\s+(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["']/.exec(l))) { c.imp(m[1], n, m[1].startsWith(".")); return; }
  for (const r of l.matchAll(/\b(?:require|import)\(\s*["']([^"']+)["']\s*\)/g)) c.imp(r[1], n, r[1].startsWith("."));
  if ((m = /^\s*(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(l))) c.sym({ name: m[2], kind: "function", line: n, exported: !!m[1] });
  else if ((m = /^\s*(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(l))) c.sym({ name: m[2], kind: "class", line: n, exported: !!m[1] });
  else if ((m = /^\s*(export\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(l))) c.sym({ name: m[2], kind: "interface", line: n, exported: !!m[1] });
  else if ((m = /^\s*(export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/.exec(l))) c.sym({ name: m[2], kind: "type", line: n, exported: !!m[1] });
  else if ((m = /^\s*(export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(l))) c.sym({ name: m[2], kind: "enum", line: n, exported: !!m[1] });
  else if ((m = /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/.exec(l))) c.sym({ name: m[1], kind: "function", line: n, exported: true });
  if ((m = /\b(?:app|router|server|api|fastify)\.(get|post|put|delete|patch)\(\s*["'`](\/[^"'`]*)["'`]/.exec(l))) c.obs("api_route", `${m[1].toUpperCase()} ${m[2]}`, n, "referenced");
  if (/(^|\/)route\.[tj]s$/.test(path) && (m = /^\s*export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|DELETE|PATCH)\b/.exec(l))) c.obs("api_route", `${m[1]} ${path.replace(/^(?:src\/)?app/, "").replace(/\/route\.[tj]s$/, "") || "/"}`, n, "referenced", "Next.js route handler file");
  if ((m = /^\s*(?:describe|it|test)(?:\.(?:only|skip|each))?\(\s*["'`]([^"'`]{1,100})["'`]/.exec(l))) c.obs("test_case", m[1], n, "present");
};

const pyLine: LineFn = (c, l, n) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*from\s+([.\w]+)\s+import\b/.exec(l))) { c.imp(m[1], n, m[1].startsWith(".")); return; }
  if ((m = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/.exec(l))) { for (const p of m[1].split(",")) c.imp(p.trim().split(/\s+as\s+/)[0], n, false); return; }
  if ((m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(l))) { c.sym({ name: m[2], kind: m[1] ? "method" : "function", line: n, exported: !m[2].startsWith("_") }); if (/^test_/.test(m[2])) c.obs("test_case", m[2], n, "present"); }
  else if ((m = /^class\s+([A-Za-z_]\w*)/.exec(l))) c.sym({ name: m[1], kind: "class", line: n, exported: !m[1].startsWith("_") });
  if ((m = /^\s*@\w+\.(get|post|put|delete|patch)\(\s*["'](\/[^"']*)["']/.exec(l))) c.obs("api_route", `${m[1].toUpperCase()} ${m[2]}`, n, "referenced");
  else if ((m = /^\s*@\w+\.route\(\s*["'](\/[^"']*)["']/.exec(l))) c.obs("api_route", `ROUTE ${m[1]}`, n, "referenced");
};

const cLine: LineFn = (c, l, n, { path }) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/.exec(l))) { c.imp(m[2], n, m[1] === '"'); return; }
  if ((m = /^(?:static\s+|inline\s+|extern\s+)*(?:[A-Za-z_]\w*[\s*]+)+\**([A-Za-z_]\w*)\s*\(([^;{]*)\)?\s*\{?\s*$/.exec(l)) && !/^\s*(?:if|for|while|switch|return|else|do)\b/.test(l)) {
    const name = m[1];
    if (/_IRQHandler$/.test(name)) { c.sym({ name, kind: "isr", line: n }); c.obs("interrupt", name, n, "present", "interrupt handler defined"); }
    else if (/\*\s*\w*(argument|pvParameters|arg|params?)\b/i.test(m[2] ?? "") && /^(?:void\s+)/.test(l)) { c.sym({ name, kind: "task", line: n }); }
    else c.sym({ name, kind: "function", line: n, exported: !/^\s*static\b/.test(l) });
    if (/^test_/.test(name) && /void\s+test_/.test(l)) c.obs("test_case", name, n, "present", "Unity-style test function");
  }
  if ((m = /^\s*(?:typedef\s+)?(struct|enum|union|class)\s+([A-Za-z_]\w*)\s*\{?/.exec(l)) && !/;\s*$/.test(l)) c.sym({ name: m[2], kind: m[1] === "enum" ? "enum" : m[1] === "class" ? "class" : "struct", line: n });
  for (const r of l.matchAll(/\b(?:HAL|LL)_([A-Z0-9]+)_(?:Init|MspInit)\b|\bMX_([A-Z0-9_]+)_Init\b/g)) c.obs("peripheral", r[1] ?? r[2], n, "referenced", "initialisation call present");
  for (const r of l.matchAll(/\b(xTaskCreate(?:Static)?|osThreadNew|osThreadCreate|xQueueCreate(?:Static)?|osMessageQueueNew|xSemaphoreCreate(?:Binary|Counting|Mutex|RecursiveMutex)(?:Static)?|osMutexNew|osSemaphoreNew|xTimerCreate|osTimerNew|xEventGroupCreate|xStreamBufferCreate|xMessageBufferCreate|vTaskStartScheduler|osKernelStart)\b/g)) c.obs("rtos_primitive", r[1], n, "referenced");
  if ((m = /^\s*TEST(?:_F|_P)?\(\s*(\w+)\s*,\s*(\w+)\s*\)/.exec(l))) c.obs("test_case", `${m[1]}.${m[2]}`, n, "present", "GoogleTest case");
  if ((m = /^\s*RUN_TEST\(\s*(\w+)/.exec(l))) c.obs("test_case", m[1], n, "present", "Unity RUN_TEST");
  if (/(^|\/)FreeRTOSConfig\.h$/.test(path) && (m = /^\s*#\s*define\s+(config[A-Z0-9_]+)\s+\(?\s*([\w.+*()\s/-]{1,40}?)\s*\)?\s*(?:\/[/*].*)?$/.exec(l))) c.obs("rtos_config", m[1], n, "present", m[2]);
};

const csLine: LineFn = (c, l, n, { lines }) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*(?:global\s+)?using\s+(?:static\s+)?([\w.]+)\s*;/.exec(l))) { c.imp(m[1], n, false); return; }
  if ((m = /^\s*(?:public|internal|private|protected)?\s*(?:static\s+|abstract\s+|sealed\s+|partial\s+)*(class|interface|record|struct|enum)\s+([A-Za-z_]\w*)/.exec(l))) c.sym({ name: m[2], kind: m[1] === "interface" ? "interface" : m[1] === "enum" ? "enum" : m[1] === "struct" ? "struct" : "class", line: n, exported: /\bpublic\b/.test(l) });
  else if ((m = /^\s*public\s+(?:static\s+|async\s+|virtual\s+|override\s+)*[\w<>\[\],.?]+\s+([A-Za-z_]\w*)\s*\(/.exec(l))) c.sym({ name: m[1], kind: "method", line: n, exported: true });
  if ((m = /^\s*\[(Http(?:Get|Post|Put|Delete|Patch))(?:\(\s*"([^"]*)"\s*\))?\]/.exec(l))) c.obs("api_route", `${m[1].replace("Http", "").toUpperCase()} /${m[2] ?? ""}`, n, "referenced", "ASP.NET attribute");
  if (/^\s*\[(Fact|Theory|Test|TestMethod|TestCase)\b/.test(l)) { const next = /\b([A-Za-z_]\w*)\s*\(/.exec(lines.slice(n, n + 4).join(" ").replace(/\[[^\]]*\]/g, "")); if (next) c.obs("test_case", next[1], n, "present"); }
};

const goLine: LineFn = (c, l, n, { lines }) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*import\s+(?:\w+\s+)?"([^"]+)"/.exec(l))) { c.imp(m[1], n, m[1].startsWith(".")); return; }
  if (/^import\s*\(/.test(l)) { for (let i = n; i < Math.min(lines.length, n + 60) && !/^\)/.test(lines[i]); i++) { const x = /^\s*(?:[\w.]+\s+)?"([^"]+)"/.exec(lines[i]); if (x) c.imp(x[1], i + 1, false); } return; }
  if ((m = /^func\s+(?:\(\s*\w*\s*\*?(\w+)\s*\)\s*)?([A-Za-z_]\w*)\s*\(/.exec(l))) { c.sym({ name: m[1] ? `${m[1]}.${m[2]}` : m[2], kind: m[1] ? "method" : "function", line: n, exported: /^[A-Z]/.test(m[2]) }); if (/^Test[A-Z_0-9]/.test(m[2]) && !m[1]) c.obs("test_case", m[2], n, "present"); }
  else if ((m = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(l))) c.sym({ name: m[1], kind: m[2] === "struct" ? "struct" : "interface", line: n, exported: /^[A-Z]/.test(m[1]) });
  if ((m = /\b(?:HandleFunc|Handle)\(\s*"(\/[^"]*)"/.exec(l)) || (m = /\b\w+\.(?:GET|POST|PUT|DELETE|PATCH)\(\s*"(\/[^"]*)"/.exec(l))) c.obs("api_route", m[1], n, "referenced");
};

const sqlLine: LineFn = (c, l, n) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*create\s+(?:or\s+replace\s+)?(?:(?:unique|materialized|temporary|temp)\s+)*(table|view|index|function|procedure|trigger|type|extension|schema)\s+(?:if\s+not\s+exists\s+)?(?:concurrently\s+)?("?[\w.]+"?)/i.exec(l))) {
    const kind = m[1].toLowerCase(); const name = m[2].replace(/"/g, "");
    c.obs("db_object", name, n, "present", `CREATE ${kind.toUpperCase()}`);
    if (kind === "table" || kind === "view") c.sym({ name, kind: kind === "table" ? "table" : "view", line: n });
  } else if ((m = /^\s*alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?("?[\w.]+"?)/i.exec(l))) c.obs("db_object", m[1].replace(/"/g, ""), n, "present", "ALTER TABLE");
};

const prismaLine: LineFn = (c, l, n) => { const m = /^\s*(model|enum)\s+(\w+)\s*\{/.exec(l); if (m) { c.obs("db_object", m[2], n, "present", `Prisma ${m[1]}`); c.sym({ name: m[2], kind: m[1] === "model" ? "table" : "enum", line: n }); } };

const mdLine: LineFn = (c, l, n) => { const m = /^(#{1,3})\s+(.{2,100})$/.exec(l); if (m) c.obs("doc_heading", m[2], n, "present"); };

const protoLine: LineFn = (c, l, n) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*import\s+"([^"]+)"/.exec(l))) c.imp(m[1], n, true);
  else if ((m = /^\s*service\s+(\w+)/.exec(l))) c.obs("api_definition", m[1], n, "present", "gRPC service");
  else if ((m = /^\s*rpc\s+(\w+)/.exec(l))) c.obs("api_route", `rpc ${m[1]}`, n, "present");
  else if ((m = /^\s*message\s+(\w+)/.exec(l))) c.sym({ name: m[1], kind: "struct", line: n });
};

const tfLine: LineFn = (c, l, n) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*resource\s+"([\w-]+)"\s+"([\w-]+)"/.exec(l))) c.obs("deploy_config", `${m[1]}.${m[2]}`, n, "present", "Terraform resource");
  else if ((m = /^\s*provider\s+"([\w-]+)"/.exec(l))) c.obs("deploy_config", `provider ${m[1]}`, n, "present");
  else if ((m = /^\s*module\s+"([\w-]+)"/.exec(l))) c.obs("deploy_config", `module ${m[1]}`, n, "present");
};

const dockerLine: LineFn = (c, l, n) => {
  let m: RegExpExecArray | null;
  if ((m = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(l))) c.obs("deploy_config", `base image ${m[1]}`, n, "present", "Dockerfile FROM");
  else if ((m = /^\s*EXPOSE\s+(\d{1,5})/i.exec(l))) c.obs("deploy_config", `exposes port ${m[1]}`, n, "present");
};

const RUN_TOOLS = /\b(terraform|kubectl|helm|docker|npm|pnpm|yarn|pytest|go test|cargo|make|cmake|dotnet|gradle|mvn|platformio|openocd|arm-none-eabi-gcc|ansible|pip)\b/;
const ymlLine: LineFn = (c, l, n, ctx) => {
  const { path, lines } = ctx; let m: RegExpExecArray | null;
  if (/(^|\/)\.github\/workflows\//.test(path)) {
    if (n === 1 || (!lines.slice(0, n - 1).some((x) => /^name:/.test(x)) && /^name:/.test(l))) { if ((m = /^name:\s*(.+)$/.exec(l))) c.obs("ci_workflow", m[1].replace(/^["']|["']$/g, ""), n, "present", path.split("/").pop()); }
    if ((m = /^on:\s*(.*)$/.exec(l))) c.obs("ci_step", `trigger ${m[1] || "(block)"}`, n, "present");
    else if ((m = /^\s{2}(push|pull_request|schedule|workflow_dispatch|release):/.exec(l))) c.obs("ci_step", `trigger ${m[1]}`, n, "present");
    if ((m = /^\s{2}([\w-]+):\s*$/.exec(l)) && lines.slice(0, n - 1).some((x) => /^jobs:\s*$/.test(x)) && !lines.slice(0, n - 1).some((x, i) => i > lines.findIndex((y) => /^jobs:\s*$/.test(y)) && /^\S/.test(x))) c.obs("ci_step", `job ${m[1]}`, n, "present");
    if ((m = /\buses:\s*([\w./-]+@[\w.-]+)/.exec(l))) c.obs("ci_step", `uses ${m[1]}`, n, "present");
    if (/\brun:/.test(l) && (m = RUN_TOOLS.exec(l))) c.obs("ci_step", `runs ${m[1]}`, n, "present");
  } else if (/(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/.test(path)) {
    if ((m = /^\s{2}([\w-]+):\s*$/.exec(l)) && lines.slice(0, n - 1).some((x) => /^services:\s*$/.test(x))) c.obs("deploy_config", `service ${m[1]}`, n, "present", "docker compose");
    if ((m = /^\s+image:\s*["']?([^\s"']+)/.exec(l))) c.obs("deploy_config", `image ${m[1]}`, n, "present");
  } else if ((m = /^openapi:\s*["']?([\d.]+)/.exec(l))) c.obs("api_definition", `OpenAPI ${m[1]}`, n, "present");
  else if ((m = /^\s{2}(\/[^\s:]*):\s*$/.exec(l)) && lines.some((x) => /^(openapi|swagger):/.test(x))) c.obs("api_route", m[1], n, "present", "OpenAPI path");
  else if ((m = /^kind:\s*(\w+)\s*$/.exec(l)) && lines.some((x) => /^apiVersion:/.test(x))) c.obs("deploy_config", `k8s ${m[1]}`, n, "present");
  else if (/(^|\/)(\.gitlab-ci|azure-pipelines|\.circleci\/config|\.travis)/.test(path) && (m = /^\s*(?:-\s*)?(?:script|steps|stage|stages|image):/.exec(l))) c.obs("ci_step", `section ${m[0].replace(/[-:\s]/g, "")}`, n, "present");
};

// ---------- manifests ----------
function manifest(c: Collector, path: string, content: string, lines: string[]) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (base === "package.json") {
    let j: unknown; try { j = JSON.parse(content); } catch { return; }
    const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
    for (const sec of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const d = o[sec]; if (d && typeof d === "object") for (const [k, v] of Object.entries(d as Record<string, unknown>)) c.obs("dependency", k, lineOf(lines, `"${k}"`), "declared", `${sec} ${typeof v === "string" ? v.slice(0, 40) : ""}`.trim());
    }
    const s = o.scripts; if (s && typeof s === "object") for (const k of Object.keys(s as object)) c.obs("build_target", `npm script ${k}`, lineOf(lines, `"${k}"`), "declared", "script name only; commands are never run or stored");
    return;
  }
  lines.forEach((l, i) => {
    const n = i + 1; let m: RegExpExecArray | null;
    if (/^requirements[\w.-]*\.txt$/.test(base)) { if ((m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*((?:[<>=!~]=?|===)\s*[\w.*+-]+)?/.exec(l)) && !/^\s*[#-]/.test(l)) c.obs("dependency", m[1], n, "declared", `requirements ${m[2] ?? ""}`.trim()); }
    else if (base === "pyproject.toml" || base === "Pipfile") { if ((m = /^\s*"([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*[<>=!~;\s"].*",?\s*$/.exec(l)) || (m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*["{]/.exec(l)) && !/^(name|version|description|python|readme|license|authors|requires-python|build-backend|requires|packages|include|exclude)\b/.test(l)) c.obs("dependency", m![1], n, "declared", base); }
    else if (base === "go.mod") { if ((m = /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[\w./~-]+)\s+(v[\w.+-]+)/.exec(l))) c.obs("dependency", m[1], n, "declared", m[2]); }
    else if (/\.(cs|fs|vb)proj$/.test(base) || base === "packages.config") { if ((m = /<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]*)")?/.exec(l)) || (m = /<package\s+id="([^"]+)"(?:\s+version="([^"]*)")?/.exec(l))) c.obs("dependency", m[1], n, "declared", m[2]); }
    else if (base === "Cargo.toml") { if ((m = /^([A-Za-z0-9_-]+)\s*=\s*["{]/.exec(l)) && !/^(name|version|edition|authors|description|license|readme|repository|resolver)\b/.test(l)) c.obs("dependency", m[1], n, "declared", "Cargo.toml"); }
    else if (base === "CMakeLists.txt") {
      if ((m = /^\s*add_(executable|library)\(\s*([\w.-]+)/i.exec(l))) c.obs("build_target", `${m[1].toLowerCase()} ${m[2]}`, n, "declared");
      else if ((m = /^\s*find_package\(\s*([\w.-]+)/i.exec(l))) c.obs("dependency", m[1], n, "declared", "find_package");
      else if ((m = /^\s*project\(\s*([\w.-]+)/i.exec(l))) c.obs("build_target", `project ${m[1]}`, n, "declared");
    } else if (/^[Mm]akefile$/.test(base)) { if ((m = /^([A-Za-z][\w.-]*)\s*:(?!=)/.exec(l))) c.obs("build_target", `make ${m[1]}`, n, "declared", "target name only"); }
    else if (base === "platformio.ini") {
      if ((m = /^\[env:([\w.-]+)\]/.exec(l))) c.obs("build_target", `platformio env ${m[1]}`, n, "declared");
      else if ((m = /^(board|framework|platform)\s*=\s*([\w.@/-]+)/.exec(l))) c.obs("build_target", `${m[1]} ${m[2]}`, n, "declared");
    } else if (/\.ioc$/.test(base)) {
      if ((m = /^Mcu\.(Family|UserName|Name)=([\w.-]+)/.exec(l))) c.obs("peripheral", `MCU ${m[1]} ${m[2]}`, n, "declared", "CubeMX project");
      else if ((m = /^Mcu\.IP\d+=([\w.-]+)/.exec(l))) c.obs("peripheral", m[1], n, "declared", "enabled in CubeMX project");
      else if (/^FREERTOS\./.test(l) && !lines.slice(0, i).some((x) => /^FREERTOS\./.test(x))) c.obs("rtos_config", "FreeRTOS enabled in CubeMX project", n, "declared");
    }
  });
}
const lineOf = (lines: string[], needle: string) => { const i = lines.findIndex((l) => l.includes(needle)); return i < 0 ? 1 : i + 1; };

const HANDLERS: Record<string, LineFn> = {
  typescript: tsLine, javascript: tsLine, python: pyLine, c: cLine, cpp: cLine, csharp: csLine, go: goLine, sql: sqlLine, markdown: mdLine, protobuf: protoLine, terraform: tfLine, dockerfile: dockerLine, yaml: ymlLine,
};
/** Languages with real extraction; everything else is inventoried only. Documented in docs/m16/M16E_ANALYSIS.md. */
export const SUPPORTED_LANGUAGES = Object.keys(HANDLERS);
const MANIFEST_FILE = /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|go\.mod|Cargo\.toml|CMakeLists\.txt|[Mm]akefile|platformio\.ini)$|\.(csproj|fsproj|vbproj|ioc)$|(^|\/)packages\.config$/;

export function isAnalyzable(path: string, language: string | null, category: FileCategory): boolean {
  return MANIFEST_FILE.test(path) || (!!language && (language in HANDLERS || path.endsWith(".prisma"))) || /\.(prisma)$/.test(path) || category === "firmware";
}

export function analyzeFile(path: string, blobSha: string, rawContent: string, language: string | null, opts: ExtractOptions): FileAnalysis {
  const known = opts.knownSecrets ?? [];
  const { text } = redactSecrets(rawContent.replace(/\r\n?/g, "\n"), known);
  const lines = text.split("\n");
  const c = new Collector((line) => ({ path, blobSha, lineStart: line, lineEnd: line }), opts.maxObservations);
  if (MANIFEST_FILE.test(path)) manifest(c, path, text, lines);
  const lang = path.endsWith(".prisma") ? "prisma" : language ?? (/\.(h|c)$/.test(path) ? "c" : null);
  const fn = lang === "prisma" ? prismaLine : lang ? HANDLERS[lang] : undefined;
  if (fn) lines.forEach((l, i) => { if (l.length <= MAX_LINE && l !== "[REDACTED-SECRET]") fn(c, l, i + 1, { path, lines }); });
  return { symbols: c.symbols, imports: c.imports, observations: c.observations, truncated: c.truncated };
}
