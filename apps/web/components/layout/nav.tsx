"use client";

import Link from "next/link";
import { Suspense } from "react";
import { usePathname } from "next/navigation";
import {
  Award,
  Bell,
  BriefcaseBusiness,
  Building,
  FileArchive,
  FilePlus,
  FileText,
  FolderGit2,
  LayoutDashboard,
  ListFilter,
  Mail,
  Settings,
  Sparkles,
  SquareKanban,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface NavItem {
  href:
    | "/"
    | "/jobs"
    | "/jobs/new"
    | "/applications"
    | "/resumes"
    | "/cover-letters"
    | "/projects"
    | "/profiles"
    | "/boards"
    | "/settings"
    | "/recommendations"
    | "/documents"
    | "/skills"
    | "/notifications";
  label: string;
  icon: LucideIcon;
}

const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: "Discover",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/jobs", label: "Job discovery", icon: BriefcaseBusiness },
      { href: "/jobs/new", label: "Add a job", icon: FilePlus },
      { href: "/recommendations", label: "Recommendations", icon: Sparkles },
    ],
  },
  {
    title: "Apply",
    items: [
      { href: "/applications", label: "Applications", icon: SquareKanban },
      { href: "/resumes", label: "Resumes", icon: FileText },
      { href: "/cover-letters", label: "Cover letters", icon: Mail },
      { href: "/projects", label: "Projects", icon: FolderGit2 },
      { href: "/documents", label: "Documents", icon: FileArchive },
      { href: "/skills", label: "Master Skills", icon: Award },
    ],
  },
  {
    title: "Configure",
    items: [
      { href: "/profiles", label: "Search profiles", icon: ListFilter },
      { href: "/boards", label: "Employer boards", icon: Building },
      { href: "/notifications", label: "Notifications", icon: Bell },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

function isActive(pathname: string | null, href: NavItem["href"]): boolean {
  if (pathname === null) return false;
  if (href === "/") return pathname === "/";
  if (href === "/jobs") return pathname === "/jobs" || (pathname.startsWith("/jobs/") && pathname !== "/jobs/new");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Main navigation. The active-link highlight needs the pathname, which is not
 * known at build time for dynamic routes (e.g. /jobs/[jobId]) under Cache
 * Components, so it is read inside a Suspense boundary. The fallback renders
 * the same links without a highlight, keeping the shell prerendered.
 */
export function NavLinks({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  return (
    <Suspense fallback={<NavList pathname={null} onNavigate={onNavigate} collapsed={collapsed} />}>
      <ActiveNavList onNavigate={onNavigate} collapsed={collapsed} />
    </Suspense>
  );
}

function ActiveNavList({ onNavigate, collapsed }: { onNavigate?: () => void; collapsed: boolean }) {
  return <NavList pathname={usePathname()} onNavigate={onNavigate} collapsed={collapsed} />;
}

function NavList({ pathname, onNavigate, collapsed }: { pathname: string | null; onNavigate?: () => void; collapsed: boolean }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {NAV_SECTIONS.map((section, idx) => (
        <div
          key={section.title}
          className={cn(
            "flex flex-col gap-0.5",
            collapsed && idx > 0 && "border-t border-sidebar-border/80 pt-3",
          )}
        >
          <p
            className={
              collapsed
                ? "sr-only"
                : "px-2.5 pb-1.5 text-[10px] font-semibold tracking-[0.09em] text-muted-foreground/85 uppercase"
            }
          >
            {section.title}
          </p>
          {section.items.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                onNavigate={onNavigate}
                title={collapsed ? label : undefined}
                aria-label={collapsed ? label : undefined}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group relative flex items-center rounded-md py-1.5 text-[13.5px] font-medium text-sidebar-foreground transition-colors duration-150 outline-none hover:bg-sidebar-accent/55 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none",
                  collapsed ? "justify-center px-2" : "gap-2.5 px-2.5",
                  active &&
                    "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--primary)_18%,transparent)]",
                )}
              >
                {active && !collapsed ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 bottom-1.5 left-0 w-[2.5px] rounded-r-full bg-primary"
                  />
                ) : null}
                <Icon
                  className={cn(
                    "size-4 shrink-0 transition-colors duration-150",
                    active
                      ? "text-primary"
                      : "text-muted-foreground group-hover:text-sidebar-accent-foreground",
                  )}
                  aria-hidden="true"
                />
                <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
