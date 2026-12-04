import Link from "next/link";
import { connection } from "next/server";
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
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tailored {noun} versions</CardTitle>
        <CardDescription>
          {kind === "resume" ? <>Built from your <Link className="underline" href="/resumes/master">master résumé</Link>. </> : null}
          Open a job and choose Prepare application to create one. Every version is kept; submitted versions are pinned.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <ul className="divide-y text-sm">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                {r.job ? <Link className="font-medium underline" href={`/jobs/${encodeURIComponent(r.job.id)}/apply?tab=${kind === "resume" ? "resume" : "letter"}&${kind === "resume" ? "resume" : "letter"}=${r.id}`}>{r.job.title} — {r.job.company}</Link> : <span>(job removed)</span>}
                <span className="text-muted-foreground">v{r.version}</span>
                {r.approvedAt ? <Badge variant="success">Approved</Badge> : <Badge variant="warning">Draft</Badge>}
                {r.submittedBy.length ? <Badge variant="info">Submitted</Badge> : null}
                <span className="text-xs text-muted-foreground">{formatDateTime(r.createdAt.toISOString())}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No tailored {noun}s yet.</p>}
      </CardContent>
    </Card>
  );
}
