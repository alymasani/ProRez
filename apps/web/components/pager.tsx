"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { pageNumbers, pageRangeLabel } from "@/lib/pagination";
import { cn } from "@/lib/utils";

/**
 * Server-paginated list controls. Each list owns one query parameter
 * (`param`), and every other parameter is preserved, so paging one table never
 * resets another. Page 1 removes the parameter for clean URLs.
 */
export function Pager({
  param,
  page,
  pages,
  total,
  pageSize,
  noun,
  label,
}: {
  param: string;
  page: number;
  pages: number;
  total: number;
  pageSize: number;
  noun: string;
  label: string;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const href = (n: number) => {
    const params = new URLSearchParams(searchParams.toString());
    if (n <= 1) params.delete(param);
    else params.set(param, String(n));
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  const base = "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md border px-2 text-sm transition-colors";
  const enabled = `${base} bg-background hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`;
  const disabled = `${base} cursor-not-allowed opacity-50`;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2 pt-3">
      <p className="mr-auto text-sm text-muted-foreground" aria-live="polite">
        {pageRangeLabel({ page, pageSize, total }, noun)} · Page {page} of {pages}
      </p>
      {page > 1 ? (
        <Link href={href(page - 1)} scroll={false} className={enabled} rel="prev">
          <ChevronLeft aria-hidden="true" className="size-4" /> Previous
        </Link>
      ) : (
        <span className={disabled} aria-disabled="true">
          <ChevronLeft aria-hidden="true" className="size-4" /> Previous
        </span>
      )}
      <ul className="hidden items-center gap-1 sm:flex">
        {pageNumbers(page, pages).map((n, i) =>
          n === null ? (
            <li key={`gap-${i}`} aria-hidden="true" className="px-1 text-muted-foreground">…</li>
          ) : (
            <li key={n}>
              {n === page ? (
                <span aria-current="page" className={cn(base, "border-primary bg-primary text-primary-foreground")}>{n}</span>
              ) : (
                <Link href={href(n)} scroll={false} className={enabled} aria-label={`Page ${n}`}>{n}</Link>
              )}
            </li>
          ),
        )}
      </ul>
      {page < pages ? (
        <Link href={href(page + 1)} scroll={false} className={enabled} rel="next">
          Next <ChevronRight aria-hidden="true" className="size-4" />
        </Link>
      ) : (
        <span className={disabled} aria-disabled="true">
          Next <ChevronRight aria-hidden="true" className="size-4" />
        </span>
      )}
    </nav>
  );
}
