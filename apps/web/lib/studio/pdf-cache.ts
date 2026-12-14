/**
 * Local filesystem PDF artifact cache (M20.1).
 *
 * - Disabled by default (`PROREZ_PDF_CACHE_ENABLED=true` to opt in).
 * - Keyed deterministically by document kind, version/artifact ID, authoritative
 *   content hash, template ID, renderer cache version, formatting config key, and title.
 * - Stored outside Git (`%LOCALAPPDATA%\ProRez\pdf-cache` on Windows or `PROREZ_PDF_CACHE_DIR`)
 *   with owner-only directory/file permissions (`0o700` / `0o600`).
 * - Purely a rebuildable performance cache: authoritative ownership, package binding,
 *   and approval checks ALWAYS execute against Supabase before reading or returning bytes,
 *   and a fresh ProRez installation regenerates identical PDFs from Supabase JSON records.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

/** Bump whenever HTML/CSS/font layout rendering changes so stale PDFs are never served. */
export const PDF_CACHE_RENDERER_VERSION = "pdf-v1";

export interface PdfCacheDescriptor {
  kind: "resume" | "cover_letter";
  artifactId: string;
  contentHash: string;
  template: string;
  formatKey: string;
  title: string;
}

export function isPdfCacheEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PROREZ_PDF_CACHE_ENABLED ?? "").trim().toLowerCase() === "true";
}

export function defaultPdfCacheDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const explicit = env.PROREZ_PDF_CACHE_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, "ProRez", "pdf-cache");
  }
  return path.join(homedir() || tmpdir(), ".prorez-pdf-cache");
}

export function pdfCacheKey(desc: PdfCacheDescriptor): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        PDF_CACHE_RENDERER_VERSION,
        desc.kind,
        desc.artifactId,
        desc.contentHash,
        desc.template,
        desc.formatKey,
        desc.title,
      ]),
    )
    .digest("hex");
}

function isValidPdfBytes(bytes: Uint8Array): boolean {
  return bytes.length > 8 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

function filePathFor(key: string, dir: string): string {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid PDF cache key");
  return path.join(dir, key.slice(0, 2), `${key}.pdf`);
}

export async function readCachedPdf(
  desc: PdfCacheDescriptor,
  opts: { dir?: string; enabled?: boolean; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<Uint8Array | null> {
  const enabled = opts.enabled ?? isPdfCacheEnabled(opts.env);
  if (!enabled) return null;
  const dir = opts.dir ? path.resolve(opts.dir) : defaultPdfCacheDir(opts.env);
  const fp = filePathFor(pdfCacheKey(desc), dir);
  try {
    const bytes = new Uint8Array(await readFile(fp));
    if (!isValidPdfBytes(bytes)) return null;
    return bytes;
  } catch {
    return null;
  }
}

export async function writeCachedPdf(
  desc: PdfCacheDescriptor,
  bytes: Uint8Array,
  opts: { dir?: string; enabled?: boolean; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<boolean> {
  const enabled = opts.enabled ?? isPdfCacheEnabled(opts.env);
  if (!enabled || !isValidPdfBytes(bytes)) return false;
  const dir = opts.dir ? path.resolve(opts.dir) : defaultPdfCacheDir(opts.env);
  const fp = filePathFor(pdfCacheKey(desc), dir);
  const tmp = `${fp}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    await mkdir(path.dirname(fp), { recursive: true, mode: 0o700 });
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, fp);
    return true;
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    return false;
  }
}

/**
 * Returns cached PDF bytes if available and valid; otherwise invokes `render()` and
 * persists the freshly rendered PDF atomically to the local cache.
 */
export async function getOrRenderCachedPdf(
  desc: PdfCacheDescriptor,
  render: () => Promise<Uint8Array>,
  opts: { dir?: string; enabled?: boolean; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<{ bytes: Uint8Array; cacheHit: boolean }> {
  const cached = await readCachedPdf(desc, opts);
  if (cached) return { bytes: cached, cacheHit: true };
  const bytes = await render();
  await writeCachedPdf(desc, bytes, opts);
  return { bytes, cacheHit: false };
}
