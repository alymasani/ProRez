/**
 * Upload validation for private career documents (Milestone 4A.6).
 * Size cap, extension allow-list, declared MIME allow-list AND magic bytes:
 * the file's content must match its claimed type (a renamed executable is
 * refused). Nothing is parsed or executed.
 */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

const TYPES = {
  pdf: { mime: "application/pdf", magic: (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    // DOCX is a ZIP container with a [Content_Types].xml entry.
    magic: (b: Uint8Array) => b.length > 30 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 && Buffer.from(b.subarray(0, Math.min(b.length, 4096))).includes("[Content_Types].xml"),
  },
  txt: { mime: "text/plain", magic: isUtf8Text },
  md: { mime: "text/markdown", magic: isUtf8Text },
} as const;
export type DocumentExtension = keyof typeof TYPES;

function isUtf8Text(b: Uint8Array): boolean {
  if (b.length === 0) return false;
  const sample = b;
  if (sample.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample);
    return true;
  } catch {
    return false;
  }
}

export type ValidationResult = { ok: true; ext: DocumentExtension; mime: string; filename: string } | { ok: false; reason: string };

export function validateUpload(input: { filename: string; declaredType: string; bytes: Uint8Array }): ValidationResult {
  if (input.bytes.length === 0) return { ok: false, reason: "The file is empty." };
  if (input.bytes.length > MAX_DOCUMENT_BYTES) return { ok: false, reason: "Files must be 10 MB or smaller." };
  const filename = sanitizeFilename(input.filename);
  const ext = filename.split(".").pop()?.toLowerCase() as DocumentExtension | undefined;
  if (!ext || !(ext in TYPES)) return { ok: false, reason: "Upload a PDF, DOCX, TXT or Markdown file." };
  const t = TYPES[ext];
  const declared = input.declaredType.split(";")[0].trim().toLowerCase();
  // Browsers sometimes send an empty or generic type; when present it must match.
  if (declared && declared !== "application/octet-stream" && declared !== t.mime && !(ext === "md" && declared === "text/plain")) {
    return { ok: false, reason: `The file type (${declared}) does not match .${ext}.` };
  }
  if (!t.magic(input.bytes)) return { ok: false, reason: `The file's contents are not a valid .${ext} document.` };
  return { ok: true, ext, mime: t.mime, filename };
}

/** Keeps a display name only: no paths, control characters or leading dots. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "document";
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^\.+/, "").trim().slice(0, 150);
  return clean || "document";
}
