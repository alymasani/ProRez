import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { AtsCheck } from "@/lib/studio/ats";
import type { GuardIssue } from "@/lib/studio/facts";
import { formatDateTime } from "@/lib/format";
import { PROVIDER_LABEL, PROVIDER_NAMES, type ProviderName } from "@/lib/studio/provider-meta";

export const Hidden = ({ values }: { values: Record<string, string | null | undefined> }) => (
  <>{Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v ?? ""} />)}</>
);
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="grid min-w-0 w-full gap-1 text-sm"><span className="font-medium">{label}</span>{children}{hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}</label>
);

const PROVIDER_OPTION: Record<ProviderName, string> = {
  plan: "GPT-6 Luna plans, Gemini writes (recommended)",
  auto: "Gemini, falls back to GPT-6 Luna",
  gemini: "Gemini only (free tier)",
  codex: "GPT-6 Luna (Codex, your ChatGPT plan)",
  "claude-code": "Claude Code (desktop worker)",
  openai: "GPT (OpenAI API, billed per call)",
};

/** AI worker choice. The first available option is the default ("Gemini → Luna" once Gemini is configured and consented); unavailable providers are listed but disabled. */
export function ProviderSelect({ providers, name = "provider", exclude = [], preferred }: { providers: Record<ProviderName, string | null>; name?: string; exclude?: readonly ProviderName[]; preferred?: ProviderName }) {
  const options = PROVIDER_NAMES.filter((p) => !exclude.includes(p)).map((p) => ({ p, reason: providers[p] }));
  const initial = preferred && options.some((o) => o.p === preferred && !o.reason) ? preferred : options.find((o) => !o.reason)?.p ?? options[0].p;
  return (
    <Field label="AI worker" hint={options.filter((o) => o.reason).map((o) => o.reason).join(" ") || "Runs in the background worker; nothing is sent until you start it."}>
      <select name={name} className="h-9 w-full min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-sm" defaultValue={initial}>
        {options.map(({ p, reason }) => <option key={p} value={p} disabled={!!reason}>{PROVIDER_OPTION[p]}{reason ? " (unavailable)" : ""}</option>)}
      </select>
    </Field>
  );
}

export function IssueList({ issues, acknowledge }: { issues: readonly GuardIssue[]; acknowledge?: boolean }) {
  if (!issues.length) return <p className="text-sm text-muted-foreground">No unsupported claims found.</p>;
  return (
    <ul className="space-y-2" aria-label="Evidence check results">
      {issues.map((i) => (
        <li key={i.id} className="rounded-md border p-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={i.severity === "blocking" ? "danger" : "warning"}>{i.severity === "blocking" ? "Needs fix or confirmation" : "Warning"}</Badge>
            <span className="text-xs text-muted-foreground">{i.location}</span>
          </div>
          <p className="mt-1">{i.message}</p>
          <p className="mt-1 text-xs text-muted-foreground">“{i.text}”</p>
          {acknowledge && i.severity === "blocking" ? (
            <label className="mt-1 flex items-start gap-2 text-xs"><input type="checkbox" name="ack" value={i.id} /> I confirm this statement is accurate and I can support it in an interview.</label>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function AtsList({ checks }: { checks: readonly AtsCheck[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2">
          <Badge variant={c.status === "pass" ? "success" : c.status === "warn" ? "warning" : "danger"}>{c.status === "pass" ? "Pass" : c.status === "warn" ? "Check" : "Fail"}</Badge>
          <span><span className="font-medium">{c.label}:</span> {c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

const STATUS_VARIANT = { queued: "info", running: "progress", succeeded: "success", failed: "danger", cancelled: "muted" } as const;
export function RunRow({ run }: { run: { id: string; task: string | null; status: keyof typeof STATUS_VARIANT; summary: string; errorMessage: string | null; createdAt: Date; finishedAt: Date | null; provider: string | null } }) {
  const active = run.status === "queued" || run.status === "running";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>
        <span>{run.summary || run.task}</span>
        {run.provider && run.provider !== "local" ? <span className="text-xs text-muted-foreground">via {PROVIDER_LABEL[run.provider] ?? run.provider}</span> : null}
        <span className="text-xs text-muted-foreground">{formatDateTime(run.createdAt.toISOString())}</span>
      </span>
      {run.errorMessage ? <span className="w-full text-xs text-destructive" role="alert">{run.errorMessage}</span> : null}
      {active ? (
        <ActionForm action={studioAction} submit="Cancel">
          <Hidden values={{ intent: "cancel", runId: run.id }} />
        </ActionForm>
      ) : null}
    </li>
  );
}
