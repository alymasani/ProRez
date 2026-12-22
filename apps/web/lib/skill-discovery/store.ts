/**
 * Persistence for skill discovery. Two interchangeable stores:
 *  - file store: a private, git-ignored JSON file (usable before the migration is applied; the CLI default);
 *  - Prisma store: `repository_skill_scans` + `skill_inventories` (migration 20270202000000_skill_discovery).
 *
 * Egress: `meta()` reads only the small columns (no scan JSON); full scans load only for repositories that changed or
 * when the inventory must be rebuilt.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "../generated/prisma/client";
import type { SkillInventory } from "./inventory";
import type { RepoScan } from "./scan";

export interface ScanMeta { githubRepoId: number; fullName: string; scanVersion: number; pushedAt: string | null; headSha: string | null; status: string }
export interface ScanStore {
  meta(): Promise<ScanMeta[]>;
  load(ids: readonly number[]): Promise<Map<number, RepoScan>>;
  save(scan: RepoScan): Promise<void>;
  loadInventory(): Promise<{ inventory: SkillInventory; inputHash: string } | null>;
  saveInventory(inventory: SkillInventory, inputHash: string): Promise<void>;
}

const metaOf = (s: RepoScan): ScanMeta => ({ githubRepoId: s.repo.id, fullName: `${s.repo.owner}/${s.repo.name}`, scanVersion: s.version, pushedAt: s.pushedAt, headSha: s.headSha, status: s.status });

export function createFileScanStore(file: string): ScanStore {
  type Shape = { scans: Record<string, RepoScan>; inventory: { inventory: SkillInventory; inputHash: string } | null };
  const read = (): Shape => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Shape) : { scans: {}, inventory: null });
  const write = (d: Shape) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(d)); };
  return {
    meta: async () => Object.values(read().scans).map(metaOf),
    load: async (ids) => { const d = read(); return new Map(ids.flatMap((id) => (d.scans[String(id)] ? [[id, d.scans[String(id)]] as const] : []))); },
    save: async (scan) => { const d = read(); d.scans[String(scan.repo.id)] = scan; write(d); },
    loadInventory: async () => read().inventory,
    saveInventory: async (inventory, inputHash) => { const d = read(); d.inventory = { inventory, inputHash }; write(d); },
  };
}

export function createPrismaScanStore(db: PrismaClient, userId: string): ScanStore {
  return {
    meta: async () => (await db.repositorySkillScan.findMany({ where: { userId }, select: { githubRepoId: true, fullName: true, scanVersion: true, pushedAt: true, headSha: true, status: true } }))
      .map((r) => ({ ...r, githubRepoId: Number(r.githubRepoId) })),
    load: async (ids) => {
      if (!ids.length) return new Map();
      const rows = await db.repositorySkillScan.findMany({ where: { userId, githubRepoId: { in: ids.map((i) => BigInt(i)) } }, select: { githubRepoId: true, scan: true } });
      return new Map(rows.map((r) => [Number(r.githubRepoId), r.scan as unknown as RepoScan]));
    },
    save: async (scan) => {
      const data = { fullName: `${scan.repo.owner}/${scan.repo.name}`, scanVersion: scan.version, pushedAt: scan.pushedAt, headSha: scan.headSha, status: scan.status, scan: scan as unknown as object, calls: scan.calls, scannedAt: new Date(scan.scannedAt) };
      await db.repositorySkillScan.upsert({ where: { userId_githubRepoId: { userId, githubRepoId: BigInt(scan.repo.id) } }, create: { userId, githubRepoId: BigInt(scan.repo.id), ...data }, update: data });
    },
    loadInventory: async () => {
      const r = await db.skillInventory.findUnique({ where: { userId } });
      return r ? { inventory: r.inventory as unknown as SkillInventory, inputHash: r.inputHash } : null;
    },
    saveInventory: async (inventory, inputHash) => {
      const data = { version: inventory.version, inventory: inventory as unknown as object, inputHash, generatedAt: new Date(inventory.generatedAt) };
      await db.skillInventory.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    },
  };
}
