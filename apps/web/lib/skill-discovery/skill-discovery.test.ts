import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GithubError, type CommitInfo, type RepoInfo } from "../github/client";
import type { Evidence } from "../studio/master";
import { buildInventory } from "./inventory";
import { scanRepository, type RepoScan } from "./scan";
import { runSkillDiscovery, type DiscoveryReader } from "./service";
import { canonical, countsAsSkill, resolveSkill, summarizeTree } from "./signals";
import { createFileScanStore } from "./store";
import { nextDelay, skillDiscoveryConfig } from "./worker";

const now = () => new Date("2026-12-21T12:00:00Z");
const OWNER = "owner-login";
const commit = (author: string, date: string, sha = Math.random().toString(16).slice(2)): CommitInfo => ({ sha, authorLogin: author, authorName: author, authorEmail: `${author}@example.com`, date, message: "change" });

interface FakeRepo {
  info: RepoInfo; head: string; tree: { path: string; blobSha: string; size: number }[]; blobs: Record<string, string>;
  /** path prefix ("" = whole repo) → commits */
  commits: Record<string, CommitInfo[]>; pulls?: { number: number; authorLogin: string | null; merged: boolean; title: string }[]; reviewers?: Record<number, string[]>;
}
function fakeGithub(repos: FakeRepo[], opts: { prRepos?: { owner: string; name: string }[]; rateLimitAfter?: number } = {}) {
  const calls: string[] = [];
  const find = (o: string, n: string) => { const r = repos.find((x) => x.info.owner === o && x.info.name === n); if (!r) throw new GithubError("not_found", 404, "nf"); return r; };
  const hit = (s: string) => { calls.push(s); if (opts.rateLimitAfter !== undefined && calls.length > opts.rateLimitAfter) throw new GithubError("rate_limited", 403, "rl"); };
  const gh: DiscoveryReader = {
    login: async () => { hit("login"); return OWNER; },
    listRepos: async () => { hit("listRepos"); return repos.filter((r) => !opts.prRepos?.some((p) => p.name === r.info.name)).map((r) => r.info); },
    getRepo: async (o, n) => { hit(`getRepo ${n}`); return find(o, n).info; },
    searchPullRequestRepos: async () => { hit("search"); return { total: opts.prRepos?.length ?? 0, repos: opts.prRepos ?? [] }; },
    getBranch: async (o, n) => { hit(`branch ${n}`); const r = find(o, n); return { sha: r.head, treeSha: `t-${r.head}` }; },
    getTree: async (o, n) => { hit(`tree ${n}`); return { truncated: false, entries: find(o, n).tree }; },
    getBlob: async (o, n, sha) => { hit(`blob ${n} ${sha}`); return find(o, n).blobs[sha] ?? null; },
    listCommits: async (o, n, q = {}) => {
      hit(`commits ${n} ${q.path ?? ""}`);
      const r = find(o, n); const key = q.path ?? "";
      const list = key ? Object.entries(r.commits).filter(([k]) => k === "" || k === key || k.startsWith(`${key}/`) || key.startsWith(`${k}/`)).flatMap(([, v]) => v) : Object.values(r.commits).flat();
      return list.filter((c) => !q.since || (c.date ?? "") > q.since);
    },
    listPulls: async (o, n) => { hit(`pulls ${n}`); return find(o, n).pulls ?? []; },
    listReviewers: async (o, n, p) => { hit(`reviews ${n} ${p}`); return find(o, n).reviewers?.[p] ?? []; },
  };
  return { gh, calls };
}

const repoInfo = (id: number, name: string, pushedAt = "2026-12-01T00:00:00Z", owner = OWNER): RepoInfo => ({ id, owner, name, visibility: "public", isFork: false, isArchived: false, defaultBranch: "main", pushedAt });

