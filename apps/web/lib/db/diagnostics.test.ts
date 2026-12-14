import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createDbDiagnostics, estimateRowsBytes, instrumentPool, normalizeSqlFingerprint } from "./diagnostics";

describe("M20.1A bounded DB diagnostics", () => {
  it("normalizes SQL fingerprints without retaining literals, parameter values, or secrets", () => {
    const sql = `
      /* comment */
      SELECT "id", "email" FROM "master_resumes"
      WHERE "email" = 'secret.candidate@example.com' AND "version" = 42 AND "id" IN ($1, $2, $3, $4)
    `;
    const fp = normalizeSqlFingerprint(sql);
    expect(fp).not.toContain("secret.candidate@example.com");
    expect(fp).not.toContain("42");
    expect(fp).toContain("'?'");
    expect(fp).toContain("$?,...");
    expect(fp.length).toBeLessThanOrEqual(140);
  });

  it("bounds distinct query fingerprints with an overflow bucket", () => {
    const diag = createDbDiagnostics({ maxEntries: 10 });
    for (let i = 0; i < 25; i++) {
      diag.record(`SELECT col_${i} FROM tbl_${i}`, { rows: [{ a: "x" }], rowCount: 1 }, 1.2);
    }
    const snap = diag.snapshot(50);
    expect(snap.overflowed).toBe(true);
    expect(snap.totalQueries).toBe(25);
    expect(snap.totalRowsReturned).toBe(25);
    expect(snap.topByCalls.length).toBeLessThanOrEqual(11);
    expect(snap.topByCalls.some((s) => s.fingerprint === "(overflow)")).toBe(true);
  });

  it("estimates returned bytes without mutating rows and distinguishes returned vs affected rows", () => {
    const rows = [{ id: "1", text: "hello world", meta: { score: 95, tags: ["a", "b"] } }];
    expect(estimateRowsBytes(rows)).toBeGreaterThan(40);
    const diag = createDbDiagnostics();
    diag.record("SELECT id, text FROM demo", { rows, rowCount: 1 }, 2.5);
    diag.record("UPDATE demo SET x = $1", { rows: [], rowCount: 3 }, 1.1);
    const snap = diag.snapshot();
    expect(snap.totalRowsReturned).toBe(1);
    expect(snap.totalRowsAffected).toBe(3);
    expect(snap.totalEstimatedBytes).toBeGreaterThan(40);
  });

  it("instruments both direct pool.query and checked-out clients once each without leaking params", async () => {
    class FakeClient {
      async query(q: unknown, values?: unknown[]) {
        void values;
        const text = typeof q === "string" ? q : (q as { text: string }).text;
        return text.startsWith("UPDATE")
          ? { rows: [], rowCount: 2 }
          : { rows: [{ id: "r1", payload: "sensitive-resume-text" }], rowCount: 1 };
      }
    }
    class FakePool extends EventEmitter {
      client = new FakeClient();
      connected = false;
      async query(q: unknown, values?: unknown[]) {
        const c = await this.connect();
        return c.query(q, values);
      }
      async connect() {
        if (!this.connected) {
          this.connected = true;
          this.emit("connect", this.client);
        }
        return this.client;
      }
    }
    const pool = new FakePool();
    const diag = createDbDiagnostics();
    instrumentPool(pool as never, diag);

    await pool.query("UPDATE foo SET secret = $1 WHERE id = $2", ["TOP_SECRET_TOKEN", 99]);
    const client = await pool.connect();
    await client.query({ text: "SELECT id, payload FROM bar WHERE user_id = $1", values: ["PRIVATE_USER_ID"] } as never);

    const snap = diag.snapshot();
    expect(snap.connects).toBe(1);
    expect(snap.totalQueries).toBe(2);
    expect(snap.totalRowsReturned).toBe(1);
    expect(snap.totalRowsAffected).toBe(2);
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toContain("TOP_SECRET_TOKEN");
    expect(serialized).not.toContain("PRIVATE_USER_ID");
    expect(serialized).not.toContain("sensitive-resume-text");
  });
});
