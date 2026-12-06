/** Path-based file classification (no content needed, so excluded files are never fetched). */
import { isSensitivePath } from "../github/secrets";
import type { FileCategory } from "./types";

const BASE = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const EXT = (p: string) => { const b = BASE(p); const i = b.lastIndexOf("."); return i <= 0 ? "" : b.slice(i + 1).toLowerCase(); };

/** Repository paths are data only (never used to touch the local filesystem), but reject anything odd outright. */
export function safeRepoPath(p: string): boolean {
  if (!p || p.length > 400 || p.startsWith("/") || p.includes("\\") || /[\u0000-\u001f]/.test(p)) return false;
  return !p.split("/").some((s) => s === ".." || s === "." || s === "" || s === ".git");
}

const LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", cs: "csharp", go: "go", sql: "sql", s: "assembly", asm: "assembly",
  java: "java", kt: "kotlin", rs: "rust", rb: "ruby", php: "php", sh: "shell", ps1: "powershell", proto: "protobuf", tf: "terraform", yml: "yaml", yaml: "yaml", json: "json", toml: "toml", md: "markdown", ino: "cpp",
};
export const languageOf = (p: string): string | null => {
  const b = BASE(p);
  if (/^Dockerfile(\..*)?$/i.test(b) || /\.dockerfile$/i.test(b)) return "dockerfile";
  if (b === "CMakeLists.txt") return "cmake";
  if (/^Makefile$/i.test(b)) return "make";
  return LANG[EXT(p)] ?? null;
};

