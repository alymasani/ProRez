import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * M16H browser + PostgreSQL e2e. Real Chromium, real Next server, real database, real out-of-process worker steps.
 * The ONLY fakes are the GitHub reader (an in-memory STM32 fixture) and the AI model (a scripted "codex" double): zero network, zero live AI.
 * Repository discovery/linking needs live GitHub and is verified separately (docs/m16/HANDOFF.md); the repository is seeded here.
 */
const OWNER = "00000000-0000-0000-0000-000000000001";
const OTHER = "00000000-0000-0000-0000-0000000000aa";

function step(mode: "sync" | "analyze"): { ran: boolean; result: string | null; calls: string[] } {
  const out = execFileSync(process.execPath, [join(__dirname, "..", "node_modules", "tsx", "dist", "cli.mjs"), "e2e/m16-worker-step.ts", mode], { encoding: "utf8", env: { ...process.env } });
  return JSON.parse(out.trim().split("\n").pop() ?? "{}");
}
async function q<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL }); await c.connect();
  try { return (await c.query<T>(sql, params)).rows; } finally { await c.end(); }
}
async function seed() {
  resetE2EDatabase();
  await q(`INSERT INTO app_users (id, auth_subject, role, display_name) VALUES ($1, 'other-subject', 'owner', 'Someone else') ON CONFLICT DO NOTHING`, [OTHER]);
  await q(`INSERT INTO experiences (user_id, kind, title, organization, start_date, source) VALUES ($1, 'project', 'Flight Controller', 'Personal', '2025-01-01', 'manual')`, [OWNER]);
  await q(`INSERT INTO repositories (user_id, github_repo_id, owner, name, visibility) VALUES ($1, 1001, 'alymasani', 'flight', 'private')`, [OWNER]);
  await q(`INSERT INTO repositories (user_id, github_repo_id, owner, name, visibility) VALUES ($1, 2002, 'someoneelse', 'secret-repo', 'private')`, [OTHER]);
}
async function submitted(page: Page | Locator, button: string | RegExp, text: string | RegExp) {
  await page.getByRole("button", { name: button }).first().click();
  await expect(page.getByRole("status").filter({ hasText: text }).first()).toBeVisible();
}

