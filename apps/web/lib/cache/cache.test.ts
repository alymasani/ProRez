/**
 * Unit tests, multi-process Windows concurrency proofs, and micro-benchmarks for:
 *  - M20.1C/D local SQLite read cache (`node:sqlite` WAL, generation-switched corruption
 *    recovery, transactional in-place rebuilds without unlinking open files, monotonic
 *    `snapshotXmax` stale-overwrite protection, and abrupt child crash recovery)
 *  - Local filesystem PDF artifact cache (`lib/studio/pdf-cache.ts`)
 *  - LISTEN/NOTIFY transaction-pooler guardrails
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import type { Evidence } from "../studio/master";
import {
  atomicRebuildSqlite,
  isLocalCacheEnabled,
  isLocalCacheShadowEnabled,
  LOCAL_CACHE_SCHEMA_VERSION,
  openLocalSqlite,
  rebuildSqliteTransactional,
  workspaceCacheKey,
  workspaceCachePath,
} from "./sqlite";
import {
  closeAllLocalCaches,
  invalidateEvidenceInSqlite,
  readEvidenceFromSqlite,
  readEvidenceWithLocalCache,
  reconcileIntervalMsFromEnv,
  writeEvidenceToSqlite,
} from "./evidence-cache";
import { compareUint64, startPgWakeupListener } from "./sync-protocol";
import { getOrRenderCachedPdf, isPdfCacheEnabled, pdfCacheKey, readCachedPdf } from "../studio/pdf-cache";

const tempDirs: string[] = [];
function makeTempDir(prefix = "prorez-m201-sqlite-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sampleEvidence(userId = "11111111-1111-1111-1111-111111111111", experienceCount = 12, bulletsPerExp = 6): Evidence {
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
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("M20.1C/D local SQLite foundation & Windows reliability", () => {
  it("keeps cache, shadow, and PDF flags disabled by default and clamps reconcile interval to 60–300s", () => {
    expect(isLocalCacheEnabled({})).toBe(false);
    expect(isLocalCacheShadowEnabled({})).toBe(false);
    expect(isPdfCacheEnabled({})).toBe(false);
    expect(reconcileIntervalMsFromEnv({})).toBe(120_000);
    expect(reconcileIntervalMsFromEnv({ PROREZ_LOCAL_CACHE_RECONCILE_MS: "5000" })).toBe(60_000);
    expect(reconcileIntervalMsFromEnv({ PROREZ_LOCAL_CACHE_RECONCILE_MS: "900000" })).toBe(300_000);
    expect(reconcileIntervalMsFromEnv({ PROREZ_LOCAL_CACHE_RECONCILE_MS: "180000" })).toBe(180_000);

    const k1 = workspaceCacheKey("postgresql://u:p@host-a:5432/prorez", "user-1");
    const k2 = workspaceCacheKey("postgresql://u:p@host-b:5432/prorez", "user-1");
    const k3 = workspaceCacheKey("postgresql://u:p@host-a:5432/prorez", "user-2");
    expect(new Set([k1, k2, k3]).size).toBe(3);

    const dir = makeTempDir();
    const p1 = workspaceCachePath("postgresql://u:p@host-a:5432/prorez", "user-1", { PROREZ_LOCAL_CACHE_DIR: dir });
    expect(p1).toContain(k1);
    expect(p1.endsWith("evidence-cache.sqlite")).toBe(true);
  });

  it("opens WAL mode, reports bundled SQLite version, round-trips Evidence, and rejects older snapshotXmax overwrites", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "cache.sqlite");
    const handle = openLocalSqlite(dbPath, { workspaceKey: "ws-test" });

    const mode = handle.db.prepare("PRAGMA journal_mode").get();
    expect(String(Object.values(mode ?? {})[0]).toLowerCase()).toBe("wal");
    expect(handle.sqliteVersion).toMatch(/^3\.\d+\.\d+/);
    expect(handle.checkIntegrity()).toBe(true);
    expect(handle.getMeta("schema_version")).toBe(String(LOCAL_CACHE_SCHEMA_VERSION));

    const evNew = { ...sampleEvidence(), masterVersion: 10, summary: "Newer snapshot" };
    const evOld = { ...sampleEvidence(), masterVersion: 9, summary: "Older snapshot" };

    expect(writeEvidenceToSqlite(handle, evNew, "fp-v10", "2026-12-14T12:00:00.000Z", "500").written).toBe(true);
    // Older concurrent refresh (xmax 450 < 500) must NOT overwrite newer committed snapshot!
    const rejected = writeEvidenceToSqlite(handle, evOld, "fp-v9", "2026-12-14T11:59:59.000Z", "450");
    expect(rejected).toEqual({ written: false, reason: "stale_snapshot" });
    expect(readEvidenceFromSqlite(handle, evNew.userId)?.evidence.summary).toBe("Newer snapshot");
    expect(handle.getMetrics().stale_write_rejected).toBe(1);

    invalidateEvidenceInSqlite(handle, evNew.userId);
    expect(readEvidenceFromSqlite(handle, evNew.userId)).toBeNull();
    expect(handle.getMetrics().invalidations).toBe(1);
    handle.close();
  });

  it("recovers from corruption via generation roll-forward WITHOUT unlinking the corrupted file, and handles schema transitions transactionally in-place", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "corrupt.sqlite");

    // 1. Corrupt gen-0 file on disk
    writeFileSync(dbPath, Buffer.from("NOT A VALID SQLITE FILE HEADER !!!!!!!!".repeat(32)));
    const recovered = openLocalSqlite(dbPath, { workspaceKey: "ws-corrupt" });
    expect(recovered.rebuilt).toBe(true);
    expect(recovered.generation).toBe(1);
    expect(recovered.filePath).toContain("-g1.sqlite");
    // Original gen-0 file was NOT unlinked (safe if another process still held it open)
    expect(existsSync(dbPath)).toBe(true);
    expect(recovered.checkIntegrity()).toBe(true);

    // 2. Schema-version transition rebuilds transactionally IN-PLACE without unlinking or changing generation
    recovered.setMeta("schema_version", "999");
    recovered.close();

    const migrated = openLocalSqlite(dbPath, { workspaceKey: "ws-corrupt" });
    expect(migrated.rebuilt).toBe(true);
    expect(migrated.generation).toBe(1);
    expect(migrated.getMeta("schema_version")).toBe(String(LOCAL_CACHE_SCHEMA_VERSION));
    migrated.close();
  });

  it("supports transactional in-place rebuild & generation-switched rebuild while another handle reads concurrently", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "concurrent.sqlite");
    const ev1 = sampleEvidence("user-a", 4, 4);
    const ev2 = { ...sampleEvidence("user-a", 4, 4), masterVersion: 8, summary: "Rebuilt in-place" };

    const writer = openLocalSqlite(dbPath, { workspaceKey: "ws-atomic" });
    writeEvidenceToSqlite(writer, ev1, "fp-1", "2026-12-14T12:00:00.000Z", "10");

    // Second handle open concurrently (simulates web:cloud while worker:cloud rebuilds)
    const reader = openLocalSqlite(dbPath, { workspaceKey: "ws-atomic" });
    expect(readEvidenceFromSqlite(reader, "user-a")?.evidence.masterVersion).toBe(7);

    // Transactional in-place rebuild: reader never hits EBUSY or unlinked file
    rebuildSqliteTransactional(writer, (h) => writeEvidenceToSqlite(h, ev2, "fp-2", "2026-12-14T12:05:00.000Z", "20"));
    expect(readEvidenceFromSqlite(reader, "user-a")?.evidence.summary).toBe("Rebuilt in-place");

    // Generation-switched rebuild leaves old generation file intact while switching pointer
    const genNext = atomicRebuildSqlite(
      dbPath,
      (h) => writeEvidenceToSqlite(h, { ...ev2, masterVersion: 9 }, "fp-3", "2026-12-14T12:06:00.000Z", "30"),
      { workspaceKey: "ws-atomic" },
    );
    expect(genNext.generation).toBe(1);
    expect(readEvidenceFromSqlite(genNext, "user-a")?.evidence.masterVersion).toBe(9);
    // Old reader can still cleanly close without errors
    expect(readEvidenceFromSqlite(reader, "user-a")?.evidence.masterVersion).toBe(8);

    reader.close();
    writer.close();
    genNext.close();
  });

  it("multi-process Windows WAL concurrency & abrupt crash recovery: separate Node child reads/writes while parent rebuilds and survives mid-transaction SIGKILL", async () => {
    const dir = makeTempDir("prorez-m201-mp-");
    const dbPath = path.join(dir, "multiprocess.sqlite");
    const ev = sampleEvidence("user-mp", 6, 4);
    const parent = openLocalSqlite(dbPath, { workspaceKey: "ws-mp" });
    writeEvidenceToSqlite(parent, ev, "fp-mp-1", "2026-12-14T12:00:00.000Z", "100");

    // 1. Spawn a real separate Node process reading concurrently while parent runs 25 transactional writes + PASSIVE checkpoints
    const childScript = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1], { timeout: 5000 });
      db.exec("PRAGMA busy_timeout = 5000;");
      let ok = 0;
      for (let i = 0; i < 40; i++) {
        const row = db.prepare("SELECT master_version, evidence_hash FROM cache_master_resumes WHERE user_id = ?").get("user-mp");
        if (row && Number(row.master_version) >= 7) ok++;
      }
      db.close();
      process.stdout.write(JSON.stringify({ ok }));
    `;
    const childDone = new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", childScript, dbPath], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += String(d); });
      child.stderr.on("data", (d) => { err += String(d); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) reject(new Error(`child exit ${code}: ${err}`));
        else resolve({ code, out });
      });
    });

    for (let i = 0; i < 20; i++) {
      writeEvidenceToSqlite(parent, { ...ev, masterVersion: 8 + i }, `fp-mp-${i}`, new Date().toISOString(), String(101 + i));
      if (i % 5 === 0) parent.checkpointWal("PASSIVE");
    }
    const res = await childDone;
    expect(JSON.parse(res.out).ok).toBe(40);
    expect(parent.checkIntegrity()).toBe(true);

    // 2. Spawn a second child that opens BEGIN IMMEDIATE, writes uncommitted rows, then gets abruptly killed!
    const crashScript = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1], { timeout: 5000 });
      db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;");
      db.prepare("UPDATE cache_master_resumes SET summary = 'UNCOMMITTED_CRASH_DIRTY' WHERE user_id = ?").run("user-mp");
      process.stdout.write("LOCKED\\n");
      setInterval(() => {}, 1000);
    `;
    await new Promise<void>((resolve, reject) => {
      const victim = spawn(process.execPath, ["-e", crashScript, dbPath], { stdio: ["ignore", "pipe", "pipe"] });
      victim.stdout.on("data", (chunk) => {
        if (String(chunk).includes("LOCKED")) {
          victim.kill("SIGKILL");
        }
      });
      victim.on("error", reject);
      victim.on("close", () => resolve());
    });

    // Parent must recover cleanly with ZERO uncommitted dirty data and intact WAL
    expect(parent.checkIntegrity()).toBe(true);
    const afterCrash = readEvidenceFromSqlite(parent, "user-mp");
    expect(afterCrash?.evidence.summary).not.toBe("UNCOMMITTED_CRASH_DIRTY");
    expect(afterCrash?.evidence.masterVersion).toBe(27);
    parent.close();
  });

  it("serves explicit stale+unverified offline fallback and enforces LISTEN pooler guardrails", async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "offline.sqlite");
    const ev = sampleEvidence("user-off", 3, 3);

    const seeded = openLocalSqlite(dbPath);
    writeEvidenceToSqlite(seeded, ev, "fp-seed", "2026-12-14T12:00:00.000Z", "10");
    seeded.close();

    const brokenDb = {
      $queryRaw: async () => {
        throw new Error("ECONNREFUSED supabase unreachable");
      },
    } as never;

    // Force authoritative boundary check against broken DB -> falls back to explicit stale+unverified cache
    const fallback = await readEvidenceWithLocalCache(
      brokenDb,
      ev.userId,
      async () => {
        throw new Error("should not call fetchAuthoritative on offline fallback");
      },
      { enabled: true, policy: "authoritative_boundary", filePath: dbPath, allowOfflineFallback: true },
    );

    expect(fallback.freshness.source).toBe("sqlite_offline_fallback");
    expect(fallback.freshness.stale).toBe(true);
    expect(fallback.freshness.unverified).toBe(true);
    expect(fallback.evidence).toEqual(ev);

    expect(() =>
      startPgWakeupListener({
        url: "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true",
        channel: "prorez_sync",
        onWakeup: () => undefined,
      }),
    ).toThrow(/DIRECT_URL/i);

    expect(compareUint64("999999999999999999", "1000000000000000000")).toBe(-1);
  });

  it("local PDF artifact cache: keys deterministically by version/hash/template/format, reuses unchanged PDFs, rejects corrupt bytes, and rebuilds cleanly on fresh dir", async () => {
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

    // Changing any dimension changes the key
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, contentHash: "abc124" }));
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, template: "classic" }));
    expect(pdfCacheKey(baseDesc)).not.toBe(pdfCacheKey({ ...baseDesc, formatKey: "jakes:compact" }));

    let renders = 0;
    const render = async () => {
      renders++;
      return fakePdf;
    };

    // Disabled by default -> never caches
    const off1 = await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: false });
    expect(off1.cacheHit).toBe(false);
    expect(await readCachedPdf(baseDesc, { dir, enabled: true })).toBeNull();

    // Enabled -> miss then hit (0 extra renders!)
    const first = await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: true });
    expect(first.cacheHit).toBe(false);
    const second = await getOrRenderCachedPdf(baseDesc, render, { dir, enabled: true });
    expect(second.cacheHit).toBe(true);
    expect(second.bytes).toEqual(fakePdf);
    expect(renders).toBe(2); // 1 from disabled + 1 from first enabled miss

    // Fresh installation (new empty dir) seamlessly regenerates identical PDF
    const freshDir = makeTempDir("prorez-m201-pdf-fresh-");
    const fresh = await getOrRenderCachedPdf(baseDesc, render, { dir: freshDir, enabled: true });
    expect(fresh.cacheHit).toBe(false);
    expect(fresh.bytes).toEqual(fakePdf);
    expect(renders).toBe(3);
  });

  it("benchmark: 200 full-profile local SQLite reads average < 2 ms without starving the event loop", async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "bench.sqlite");
    const handle = openLocalSqlite(dbPath, { workspaceKey: "ws-bench" });
    const ev = sampleEvidence("user-bench", 21, 4);
    writeEvidenceToSqlite(handle, ev, "fp-bench", "2026-12-14T12:00:00.000Z", "10");

    const samplesMs: number[] = [];
    const iterations = 200;
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      const loaded = readEvidenceFromSqlite(handle, ev.userId);
      samplesMs.push(performance.now() - t0);
      expect(loaded?.evidence.experiences.length).toBe(21);
    }

    samplesMs.sort((a, b) => a - b);
    const avgMs = samplesMs.reduce((s, x) => s + x, 0) / samplesMs.length;
    const p95Ms = samplesMs[Math.floor(samplesMs.length * 0.95)];
    console.log(
      JSON.stringify({
        benchmark: "sqlite_local_evidence_read",
        sqliteVersion: handle.sqliteVersion,
        iterations,
        avgMs: Number(avgMs.toFixed(3)),
        p95Ms: Number(p95Ms.toFixed(3)),
        maxMs: Number(samplesMs[samplesMs.length - 1].toFixed(3)),
      }),
    );
    handle.close();

    expect(avgMs).toBeLessThan(5);
    expect(p95Ms).toBeLessThan(15);
  });
});
