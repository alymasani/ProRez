"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileText, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";

/** Opens (or creates) the application workspace for a job. No AI runs until you ask for it. */
export function PrepareApplicationButton({ jobId, disabledReason, existing }: { jobId: string; disabledReason: string | null; existing: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const href = `/jobs/${encodeURIComponent(jobId)}/apply`;
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="default"
        disabled={pending || (!existing && !!disabledReason)}
        title={disabledReason ?? undefined}
        onClick={() => {
          setError(null);
          if (existing) { router.push(href); return; }
          start(async () => {
            const data = new FormData();
            data.set("intent", "start");
            data.set("jobId", jobId);
            const r = await studioAction(data);
            if (r.ok) router.push(href);
            else setError(r.message);
          });
        }}
      >
        {pending ? <LoaderCircle className="animate-spin" /> : <FileText />} {existing ? "Open application workspace" : "Prepare application"}
      </Button>
      {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
    </span>
  );
}
