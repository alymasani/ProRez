import { describe, expect, it } from "vitest";
import { buildIndex, CancelledError, diffFiles, perFileCap, selectSources, type BuildInput } from "./build";
import { classify, globToRegExp, safeRepoPath } from "./classify";
import { analyzeFile } from "./extract";
import { FAKE_TOKEN, infra, multiLang, pythonMl, reader, stm32, toEntries, tsBackend, type Repo } from "./__fixtures__/repos";
import { PIPELINE_VERSION, type RepositoryIndex } from "./types";

const SHA = "1".repeat(40);
const run = (repo: Repo, over: Partial<BuildInput> = {}, calls: string[] = []) =>
  buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: SHA, treeSha: "2".repeat(40), entries: toEntries(repo), readBlob: reader(repo, calls), ...over });
const file = (i: RepositoryIndex, p: string) => i.files.find((f) => f.path === p)!;
const obs = (i: RepositoryIndex, kind: string) => i.files.flatMap((f) => f.analysis?.observations ?? []).filter((o) => o.kind === kind);

describe("classification", () => {
  it("classifies the required categories", () => {
    const cases: [string, string][] = [
      ["src/app.ts", "source"], ["Core/Src/main.c", "firmware"], ["startup_stm32f405xx.s", "firmware"], ["FreeRTOSConfig.h", "firmware"], ["src/a.test.ts", "test"], ["tests/x.py", "test"],
      ["CMakeLists.txt", "build"], ["package.json", "dependencies"], ["Makefile", "build"], ["tsconfig.json", "build"], ["Dockerfile", "infrastructure"], ["infra/main.tf", "infrastructure"],
      [".github/workflows/ci.yml", "ci"], ["README.md", "docs"], ["bench/run.py", "benchmark"], ["package-lock.json", "generated"], ["dist/a.js", "generated"], ["a.min.js", "generated"],
      ["node_modules/x/i.js", "vendored"], ["Drivers/CMSIS/a.h", "vendored"], [".env", "sensitive"], ["k/id_rsa", "sensitive"], ["a.png", "binary"], ["weights.pt", "binary"],
    ];
    for (const [p, c] of cases) expect(classify(p), p).toBe(c);
    expect(classify(".env.example")).not.toBe("sensitive");
  });
  it("rejects unsafe paths and supports owner globs", () => {
    for (const p of ["../x", "/abs", "a//b", "a\\b", ".git/config", "a/./b", "a\u0000b", "x".repeat(401)]) expect(safeRepoPath(p), p).toBe(false);
    expect(safeRepoPath("src/ok.ts")).toBe(true);
    expect(globToRegExp("docs/**").test("docs/a/b.md")).toBe(true);
    expect(globToRegExp("*.md").test("a/b.md")).toBe(false);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });
});

describe("snapshot, exclusion and secrets", () => {
  it("pins one commit and never fetches excluded, vendored, generated, sensitive or binary files", async () => {
    const calls: string[] = [];
    const { index } = await run(tsBackend, {}, calls);
    expect(index.commitSha).toBe(SHA); expect(index.status).toBe("complete");
    for (const p of [".env", "node_modules/express/index.js", "dist/server.js", "package-lock.json"]) { expect(calls).not.toContain(p); expect(file(index, p).status).toBe("excluded"); }
    expect(calls).toContain("src/server.ts");
  });
  it("redacts secrets so they never reach the persisted index", async () => {
    const { index } = await run(tsBackend);
    expect(JSON.stringify(index)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(index)).not.toContain("evil.example");
    expect(file(index, "config.ts").analysis?.symbols.map((s) => s.name) ?? []).not.toContain("token");
    const known = await run({ "a.ts": "export function secretNameXyz() {}\n// my-private-value-12345\n" }, { knownSecrets: ["my-private-value-12345"] });
    expect(JSON.stringify(known.index)).not.toContain("my-private-value");
  });
  it("owner exclusion globs skip files", async () => {
    const { index } = await run(tsBackend, { excludeGlobs: ["src/db/**"] });
    expect(file(index, "src/db/client.ts").status).toBe("excluded");
  });
  it("ignores unsafe tree entries instead of using them", async () => {
    const entries = [...toEntries({ "ok.ts": "export const a = 1;\n" }), { path: "../escape.ts", blobSha: "3".repeat(40), size: 1 }];
    const { index } = await buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: SHA, treeSha: SHA, entries, readBlob: async () => "x" });
    expect(index.files.map((f) => f.path)).toEqual(["ok.ts"]);
    expect(index.limitations.join(" ")).toContain("unsafe");
  });
});

