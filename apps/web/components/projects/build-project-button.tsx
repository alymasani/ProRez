"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Hammer, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { projectBuilderAction } from "@/app/projects/builder/actions";

/** "Build project for this job": creates (or reopens) the build with its gap analysis, then opens it. */
export function BuildProjectButton({ jobId, disabledReason }: { jobId: string; disabledReason: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        disabled={pending || !!disabledReason}
        title={disabledReason ?? undefined}
        onClick={() => {
          setError(null);
          start(async () => {
            const data = new FormData();
            data.set("intent", "create");
            data.set("jobId", jobId);
            const r = await projectBuilderAction(data);
            if (r.ok && r.value.id) router.push(`/projects/builder/${r.value.id}`);
            else setError(r.ok ? "Could not open the project." : r.message);
          });
        }}
      >
        {pending ? <LoaderCircle className="animate-spin" /> : <Hammer />} Build project for this job
      </Button>
      {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
    </span>
  );
}