/** A team project: the owner wrote the frontend; the Terraform and Jenkins areas are teammates' only. */
const boardly = (): FakeRepo => ({
  info: repoInfo(1, "team-board"), head: "h1",
  tree: [
    { path: "frontend/src/App.tsx", blobSha: "b-app", size: 30_000 }, { path: "frontend/src/api.ts", blobSha: "b-api", size: 10_000 },
    { path: "frontend/package.json", blobSha: "b-pkg", size: 400 }, { path: "terraform/main.tf", blobSha: "b-tf", size: 2_000 },
    { path: "jenkins/Jenkinsfile", blobSha: "b-jk", size: 1_000 }, { path: "node_modules/react/index.js", blobSha: "b-nm", size: 90_000 },
    { path: "README.md", blobSha: "b-readme", size: 300 },
  ],
  blobs: { "b-pkg": JSON.stringify({ dependencies: { react: "^18", "react-dom": "^18", "socket.io": "^4", lodash: "^4" }, devDependencies: { eslint: "^9", "@playwright/test": "^1" } }, null, 2), "b-readme": "# Team board\n## Deployment with Docker\n", "b-tf": 'resource "aws_instance" "web" {}\n', "b-jk": "pipeline { stages { stage('build') { steps { sh 'docker build .' } } } }\n" },
  commits: {
    frontend: [commit(OWNER, "2025-03-10T00:00:00Z"), commit(OWNER, "2025-04-01T00:00:00Z"), commit("teammate-a", "2025-03-01T00:00:00Z")],
    terraform: [commit("teammate-b", "2025-04-02T00:00:00Z")], jenkins: [commit("teammate-b", "2025-04-03T00:00:00Z")],
    "README.md": [commit("teammate-a", "2025-02-01T00:00:00Z")],
  },
  pulls: [{ number: 5, authorLogin: OWNER, merged: true, title: "ui" }, { number: 6, authorLogin: "teammate-b", merged: true, title: "infra" }], reviewers: { 6: [OWNER] },
});
/** A personal firmware project the owner wrote alone. */
const firmware = (): FakeRepo => ({
  info: repoInfo(2, "flight-fw"), head: "f1",
  tree: [
    { path: "Core/Src/main.c", blobSha: "f-main", size: 20_000 }, { path: "Core/Inc/FreeRTOSConfig.h", blobSha: "f-cfg", size: 3_000 },
    { path: "Middlewares/Third_Party/FreeRTOS/Source/tasks.c", blobSha: "f-rtos", size: 200_000 }, { path: "flight.ioc", blobSha: "f-ioc", size: 5_000 },
    { path: "CMakeLists.txt", blobSha: "f-cmake", size: 500 },
  ],
  blobs: { "f-cfg": "#define configUSE_PREEMPTION 1\n", "f-cmake": "project(flight C)\nfind_package(Threads)\n" },
  commits: { "": [commit(OWNER, "2026-11-01T00:00:00Z"), commit(OWNER, "2026-11-20T00:00:00Z")] },
});
/** A repository the owner can see but never committed to. */
const watched = (): FakeRepo => ({
  info: repoInfo(3, "org-ml", "2026-10-01T00:00:00Z", "some-org"), head: "w1",
  tree: [{ path: "train.py", blobSha: "w-py", size: 40_000 }, { path: "requirements.txt", blobSha: "w-req", size: 100 }],
  blobs: { "w-req": "torch==2.1\nnumpy\nstreamlit\n" }, commits: { "": [commit("someone", "2026-09-01T00:00:00Z")] },
});

const evidence = (over: Partial<Evidence> = {}): Evidence => ({
  hash: "ev1", experiences: [{ id: "e1", kind: "project", title: "Team board", organization: null, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description: "", technologies: [], source: "manual", accomplishments: [{ id: "a1", text: "Built the React frontend for a task board.", verification: "verified", note: "", archived: false, position: 0 }] }],
  skills: [{ skillId: "solidworks", name: "SolidWorks", category: "Mechanical design", verification: "user_confirmed" }], ...over,
} as unknown as Evidence);

const ctx = { identities: [], login: OWNER, now };
async function scanAll(repos: FakeRepo[]) {
  const { gh } = fakeGithub(repos);
  const out: RepoScan[] = [];
  for (const r of repos) out.push(await scanRepository(gh, r.info, ctx));
  return out;
}

