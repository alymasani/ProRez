"use client";

import Link from "next/link";
import { Suspense } from "react";
import { usePathname } from "next/navigation";
import { Building, BriefcaseBusiness, FilePlus, FileText, FolderGit2, LayoutDashboard, ListFilter, Mail, Settings, SquareKanban, type LucideIcon, Sparkles, FileArchive, Award, Bell } from "lucide-react";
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
      {NAV_SECTIONS.map((section) => (
        <div key={section.title} className="flex flex-col gap-0.5">
          <p className={collapsed ? "sr-only" : "px-2.5 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground/80 uppercase"}>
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
                  "flex items-center rounded-md py-1.5 text-sm font-medium text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  collapsed ? "justify-center px-2" : "gap-2.5 px-2.5",
                  active && "bg-sidebar-accent text-sidebar-accent-foreground",
                )}
              >
                <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
                <span className={collapsed ? "sr-only" : undefined}>{label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
