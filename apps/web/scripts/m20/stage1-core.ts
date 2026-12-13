/**
 * M20 Wave 1 Stage 1: read-only scan of application pages (shared by scripts/m20/stage1-scan.mts and the offline
 * Playwright suite). It loads a page, evaluates the extension's scanner in each frame and plans fills against
 * SYNTHETIC facts. It never types, clicks, uploads or submits, and every non-GET/HEAD request the page makes is aborted
 * (so autosave or tracking POSTs cannot leave the browser). No ProRez backend, database or candidate data is used.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { build } from "esbuild";
import type { Page } from "@playwright/test";
import type { FieldDescriptor, FillPlan, FormStructure, Provider } from "../../lib/autofill/protocol";
import type { ProfileFacts } from "../../lib/autofill/facts";
import { resolveFields } from "../../lib/autofill/resolve";

export interface FrameScan { frame: string; host: string; path: string; provider: Provider | null; fields: FieldDescriptor[]; structure: FormStructure; plan: FillPlan }
export interface PageScan { url: string; ok: boolean; error: string | null; blockedRequests: number; blockedLog?: BlockedWrite[]; allowedReads?: BlockedWrite[]; frames: FrameScan[]; topProvider: Provider | null; ms: number }

const synth = (value: string) => ({ value, provenance: { source: "profile" as const, ref: "synthetic", label: "Synthetic test identity" } });
/** Synthetic identity only (no candidate data): shows which fields WOULD be planned. */
export const SYNTHETIC_FACTS: ProfileFacts = {
  "name.first": synth("Test"), "name.last": synth("Applicant"), "name.full": synth("Test Applicant"),
  email: synth("test.applicant@example.com"), phone: synth("+1 555 0100"),
  "location.city": synth("Calgary"), "location.region": synth("Alberta"), "location.country": synth("Canada"), "location.full": synth("Calgary, Alberta, Canada"),
  "link.linkedin": synth("https://www.linkedin.com/in/example"), "link.github": synth("https://github.com/example"),
  "education.school": synth("Example University"), "education.degree": synth("Bachelor of Science"), "education.field": synth("Computer Science"),
};

/** Approval hash of a posting list: the owner approves exactly these URLs (order and duplicates ignored). */
export function approvalHash(urls: string[]): string {
  return createHash("sha256").update([...new Set(urls.map((u) => u.trim()))].sort().join("\n")).digest("hex").slice(0, 16);
}

export async function bundleInspector(): Promise<string> {
  const r = await build({ entryPoints: [path.resolve("extension/src/stage1/inspect.ts")], bundle: true, write: false, format: "iife", target: "chrome120", minify: true });
  return r.outputFiles[0].text;
}

/** Aborts every request that could change state on the site. Returns a counter of blocked requests. */
export interface BlockedWrite { method: string; host: string; path: string; operation: string | null; kind: "query" | "mutation" | "other" }