describe("deterministic extraction", () => {
  it("TypeScript backend: dependencies, imports, symbols, routes, SQL, tests; script commands are never stored", async () => {
    const { index } = await run(tsBackend);
    expect(obs(index, "dependency").map((o) => o.name)).toEqual(expect.arrayContaining(["express", "pg", "vitest"]));
    expect(obs(index, "dependency").every((o) => o.evidence === "declared" && o.caveat?.includes("not proof"))).toBe(true);
    expect(file(index, "src/server.ts").analysis!.imports.map((i) => i.spec)).toEqual(expect.arrayContaining(["express", "./routes/users"]));
    expect(file(index, "src/routes/users.ts").analysis!.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(["UserController", "listUsers", "users"]));
    expect(obs(index, "api_route").map((o) => o.name)).toEqual(expect.arrayContaining(["GET /health", "POST /users", "GET /api/items", "POST /api/items"]));
    expect(obs(index, "db_object").map((o) => o.name)).toEqual(expect.arrayContaining(["users", "users_id_idx"]));
    expect(obs(index, "test_case").map((o) => o.name)).toContain("lists users");
    expect(obs(index, "test_case")[0].caveat).toContain("not proof");
    expect(obs(index, "build_target").some((o) => /npm script build/.test(o.name))).toBe(true);
  });
  it("STM32/FreeRTOS firmware: peripherals, RTOS primitives and config, ISRs, tasks; vendored HAL excluded", async () => {
    const { index } = await run(stm32);
    expect(obs(index, "peripheral").map((o) => o.name)).toEqual(expect.arrayContaining(["I2C1", "USART2", "MCU Family STM32F4"]));
    expect(obs(index, "rtos_primitive").map((o) => o.name)).toEqual(expect.arrayContaining(["osThreadNew", "xQueueCreate", "osKernelStart"]));
    expect(obs(index, "rtos_config").map((o) => o.name)).toEqual(expect.arrayContaining(["configTICK_RATE_HZ", "configMAX_PRIORITIES", "configTOTAL_HEAP_SIZE"]));
    expect(obs(index, "interrupt").map((o) => o.name)).toEqual(expect.arrayContaining(["USART2_IRQHandler", "DMA1_Stream5_IRQHandler"]));
    expect(file(index, "Core/Src/main.c").analysis!.symbols.some((s) => s.name === "StartSensorTask" && s.kind === "task")).toBe(true);
    expect(obs(index, "test_case").map((o) => o.name)).toContain("test_angle_zero");
    expect(file(index, "Drivers/STM32F4xx_HAL_Driver/Src/stm32f4xx_hal_uart.c").status).toBe("excluded");
    expect(file(index, "Core/Src/main.c").category).toBe("firmware");
    expect(file(index, "build/firmware.elf").status).toBe("excluded");
  });
  it("documentation is not implementation: README claims stay doc_heading with a caveat", async () => {
    const { index } = await run(stm32);
    const d = obs(index, "doc_heading"); expect(d.length).toBeGreaterThan(0);
    expect(d.every((o) => o.caveat?.includes("not proof of implementation"))).toBe(true);
    expect(index.files.flatMap((f) => f.analysis?.symbols ?? []).some((s) => /DMA-driven/.test(s.name))).toBe(false);
  });
  it("Python ML: requirements/pyproject dependencies, imports, classes, routes, tests; binaries and notebooks not parsed", async () => {
    const { index } = await run(pythonMl);
    expect(obs(index, "dependency").map((o) => o.name)).toEqual(expect.arrayContaining(["torch", "numpy", "scikit-learn", "pandas"]));
    expect(file(index, "train/model.py").analysis!.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(["Net", "train", "forward"]));
    expect(obs(index, "api_route").map((o) => o.name)).toContain("POST /predict");
    expect(obs(index, "test_case").map((o) => o.name)).toContain("test_train_runs");
    expect(file(index, "models/weights.pt").status).toBe("excluded");
    expect(file(index, "notebooks/explore.ipynb").status).toBe("unsupported");
    expect(file(index, "bench/results/latency.csv").category).toBe("benchmark");
  });
  it("CI/CD and infrastructure: workflows, jobs, actions, tools, Dockerfile, compose, Terraform, k8s, OpenAPI", async () => {
    const { index } = await run(infra);
    const ci = obs(index, "ci_step").map((o) => o.name);
    expect(ci).toEqual(expect.arrayContaining(["job test", "job deploy", "uses actions/checkout@v4", "runs terraform", "runs npm"]));
    expect(obs(index, "ci_workflow").map((o) => o.name)).toContain("CI");
    expect(obs(index, "ci_step")[0].caveat).toContain("not proof");
    const dep = obs(index, "deploy_config").map((o) => o.name);
    expect(dep).toEqual(expect.arrayContaining(["base image node:22-alpine", "exposes port 3000", "service web", "image postgres:17", "aws_s3_bucket.assets", "provider aws", "k8s Deployment"]));
    expect(obs(index, "api_route").map((o) => o.name)).toContain("/orders");
    expect(obs(index, "api_definition").map((o) => o.name)).toContain("OpenAPI 3.0.1");
  });
  it("multi-language: Go, C# and unsupported languages are inventoried honestly", async () => {
    const { index } = await run(multiLang);
    expect(obs(index, "dependency").map((o) => o.name)).toEqual(expect.arrayContaining(["github.com/gin-gonic/gin", "github.com/lib/pq", "Dapper"]));
    expect(file(index, "internal/store/store.go").analysis!.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(["Store", "Store.Get", "New"]));
    expect(obs(index, "test_case").map((o) => o.name)).toEqual(expect.arrayContaining(["TestGet", "ListWorks"]));
    expect(obs(index, "api_route").map((o) => o.name)).toEqual(expect.arrayContaining(["/ping", "GET /orders"]));
    expect(file(index, "tools/gen.rb").status).toBe("unsupported");
    expect(index.limitations.join(" ")).toContain("ruby");
  });
  it("never creates ownership or accomplishment claims", async () => {
    const { index } = await run(stm32);
    const text = JSON.stringify(index).toLowerCase();
    for (const w of ["owner_confirmed", "authored", "i led", "implemented by", "accomplish", "contribution"]) expect(text).not.toContain(w);
  });
  it("is deterministic and bounds pathological input", () => {
    const a = analyzeFile("x.ts", SHA, "export function f() {}\n".repeat(50), "typescript", { maxObservations: 10 });
    const b = analyzeFile("x.ts", SHA, "export function f() {}\n".repeat(50), "typescript", { maxObservations: 10 });
    expect(a).toEqual(b);
    const t0 = Date.now(); analyzeFile("y.ts", SHA, "import " + "a".repeat(100_000) + "\n" + "(".repeat(50_000), "typescript", { maxObservations: 10 });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("subsystems", () => {
  it("groups by package boundary and directory, derives edges from resolved imports, flags ambiguity", async () => {
    const { index } = await run(tsBackend);
    const names = index.subsystems.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["src/routes", "src/db", "(root)"]));
    expect(index.edges).toContainEqual({ from: "src/routes", to: "src/db", via: 1 });
    expect(index.subsystems.find((s) => s.name === "(root)")!.confidence).toBe("low");
    expect(index.subsystems.find((s) => s.name === "src/db")!.basis).toBe("directory");
    const g = (await run(multiLang)).index.subsystems;
    expect(g.find((s) => s.name === "Svc.Api")!.basis).toBe("package");
    expect(g.find((s) => s.name === "Svc.Api")!.confidence).toBe("high");
    const e = (await run(multiLang)).index.edges; expect(e).toContainEqual({ from: "cmd/svc", to: "internal/store", via: 1 });
  });
  it("honours owner subsystem mapping over heuristics", async () => {
    const { index } = await run(stm32, { subsystemMap: { "imu-driver": ["Core/Src/imu.c", "Core/Inc/imu.h"] } });
    const s = index.subsystems.find((x) => x.name === "imu-driver")!;
    expect(s.basis).toBe("explicit"); expect(s.files).toBe(2); expect(s.confidence).toBe("high");
  });
  it("marks mutual dependencies as ambiguous boundaries", async () => {
    const repo: Repo = { "a/x.ts": "import { y } from '../b/y';\nexport const x = 1;\n", "b/y.ts": "import { x } from '../a/x';\nexport const y = 1;\n" };
    const { index } = await run(repo);
    expect(index.subsystems.every((s) => s.confidence === "low" && s.ambiguities.join(" ").includes("Mutual"))).toBe(true);
  });
  it("source selection returns a bounded, ranked subset instead of the whole repository", async () => {
    const { index } = await run(tsBackend);
    const sel = selectSources(index, "src/routes", { maxFiles: 1 });
    expect(sel).toHaveLength(1); expect(sel[0].blobSha).toMatch(/^[0-9a-f]{40}$/);
    // The byte budget bounds what would be transmitted: each file is charged at most its per-file cap.
    const tiny = selectSources(index, "src/routes", { maxBytes: 10 }); expect(tiny.reduce((n, f) => n + Math.min(f.size, perFileCap(10)), 0)).toBeLessThanOrEqual(10);
  });
});

describe("incremental analysis", () => {
  const base = (): Repo => ({ ...tsBackend });
  it("reuses unchanged analysis without re-reading those files", async () => {
    const first = await run(base());
    const calls: string[] = [];
    const again = await run(base(), { previous: first.index, commitSha: "4".repeat(40) }, calls);
    expect(again.mode).toBe("incremental"); expect(calls).toEqual([]);
    expect(again.index.stats.reused).toBeGreaterThan(5); expect(again.index.stats.fetched).toBe(0);
    const same = await run(base(), { previous: first.index });
    expect(same.mode).toBe("reuse_all");
  });
  it("detects added, modified, deleted and renamed files by content and re-reads only what changed", async () => {
    const first = await run(base());
    const next = base(); next["src/db/client.ts"] += "export const extra = 1;\n"; delete next["src/routes/users.test.ts"]; next["src/routes/users.spec.ts"] = base()["src/routes/users.test.ts"]; next["src/new.ts"] = "export function added() {}\n";
    const calls: string[] = [];
    const r = await run(next, { previous: first.index, commitSha: "5".repeat(40) }, calls);
    expect(r.changes.modified).toEqual(["src/db/client.ts"]);
    expect(r.changes.added).toEqual(["src/new.ts"]);
    expect(r.changes.renamed).toEqual([{ from: "src/routes/users.test.ts", to: "src/routes/users.spec.ts" }]);
    expect(r.changes.deleted).toEqual([]);
    expect(calls.sort()).toEqual(["src/db/client.ts", "src/new.ts"]);
    // The renamed file's observations point at the new path.
    expect(file(r.index, "src/routes/users.spec.ts").analysis!.observations.every((o) => o.ref.path === "src/routes/users.spec.ts")).toBe(true);
    const del = base(); delete del["src/db/client.ts"];
    expect((await run(del, { previous: first.index })).changes.deleted).toEqual(["src/db/client.ts"]);
  });
  it("flags dependent subsystems whose own files did not change", async () => {
    const first = await run(base()); const next = base(); next["src/db/client.ts"] += "// changed\nexport const z = 1;\n";
    const r = await run(next, { previous: first.index });
    expect(r.changes.subsystemsChanged).toContain("src/db");
    expect(r.changes.subsystemsAffected).toContain("src/routes");
    expect(r.changes.subsystemsAffected).not.toContain("src/db");
  });
  it("falls back to a bounded full rescan when the previous index is unusable or most files changed", async () => {
    const first = await run(base());
    const stale = { ...first.index, pipelineVersion: PIPELINE_VERSION + 1 };
    const calls: string[] = [];
    expect((await run(base(), { previous: stale }, calls)).mode).toBe("full"); expect(calls.length).toBeGreaterThan(5);
    const rewritten: Repo = Object.fromEntries(Object.entries(base()).map(([p, c]) => [p, c + "\n// x\n"]));
    expect((await run(rewritten, { previous: first.index })).mode).toBe("full");
    expect((await run(base(), { previous: { files: "garbage" } as never })).mode).toBe("full");
  });
  it("handles a force push / different branch by content, and records removed subsystems", async () => {
    const first = await run(base());
    const next = base(); for (const k of Object.keys(next)) if (k.startsWith("src/db/")) delete next[k];
    const r = await run(next, { previous: first.index, branch: "other", commitSha: "6".repeat(40) });
    expect(r.index.branch).toBe("other"); expect(r.changes.subsystemsRemoved).toEqual(["src/db"]);
  });
});

describe("limits and failure behaviour", () => {
  it("marks the snapshot partial when the file budget is hit and never claims completeness", async () => {
    const { index } = await run(tsBackend, { limits: { maxFetches: 3 } });
    expect(index.status).toBe("partial"); expect(index.stats.fetched).toBe(3);
    expect(index.files.some((f) => f.status === "skipped_budget")).toBe(true);
    expect(index.limitations.join(" ")).toContain("budget");
    // priority order: manifests/CI/build before docs/tests
    expect(file(index, "package.json").status).toBe("analyzed");
  });
  it("handles oversized repositories and truncated trees", async () => {
    const big: Repo = {}; for (let i = 0; i < 300; i++) big[`src/f${i}.ts`] = `export const v${i} = ${i};\n`;
    const r = await run(big, { limits: { maxEntries: 100 } });
    expect(r.index.files).toHaveLength(100); expect(r.index.status).toBe("partial");
    expect((await run({ "a.ts": "export const a = 1;\n" }, { treeTruncated: true })).index.status).toBe("partial");
    const huge = await run({ "a.ts": "x".repeat(300_000) }); expect(file(huge.index, "a.ts").status).toBe("skipped_size"); expect(huge.index.status).toBe("complete");
  });
  it("unreadable files make the snapshot partial; binary content is excluded", async () => {
    const r = await buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: SHA, treeSha: SHA, entries: toEntries({ "a.ts": "export const a = 1;\n", "b.ts": "x\n" }), readBlob: async (p) => (p === "a.ts" ? null : "\u0000\u0001") });
    expect(r.index.status).toBe("partial"); expect(file(r.index, "a.ts").status).toBe("unreadable"); expect(file(r.index, "b.ts").status).toBe("excluded");
  });
  it("cancellation aborts without producing an index", async () => {
    await expect(run(tsBackend, { shouldCancel: () => true })).rejects.toBeInstanceOf(CancelledError);
  });
  it("diffFiles pairs duplicate content renames one-to-one", () => {
    const d = diffFiles([{ path: "a", blobSha: "x" }, { path: "b", blobSha: "x" }], [{ path: "c", blobSha: "x" }, { path: "d", blobSha: "x" }]);
    expect(d.renamed).toHaveLength(2); expect(d.added).toEqual([]); expect(d.deleted).toEqual([]);
  });
});

