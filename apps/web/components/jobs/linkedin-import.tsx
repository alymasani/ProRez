"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { importLinkedInAction } from "@/app/jobs/linkedin/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import type { IngestResult } from "@/lib/jobs/linkedin/service";

const DECISION: Record<string, { label: string; tone: "default" | "secondary" | "outline" | "warning" | "success" | "info" }> = {
  create: { label: "New job", tone: "success" }, attach: { label: "Linked to tracked job", tone: "info" }, already_linked: { label: "Already tracked", tone: "outline" },
  review: { label: "Needs your decision", tone: "warning" }, skip: { label: "Skipped", tone: "outline" },
};
const METHOD: Record<string, string> = { external_supported: "Employer portal (autofill supported)", external_unsupported: "Employer portal (manual)", easy_apply: "LinkedIn Easy Apply (assisted only)", unknown: "Application method unknown" };

export function LinkedInImport({ enabled }: { enabled: boolean }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<IngestResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (dryRun: boolean) => start(async () => {
    setMessage(null);
    const r = await importLinkedInAction({ text, dryRun });
    if (r.ok) { setResult(r.result); if (!dryRun) setText(""); } else setMessage(r.message);
  });
  return (
    <div className="space-y-3">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} aria-label="LinkedIn alert email or job links"
        placeholder={"Paste a LinkedIn job-alert email (text or HTML), or LinkedIn job links, one per line.\nTo record the employer's own application page: <LinkedIn job link> <employer link> on one line."} />
      <div className="flex gap-2">
        <Button variant="outline" disabled={!enabled || pending || !text.trim()} onClick={() => run(true)}>Preview</Button>
        <Button disabled={!enabled || pending || !text.trim()} onClick={() => run(false)}>Import</Button>
      </div>
      {!enabled ? <p className="text-sm text-muted-foreground">Import is off until PROREZ_LINKEDIN_DISCOVERY=on.</p> : null}
      {message ? <p className="text-sm text-rose-600" role="alert">{message}</p> : null}
      {result ? (
        <div className="space-y-2 text-sm" role="status">
          <p className="text-muted-foreground">{result.dryRun ? "Preview (nothing saved): " : "Imported: "}{result.created} new · {result.attached} linked to tracked jobs · {result.refreshed} already tracked · {result.review} need a decision · {result.skipped} skipped{result.sourcesProposed ? ` · ${result.sourcesProposed} career site${result.sourcesProposed === 1 ? "" : "s"} proposed` : ""}</p>
          <ul className="space-y-1.5">
            {result.outcomes.map((o) => (
              <li key={o.linkedinJobId} className="rounded-md border p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={DECISION[o.decision].tone}>{DECISION[o.decision].label}</Badge>
                  <span className="font-medium">{o.title ?? `LinkedIn job ${o.linkedinJobId}`}</span>
                  {o.company ? <span className="text-muted-foreground">· {o.company}</span> : null}
                  {o.jobId && !result.dryRun ? <Link className="text-xs underline" href={`/jobs/${o.jobId}`}>Open</Link> : null}
                </div>
                <p className="text-xs text-muted-foreground">{o.reason} {METHOD[o.applicationMethod]}.</p>
                {o.coverage ? <p className="text-xs text-muted-foreground">Employer discovery: <span className="font-mono">{o.coverage.reason}</span>{o.coverage.predicted ? " (predicted)" : ""}. {o.coverage.detail}{o.coverage.sourceProposed ? " Career site proposed to discovery." : ""}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
