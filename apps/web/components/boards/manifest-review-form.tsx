"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { approveManifestCandidateAction } from "@/app/boards/actions";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";

export function ManifestReviewForm({ id, label, pending, act }: {
  id: string;
  label: string;
  pending: boolean;
  act: (fn: () => Promise<{ ok: boolean; message?: string }>, success: string) => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Add optional ownership and access evidence</summary>
      <form className="mt-3 space-y-3" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setErrors({});
        act(async () => {
          const result = await approveManifestCandidateAction(id, form);
          if (!result.ok) setErrors(result.fieldErrors ?? {});
          return result;
        }, `Registered ${label}. First sync is scheduled after the reviewed polling interval.`);
      }}>
        <p className="text-muted-foreground">Enter an official employer page that links to this exact board and cite permission covering ProRez polling and storing descriptions.</p>
        <fieldset disabled={pending} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1">
              Official employer domain
              <Input name="officialDomain" required maxLength={253} placeholder="company.ca" aria-invalid={!!errors.officialDomain} />
              {errors.officialDomain ? <span className="text-destructive">{errors.officialDomain}</span> : null}
            </label>
            <label className="grid gap-1">
              Official careers page URL
              <Input name="officialCareersUrl" type="url" required maxLength={2048} aria-invalid={!!errors.officialCareersUrl} />
              {errors.officialCareersUrl ? <span className="text-destructive">{errors.officialCareersUrl}</span> : null}
            </label>
            <label className="grid gap-1">
              Permission evidence URL
              <Input name="policyUrl" type="url" required maxLength={2048} aria-invalid={!!errors.policyUrl} />
              {errors.policyUrl ? <span className="text-destructive">{errors.policyUrl}</span> : null}
            </label>
            <label className="grid gap-1">
              Reviewer name
              <Input name="reviewer" required maxLength={120} aria-invalid={!!errors.reviewer} />
              {errors.reviewer ? <span className="text-destructive">{errors.reviewer}</span> : null}
            </label>
          </div>
          <label className="grid gap-1">
            What does the permission cover?
            <Textarea name="accessBasis" required minLength={12} maxLength={1200} aria-invalid={!!errors.accessBasis} />
            {errors.accessBasis ? <span className="text-destructive">{errors.accessBasis}</span> : null}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1">
              Minimum minutes between syncs
              <Input name="minPollMinutes" type="number" min={360} max={10080} defaultValue={1440} required aria-invalid={!!errors.minPollMinutes} />
              {errors.minPollMinutes ? <span className="text-destructive">{errors.minPollMinutes}</span> : null}
            </label>
            <label className="grid gap-1">
              Maximum API requests per sync
              <Input name="maxRequestsPerSync" type="number" min={1} max={170} defaultValue={20} required aria-invalid={!!errors.maxRequestsPerSync} />
              {errors.maxRequestsPerSync ? <span className="text-destructive">{errors.maxRequestsPerSync}</span> : null}
            </label>
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="attested" required className="mt-1 accent-primary" />
            <span>I confirmed that the cited permission covers this board, the polling limits above, and storing job descriptions.</span>
          </label>
          <Button type="submit" size="sm" disabled={pending}><Check /> Verify and approve</Button>
        </fieldset>
      </form>
    </details>
  );
}
