import type { ReactNode } from "react";
import { Cloud, Database, FlaskConical } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { DesktopSidebar } from "@/components/layout/desktop-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { authMode } from "@/lib/auth/mode";
import { getMutationAvailability } from "@/lib/auth/server-actor";

/** Accurate for the running mode: database mode with saving enabled does persist edits. */
function modeNotice() {
  if (authMode(process.env) === "supabase") {
    return {
      kind: "cloud" as const,
      title: "Connected account",
      long: "Your changes are saved to the shared ProRez database.",
      short: "Connected account · data syncs across devices",
    };
  }
  return getMutationAvailability().enabled
    ? {
        kind: "local" as const,
        title: "Local database",
        long: "Changes save to your local database. Only records marked Demo are fictional.",
        short: "Local database · records marked Demo are fictional",
      }
    : {
        kind: "demo" as const,
        title: "Demo mode",
        long: "All data is fictional. Nothing is saved, sent, or submitted.",
        short: "Demo data only — nothing is saved or submitted.",
      };
}

function ModeStatusCard() {
  const notice = modeNotice();
  const Icon = notice.kind === "cloud" ? Cloud : notice.kind === "local" ? Database : FlaskConical;
  const styles =
    notice.kind === "cloud"
      ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-900 dark:text-emerald-200"
      : notice.kind === "local"
        ? "border-border bg-card/80 text-foreground"
        : "border-amber-500/30 bg-amber-500/[0.06] text-amber-950 dark:text-amber-200";
  const dot =
    notice.kind === "cloud"
      ? "bg-emerald-500"
      : notice.kind === "local"
        ? "bg-primary"
        : "bg-amber-500";

  return (
    <div className={`rounded-lg border px-2.5 py-2 text-xs ${styles}`}>
      <p className="flex items-center gap-1.5 font-medium">
        <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        <Icon className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
        <span>{notice.title}</span>
      </p>
      <p className="mt-1 text-[11px] leading-snug opacity-75">{notice.long}</p>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const notice = modeNotice();
  return (
    <div className="flex min-h-dvh bg-background">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-card px-3 py-2 text-sm font-medium shadow-md ring-1 ring-border focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>

      <DesktopSidebar>
        <ModeStatusCard />
      </DesktopSidebar>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border/80 bg-background/90 px-4 backdrop-blur-md lg:hidden">
          <div className="flex items-center gap-2">
            <MobileNav />
            <Brand />
          </div>
          <ThemeToggle />
        </header>

        <div
          role="note"
          className="flex items-center justify-center gap-2 border-b border-border/70 bg-surface-subtle px-4 py-1.5 text-center text-[11px] font-medium text-muted-foreground lg:hidden"
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${notice.kind === "cloud" ? "bg-emerald-500" : notice.kind === "local" ? "bg-primary" : "bg-amber-500"}`}
            aria-hidden="true"
          />
          {notice.short}
        </div>

        <main
          id="main"
          className="mx-auto w-full max-w-[1640px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-7"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
