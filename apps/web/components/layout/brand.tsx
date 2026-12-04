import Link from "next/link";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/"
      className="group flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      aria-label={compact ? "ProRez home" : undefined}
    >
      <span
        aria-hidden="true"
        className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs ring-1 ring-inset ring-white/15 transition-transform duration-150 group-hover:scale-[1.03] motion-reduce:transition-none"
      >
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 4h8l4 4v12H6V4Z" className="opacity-95" />
          <path d="M14 4v4h4" className="opacity-75" />
          <path d="M9.5 13h5" />
          <path d="M9.5 16.5h3" />
        </svg>
      </span>
      {compact ? null : (
        <span className="flex flex-col leading-none">
          <span className="text-[15px] font-semibold tracking-[-0.025em] text-foreground">
            Pro<span className="text-primary">Rez</span>
          </span>
          <span className="mt-0.5 text-[10px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
            Career Studio
          </span>
        </span>
      )}
    </Link>
  );
}
