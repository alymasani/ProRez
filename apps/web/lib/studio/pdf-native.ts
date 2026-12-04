/**
 * Independent native PDF parser (pure TypeScript + node:zlib, zero pdf.js / unpdf
 * dependency). Used as a second, genuinely independent extractor to cross-validate
 * exported PDFs against pdf.js (unpdf).
 *
 * Parses indirect PDF objects (`obj ... endobj`), inflates `/FlateDecode` streams,
 * builds per-font `/ToUnicode` CMaps (`beginbfchar` / `beginbfrange`), resolves page
 * objects in order, extracts text from `BT ... ET` blocks (`Tf`, `Td`, `TD`, `Tm`,
 * `T*`, `Tj`, `TJ`, `'`, `"`), and extracts `/URI` link annotations.
 */
import { inflateSync } from "node:zlib";

export interface NativePdfInfo {
  valid: boolean;
  pages: number;
  text: string;
  pageTexts: string[];
  hyperlinks: string[];
  errors: string[];
}

interface PdfObj {
  id: number;
  dict: string;
  stream: Buffer | null;
}

type CMap = Map<number, string>;

function parseObjects(raw: string): Map<number, PdfObj> {
  const objs = new Map<number, PdfObj>();
  const headerRe = /(\d+)\s+\d+\s+obj\b/g;
  for (const m of raw.matchAll(headerRe)) {
    const id = Number(m[1]);
    const start = m.index! + m[0].length;
    const endObj = raw.indexOf("endobj", start);
    if (endObj < 0) continue;
    const body = raw.slice(start, endObj);
    const streamKw = body.indexOf("stream");
    let dict = body;
    let stream: Buffer | null = null;
    if (streamKw >= 0) {
      dict = body.slice(0, streamKw);
      let sStart = streamKw + 6;
      if (body[sStart] === "\r" && body[sStart + 1] === "\n") sStart += 2;
      else if (body[sStart] === "\n" || body[sStart] === "\r") sStart += 1;
      const endStream = body.lastIndexOf("endstream");
      if (endStream > sStart) {
        let sEnd = endStream;
        if (body[sEnd - 1] === "\n") sEnd--;
        if (body[sEnd - 1] === "\r") sEnd--;
        const rawBuf = Buffer.from(body.slice(sStart, sEnd), "latin1");
        if (/\/FlateDecode\b/.test(dict)) {
          try {
            stream = inflateSync(rawBuf);
          } catch {
            stream = null;
          }
        } else {
          stream = rawBuf;
        }
      }
    }
    objs.set(id, { id, dict, stream });
  }
  return objs;
}

function decodeHexUtf16(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length <= 2) return String.fromCodePoint(Number.parseInt(clean || "0", 16));
  let out = "";
  for (let i = 0; i + 3 < clean.length; i += 4) {
    out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16));
  }
  return out;
}

function parseToUnicode(cmapText: string): CMap {
  const map: CMap = new Map();
  for (const m of cmapText.matchAll(/beginbfchar\s*([\s\S]*?)endbfchar/g)) {
    for (const pair of m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      map.set(Number.parseInt(pair[1], 16), decodeHexUtf16(pair[2]));
    }
  }
  for (const m of cmapText.matchAll(/beginbfrange\s*([\s\S]*?)endbfrange/g)) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const simple = line.match(/^\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*$/);
      if (simple) {
        const lo = Number.parseInt(simple[1], 16);
        const hi = Number.parseInt(simple[2], 16);
        let dst = Number.parseInt(simple[3], 16);
        for (let c = lo; c <= hi && c - lo < 4096; c++) {
          map.set(c, String.fromCodePoint(dst++));
        }
        continue;
      }
      const arr = line.match(/^\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]+)\]\s*$/);
      if (arr) {
        const lo = Number.parseInt(arr[1], 16);
        const hi = Number.parseInt(arr[2], 16);
        const targets = [...arr[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => decodeHexUtf16(x[1]));
        for (let i = 0; lo + i <= hi && i < targets.length; i++) {
          map.set(lo + i, targets[i]);
        }
      }
    }
  }
  return map;
}