test.describe("M16H master profile workflows (database)", () => {
  test.skip(!DB_MODE, "needs playwright.db.config.ts");
  test.describe.configure({ mode: "serial" });

  test("link settings → index → consent → analyse → review → eligibility → revocation, with persistence and isolation", async ({ page }) => {
    test.setTimeout(100_000);
    await seed();
    await page.goto("/resumes/master/repositories");

    // Isolation: only this owner's repository is listed.
    await expect(page.getByText("alymasani/flight").first()).toBeVisible();
    await expect(page.getByText("secret-repo")).toHaveCount(0);
    await expect(page.getByText("Not indexed")).toBeVisible();

    // Settings: link to the experience, allow disclosure, save a subsystem map.
    await page.locator("summary", { hasText: "Settings" }).click();
    await page.getByLabel("Linked project / experience").selectOption({ label: "Flight Controller" });
    await page.getByLabel("Disclosure").selectOption("allowed");
    await page.getByLabel("Subsystem map").fill("Core: Core/**\nTests: Tests/**");
    await submitted(page, "Save settings", "Settings saved.");
    const saved = await q<{ disclosure: string; subsystem_map: Record<string, string[]>; experience_id: string | null }>(`SELECT disclosure, subsystem_map, experience_id FROM repositories WHERE user_id=$1`, [OWNER]);
    expect(saved[0].disclosure).toBe("allowed"); expect(saved[0].experience_id).not.toBeNull();
    expect(Object.keys(saved[0].subsystem_map).sort()).toEqual(["Core", "Tests"]);

    // Indexing is a separate, local step (no AI).
    await submitted(page, "Index now", "Indexing queued.");
    expect(await q(`SELECT 1 FROM repository_sync_jobs WHERE status='queued'`)).toHaveLength(1);
    expect(step("sync")).toMatchObject({ ran: true, result: "succeeded" });
    await page.reload();
    await expect(page.getByText(/Indexed \d+ files at/)).toBeVisible();
    expect(await q(`SELECT 1 FROM repository_subsystems WHERE user_id=$1 AND name='Core'`, [OWNER])).toHaveLength(1);

    // Analysis is impossible without consent.
    await page.locator("summary", { hasText: "AI consent and analysis" }).click();
    await expect(page.getByRole("button", { name: "Analyse with AI" })).toBeDisabled();
    await expect(page.getByText("AI grants: none")).toBeVisible();

    // Grant requires an explicit acknowledgement; then analyse with an explicit budget and an explicit subsystem.
    await page.getByLabel("I understand what may be sent to codex.").check();
    await submitted(page, "Grant codex", "Granted for this repository.");
    await page.reload(); await page.locator("summary", { hasText: "AI consent and analysis" }).click();
    await expect(page.getByText("AI grants: codex")).toBeVisible();
    await page.getByRole("group", { name: "Providers" }).getByLabel("codex").check();
    await page.locator(`input[name="subsystems"][value="Core"]`).check();
    await page.getByLabel("Max calls").fill("5"); await page.getByLabel("Max input tokens").fill("200000");
    await page.getByLabel("Max output tokens").fill("40000"); await page.getByLabel("Max cost (USD)").fill("1");
    await page.getByLabel(/Selected repository excerpts may be sent/).check();
    await submitted(page, "Analyse with AI", "Analysis queued.");
    const job = await q<{ params: { subsystems: string[]; providers: string[] } }>(`SELECT params FROM repository_sync_jobs WHERE kind='analyze'`);
    expect(job[0].params.subsystems).toEqual(["Core"]); expect(job[0].params.providers).toEqual(["codex"]);
    const run = step("analyze");
    expect(run).toMatchObject({ ran: true, result: "succeeded" });
    expect(run.calls.length).toBeGreaterThan(0);

    // Proposals arrive unapproved, with unverified ownership, and are not eligible.
    const props = await q<{ state: string; ownership: string }>(`SELECT state, ownership FROM contributions WHERE user_id=$1`, [OWNER]);
    expect(props.length).toBeGreaterThan(0);
    expect(props.every((p) => p.state === "needs_review" && p.ownership === "unverified_inferred")).toBe(true);

    await page.goto("/resumes/master/evidence");
    const card = page.locator("[id]").filter({ has: page.getByText("DMA-driven telemetry streaming on FreeRTOS") }).first();
    await expect(card.getByText(/Not eligible/).first()).toBeVisible();
    await card.getByText("Review actions").click();

    // Facts approval alone does not make it eligible; the owner must confirm their role separately.
    await card.getByRole("button", { name: /Approve [0-9]+ open claim/ }).click();
    await expect.poll(async () => (await q<{ n: string }>(`SELECT count(*) n FROM evidence_claims WHERE user_id=$1 AND verification='approved'`, [OWNER]))[0].n).not.toBe("0");
    await ensureOpen(card); await card.getByRole("button", { name: "Approve contribution (facts only)" }).click();
    await expect.poll(async () => (await q<{ state: string }>(`SELECT state FROM contributions WHERE user_id=$1 LIMIT 1`, [OWNER]))[0].state).toBe("approved");
    await page.goto("/resumes/master/evidence?view=approved"); // approved items leave the "Needs review" tab
    await expect(card.getByText(/Not eligible: .*(owner|role|ownership|confirm)/i).first()).toBeVisible();
    await ensureOpen(card); await card.locator(`select[name="kind"]`).selectOption("authored_implementation"); await card.getByRole("button", { name: "Confirm role" }).click();
    await expect.poll(async () => (await q<{ o: string }>(`SELECT ownership o FROM contributions WHERE user_id=$1 LIMIT 1`, [OWNER]))[0].o).toBe("owner_confirmed");
    await page.reload();
    await expect(card.getByText("Résumé-eligible")).toBeVisible();
    expect((await q<{ n: string }>(`SELECT count(*) n FROM contributions WHERE user_id=$1 AND state='approved' AND ownership<>'unverified_inferred'`, [OWNER]))[0].n).toBe("1");

    // Confidentiality takes effect immediately and persists across reloads.
    await ensureOpen(card); await card.getByLabel("Disclosure").selectOption("confidential");
    await card.getByRole("button", { name: "Set disclosure" }).click();
    await expect.poll(async () => (await q<{ disclosure: string }>(`SELECT disclosure FROM contributions WHERE user_id=$1 LIMIT 1`, [OWNER]))[0].disclosure).toBe("confidential");
    await page.reload();
    await expect(page.getByText(/Not eligible/).first()).toBeVisible();
    expect((await q<{ disclosure: string }>(`SELECT disclosure FROM contributions WHERE user_id=$1 LIMIT 1`, [OWNER]))[0].disclosure).toBe("confidential");

    // Consent revocation drops the grant and discards cached results from that provider.
    await page.goto("/resumes/master/repositories");
    await page.locator("summary", { hasText: "AI consent and analysis" }).click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Revoke codex" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Revoked." })).toBeVisible();
    await page.reload();
    await expect(page.getByText("AI grants: none")).toBeVisible();
    expect(await q(`SELECT 1 FROM repository_analyses WHERE user_id=$1 AND status='valid'`, [OWNER])).toHaveLength(0);

    // Disclosure denied at the repository level makes even approved evidence ineligible.
    await page.locator("summary", { hasText: "Settings" }).click();
    await page.getByLabel("Disclosure").selectOption("denied");
    await submitted(page, "Save settings", "Settings saved.");
    expect((await q<{ disclosure: string }>(`SELECT disclosure FROM repositories WHERE user_id=$1`, [OWNER]))[0].disclosure).toBe("denied");

    // The other user's data was never touched.
    expect((await q<{ n: string }>(`SELECT count(*) n FROM contributions WHERE user_id=$1`, [OTHER]))[0].n).toBe("0");
  });
});

/** The card re-renders after each mutation; keep its review panel open. */
async function ensureOpen(card: Locator) {
  const d = card.locator("details", { hasText: "Review actions" }).last();
  if (!(await d.evaluate((el) => (el as HTMLDetailsElement).open))) await d.locator("summary").first().click();
}
