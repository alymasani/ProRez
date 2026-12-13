/**
 * Shared M20 extension e2e harness: builds the extension for the test backend, bundles a synthetic form fixture, runs
 * DB steps through tsx, launches Chromium with the extension, pairs it and opens the panel. Synthetic data only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";

export const BACKEND = process.env.E2E_EXTENSION_BACKEND!;
export const EXTENSION_ID = "bckkegajekbejppafailgbclppmfmbnl";
const TSX = path.resolve("node_modules/tsx/dist/cli.mjs");

export interface Seeded { packageId: string; applicationId: string; url: string; resumeSize: number; resumeSha: string }
export interface Inspect { sessions: string[]; submissionStatus: string; events: string[]; answers: { questionNormalized: string; scope: string; status: string }[] }

export function step<T>(...args: string[]): T {
  const out = execFileSync(process.execPath, [TSX, "e2e-extension/db-step.ts", ...args], { encoding: "utf8", env: process.env });
  return JSON.parse(out.trim().split("\n").at(-1)!) as T;
}

export function workDir() { return mkdtempSync(path.join(tmpdir(), "prorez-m20-ext-")); }

export function buildExtension(out: string) {
  execFileSync(process.execPath, [TSX, "scripts/m20/build-extension.mts", "--backend", BACKEND, "--out", out], { stdio: "pipe" });
}

/** A second, unrelated extension: used to prove ProRez ignores other extensions' messages. */
export function buildAttackerExtension(out: string) {
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Unrelated extension (test)", version: "1.0", background: { service_worker: "sw.js" } }));
  writeFileSync(path.join(out, "sw.js"), "self.addEventListener('install', () => self.skipWaiting());\n");
}

export async function fixtureHtml(file: string, title: string) {
  const bundle = await build({ entryPoints: [path.resolve("e2e-extension/fixtures", file)], bundle: true, write: false, format: "iife", minify: true, define: { "process.env.NODE_ENV": '"production"' }, jsx: "automatic" });
  return `<!doctype html><html><head><title>${title}</title></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;
}

export async function launch(work: string, extensions: string[]) {
  return chromium.launchPersistentContext(path.join(work, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extensions.join(",")}`, `--load-extension=${extensions.join(",")}`] });
}

export async function proRezWorker(context: BrowserContext): Promise<Worker> {
  const find = () => context.serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${EXTENSION_ID}/`));
  for (let i = 0; i < 100 && !find(); i++) await context.waitForEvent("serviceworker", { timeout: 200 }).catch(() => undefined);
  return find()!;
}

export async function openPanel(context: BrowserContext, sw: Worker): Promise<Page> {
  const pending = context.waitForEvent("page", (p) => p.url().endsWith("/panel.html"));
  await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("panel.html"), type: "popup", width: 420, height: 900 }));
  const panel = await pending;
  await panel.waitForLoadState();
  return panel;
}

export async function pairingCode(context: BrowserContext): Promise<string> {
  const settings = await context.newPage();
  await settings.goto(`${BACKEND}/settings/extension`);
  await settings.getByRole("button", { name: "Create pairing code" }).click();
  const code = (await settings.getByTestId("pairing-code").textContent())!.trim();
  await settings.close();
  return code;
}

export async function pairAndStart(context: BrowserContext, sw: Worker, app: Page) {
  const code = await pairingCode(context);
  const panel = await openPanel(context, sw);
  await panel.getByLabel("Pairing code").fill(code);
  await panel.getByRole("button", { name: "Pair" }).click();
  await expect(panel.getByText("Paired with ProRez.")).toBeVisible();
  await app.bringToFront();
  await panel.getByRole("button", { name: "Find the approved package for this job" }).click();
  await panel.getByRole("button", { name: "Start assistance" }).click();
  await expect(panel.getByRole("heading", { name: /Ready to fill/ })).toBeVisible({ timeout: 30_000 });
  return panel;
}

export interface SwState {
  plan: { items: { fieldId: string; kind: string; reason: string }[] } | null; fields: { id: string; label: string }[];
  results: Record<string, { status: string }>; attachments: Record<string, { status: string; detail?: string }>;
  sessionStatus: string; notice: string | null; error: string | null; seq: number; nonce: string; boundTabId: number | null;
  session: { sessionId: string; documents: { kind: string; format: string; sha256: string; sizeBytes: number; filename: string; mimeType: string }[] } | null;
}
export const swState = (sw: Worker) => sw.evaluate(async () => (await chrome.storage.session.get("state")).state) as Promise<SwState>;
export const formState = async (page: Page) => JSON.parse((await page.textContent("#state")) ?? "{}");