const BINARY = new Set(["png", "jpg", "jpeg", "gif", "bmp", "ico", "webp", "svg", "pdf", "zip", "gz", "tar", "7z", "jar", "war", "exe", "dll", "so", "dylib", "o", "a", "lib", "obj", "bin", "hex", "elf", "map", "woff", "woff2", "ttf", "otf", "eot", "mp3", "mp4", "mov", "wav", "class", "pyc", "whl", "ai", "psd", "stl", "step", "sch", "brd", "db", "sqlite", "pkl", "pt", "onnx", "h5", "npy", "npz", "parquet", "tflite", "ckpt", "safetensors"]);
const VENDORED = /(^|\/)(node_modules|vendor|third[_-]?party|bower_components|\.venv|venv|site-packages|Pods|Carthage|deps|external|Drivers\/(CMSIS|STM32\w*_HAL_Driver|BSP)|Middlewares\/Third_Party|Middlewares\/ST|Libraries\/(CMSIS|STM32\w*)|CMSIS|cmsis)(\/|$)/i;
const GENERATED = /(^|\/)(dist|build|out|\.next|\.nuxt|coverage|__pycache__|\.cache|target|bin\/Debug|bin\/Release|obj|Debug|Release|\.pio|\.terraform|generated|__generated__|gen)\/|\.min\.(js|css)$|\.(bundle|chunk)\.js$|\.pb\.go$|\.pb\.(cc|h)$|_pb2(_grpc)?\.py$|\.g\.cs$|\.designer\.cs$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|bun\.lockb|uv\.lock)$|\.snap$/i;
const DEP_MANIFEST = /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|setup\.py|setup\.cfg|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|environment\.ya?ml|conda\.ya?ml|vcpkg\.json|conanfile\.(txt|py)|platformio\.ini)$|\.(csproj|fsproj|vbproj)$|(^|\/)packages\.config$/i;
const BUILD = /(^|\/)(CMakeLists\.txt|Makefile|makefile|\.ioc|tsconfig[\w.-]*\.json|webpack\.config\.\w+|vite\.config\.\w+|next\.config\.\w+|rollup\.config\.\w+|babel\.config\.\w+|\.babelrc|jest\.config\.\w+|vitest\.config\.\w+|eslint\.config\.\w+|\.eslintrc[\w.]*|prisma\/schema\.prisma|meson\.build|BUILD(\.bazel)?|WORKSPACE|justfile|Taskfile\.ya?ml|STM32\w*_FLASH\.ld|.*\.ld|.*\.cmake|.*\.sln|.*\.props|.*\.targets|\.ioc)$|\.ioc$/i;
const CI = /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.ya?ml$|azure-pipelines\.ya?ml$|\.circleci\/|Jenkinsfile$|\.travis\.ya?ml$|bitbucket-pipelines\.ya?ml$|\.drone\.ya?ml$|buildkite)/i;
const INFRA = /(^|\/)(Dockerfile(\..*)?|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|\.dockerignore|Chart\.ya?ml|values[\w.-]*\.ya?ml|kustomization\.ya?ml|Procfile|serverless\.ya?ml|vercel\.json|netlify\.toml|fly\.toml|render\.ya?ml|ansible\.cfg|Vagrantfile)$|\.(tf|tfvars|bicep|hcl)$|(^|\/)(k8s|kubernetes|helm|terraform|infra|infrastructure|deploy|deployment|ansible|charts|manifests)\//i;
const DOCS = /(^|\/)(README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE|SECURITY|CODE_OF_CONDUCT|AUTHORS|CODEOWNERS)(\.\w+)?$|(^|\/)docs?\/|\.(md|rst|adoc|txt)$/i;
const BENCH = /(^|\/)(bench(mark)?s?|perf(ormance)?|profiling|results?)\/|[-_.](bench(mark)?|perf)[-_.]|\.bench\.\w+$/i;
const TEST = /(^|\/)(tests?|__tests__|spec|specs|e2e|sim(ulation)?s?|testbench|tb|cypress|playwright)\/|\.(test|spec)\.\w+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|c|cc|cpp)$|Tests?\.cs$|(^|\/)(conftest\.py|pytest\.ini|tox\.ini|jest\.setup\.\w+|vitest\.setup\.\w+)$/i;
const FIRMWARE_DIR = /(^|\/)(Core|Firmware|firmware|Embedded|embedded|MCU|mcu|stm32\w*|STM32\w*|Hardware|hardware|HAL|bsp|BSP|drivers)\/(Src|Inc|Source|Include|src|inc)?/;
const FIRMWARE_FILE = /(^|\/)(startup_\w+\.s|FreeRTOSConfig\.h|stm32\w*_it\.[ch]|stm32\w*_hal_conf\.h|system_stm32\w*\.c|syscalls\.c|sysmem\.c)$|\.(ioc|ld|svd)$/i;

export function classify(path: string): FileCategory {
  if (isSensitivePath(path)) return "sensitive";
  const e = EXT(path);
  if (BINARY.has(e)) return "binary";
  if (VENDORED.test(path)) return "vendored";
  if (GENERATED.test(path)) return "generated";
  if (CI.test(path)) return "ci";
  if (DEP_MANIFEST.test(path)) return "dependencies";
  if (INFRA.test(path)) return "infrastructure";
  if (TEST.test(path)) return "test";
  if (BENCH.test(path)) return "benchmark";
  if (FIRMWARE_FILE.test(path)) return "firmware";
  if (BUILD.test(path)) return "build";
  if (DOCS.test(path)) return "docs";
  if (["c", "h", "cpp", "hpp", "cc", "s", "asm", "ino"].includes(e) && FIRMWARE_DIR.test(path)) return "firmware";
  if (languageOf(path)) return ["json", "yaml", "toml", "markdown"].includes(languageOf(path)!) ? "other" : "source";
  return "other";
}

/** Minimal glob (`*`, `**`, `?`) for the owner's excludeGlobs / subsystem map. Anchored; no regex injection. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") { if (glob[i + 1] === "*") { re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*"; i += glob[i + 2] === "/" ? 2 : 1; } else re += "[^/]*"; }
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
export const matchesAny = (p: string, globs: readonly string[]) => globs.some((g) => globToRegExp(g).test(p));
