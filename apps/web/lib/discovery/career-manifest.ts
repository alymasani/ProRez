import { open } from "node:fs/promises";
import { z } from "zod";
import { canonicalCareerUrl, recognizeAtsUrl, type RecognizedAtsUrl } from "../boards/board-url";
import type { PrismaClient } from "../generated/prisma/client";
import { recordEvidence, upsertCandidate } from "./candidates";
import { isThirdPartyDomain } from "./links";
import { supportsManifestSync } from "./manifest-policy";
import { checkSiteUrl } from "./net";

const label = z.string().trim().min(1).max(160);
const details = z.string().trim().max(2000);
const urlField = z.string().min(1).max(2048);
const date = z.iso.datetime({ offset: true });
const MAX_ROWS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;

export const careerSourceSchema = z.strictObject({
  source_id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  company_name: label.max(120),
  official_domain: label.nullable(),
  official_website: urlField.nullable(),
  careers_url: urlField,
  source_type: label,
  ats_provider: label,
  board_identifier: label.nullable(),
  career_site_identifier: label.nullable(),
  geographic_scope: z.array(label).max(30),
  geographic_relevance: label,
  role_categories: z.array(label).max(30),
  role_relevance_assessment: details,
  early_career_relevance: details,
  integration_strategy: details,
  verification_status: label,
  current_job_evidence: details,
  job_evidence_url: urlField.nullable(),
  source_evidence_url: urlField,
  ownership_evidence_url: urlField.nullable(),
  discovery_timestamp: date,
  last_verification_timestamp: date.nullable(),
  integration_priority: z.number().int().min(0).max(1000),
  technical_limitations: details,
  notes: details,
});
export type CareerSource = z.infer<typeof careerSourceSchema>;

const envelope = z.strictObject({
  manifest_version: z.literal("1.0"),
  created_at: date,
  purpose: details,
  validation_policy: details,
  sources: z.array(z.unknown()).max(MAX_ROWS),
});

const nullableCsv = new Set(["official_domain", "official_website", "board_identifier", "career_site_identifier", "job_evidence_url", "ownership_evidence_url", "last_verification_timestamp"]);
const arraysCsv = new Set(["geographic_scope", "role_categories"]);

/** The flat export stores arrays as JSON cells. Handle quotes and newlines inside a cell. */
function csvRows(input: string): unknown[] {
  const records: string[][] = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  let row: string[] = [];
  let offset = 0;
  while (offset < input.length || (row.length > 0 && input.endsWith(","))) {
    cell.lastIndex = offset;
    const match = cell.exec(input);
    if (!match) throw new Error("Malformed CSV quoting or field delimiter.");
    row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
    offset = cell.lastIndex;
    if (match[3] === ",") continue;
    if (row.length > 1 || row[0] !== "") records.push(row);
    if (records.length > MAX_ROWS + 1) throw new Error("Career manifest exceeds the row limit.");
    row = [];
  }
  const [header, ...rows] = records;
  if (!header || header.length !== Object.keys(careerSourceSchema.shape).length ||
      new Set(header).size !== header.length || header.some((key) => !Object.hasOwn(careerSourceSchema.shape, key))) {
    throw new Error("CSV header must contain the career manifest fields exactly once.");
  }
  return rows.map((fields) => fields.length === header.length ? Object.fromEntries(header.map((key, index) => {
    const raw = fields[index];
    if (nullableCsv.has(key)) return [key, raw === "" || raw === "null" ? null : raw];
    if (arraysCsv.has(key)) {
      try { return [key, JSON.parse(raw)]; } catch { return [key, raw]; }
    }
    if (key === "integration_priority") return [key, /^\d+$/.test(raw) ? Number(raw) : raw];
    return [key, raw];
  })) : null);
}

export function parseCareerManifest(input: string, format: "json" | "csv"): unknown[] {
  const clean = input.replace(/^\uFEFF/, "");
  return format === "csv" ? csvRows(clean) : envelope.parse(JSON.parse(clean)).sources;
}