function decodePdfLiteral(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = body[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (/[0-7]/.test(next)) {
      const oct = (next + (body[i + 1] ?? "") + (body[i + 2] ?? "")).match(/^[0-7]{1,3}/)![0];
      i += oct.length - 1;
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodeHexString(hex: string, cmap: CMap | undefined): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean) return "";
  if (cmap && cmap.size > 0) {
    // Determine code width from keys (Chromium Type0 CIDs are 4 hex digits; fallback to 2 if small keys only).
    const twoByte = [...cmap.keys()].some((k) => k > 0xff) || clean.length % 4 === 0;
    const step = twoByte ? 4 : 2;
    let out = "";
    for (let i = 0; i + step <= clean.length; i += step) {
      const code = Number.parseInt(clean.slice(i, i + step), 16);
      out += cmap.get(code) ?? "";
    }
    return out;
  }
  let out = "";
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = Number.parseInt(clean.slice(i, i + 2), 16);
    if (code >= 0x20 || code === 0x0a || code === 0x09) out += String.fromCharCode(code);
  }
  return out;
}

function extractStreamText(streamStr: string, fonts: Map<string, CMap>): string {
  const lines: string[] = [];
  let curLine = "";
  let curFont: CMap | undefined;
  let lastY: number | null = null;
  let lastX: number | null = null;
  let fontSize = 10;

  const flushLine = () => {
    const t = curLine.replace(/[ \t]+/g, " ").trim();
    if (t) lines.push(t);
    curLine = "";
  };

  // Scan inside BT ... ET blocks.
  for (const bt of streamStr.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    const block = bt[1];
    let firstTmInBt = true;
    // Tokenize PDF operators we care about: /Font size Tf, Td/TD/Tm/T*, (...)/<...> Tj, [...] TJ.
    const tokenRe = /\/([A-Za-z0-9_+.-]+)\s+([\d.-]+)\s+Tf|([-\d.]+)\s+([-\d.]+)\s+T[dD]|([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm|T\*|\[([\s\S]*?)\]\s*TJ|(\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>)\s*(?:Tj|'|")/g;
    for (const t of block.matchAll(tokenRe)) {
      if (t[1]) {
        curFont = fonts.get(t[1]);
        fontSize = Math.abs(Number(t[2])) || 10;
      } else if (t[3] !== undefined) {
        const dx = Number(t[3]);
        const dy = Number(t[4]);
        if (Math.abs(dy) > Math.max(2, fontSize * 0.45)) flushLine();
        lastX = (lastX ?? 0) + dx;
      } else if (t[9] !== undefined) {
        const x = Number(t[9]);
        const y = Number(t[10]);
        if (lastY !== null && Math.abs(y - lastY) > Math.max(2, fontSize * 0.45)) {
          flushLine();
        } else if (lastX !== null && x < lastX - 10) {
          flushLine();
        } else if (firstTmInBt && curLine && !/(?:^|\s)\S$/.test(curLine) && !curLine.endsWith(" ")) {
          curLine += " ";
        }
        firstTmInBt = false;
        lastX = x;
        lastY = y;
      } else if (t[0] === "T*") {
        flushLine();
      } else if (t[11] !== undefined) {
        const parts = t[11].match(/\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>|-?\d+(?:\.\d+)?/g) ?? [];
        for (const p of parts) {
          if (p.startsWith("(")) curLine += decodePdfLiteral(p.slice(1, -1));
          else if (p.startsWith("<")) curLine += decodeHexString(p.slice(1, -1), curFont);
          else if (Number(p) < -180 && curLine && !curLine.endsWith(" ")) curLine += " ";
        }
      } else if (t[12]) {
        const lit = t[12];
        curLine += lit.startsWith("(") ? decodePdfLiteral(lit.slice(1, -1)) : decodeHexString(lit.slice(1, -1), curFont);
      }
    }
  }
  flushLine();
  return lines.join("\n");
}

function collectPageFonts(pageDict: string, objs: Map<number, PdfObj>): Map<string, CMap> {
  const fonts = new Map<string, CMap>();
  const resolveFontDict = (dictText: string): string => {
    const resRef = dictText.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
    const resText = resRef ? (objs.get(Number(resRef[1]))?.dict ?? dictText) : dictText;
    const fontInline = resText.match(/\/Font\s*<<([\s\S]*?)>>/);
    if (fontInline) return fontInline[1];
    const fontRef = resText.match(/\/Font\s+(\d+)\s+\d+\s+R/);
    return fontRef ? (objs.get(Number(fontRef[1]))?.dict ?? "") : "";
  };
  const fontEntries = resolveFontDict(pageDict);
  for (const m of fontEntries.matchAll(/\/([A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
    const name = m[1];
    const fontObj = objs.get(Number(m[2]));
    if (!fontObj) continue;
    const toUniRef = fontObj.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    if (toUniRef) {
      const cmapStream = objs.get(Number(toUniRef[1]))?.stream;
      if (cmapStream) fonts.set(name, parseToUnicode(cmapStream.toString("latin1")));
    }
  }
  return fonts;
}

function resolvePageOrder(objs: Map<number, PdfObj>): PdfObj[] {
  // Prefer walking /Pages tree if found; fall back to all /Type /Page objects by id.
  const pagesRoots = [...objs.values()].filter((o) => /\/Type\s*\/Pages\b/.test(o.dict) && !/\/Parent\b/.test(o.dict));
  const ordered: PdfObj[] = [];
  const visited = new Set<number>();
  const walk = (id: number) => {
    if (visited.has(id)) return;
    visited.add(id);
    const o = objs.get(id);
    if (!o) return;
    if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) {
      ordered.push(o);
      return;
    }
    const kids = o.dict.match(/\/Kids\s*\[([\s\S]*?)\]/);
    if (kids) {
      for (const ref of kids[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(ref[1]));
    }
  };
  if (pagesRoots.length) walk(pagesRoots[0].id);
  if (!ordered.length) {
    for (const o of objs.values()) {
      if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) ordered.push(o);
    }
  }
  return ordered;
}

export function extractPdfNative(bytes: Uint8Array): NativePdfInfo {
  const errors: string[] = [];
  const raw = Buffer.from(bytes).toString("latin1");
  const hasHeader = raw.startsWith("%PDF-");
  const hasEof = raw.includes("%%EOF");
  if (!hasHeader) errors.push("Missing %PDF- header.");
  if (!hasEof) errors.push("Missing %%EOF trailer.");
  if (!hasHeader) return { valid: false, pages: 0, text: "", pageTexts: [], hyperlinks: [], errors };

  const objs = parseObjects(raw);
  const pageObjs = resolvePageOrder(objs);
  const pageTexts: string[] = [];
  for (const page of pageObjs) {
    const fonts = collectPageFonts(page.dict, objs);
    const contentRefs: number[] = [];
    const arrMatch = page.dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
    if (arrMatch) {
      for (const r of arrMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) contentRefs.push(Number(r[1]));
    } else {
      const single = page.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
      if (single) contentRefs.push(Number(single[1]));
    }
    const streamText = contentRefs
      .map((id) => objs.get(id)?.stream?.toString("latin1") ?? "")
      .filter(Boolean)
      .join("\n");
    pageTexts.push(extractStreamText(streamText, fonts));
  }

  const hyperlinks = [...new Set([...raw.matchAll(/\/URI\s*\(((?:\\.|[^\\()])+)\)/g)].map((m) => decodePdfLiteral(m[1])))];
  const valid = hasHeader && hasEof && pageObjs.length > 0;
  return {
    valid,
    pages: pageObjs.length,
    text: pageTexts.join("\n"),
    pageTexts,
    hyperlinks,
    errors,
  };
}