describe("owner subsystem map (pilot)", () => {
  // A ProRez-shaped monorepo: one package.json would otherwise swallow everything under apps/web into a single subsystem.
  const body = (n: string, lines = 40) => Array.from({ length: lines }, (_, i) => `export function ${n}${i}(x: number) { return x + ${i}; }`).join("\n");
  const big = Array.from({ length: 900 }, (_, i) => `export const row${i} = ${i}; // padding to make this file much larger than its share of the budget`).join("\n");
  const repo: Repo = {
    "apps/web/package.json": '{"name":"web"}',
    "apps/web/lib/studio/router.ts": `${body("route")}\nexport class CircuitBreaker {}`,
    "apps/web/lib/studio/providers.ts": big,
    "apps/web/lib/studio/gemini.ts": body("gemini"),
    "apps/web/lib/studio/render.ts": body("render"),
    "apps/web/lib/studio/pdf.ts": body("pdf"),
    "apps/web/lib/studio/gemini.test.ts": 'import { gemini0 } from "./gemini";\nexport const t = gemini0(1);',
    "apps/web/lib/composition/compose.ts": body("compose"),
    "apps/web/lib/composition/scoring.ts": body("score"),
    "apps/web/lib/discovery/run.ts": body("discover"),
    "apps/web/tests/db/x.db.test.ts": 'export const x = 1;',
  };
  const map = {
    "ai-provider-infrastructure": ["apps/web/lib/studio/router.ts", "apps/web/lib/studio/providers.ts", "apps/web/lib/studio/gemini*.ts"],
    "document-rendering": ["apps/web/lib/studio/render.ts", "apps/web/lib/studio/pdf*.ts"],
    "composition-optimization": ["apps/web/lib/composition/**"],
    "job-discovery-ingestion": ["apps/web/lib/discovery/**"],
    "software-verification": ["apps/web/tests/**"],
    // Deliberately overlapping and listed in the "wrong" order: the most specific glob must win regardless of key order.
    "catch-all-lib": ["apps/web/lib/**"],
  };

  it("splits one package into the owner's subsystems; the most specific glob wins independent of key order", async () => {
    const forward = (await run(repo, { subsystemMap: map })).index;
    const reversed = (await run(repo, { subsystemMap: Object.fromEntries(Object.entries(map).reverse()) })).index;
    expect(forward.files.map((f) => [f.path, f.subsystem])).toEqual(reversed.files.map((f) => [f.path, f.subsystem]));
    const of = (p: string) => file(forward, p).subsystem;
    expect(of("apps/web/lib/studio/router.ts")).toBe("ai-provider-infrastructure");
    expect(of("apps/web/lib/studio/gemini.test.ts")).toBe("ai-provider-infrastructure");
    expect(of("apps/web/lib/studio/render.ts")).toBe("document-rendering");
    expect(of("apps/web/lib/composition/scoring.ts")).toBe("composition-optimization");
    expect(of("apps/web/tests/db/x.db.test.ts")).toBe("software-verification");
    expect(forward.subsystems.find((s) => s.name === "ai-provider-infrastructure")).toMatchObject({ basis: "explicit", confidence: "high" });
    expect(forward.files.filter((f) => f.subsystem === "apps/web").map((f) => f.path)).toEqual(["apps/web/package.json"]); // only the manifest is left in the coarse package bucket
    // Without the map the same repository collapses into one package subsystem: the problem this map solves.
    const coarse = (await run(repo)).index;
    expect(coarse.subsystems.find((s) => s.name === "apps/web")!.files).toBeGreaterThanOrEqual(9);
  });

  it("source selection draws evidence from each subsystem separately and a large file does not starve the others", async () => {
    const { index } = await run(repo, { subsystemMap: map });
    const budget = { maxFiles: 10, maxBytes: 12_000 };
    const ai = selectSources(index, "ai-provider-infrastructure", budget); const rend = selectSources(index, "document-rendering", budget); const comp = selectSources(index, "composition-optimization", budget);
    const paths = (xs: { path: string }[]) => xs.map((x) => x.path);
    expect(paths(ai).every((p) => /lib\/studio\/(router|providers|gemini)/.test(p))).toBe(true);
    expect(paths(rend).sort()).toEqual(["apps/web/lib/studio/pdf.ts", "apps/web/lib/studio/render.ts"]);
    expect(paths(comp).sort()).toEqual(["apps/web/lib/composition/compose.ts", "apps/web/lib/composition/scoring.ts"]);
    expect(new Set([...paths(ai), ...paths(rend), ...paths(comp)]).size).toBe(paths(ai).length + paths(rend).length + paths(comp).length); // no file belongs to two subsystems
    // providers.ts is ~70 KB; it is charged at most its per-file cap, so router.ts and gemini.ts are still selected next to it.
    expect(paths(ai)).toEqual(expect.arrayContaining(["apps/web/lib/studio/router.ts", "apps/web/lib/studio/gemini.ts"]));
    expect(ai.reduce((n, f) => n + Math.min(f.size, perFileCap(budget.maxBytes)), 0)).toBeLessThanOrEqual(budget.maxBytes);
  });
});
