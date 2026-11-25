/** Server-side pagination helpers shared by paged lists (Employer Boards, Sync History). */

export const DEFAULT_PAGE_SIZE = 10;

export interface Page<T> {
  items: T[];
  /** Total matching items (all pages). */
  total: number;
  /** 1-based page actually returned (clamped to [1, pages]). */
  page: number;
  pageSize: number;
  /** At least 1, so an empty list still has "page 1 of 1". */
  pages: number;
}

/** Parses a `?xPage=` query value; anything that is not a positive safe integer is page 1. */
export function parsePageParam(value: string | string[] | undefined): number {
  const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : 1;
  return n >= 1 ? n : 1;
}

/** Clamps a requested page to the available range and returns the row offset. */
export function pageWindow(requested: number, total: number, pageSize = DEFAULT_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(requested) || 1), pages);
  return { page, pages, pageSize, skip: (page - 1) * pageSize };
}

/** "Showing 11–20 of 127" (or "No items"). */
export function pageRangeLabel(p: Pick<Page<unknown>, "page" | "pageSize" | "total">, noun: string): string {
  if (p.total === 0) return `No ${noun}`;
  const from = (p.page - 1) * p.pageSize + 1;
  const to = Math.min(p.total, p.page * p.pageSize);
  return `Showing ${from}–${to} of ${p.total} ${noun}`;
}

/** Page numbers to render, with null for an ellipsis: 1 … 4 5 6 … 13. */
export function pageNumbers(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const sorted = [...set].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  for (const n of sorted) {
    if (out.length && n - (out[out.length - 1] as number) > 1) out.push(null);
    out.push(n);
  }
  return out;
}