describe("signals", () => {
  it("resolves package names to skills, keeps unknown technologies and drops tooling noise", () => {
    expect(resolveSkill("torch")).toBe("pytorch");
    expect(resolveSkill("react-dom")).toBe("react");
    expect(resolveSkill("react-native")).toBe("react-native");
    expect(resolveSkill("@aws-sdk/client-s3")).toBe("aws");
    expect(resolveSkill("next")).toBe("next");
    expect(resolveSkill("scikit-learn")).toBe("scikit-learn");
    expect(resolveSkill("streamlit")).toBe("tech:streamlit");
    expect(resolveSkill("eslint")).toBeNull();
    expect(resolveSkill("@types/react")).toBeNull();
    expect(resolveSkill("lodash")).toBeNull();
    // Curated names that spell their own skill must not recurse (regression: "prisma" → "Prisma" → "prisma").
    expect(resolveSkill("prisma")).toBe("prisma");
    expect(resolveSkill("express")).toBe("express");
    expect(resolveSkill("junit")).toBe("junit");
    expect(resolveSkill("@deck.gl/core")).toBe("tech:@deck.gl");
    expect(canonical("tech:pytest")).toBe("pytest"); // one skill, one identifier
    expect(canonical("tech:@deck.gl/layers")).toBe("tech:@deck.gl");
    expect(countsAsSkill({ skill: "windows", source: "ci" })).toBe(false); // runs-on: windows-latest
    expect(countsAsSkill({ skill: "windows", source: "source" })).toBe(true);
  });
  it("reads infrastructure, CI and vendored kernels from paths, and ignores vendored code for languages", () => {
    const t = summarizeTree(firmware().tree);
    const ids = t.signals.map((s) => s.skill);
    expect(ids).toEqual(expect.arrayContaining(["freertos", "stm32", "embedded", "c"]));
    expect(t.languages.c).toBe(20_000 + 3_000); // vendored FreeRTOS source is not the owner's language usage
    const b = summarizeTree(boardly().tree).signals.map((s) => s.skill);
    expect(b).toEqual(expect.arrayContaining(["terraform", "iac", "jenkins", "ci", "typescript"]));
    expect(b).not.toContain("javascript"); // node_modules ignored
  });
});

describe("content signals", () => {
  it("maps notebook imports, Terraform providers and package families", async () => {
    const nb = JSON.stringify({ cells: [{ cell_type: "markdown", source: ["import pandas  # prose, not code"] }, { cell_type: "code", source: ["import torch\n", "import cv2 as cv\n", "from sklearn.metrics import f1_score\n"] }] });
    const repo: FakeRepo = {
      info: repoInfo(7, "ml-notebook"), head: "n1",
      tree: [{ path: "detector.ipynb", blobSha: "n-nb", size: nb.length }, { path: "infra/main.tf", blobSha: "n-tf", size: 80 }, { path: "app/package.json", blobSha: "n-pkg", size: 200 }],
      blobs: { "n-nb": nb, "n-tf": 'provider "aws" {}\nresource "aws_s3_bucket" "b" {}\n', "n-pkg": JSON.stringify({ dependencies: { "expo-camera": "1", "@react-navigation/native": "6", "tailwind-merge": "2" } }, null, 2) },
      commits: { "": [commit(OWNER, "2026-05-01T00:00:00Z")] },
    };
    const [scan] = await scanAll([repo]);
    const ids = new Set(scan.files.flatMap((f) => f.signals.map((x) => x.skill)));
    expect([...ids]).toEqual(expect.arrayContaining(["pytorch", "opencv", "scikit-learn", "aws", "react-native", "tailwind"]));
    expect(ids.has("pandas")).toBe(false); // markdown cells are not code
    expect([...ids].some((i) => i.startsWith("tech:expo") || i.includes("react-navigation"))).toBe(false);
    expect(scan.files.find((f) => f.path === "detector.ipynb")!.signals.every((x) => x.level === "referenced" && x.source === "source")).toBe(true);
  });
});