export async function readManifestFile(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error("Expected a regular manifest file under 8 MB.");
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new Error("Manifest changed while it was being read.");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export function normalizedManifestUrl(raw: string): URL | null {
  const checked = checkSiteUrl(raw);
  if (!checked.ok || raw.trim() !== raw || !/^https:\/\//i.test(raw) || /[\u0000-\u001f\u007f\\]/.test(raw) || /%(?![\da-f]{2})/i.test(raw)) return null;
  const url = checked.url;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|msclkid)$/i.test(key)) url.searchParams.delete(key);
  }
  url.pathname = url.pathname.replace(/%[\da-f]{2}/gi, (token) => {
    const decoded = String.fromCharCode(Number.parseInt(token.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(decoded) ? decoded : token.toUpperCase();
  });
  return url;
}

type Disposition = "parse_failed" | "bad_url" | "duplicate" | "already_registered" | "policy_restricted" | "unsupported" | "pending_evidence";
export interface ManifestRow {
  row: number;
  source: CareerSource | null;
  normalizedUrl: string | null;
  recognized: RecognizedAtsUrl | null;
  disposition: Disposition;
  reason: string;
  duplicateOf?: number;
  boardId?: string;
  candidateId?: string;
}

function identify(source: CareerSource, url: URL): RecognizedAtsUrl | null {
  const recognized = recognizeAtsUrl(url.href);
  if (recognized) return recognized;
  if (source.source_type !== "official_careers_page" || url.search || isThirdPartyDomain(url.hostname)) return null;
  const generic = canonicalCareerUrl(url.href);
  return generic ? { provider: "company_site", boardToken: generic.token, canonicalBoardUrl: generic.url, region: null, kind: "board", postingId: null } : null;
}

export function classifyManifest(raw: unknown[]): ManifestRow[] {
  const byId = new Map<string, number>();
  const byUrl = new Map<string, number>();
  const byTarget = new Map<string, number>();
  return raw.map((input, index): ManifestRow => {
    const parsed = careerSourceSchema.safeParse(input);
    const base = { row: index + 1, source: null, normalizedUrl: null, recognized: null };
    if (!parsed.success) return { ...base, disposition: "parse_failed", reason: parsed.error.issues.map((issue) => issue.path.join(".") || "row").join(", ") };
    const source = parsed.data;
    const url = normalizedManifestUrl(source.careers_url);
    const badEvidence = [source.official_website, source.job_evidence_url, source.source_evidence_url, source.ownership_evidence_url]
      .some((value) => value !== null && !normalizedManifestUrl(value));
    const domain = source.official_domain;
    const badDomain = domain !== null && (!/^[\p{L}\p{N}.-]+$/u.test(domain) || !normalizedManifestUrl(`https://${domain}`));
    if (!url || badEvidence || badDomain) {
      return { ...base, source, disposition: "bad_url", reason: "Career URL, evidence URL or domain failed HTTPS and hostname validation." };
    }
    const restricted = source.source_type === "aggregator_or_directory" || source.source_type === "government_university";
    const recognized = restricted ? null : identify(source, url);
    const entry = { ...base, source, normalizedUrl: url.href, recognized };
    const key = recognized?.canonicalBoardUrl;
    const previousId = byId.get(source.source_id);
    if (previousId !== undefined && byUrl.get(url.href) !== previousId) {
      return { ...entry, disposition: "parse_failed", reason: "Source ID is reused for a different URL." };
    }
    const duplicateOf = previousId ?? byUrl.get(url.href) ?? (key ? byTarget.get(key) : undefined);
    byId.set(source.source_id, previousId ?? entry.row);
    if (!byUrl.has(url.href)) byUrl.set(url.href, entry.row);
    if (duplicateOf !== undefined) return { ...entry, disposition: "duplicate", duplicateOf, reason: "Repeated career URL or canonical board target. Retained as provenance." };
    if (key) byTarget.set(key, entry.row);
    if (restricted) return { ...entry, disposition: "policy_restricted", reason: "Link-only until this portal has an approved interface and source-specific access review." };
    if (!recognized || !supportsManifestSync(recognized.provider)) {
      return { ...entry, disposition: "unsupported", reason: "This rollout has no approved polling route for the observed URL." };
    }
    return { ...entry, disposition: "pending_evidence", reason: "Ready for manual approval. Ownership and access evidence can be added separately." };
  });
}

export async function compareManifestRegistry(prisma: PrismaClient, rows: ManifestRow[]): Promise<void> {
  const urls = [...new Set(rows.flatMap((r) => [r.normalizedUrl, r.recognized?.canonicalBoardUrl].filter((url): url is string => !!url)))];
  const tokens = [...new Set(rows.flatMap((r) => r.recognized?.boardToken ?? []))];
  const [boards, candidates] = await Promise.all([
    prisma.employerBoard.findMany({ where: { OR: [{ boardToken: { in: tokens } }, { boardUrl: { in: urls } }] },
      select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true } }),
    prisma.discoveryCandidate.findMany({ where: { boardToken: { in: tokens } }, select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true } }),
  ]);
  const identity = (r: { provider: string; boardToken: string; region: string | null }) => `${r.provider}:${r.boardToken}:${r.region ?? ""}`;
  const dbKey = (r: { provider: string; boardToken: string }) => `${r.provider}:${r.boardToken}`;
  const byUrl = new Map(boards.map((b) => [b.boardUrl, b.id]));
  const byBoard = new Map(boards.map((b) => [identity(b), b.id]));
  const byCandidate = new Map(candidates.map((c) => [identity(c), c.id]));
  const occupiedKeys = new Set([...boards, ...candidates].map(dbKey));
  for (const row of rows) {
    const r = row.recognized;
    const boardId = (r && (byBoard.get(identity(r)) ?? byUrl.get(r.canonicalBoardUrl))) ?? byUrl.get(row.normalizedUrl ?? "");
    if (boardId) {
      row.boardId = boardId;
      if (row.disposition !== "duplicate") {
        row.disposition = "already_registered";
        row.reason = "Existing board is authoritative.";
      }
    }
    if (r) {
      row.candidateId = byCandidate.get(identity(r));
      if (!row.candidateId && !row.boardId && occupiedKeys.has(dbKey(r)) && row.disposition === "pending_evidence") {
        row.disposition = "unsupported";
        row.reason = "A distinct region shares this provider/token key in the current registry. Review the collision before registration.";
      }
    }
  }
}

