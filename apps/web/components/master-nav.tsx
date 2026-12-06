import Link from "next/link";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/resumes/master", label: "Résumé records", key: "records" },
  { href: "/resumes/master/profile", label: "Master Profile", key: "profile" },
  { href: "/resumes/master/evidence", label: "Evidence review", key: "evidence" },
  { href: "/resumes/master/repositories", label: "Repositories", key: "repositories" },
] as const;

/** Sub-navigation shared by the master résumé pages. */
export function MasterNav({ active }: { active: (typeof LINKS)[number]["key"] }) {
  return (
    <nav aria-label="Master profile sections" className="flex flex-wrap gap-1 border-b border-border pb-2">
      {LINKS.map((l) => (
        <Link key={l.key} href={l.href} aria-current={l.key === active ? "page" : undefined}
          className={cn("rounded-md px-3 py-1.5 text-sm", l.key === active ? "bg-indigo-600/10 font-medium text-indigo-800 dark:text-indigo-300" : "text-muted-foreground hover:bg-surface-subtle hover:text-foreground")}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