describe("scanRepository attribution and incremental sync", () => {
  it("attributes areas by commit author: authored frontend, teammate-only Terraform and Jenkins", async () => {
    const [s] = await scanAll([boardly()]);
    expect(s.attribution["frontend/src"]).toMatchObject({ own: true, checked: true });
    expect(s.attribution.terraform).toMatchObject({ own: false, others: true, checked: true });
    expect(s.attribution.jenkins).toMatchObject({ own: false, others: true, checked: true });
    expect(s.involvement).toMatchObject({ ownCommits: 2, ownPulls: 1, mergedOwnPulls: 1, reviews: 1 });
    expect(s.files.map((f) => f.path)).toEqual(expect.arrayContaining(["frontend/package.json", "terraform/main.tf", "jenkins/Jenkinsfile", "README.md"]));
  });
  it("costs zero calls when pushed_at is unchanged, one when only another branch moved, and reuses unchanged blobs", async () => {
    const repo = boardly(); const { gh, calls } = fakeGithub([repo]);
    const first = await scanRepository(gh, repo.info, ctx);
    expect(first.calls).toBeGreaterThan(5);
    calls.length = 0;
    const same = await scanRepository(gh, repo.info, ctx, first);
    expect(same.calls).toBe(0); expect(calls).toEqual([]);
    const pushed = { ...repo.info, pushedAt: "2026-12-05T00:00:00Z" };
    const otherBranch = await scanRepository(gh, pushed, ctx, first);
    expect(otherBranch.calls).toBe(1); expect(otherBranch.pushedAt).toBe("2026-12-05T00:00:00Z");
    // New head: one changed manifest; the other evidence blobs are reused (not fetched again).
    repo.head = "h2"; repo.tree = repo.tree.map((f) => (f.path === "frontend/package.json" ? { ...f, blobSha: "b-pkg2" } : f)); repo.blobs["b-pkg2"] = JSON.stringify({ dependencies: { react: "^19", vitest: "^2" } }, null, 2);
    repo.commits.frontend.push(commit(OWNER, "2026-12-04T00:00:00Z"));
    calls.length = 0;
    const next = await scanRepository(gh, { ...pushed, pushedAt: "2026-12-06T00:00:00Z" }, { ...ctx, now: () => new Date("2026-12-06T12:00:00Z") }, { ...first, scannedAt: "2026-12-01T00:00:00Z" });
    expect(calls.filter((c) => c.startsWith("blob"))).toEqual(["blob team-board b-pkg2"]);
    expect(calls.some((c) => c.startsWith("commits team-board") && c.endsWith(" "))).toBe(true);
    expect(next.involvement.ownCommits).toBe(3); // previous 2 + 1 new since the last scan
  });
  it("reports an empty repository without failing", async () => {
    const { gh } = fakeGithub([]);
    const s = await scanRepository(gh, { ...repoInfo(9, "empty"), defaultBranch: null }, ctx);
    expect(s.status).toBe("empty");
  });
});

describe("buildInventory dimensions", () => {
  it("keeps discovery, involvement, proficiency, confidence and eligibility separate", async () => {
    const inv = buildInventory(await scanAll([boardly(), firmware(), watched()]), evidence(), { now, links: { [`${OWNER}/team-board`]: { id: "e1", title: "Team board" } } });
    const get = (id: string) => inv.skills.find((s) => s.id === id)!;
    // Owner-written TypeScript, also in the record via React? No: TypeScript is not in the record → needs confirmation.
    expect(get("typescript")).toMatchObject({ involvement: "authored", proficiency: "working", confidence: "high", eligibility: "needs_confirmation" });
    // React: authored and already in the record → eligible.
    expect(get("react")).toMatchObject({ involvement: "authored", eligibility: "eligible", recordSupported: true });
    // Terraform: discovered, but only teammates committed it → never more than "none" proficiency; asks the owner.
    expect(get("terraform")).toMatchObject({ involvement: "teammate", proficiency: "none", eligibility: "needs_confirmation" });
    // Sole-author firmware repository → authored without per-area queries (owner wrote the whole history).
    expect(get("freertos")).toMatchObject({ involvement: "authored", eligibility: "needs_confirmation" });
    expect(get("freertos").lastUsed).toBe("2026-11-20T00:00:00Z");
    // A repository the owner never committed to: discovered, not eligible, no proposal.
    expect(get("pytorch")).toMatchObject({ involvement: "none", proficiency: "none", eligibility: "not_eligible" });
    expect(get("pytorch").discovery.repos).toBe(1);
    expect(inv.proposals.some((p) => p.skill === "pytorch")).toBe(false);
    // A declared dependency alone is at most exposure, never working.
    expect(get("playwright").proficiency).not.toBe("working");
    // Record skills GitHub does not show stay in the inventory as eligible, unassessed.
    expect(get("solidworks")).toMatchObject({ eligibility: "eligible", proficiency: "unassessed" });
  });
  it("asks concise, involvement-specific questions and never auto-confirms", async () => {
    const inv = buildInventory(await scanAll([boardly(), firmware()]), evidence(), { now, links: { [`${OWNER}/team-board`]: { id: "e1", title: "Team board" } } });
    const tf = inv.proposals.find((p) => p.skill === "terraform")!;
    expect(tf.question).toMatch(/committed by teammates only/);
    expect(tf.experiences).toEqual([{ id: "e1", title: "Team board" }]);
    const ts = inv.proposals.find((p) => p.skill === "typescript")!;
    expect(ts.question).toMatch(/under Team board/);
    expect(inv.proposals.every((p) => p.key.startsWith("skill:"))).toBe(true);
    expect(inv.skills.some((s) => s.eligibility === "eligible" && !s.recordSupported)).toBe(false);
    // Unknown technologies propose only with authored code-level evidence (socket.io is a dependency only).
    expect(inv.proposals.some((p) => p.skill === "tech:socket.io")).toBe(false);
    // "Deployment with Docker" in a README is documentation only: no proposal from it (Docker here comes from no other file).
    const docsOnly = inv.skills.filter((x) => x.evidence.length && x.evidence.every((r) => r.sources.every((src) => src === "docs")));
    expect(docsOnly.length).toBeGreaterThan(0);
    expect(inv.proposals.some((p) => docsOnly.some((d) => d.id === p.skill))).toBe(false);
  });
});

