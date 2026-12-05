import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { AtsCheck } from "@/lib/studio/ats";
import type { GuardIssue } from "@/lib/studio/facts";
import { formatDateTime } from "@/lib/format";
import { formatModelAttribution, PROVIDER_NAMES, type ProviderName } from "@/lib/studio/provider-meta";

export const Hidden = ({ values }: { values: Record<string, string | null | undefined> }) => (
  <>{Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v ?? ""} />)}</>
);
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="grid min-w-0 w-full gap-1.5 text-xs">
    <span className="font-medium text-foreground">{label}</span>
    {children}
    {hint ? <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span> : null}
  </label>
);

const PROVIDER_OPTION: Record<ProviderName, string> = {
  plan: "Codex plans, Gemini writes (legacy two-stage)",
  auto: "Gemini router (free tier, optional fallback)",
  gemini: "Gemini only (free tier)",
  codex: "Codex CLI (your ChatGPT plan)",
  "claude-code": "Claude Code (desktop worker)",
  openai: "OpenAI API (billed per call)",
};

/** AI worker choice. The first available option is the default ("Gemini → Luna" once Gemini is configured and consented); unavailable providers are listed but disabled. */
export function ProviderSelect({
  providers,
  name = "provider",
  exclude = [],
  preferred,
}: {
  providers: Record<ProviderName, string | null>;
  name?: string;
  exclude?: readonly ProviderName[];
  preferred?: ProviderName;
}) {
  const options = PROVIDER_NAMES.filter((p) => !exclude.includes(p)).map((p) => ({ p, reason: providers[p] }));
  const initial =
    preferred && options.some((o) => o.p === preferred && !o.reason)
      ? preferred
      : options.find((o) => !o.reason)?.p ?? options[0].p;
  return (
    <Field
      label="AI worker"
      hint={
        options.filter((o) => o.reason).map((o) => o.reason).join(" ") ||
        "Runs in the background worker; nothing is sent until you start it."
      }
    >
      <select
        name={name}
        className="h-8.5 w-full min-w-0 max-w-full truncate rounded-md border border-input bg-card px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 dark:bg-surface-subtle/60"
        defaultValue={initial}
      >
        {options.map(({ p, reason }) => (
          <option key={p} value={p} disabled={!!reason}>
            {PROVIDER_OPTION[p]}
            {reason ? " (unavailable)" : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function IssueList({ issues, acknowledge }: { issues: readonly GuardIssue[]; acknowledge?: boolean }) {
  if (!issues.length) return <p className="text-xs text-muted-foreground">No unsupported claims found.</p>;
  return (
    <ul className="space-y-2" aria-label="Evidence check results">
      {issues.map((i) => (
        <li
          key={i.id}
          className={`rounded-md border p-2.5 text-xs ${
            i.severity === "blocking"
              ? "border-rose-500/30 bg-rose-500/[0.04]"
              : "border-amber-500/30 bg-amber-500/[0.04]"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={i.severity === "blocking" ? "danger" : "warning"}>
              {i.severity === "blocking" ? "Needs fix or confirmation" : "Warning"}
            </Badge>
            <span className="font-mono text-[11px] text-muted-foreground">{i.location}</span>
          </div>
          <p className="mt-1.5 text-foreground">{i.message}</p>
          <p className="mt-1 rounded bg-surface-subtle/80 px-2 py-1 text-[11px] text-muted-foreground">
            “{i.text}”
          </p>
          {acknowledge && i.severity === "blocking" ? (
            <label className="mt-2 flex items-start gap-2 text-xs text-foreground">
              <input type="checkbox" name="ack" value={i.id} className="mt-0.5 accent-primary" />
              I confirm this statement is accurate and I can support it in an interview.
            </label>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function AtsList({ checks }: { checks: readonly AtsCheck[] }) {
  return (
    <ul className="space-y-1.5 text-[13px]">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2 rounded-md border border-border/60 bg-surface-subtle/40 px-2.5 py-1.5">
          <Badge variant={c.status === "pass" ? "success" : c.status === "warn" ? "warning" : "danger"} className="mt-0.5">
            {c.status === "pass" ? "Pass" : c.status === "warn" ? "Check" : "Fail"}
          </Badge>
          <span className="min-w-0 leading-snug">
            <span className="font-medium text-foreground">{c.label}:</span>{" "}
            <span className="text-muted-foreground">{c.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const STATUS_VARIANT = { queued: "info", running: "progress", succeeded: "success", failed: "danger", cancelled: "muted" } as const;

function runModelNote(run: { status: string; provider: string | null; payload?: unknown; result?: unknown }): string | null {
  if (!run.provider || run.provider === "local") return null;
  const active = run.status === "queued" || run.status === "running";
  const payload = run.payload as { requestedModel?: { provider?: string; model?: string; effort?: string | null } } | null | undefined;
  const result = run.result as {
    cached?: boolean;
    skipped?: string;
    usage?: { provider?: string; model?: string | null; effort?: string | null; modelVerified?: boolean; fallback?: { from: string; to: string; reason?: string } | null; cache?: string };
    execution?: { provider?: string | null; model?: string | null; effort?: string | null; modelVerified?: boolean; fallback?: { from: string; to: string; reason?: string } | null; cached?: boolean };
  } | null | undefined;
  if (result?.skipped) return "skipped · no model call";
  if (active) {
    const req = payload?.requestedModel;
    return formatModelAttribution(
      { provider: req?.provider ?? run.provider, model: req?.model ?? null, effort: req?.effort ?? null },
      "configured",
    );
  }
  const exec = result?.execution;
  const usage = result?.usage;
  if (exec || usage) {
    return formatModelAttribution(
      {
        provider: exec?.provider ?? usage?.provider ?? run.provider,
        model: exec?.model ?? usage?.model ?? payload?.requestedModel?.model ?? null,
        effort: exec?.effort ?? usage?.effort ?? payload?.requestedModel?.effort ?? null,
        modelVerified: exec?.modelVerified ?? usage?.modelVerified,
        cached: Boolean(result?.cached || exec?.cached || usage?.cache === "hit"),
        fallback: exec?.fallback ?? usage?.fallback ?? null,
      },
      "recorded",
    );
  }
  if (result?.cached) return "cached · no model call";
  return formatModelAttribution(
    { provider: run.provider, model: payload?.requestedModel?.model ?? null, effort: payload?.requestedModel?.effort ?? null },
    "configured",
  );
}

export function RunRow({
  run,
}: {
  run: {
    id: string;
    task: string | null;
    status: keyof typeof STATUS_VARIANT;
    summary: string;
    errorMessage: string | null;
    createdAt: Date;
    finishedAt: Date | null;
    provider: string | null;
    payload?: unknown;
    result?: unknown;
  };
}) {
  const active = run.status === "queued" || run.status === "running";
  const modelNote = runModelNote(run);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-surface-subtle/50 px-2.5 py-2 text-xs">
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>
        <span className="font-medium text-foreground">{run.summary || run.task}</span>
        {modelNote ? (
          <span className="text-[11px] text-muted-foreground">({modelNote})</span>
        ) : null}
        <span className="font-mono text-[11px] text-muted-foreground">{formatDateTime(run.createdAt.toISOString())}</span>
      </span>
      {run.errorMessage ? (
        <span className="w-full text-xs text-destructive" role="alert">
          {run.errorMessage}
        </span>
      ) : null}
      {active ? (
        <ActionForm action={studioAction} submit="Cancel">
          <Hidden values={{ intent: "cancel", runId: run.id }} />
        </ActionForm>
      ) : null}
    </li>
  );
}
