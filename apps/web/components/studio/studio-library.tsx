import Link from "next/link";
import { connection } from "next/server";
import { ArrowUpRight, FileText, Mail } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { formatDateTime } from "@/lib/format";
import { loadStudioLibrary } from "@/lib/studio/load";

/** Tailored versions from the Application Studio (owner-scoped, metadata only). */
export async function StudioLibrary({ kind }: { kind: "resume" | "cover_letter" }) {
  await connection();
  const { userId } = await requireOwner();
  const rows = await loadStudioLibrary(getPrisma(), userId, kind);
  const noun = kind === "resume" ? "résumé" : "cover letter";
  const Icon = kind === "resume" ? FileText : Mail;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tailored {noun} versions</CardTitle>
        <CardDescription>
          {kind === "resume" ? (
            <>
              Built from your{" "}
              <Link className="font-medium text-primary underline-offset-2 hover:underline" href="/resumes/master">
                master résumé
              </Link>
              .{" "}
            </>
          ) : null}
          Open a job and choose Prepare application to create one. Every version is kept; submitted versions are pinned.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <ul className="-mx-2 divide-y divide-border/70 text-[13.5px]">
            {rows.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-2.5 transition-colors hover:bg-surface-subtle/70"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  {r.job ? (
                    <Link
                      className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
                      href={`/jobs/${encodeURIComponent(r.job.id)}/apply?tab=${kind === "resume" ? "resume" : "letter"}&${kind === "resume" ? "resume" : "letter"}=${r.id}`}
                    >
                      {r.job.title} — {r.job.company}
                      <ArrowUpRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">(job removed)</span>
                  )}
                  <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    v{r.version}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {r.approvedAt ? <Badge variant="success">Approved</Badge> : <Badge variant="warning">Draft</Badge>}
                  {r.submittedBy.length ? <Badge variant="info">Submitted</Badge> : null}
                  <span className="font-mono text-[11px] text-muted-foreground">{formatDateTime(r.createdAt.toISOString())}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">No tailored {noun}s yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
