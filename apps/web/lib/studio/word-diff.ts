/** Word-level comparison of one edited line, for showing a suggestion the way an editor marks up a page. Pure. */
export interface DiffPart { kind: "same" | "removed" | "added"; text: string }

/** Null when the two lines share too little for a marked-up line to be readable: show them one above the other instead. */
export function wordDiff(before: string, after: string): DiffPart[] | null {
  const a = before.split(/\s+/).filter(Boolean), b = after.split(/\s+/).filter(Boolean);
  if (!a.length || !b.length) return null;
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  if (lcs[0][0] / Math.max(a.length, b.length) < 0.4) return null;
  const out: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], w: string) => { const last = out.at(-1); if (last?.kind === kind) last.text += ` ${w}`; else out.push({ kind, text: w }); };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (i < a.length && (j >= b.length || lcs[i + 1][j] >= lcs[i][j + 1])) push("removed", a[i++]);
    else push("added", b[j++]);
  }
  return out;
}
