import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDbDiagnostics } from "./diagnostics";
import { classifySqlSubsystem, createEgressMonitor, egressThresholdsFromEnv } from "./egress-monitor";

const tempDirs: string[] = [];
function makeTempStatePath() {
  const dir = mkdtempSync(path.join(tmpdir(), "prorez-egress-mon-"));
  tempDirs.push(dir);
  return path.join(dir, "state.json");
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("M20.1 §J Egress Monitor & Persistent Deduplicated Threshold Alerts", () => {
  it("classifies subsystems accurately and enforces default 67 / 100 / 167 MB thresholds", () => {
    expect(egressThresholdsFromEnv({})).toEqual({ warning: 67, high: 100, critical: 167 });
    expect(classifySqlSubsystem('SELECT * FROM "public"."resume_accomplishments" WHERE user_id = $?')).toBe("evidence");
    expect(classifySqlSubsystem('SELECT * FROM "public"."sync_revisions" WHERE user_id = $?')).toBe("evidence");
    expect(classifySqlSubsystem('UPDATE "public"."application_packages" SET lease_owner = $?')).toBe("quick_apply");
    expect(classifySqlSubsystem('SELECT * FROM "public"."document_checks" WHERE id = $?')).toBe("studio");
    expect(classifySqlSubsystem('UPDATE "public"."source_observations" SET last_seen_at = $?')).toBe("ats_sync");
    expect(classifySqlSubsystem('SELECT * FROM "public"."job_recommendations"')).toBe("recommendations");
    expect(classifySqlSubsystem('UPDATE "public"."notification_outbox" SET status = $?')).toBe("telegram");
    expect(classifySqlSubsystem('UPDATE "public"."project_tasks" SET status = $?')).toBe("projects");
  });

  it("tracks daily bytes, idle queries, cache hit rate, threshold escalations, restart deduplication, and UTC day rollover", () => {
    const statePath = makeTempStatePath();
    const diag = createDbDiagnostics();
    const mon1 = createEgressMonitor({ diag, statePath, thresholds: { warning: 1, high: 2, critical: 3 } });
    const day1 = new Date("2026-12-14T12:00:00.000Z");

    // 1. Idle 0-row queries + small read (< 1 MB) -> tier "ok", no alert
    diag.record('UPDATE "public"."workflow_runs" SET status = \'running\' WHERE false', { rows: [], rowCount: 0 }, 2);
    diag.record('SELECT * FROM "public"."resume_accomplishments"', { rows: [{ text: "a".repeat(100_000) }], rowCount: 1 }, 5);
    const s1 = mon1.sample({
      now: day1,
      cacheMetrics: {
        hits: 9, zeroRemoteHits: 8, misses: 1, fencedAuthoritativeReads: 0, remoteQueries: 2,
        offlineFallbacks: 0, syncRefreshes: 1, syncNoops: 3, syncFailures: 0, staleWriteRejected: 0, coalescedRefreshes: 0, lastSyncLagMs: 120,
      },
      listenerHealth: {
        channel: "prorez_wake", connected: true, connectedAt: day1.toISOString(), disconnectedAt: null,
        reconnectCount: 0, notificationsReceived: 4, coalescedFlushes: 2, lastNotifyAt: day1.toISOString(), lastReconcileAt: null, lastError: null,
      },
    });
    expect(s1.report.source).toBe("application_estimated");
    expect(s1.report.currentTier).toBe("ok");
    expect(s1.report.idleQueries).toBe(1);
    expect(s1.report.cacheHitRate).toBe(0.9);
    expect(s1.report.listenerConnected).toBe(true);
    expect(s1.alert.shouldAlert).toBe(false);

    // 2. Cross warning threshold (1 MB) -> fires warning alert with deterministic dedupeKey
    diag.record('SELECT * FROM "public"."job_postings"', { rows: [{ d: "x".repeat(1_050_000) }], rowCount: 1 }, 10);
    const s2 = mon1.sample({ now: day1 });
    expect(s2.report.currentTier).toBe("warning");
    expect(s2.alert.shouldAlert).toBe(true);
    expect(s2.alert.dedupeKey).toBe("egress-alert:2026-12-14:warning");
    expect(s2.alert.message).toContain("application-estimated");
    mon1.recordAlertSent("warning", s2.report.estimatedDailyBytes, day1);

    // 3. Simulated worker restart (brand new monitor reading persisted state): MUST NOT spam warning again!
    const diag2 = createDbDiagnostics();
    const mon2 = createEgressMonitor({ diag: diag2, statePath, thresholds: { warning: 1, high: 2, critical: 3 } });
    diag2.record('SELECT * FROM "public"."job_postings"', { rows: [{ d: "y".repeat(200_000) }], rowCount: 1 }, 5);
    const s3 = mon2.sample({ now: day1 });
    expect(s3.report.currentTier).toBe("warning");
    expect(s3.alert.shouldAlert).toBe(false);

    // 4. Escalate past high (2 MB) -> fires high alert once
    diag2.record('SELECT * FROM "public"."document_checks"', { rows: [{ d: "z".repeat(1_000_000) }], rowCount: 1 }, 8);
    const s4 = mon2.sample({ now: day1 });
    expect(s4.report.currentTier).toBe("high");
    expect(s4.alert.shouldAlert).toBe(true);
    expect(s4.alert.dedupeKey).toBe("egress-alert:2026-12-14:high");
    mon2.recordAlertSent("high", s4.report.estimatedDailyBytes, day1);

    // 5. Next UTC day rolls over cleanly to 0 bytes & resets alert tier
    const day2 = new Date("2026-12-15T01:00:00.000Z");
    const s5 = mon2.sample({ now: day2 });
    expect(s5.report.dateUtc).toBe("2026-12-15");
    expect(s5.report.estimatedDailyBytes).toBe(0);
    expect(s5.report.currentTier).toBe("ok");
  });
});