/** Only rows representable as existing discovery candidates enter the UI review queue. */
export async function stageManifestRows(prisma: PrismaClient, rows: ManifestRow[], now: Date) {
  const counts = { newCandidates: 0, existingCandidates: 0, savedObservations: 0 };
  for (const row of rows) {
    const source = row.source;
    if (!source || row.disposition === "bad_url" || row.disposition === "parse_failed" || row.disposition === "policy_restricted") continue;
    const target = row.recognized ?? rows[(row.duplicateOf ?? 0) - 1]?.recognized;
    if (!target) continue;
    const result = await prisma.$transaction(async (tx) => {
      const found = await tx.employerBoard.findUnique({ where: { provider_boardToken: { provider: target.provider, boardToken: target.boardToken } }, select: { id: true, region: true } });
      if (found && found.region !== target.region) return null;
      const candidate = await upsertCandidate(tx, {
        recognized: target, discoveredUrl: source.careers_url, source: "manual", now, preserveExisting: true,
      });
      const current = await tx.discoveryCandidate.findUniqueOrThrow({ where: { id: candidate.id }, select: { region: true } });
      if (current.region !== target.region) return null;
      if (candidate.isNew) {
        await tx.discoveryCandidate.update({ where: { id: candidate.id }, data: {
          status: found ? "registered" : supportsManifestSync(target.provider) ? "pending_review" : "unsupported",
          registeredBoardId: found?.id,
          statusReason: found ? "Existing board is authoritative." : row.reason,
          companyName: source.company_name,
          sourceConfig: found ? undefined : { canadianCareerManifest: true },
        } });
      }
      await recordEvidence(tx, candidate.id, {
        type: "manual_review", status: "unvalidated", sourceUrl: source.source_evidence_url,
        dedupeKey: `career_manifest|${source.source_id}`,
        observedAt: new Date(source.last_verification_timestamp ?? source.discovery_timestamp),
        metadata: { ...source },
      });
      return candidate;
    });
    if (!result) continue;
    row.candidateId = result.id;
    if (result.isNew) counts.newCandidates++;
    else counts.existingCandidates++;
    counts.savedObservations++;
  }
  return counts;
}