/** GraphQL operation of a request body (name and kind only; the body is never stored). */
export function graphqlOperation(body: string | null): { operation: string | null; kind: BlockedWrite["kind"] } {
  if (!body) return { operation: null, kind: "other" };
  try {
    const j = JSON.parse(body) as { operationName?: unknown; query?: unknown };
    const q = typeof j.query === "string" ? j.query.trim() : "";
    const kind = /^mutation\b/.test(q) ? "mutation" : /^(query\b|\{)/.test(q) ? "query" : "other";
    return { operation: typeof j.operationName === "string" ? j.operationName.slice(0, 80) : null, kind };
  } catch { return { operation: null, kind: "other" }; }
}

/** Aborts every request that could change state on the site. Returns a counter and a log of blocked requests. */
/**
 * The only non-GET requests let through: Ashby's hosted job page loads the posting and its application form with
 * these two named GraphQL *queries* (POST), without which the form never renders (Stage 1 run 2026-12-13). Named
 * queries only, on that exact host and path; a mutation, any other operation or any other host stays blocked.
 */
export const READ_ONLY_POSTS: ReadonlyArray<{ host: string; path: string; operations: ReadonlySet<string> }> = [
  { host: "jobs.ashbyhq.com", path: "/api/non-user-graphql", operations: new Set(["ApiJobPosting", "ApiOrganizationFromHostedJobsPageName"]) },
];
export function allowedReadOnlyPost(w: BlockedWrite): boolean {
  return w.method === "POST" && w.kind === "query" && !!w.operation && READ_ONLY_POSTS.some((r) => r.host === w.host && r.path === w.path && r.operations.has(w.operation!));
}

export async function readOnly(page: Page): Promise<{ blocked: () => number; log: () => BlockedWrite[]; allowed: () => BlockedWrite[] }> {
  const log: BlockedWrite[] = [];
  const allowed: BlockedWrite[] = [];
  await page.route("**/*", (route) => {
    const req = route.request();
    const m = req.method();
    if (m === "GET" || m === "HEAD") return route.fallback();
    const u = new URL(req.url());
    const w: BlockedWrite = { method: m, host: u.hostname, path: u.pathname.slice(0, 120), ...graphqlOperation(req.postData()) };
    if (allowedReadOnlyPost(w)) { allowed.push(w); return route.fallback(); }
    log.push(w);
    return route.abort("blockedbyclient");
  });
  return { blocked: () => log.length, log: () => [...log], allowed: () => [...allowed] };
}

export async function scanPage(page: Page, url: string, bundle: string, opts: { settleMs?: number } = {}): Promise<PageScan> {
  const started = Date.now();
  const guard = await readOnly(page);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    // Client-rendered forms (Ashby renders after its GraphQL reads) appear after network idle: wait for a visible
    // control before scanning (2026-12-13: the first live Ashby scan ran before the form existed and found 0 fields).
    await page.locator("input:not([type=hidden]), textarea, select").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
    if (opts.settleMs) await page.waitForTimeout(opts.settleMs);
    const frames: FrameScan[] = [];
    for (const frame of page.frames()) {
      // CDP evaluation (not an inline <script>), so the page's CSP does not apply and nothing is added to the DOM.
      const r = await frame.evaluate(`${bundle};globalThis.__prorezStage1()`).catch(() => null) as Omit<FrameScan, "frame" | "plan"> | null;
      if (!r || (!r.fields.length && frame !== page.mainFrame())) continue;
      const plan = resolveFields("stage1", r.fields, SYNTHETIC_FACTS, [], { company: "Example Employer", employerKey: "example", jobId: "stage1", now: new Date(), documents: { resume: true, cover_letter: true } });
      frames.push({ ...r, frame: frame === page.mainFrame() ? "top" : "child", plan });
    }
    return { url, ok: true, error: null, blockedRequests: guard.blocked(), blockedLog: guard.log(), allowedReads: guard.allowed(), frames, topProvider: frames.find((f) => f.frame === "top")?.provider ?? null, ms: Date.now() - started };
  } catch (e) {
    return { url, ok: false, error: String((e as Error).message ?? e).slice(0, 300), blockedRequests: guard.blocked(), frames: [], topProvider: null, ms: Date.now() - started };
  }
}

/** Markdown row per page for the compatibility matrix. */
export function matrixRow(s: PageScan): string {
  const top = s.frames.find((f) => f.frame === "top");
  const child = s.frames.filter((f) => f.frame === "child" && f.fields.length);
  if (!s.ok) return `| ${s.url} | error | ${s.error} |`;
  const st = top?.structure;
  const c = top?.plan.counts;
  return `| ${s.url} | ${top?.provider ?? "none"} | fields ${st?.fields ?? 0} (req ${st?.required ?? 0}) · plan fill ${c?.fill ?? 0} / doc ${c?.document ?? 0} / sensitive ${c?.sensitive ?? 0} / abstain ${c?.abstain ?? 0} / manual ${c?.manual ?? 0} · unsupported ${st?.unsupported.length ?? 0} · excluded ${JSON.stringify(st?.excluded ?? {})} · multi-step ${st?.multiStep.likely ? "yes" : "no"} · frames ${st?.frames.embedded ?? 0}${child.length ? ` (form fields in ${child.length} child frame(s): not fillable)` : ""} · blocked writes ${s.blockedRequests} |`;
}