describe("runSkillDiscovery", () => {
  const file = () => path.join(mkdtempSync(path.join(tmpdir(), "skills-")), "scans.json");
  it("covers listed repositories plus pull-request contributions, then reruns with enumeration calls only", async () => {
    const contrib = { ...watched(), info: repoInfo(4, "upstream-lib", "2026-11-01T00:00:00Z", "other-org"), commits: { docs: [commit(OWNER, "2026-10-01T00:00:00Z")], "requirements.txt": [commit("maint", "2026-10-02T00:00:00Z")] } };
    const repos = [boardly(), firmware(), contrib];
    const { gh, calls } = fakeGithub(repos, { prRepos: [{ owner: "other-org", name: "upstream-lib" }] });
    const store = createFileScanStore(file());
    const first = await runSkillDiscovery({ gh, store, identities: [], evidence: evidence(), now });
    expect(first).toMatchObject({ repos: 3, scanned: 3, reused: 0, stoppedBy: "done", inventoryRebuilt: true });
    expect(first.inventory!.repos.viaPullRequests).toBe(1);
    // Root-level code with a 50 % own-commit share: contributor (not attributable to the area); the manifest was the maintainer's only.
    expect(first.inventory!.skills.find((s) => s.id === "python")?.involvement).toBe("contributor");
    expect(first.inventory!.skills.find((s) => s.id === "pytorch")?.involvement).toBe("teammate");
    calls.length = 0;
    const second = await runSkillDiscovery({ gh, store, identities: [], evidence: evidence(), now });
    expect(second).toMatchObject({ scanned: 0, reused: 3, inventoryRebuilt: false });
    expect(calls).toEqual(["login", "listRepos", "search", "getRepo upstream-lib"]);
  });
  it("stops at the call budget and resumes the rest on the next run", async () => {
    const store = createFileScanStore(file());
    const { gh } = fakeGithub([boardly(), firmware(), watched()]);
    const first = await runSkillDiscovery({ gh, store, identities: [], evidence: evidence(), now, maxCalls: 70 });
    expect(first.stoppedBy).toBe("budget");
    expect(first.scanned).toBeGreaterThanOrEqual(1); expect(first.deferred).toBeGreaterThanOrEqual(1);
    const second = await runSkillDiscovery({ gh, store, identities: [], evidence: evidence(), now });
    expect(second.scanned).toBe(first.deferred);
    expect(second.inventory!.repos.scanned).toBe(3);
  });
  it("stops cleanly on a GitHub rate limit without losing earlier scans", async () => {
    const store = createFileScanStore(file());
    const { gh } = fakeGithub([boardly(), firmware()], { rateLimitAfter: 12 });
    const r = await runSkillDiscovery({ gh, store, identities: [], evidence: evidence(), now });
    expect(r.stoppedBy).toBe("rate_limit");
    expect(r.failed).toEqual([]);
    expect((await store.meta()).every((m) => m.status !== "failed")).toBe(true);
  });
});

