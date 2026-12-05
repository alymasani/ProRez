import { ChevronDown, Cpu } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { Workspace } from "@/lib/studio/load";
import { PROVIDER_LABEL } from "@/lib/studio/provider-meta";
import { Hidden } from "./bits";

const fmt = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString());

/**
 * Gemini status, consent and today's observed usage (Pacific day = Gemini's quota day).
 * Rendered outside other forms (it contains its own).
 */
export function AiProviderCard({ ws }: { ws: Workspace }) {
  const g = ws.ai.gemini;
  const consent = ws.ai.consent;
  const usage = ws.ai.usageToday;
  return (
    <details
      className="group min-w-0 rounded-lg border border-border/80 bg-surface-subtle/35 p-3"
      open={g.configured && !consent}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-semibold text-foreground [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <Cpu className="size-3.5 text-muted-foreground" aria-hidden="true" />
          AI provider
        </span>
        <span className="flex items-center gap-1.5">
          {!g.configured ? (
            <Badge variant="outline">Gemini not set up</Badge>
          ) : consent ? (
            <Badge variant="success">Gemini on</Badge>
          ) : (
            <Badge variant="warning">Gemini needs consent</Badge>
          )}
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-muted-foreground transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
          />
        </span>
      </summary>
      <div className="mt-2.5 space-y-2.5 border-t border-border/60 pt-2.5 text-xs">
        {!g.configured ? (
          <p className="leading-relaxed text-muted-foreground">
            Add <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[11px]">GEMINI_API_KEY</code> to{" "}
            <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[11px]">apps/web/.env.worker.local</code> and{" "}
            <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[11px]">.env.supabase.local</code>, then restart the worker and web app. Until then AI runs on{" "}
            {PROVIDER_LABEL.codex}.
          </p>
        ) : (
          <>
            <p className="leading-relaxed text-muted-foreground">
              Primary <b className="font-semibold text-foreground">{g.model}</b>
              {g.secondaryModel ? <>, then <b className="font-semibold text-foreground">{g.secondaryModel}</b></> : null}
              {g.fallback.length ? (
                <>, then {g.fallback.map((p) => PROVIDER_LABEL[p] ?? p).join(", ")} if Gemini is rate-limited, out of daily quota or failing</>
              ) : (
                <> (no fallback configured)</>
              )}
              . {g.tier === "free" ? "Free tier" : "Paid tier"}
              {g.freeOnly ? " · free-only mode on (never switches to a billed provider)" : ""}
              {g.dailyCap ? ` · local cap ${g.dailyCap} requests/day per model` : ""}.
            </p>
            {consent ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">You agreed on {new Date(consent.grantedAt).toLocaleDateString()}.</span>
                <ActionForm action={studioAction} submit="Turn off Gemini" successText="Gemini turned off. Codex CLI will be used for supported operations.">
                  <Hidden values={{ intent: "ai_consent", grant: "0" }} />
                </ActionForm>
              </div>
            ) : (
              <div className="space-y-2 rounded-md border border-amber-500/35 bg-amber-500/[0.07] p-2.5">
                <p className="font-semibold text-foreground">Before using Gemini&apos;s free tier</p>
                <ul className="list-disc space-y-1 pl-4 text-foreground/85">
                  <li>Google uses free-tier prompts and responses to improve its products, and human reviewers may read them. Google&apos;s terms advise against sending personal information to the free tier.</li>
                  <li>ProRez sends your job titles, verified accomplishments, skills and the job posting. It never sends your name, email, phone, address or links, and replaces employer and project names with placeholders{g.pseudonymize ? "" : " (currently turned off: PROREZ_GEMINI_PSEUDONYMIZE=false)"}. Your work history can still be recognizable.</li>
                  <li>Requests are sent with <code>store: false</code>; nothing is kept for follow-up turns. Not available for users in the EEA, Switzerland or the UK on the free tier.</li>
                </ul>
                <ActionForm action={studioAction} submit="I understand — use Gemini" successText="Gemini is on. Quick mode and Gemini router runs can use Gemini (with configured fallback if needed).">
                  <Hidden values={{ intent: "ai_consent", grant: "1" }} />
                </ActionForm>
              </div>
            )}
          </>
        )}
        {usage.length ? (
          <div className="rounded-md border border-border/70 bg-card p-2">
            <p className="font-medium text-foreground">Today (Pacific day, as recorded by ProRez)</p>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {usage.map((u) => (
                <li key={`${u.provider}:${u.model}`} className="flex justify-between gap-2">
                  <span>
                    {PROVIDER_LABEL[u.provider] ?? u.provider}{" "}
                    {u.model ? <span className="font-mono text-[10.5px] opacity-75">{u.model}</span> : null}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {u.requests} req · {fmt(u.inputTokens + u.outputTokens)} tokens
                    {u.costUsd ? ` · $${u.costUsd.toFixed(3)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
            {g.configured ? (
              <p className="mt-1 text-[10.5px] text-muted-foreground">
                Google&apos;s actual remaining quota is shown in AI Studio (aistudio.google.com/rate-limit); ProRez can only count what it sent.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </details>
  );
}
