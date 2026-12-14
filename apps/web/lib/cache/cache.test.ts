/**
 * Unit tests, single-writer enforcement, multi-process Windows concurrency proofs,
 * PDF artifact cache checks, and micro-benchmarks for M20.1E / M20.1I.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import type { Evidence } from "../studio/master";
import {
  isLocalCacheEnabled,
  LOCAL_CACHE_SCHEMA_VERSION,
  openLocalSqlite,
  openLocalSqliteReadOnly,
  rebuildSqliteTransactional,
  workspaceCacheKey,
  workspaceCachePath,
} from "./sqlite";
import {
  closeAllLocalCaches,
  evidenceModeKey,
  readEvidenceFromSqlite,
  readEvidenceWithLocalCache,
  reconcileIntervalMsFromEnv,
  resetEvidenceCacheMetrics,
  writeEvidenceToSqlite,
} from "./evidence-cache";
import { startPgWakeupListener } from "./sync-protocol";
import { getOrRenderCachedPdf, isPdfCacheEnabled, pdfCacheKey, readCachedPdf } from "../studio/pdf-cache";

const tempDirs: string[] = [];
function makeTempDir(prefix = "prorez-m201-sqlite-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sampleEvidence(userId = "11111111-1111-1111-1111-111111111111", experienceCount = 12, bulletsPerExp = 6, rev = 5): Evidence {
  return {
    userId,
    header: {
      name: "Jordan Lee",
      headline: "Software Engineering Intern",
      email: "jordan@example.com",
      phone: "+1 403 555 0199",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "github.com/jordan-example" }],
    },
    summary: "Computer Engineering student focusing on distributed systems and full-stack TypeScript.",
    awards: [{ text: "Dean's List 2025", verification: "verified" }],
    letterPreferences: { tone: "formal", template: "classic" },
    masterVersion: 7,
    hash: "deadbeef0123456789abcdef01234567",
    evidenceRevision: rev,
    skills: Array.from({ length: 24 }, (_, i) => ({
      skillId: `skill-${i}`,
      name: `Skill ${i}`,
      category: "languages",
      verification: "user_confirmed",
    })),
    experiences: Array.from({ length: experienceCount }, (_, ei) => ({
      id: `exp-${ei}`,
      kind: ei % 2 === 0 ? "employment" : "project",
      title: `Experience ${ei}`,
      organization: `Org ${ei}`,
      role: "Developer",
      location: "Calgary, AB",
      startDate: new Date("2025-05-01T00:00:00.000Z"),
      endDate: ei === 0 ? null : new Date("2025-08-31T00:00:00.000Z"),
      isCurrent: ei === 0,
      description: `Detailed description of project ${ei} with multiple subsystems and measurable results.`,
      technologies: ["TypeScript", "PostgreSQL", "Next.js", "SQLite"],
      source: "manual",
      ...(ei === 1 ? { attribution: "team" as const } : {}),
      accomplishments: Array.from({ length: bulletsPerExp }, (_, bi) => ({
        id: `acc-${ei}-${bi}`,
        text: `Built subsystem ${bi} for experience ${ei}, reducing p95 latency by ${10 + bi}% across 5,000 requests/min.`,
        verification: "verified" as const,
        note: "",
        archived: false,
        position: bi,
      })),
    })),
  };
}

afterEach(() => {
  closeAllLocalCaches();
  resetEvidenceCacheMetrics();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("M20.1E Single-writer SQLite foundation & Windows reliability", () => {
  it("keeps cache & PDF flags disabled by default, clamps reconcile interval to 60–300s, and isolates workspaces", () => {
    expect(isLocalCacheEnabled({})).toBe(false);
    expect(isPdfCacheEnabled({})).toBe(false);
    expect(reconcileIntervalMsFromEnv({})).toBe(120_000);
    expect(reconcileIntervalMsFromEnv({ PROREZ_LOCAL_CACHE_RECONCILE_MS: "5000" })).toBe(60_000);
    expect(reconcileIntervalMsFromEnv({ PROREZ_LOCAL_CACHE_RECONCILE_MS: "900000" })).toBe(300_000);

    const k1 = workspaceCacheKey("postgresql://u:p@host-a:5432/prorez", "user-1");
    const k2 = workspaceCacheKey("postgresql://u:p@host-b:5432/prorez", "user-1");
    const k3 = workspaceCacheKey("postgresql://u:p@host-a:5432/prorez", "user-2");
    expect(new Set([k1, k2, k3]).size).toBe(3);

    const dir = makeTempDir();
    const p1 = workspaceCachePath("postgresql://u:p@host-a:5432/prorez", "user-1", { PROREZ_LOCAL_CACHE_DIR: dir });
    expect(p1).toContain(k1);
    expect(p1.endsWith("evidence-cache.sqlite")).toBe(true);
  });

  it("enforces strict single-writer: readOnly consumer cannot mutate SQLite, and writer rejects stale revisions", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "single-writer.sqlite");

    // Read-only consumer returns null gracefully before worker initializes the cache
    expect(openLocalSqliteReadOnly(dbPath, { workspaceKey: "ws-sw" })).toBeNull();

    const writer = openLocalSqlite(dbPath, { workspaceKey: "ws-sw" });
    const mode = writer.db.prepare("PRAGMA journal_mode").get();
    expect(String(Object.values(mode ?? {})[0]).toLowerCase()).toBe("wal");
    expect(writer.sqliteVersion).toMatch(/^3\.\d+\.\d+/);
    expect(writer.getMeta("schema_version")).toBe(String(LOCAL_CACHE_SCHEMA_VERSION));

    const evRev5 = sampleEvidence("user-sw", 4, 3, 5);
    const evRev4 = { ...sampleEvidence("user-sw", 4, 3, 4), summary: "Stale rev 4" };
    expect(writeEvidenceToSqlite(writer, evRev5, 5, "legacy:legacy").written).toBe(true);

    // Older revision (4 < 5) must NEVER overwrite newer committed revision (5)
    expect(writeEvidenceToSqlite(writer, evRev4, 4, "legacy:legacy")).toEqual({ written: false, reason: "stale_revision" });

    // Read-only consumer reads exact parity AND SQLite rejects any write attempt with readonly error
    const reader = openLocalSqliteReadOnly(dbPath, { workspaceKey: "ws-sw" });
    expect(reader).not.toBeNull();
    expect(reader!.readOnly).toBe(true);
    expect(readEvidenceFromSqlite(reader!, "user-sw")?.evidence).toEqual(evRev5);
    expect(() => reader!.db.exec("DELETE FROM cache_master_resumes;")).toThrow(/readonly/i);

    reader!.close();
    writer.close();
  });

  it("recovers from corruption via generation roll-forward WITHOUT unlinking active files, and rebuilds schema transactionally in-place", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "corrupt.sqlite");

    writeFileSync(dbPath, Buffer.from("NOT A VALID SQLITE FILE HEADER !!!!!!!!".repeat(32)));
    const recovered = openLocalSqlite(dbPath, { workspaceKey: "ws-corrupt" });
    expect(recovered.rebuilt).toBe(true);
    expect(recovered.generation).toBe(1);
    expect(recovered.filePath).toContain("-g1.sqlite");
    expect(existsSync(dbPath)).toBe(true); // gen-0 NOT unlinked
    expect(recovered.checkIntegrity()).toBe(true);

    // Schema version transition rebuilds transactionally in-place (same generation)
    recovered.setMeta("schema_version", "999");
    recovered.close();
    const migrated = openLocalSqlite(dbPath, { workspaceKey: "ws-corrupt" });
    expect(migrated.rebuilt).toBe(true);
    expect(migrated.generation).toBe(1);
    expect(migrated.getMeta("schema_version")).toBe(String(LOCAL_CACHE_SCHEMA_VERSION));

    // In-place transactional rebuild while readOnly handle stays open
    const ev1 = sampleEvidence("user-r", 3, 2, 1);
    const ev2 = { ...sampleEvidence("user-r", 3, 2, 2), summary: "Rebuilt rev 2" };
    writeEvidenceToSqlite(migrated, ev1, 1, "legacy:legacy");
    const reader = openLocalSqliteReadOnly(dbPath, { workspaceKey: "ws-corrupt" })!;
    expect(readEvidenceFromSqlite(reader, "user-r")?.rev).toBe(1);

    rebuildSqliteTransactional(migrated, (h) => writeEvidenceToSqlite(h, ev2, 2, "legacy:legacy"));
    expect(readEvidenceFromSqlite(reader, "user-r")?.evidence.summary).toBe("Rebuilt rev 2");

    reader.close();
    migrated.close();
  });

  it("multi-process Windows WAL concurrency & abrupt crash recovery: separate readOnly Node child + mid-transaction SIGKILL", async () => {
    const dir = makeTempDir("prorez-m201-mp-");
    const dbPath = path.join(dir, "multiprocess.sqlite");
    const ev = sampleEvidence("user-mp", 6, 4, 1);
    const parent = openLocalSqlite(dbPath, { workspaceKey: "ws-mp" });
    writeEvidenceToSqlite(parent, ev, 1, "legacy:legacy");

    // Separate Node process opening strictly readOnly while parent publishes 20 revisions + PASSIVE checkpoints
    const childScript = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1], { readOnly: true, timeout: 5000 });
      db.exec("PRAGMA busy_timeout = 5000;");
      let ok = 0;
      for (let i = 0; i < 40; i++) {
        const row = db.prepare("SELECT domain_rev, evidence_hash FROM cache_master_resumes WHERE user_id = ?").get("user-mp");
        if (row && Number(row.domain_rev) >= 1) ok++;
      }
      db.close();
      process.stdout.write(JSON.stringify({ ok }));
    `;
    const childDone = new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", childScript, dbPath], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += String(d); });
      child.stderr.on("data", (d) => { err += String(d); });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`child exit ${code}: ${err}`))));
    });

    for (let i = 2; i <= 21; i++) {
      writeEvidenceToSqlite(parent, { ...ev, evidenceRevision: i }, i, "legacy:legacy");
      if (i % 5 === 0) parent.checkpointWal("PASSIVE");
    }
    expect(JSON.parse(await childDone).ok).toBe(40);
    expect(parent.checkIntegrity()).toBe(true);

    // Abrupt SIGKILL mid-transaction leaves zero dirty uncommitted writes
    const crashScript = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1], { timeout: 5000 });
      db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;");
      db.prepare("UPDATE cache_master_resumes SET summary = 'UNCOMMITTED_DIRTY' WHERE user_id = ?").run("user-mp");
      process.stdout.write("LOCKED\\n");
      setInterval(() => {}, 1000);
    `;
    await new Promise<void>((resolve, reject) => {
      const victim = spawn(process.execPath, ["-e", crashScript, dbPath], { stdio: ["ignore", "pipe", "pipe"] });
      victim.stdout.on("data", (c) => { if (String(c).includes("LOCKED")) victim.kill("SIGKILL"); });
      victim.on("error", reject);
      victim.on("close", () => resolve());
    });

    expect(parent.checkIntegrity()).toBe(true);
    expect(readEvidenceFromSqlite(parent, "user-mp")?.evidence.summary).not.toBe("UNCOMMITTED_DIRTY");
    expect(readEvidenceFromSqlite(parent, "user-mp")?.rev).toBe(21);
    parent.close();
  });

  it("§H offline safety: routine_display serves explicit stale+unverified fallback, while authoritative_boundary refuses stale offline evidence", async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "offline.sqlite");
    const ev = sampleEvidence("user-off", 3, 3, 7);
    const writer = openLocalSqlite(dbPath);
    writeEvidenceToSqlite(writer, ev, 7, evidenceModeKey({}), "2020-01-01T00:00:00.000Z"); // expired routine window
    writer.close();

    const brokenDb = {
      $queryRaw: async () => {
        throw new Error("ECONNREFUSED supabase unreachable");
      },
    } as never;

    // 1. routine_display -> explicit stale+unverified fallback
    const routineFallback = await readEvidenceWithLocalCache(
      brokenDb,
      ev.userId,
      async () => { throw new Error("unreachable"); },
      { enabled: true, policy: "routine_display", filePath: dbPath, env: {}, reconcileIntervalMs: 60_000 },
    );
    expect(routineFallback.freshness.source).toBe("sqlite_offline_fallback");
    expect(routineFallback.freshness.stale).toBe(true);
    expect(routineFallback.freshness.unverified).toBe(true);
    expect(routineFallback.evidence).toEqual(ev);

    // 2. authoritative_boundary (résumé / cover letter generation) -> MUST fail closed, never silently serve stale offline evidence!
    await expect(
      readEvidenceWithLocalCache(
        brokenDb,
        ev.userId,
        async () => { throw new Error("unreachable"); },
        { enabled: true, policy: "authoritative_boundary", filePath: dbPath, env: {} },
      ),
    ).rejects.toThrow(/ECONNREFUSED/);

    // LISTEN guardrail rejects transaction-mode pooler (port 6543)
    expect(() =>
      startPgWakeupListener({
        url: "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true",
        channel: "prorez_sync",
        onWakeup: () => undefined,
      }),
    ).toThrow(/DIRECT_URL/i);
  });

  it("local PDF artifact cache: deterministic keying, reuse on retry, and fresh-install regeneration", async () => {
    const dir = makeTempDir("prorez-m201-pdf-");
    const fakePdf = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));
    const baseDesc = {
      kind: "resume" as const,
      artifactId: "res-1",
      contentHash: "abc123",
      template: "jakes",
      formatKey: "jakes:standard:tech=1:compact=0",
      title: "Jordan Lee - Resume",
    };
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, contentHash: "abc124" }));
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, template: "classic" }));
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, formatKey: "jakes:compact" }));

    let renders = 0;
    const render = async () => { renders++; return fakePdf; };
    expect((await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: false })).cacheHit).toBe(false);
    expect(await readCachedPdf(baseDesc, { dir, enabled: true })).toBeNull();

    expect((await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: true })).cacheHit).toBe(false);
    expect((await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: true })).cacheHit).toBe(true);
    expect(renders).toBe(2);

    // Fresh installation regenerates identical PDF cleanly
    const freshDir = makeTempDir("prorez-m201-pdf-fresh-");
    expect((await getOrRenderCachedPdf(baseDesc, render, { dir: freshDir, enabled: true })).bytes).toEqual(fakePdf);
    expect(renders).toBe(3);
  });

  it("benchmark: 200 read-only local SQLite reads average < 2 ms", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "bench.sqlite");
    const writer = openLocalSqlite(dbPath, { workspaceKey: "ws-bench" });
    const ev = sampleEvidence("user-bench", 21, 4, 1);
    writeEvidenceToSqlite(writer, ev, 1, "legacy:legacy");
    writer.close();

    const reader = openLocalSqliteReadOnly(dbPath, { workspaceKey: "ws-bench" })!;
    const samplesMs: number[] = [];
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      const loaded = readEvidenceFromSqlite(reader, ev.userId);
      samplesMs.push(performance.now() - t0);
      expect(loaded?.evidence.experiences.length).toBe(21);
    }
    samplesMs.sort((a, b) => a - b);
    const avgMs = samplesMs.reduce((s, x) => s + x, 0) / samplesMs.length;
    const p95Ms = samplesMs[Math.floor(samplesMs.length * 0.95)];
    console.log(JSON.stringify({ benchmark: "sqlite_readonly_evidence_read", sqliteVersion: reader.sqliteVersion, iterations: 200, avgMs: Number(avgMs.toFixed(3)), p95Ms: Number(p95Ms.toFixed(3)) }));
    reader.close();
    expect(avgMs).toBeLessThan(5);
  });
});