describe("skill discovery lane config", () => {
  it("is off unless PROREZ_SKILL_DISCOVERY=github and schedules from the last build", () => {
    expect(skillDiscoveryConfig({})).toBeNull();
    expect(skillDiscoveryConfig({ PROREZ_SKILL_DISCOVERY: "on" })).toBeNull();
    expect(skillDiscoveryConfig({ PROREZ_SKILL_DISCOVERY: "github" })).toMatchObject({ intervalMs: 24 * 3_600_000, maxCalls: 3000, connection: "personal" });
    expect(skillDiscoveryConfig({ PROREZ_SKILL_DISCOVERY: "github", PROREZ_SKILL_DISCOVERY_MAX_CALLS: "99999" })!.maxCalls).toBe(4500);
    const t = new Date("2026-12-21T12:00:00Z");
    expect(nextDelay(null, t, 86_400_000)).toBe(60_000);
    expect(nextDelay(new Date("2026-12-21T06:00:00Z"), t, 86_400_000)).toBe(18 * 3_600_000);
    expect(nextDelay(new Date("2026-12-19T00:00:00Z"), t, 86_400_000)).toBe(60_000);
  });
});

describe("Master Skills classification", () => {
  it("de-duplicates aliases, drops noise and separates tooling from dependencies", async () => {
    const { dedupe, kindOf, impliedCompetencies } = await import("./classify");
    expect(dedupe("tech:shell")).toBe("bash");
    expect(dedupe("tech:@prisma")).toBe("prisma");
    expect(dedupe("tech:bcryptjs")).toBe("tech:bcrypt");
    expect(dedupe("tech:package.json")).toBeNull();
    expect(kindOf("freertos")).toBe("competency");
    expect(kindOf("tech:karma-jasmine")).toBe("tooling");
    expect(kindOf("tech:css-loader")).toBe("tooling");
    expect(kindOf("tech:mapbox-gl")).toBe("dependency");
    expect(impliedCompetencies("stm32")).toEqual(expect.arrayContaining(["embedded", "microcontrollers"]));
    expect(impliedCompetencies("tech:jest")).toEqual(["unit-testing", "testing"]);
    // Transferable (< 0.85) relations never derive a competency.
    expect(impliedCompetencies("opencv")).not.toContain("ml");
  });
  it("derives broader competencies from code-level evidence, keeps the basis and proposes competencies only", async () => {
    const inv = buildInventory(await scanAll([boardly(), firmware()]), evidence(), { now, links: {} });
    const rtos = inv.skills.find((s) => s.id === "realtime-systems");
    expect(rtos).toMatchObject({ kind: "competency", involvement: "authored", eligibility: "needs_confirmation" });
    expect(rtos?.derivedFrom).toContain("freertos");
    expect(inv.proposals.find((p) => p.skill === "realtime-systems")?.question).toMatch(/shown by FreeRTOS/);
    expect(inv.proposals.every((p) => !p.skill.startsWith("tech:"))).toBe(true);
    expect(inv.summary.skills).toBe(inv.skills.filter((s) => s.kind === "competency").length);
    expect(inv.summary.raw.dependencies + inv.summary.raw.tooling + inv.summary.skills).toBe(inv.skills.length);
  });
});

describe("protocol and driver path rules (scan v3)", () => {
  it("finds a project's own BLE, SPI, I2C and UART source files but not vendored HAL drivers or look-alike names", async () => {
    const { summarizeTree } = await import("./signals");
    const f = (path: string) => ({ path, blobSha: path, size: 100 });
    const skills = (paths: string[]) => [...new Set(summarizeTree(paths.map(f)).signals.map((s) => s.skill))].filter((s) => ["ble", "spi", "i2c", "uart", "can"].includes(s)).sort();
    expect(skills(["Components/Communications/Bluetooth/BleProtocol.cpp", "app/src/main/java/org/x/BluetoothLink.kt", "Components/BSP/HalSpiDevice.cpp", "src/drivers/i2c_bus.c", "Core/Src/HalUartPort.cpp", "src/spi.c", "src/flash_spi.h"])).toEqual(["ble", "i2c", "spi", "uart"]);
    expect(skills(["Drivers/STM32F4xx_HAL_Driver/Src/stm32f4xx_hal_spi.c", "Drivers/STM32F4xx_HAL_Driver/Src/stm32f4xx_hal_uart.c", "src/Blender.cpp", "src/scanner.cpp", "docs/Bluetooth.md", "src/Spinlock.cpp", "src/spinlock.c", "src/scan_utils.c", "src/task_cancel.cpp", "src/BLEND_modes.h"])).toEqual([]);
  });
});

