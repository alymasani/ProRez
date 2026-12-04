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
    <details className="group min-w-0 rounded-lg border bg-card/50 p-3" open={g.configured && !consent}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <span>AI provider</span>
        <span className="flex items-center gap-1.5">
          {!g.configured ? <Badge variant="outline">Gemini not set up</Badge> : consent ? <Badge variant="success">Gemini on</Badge> : <Badge variant="warning">Gemini needs consent</Badge>}
        </span>
      </summary>
      <div className="mt-2 space-y-2 text-xs">
        {!g.configured ? (
          <p className="text-muted-foreground">Add <code>GEMINI_API_KEY</code> to <code>apps/web/.env.worker.local</code> and <code>.env.supabase.local</code>, then restart the worker and web app. Until then AI runs on {PROVIDER_LABEL.codex}.</p>
        ) : (
          <>
            <p className="text-muted-foreground">
              Primary <b>{g.model}</b>{g.secondaryModel ? <>, then <b>{g.secondaryModel}</b></> : null}
              {g.fallback.length ? <>, then {g.fallback.map((p) => PROVIDER_LABEL[p] ?? p).join(", ")} if Gemini is rate-limited, out of daily quota or failing</> : <> (no fallback configured)</>}.
              {" "}{g.tier === "free" ? "Free tier" : "Paid tier"}{g.freeOnly ? " · free-only mode on (never switches to a billed provider)" : ""}{g.dailyCap ? ` · local cap ${g.dailyCap} requests/day per model` : ""}.
            </p>
            {consent ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">You agreed on {new Date(consent.grantedAt).toLocaleDateString()}.</span>
                <ActionForm action={studioAction} submit="Turn off Gemini" successText="Gemini turned off. AI runs on GPT-6 Luna.">
                  <Hidden values={{ intent: "ai_consent", grant: "0" }} />
                </ActionForm>
              </div>
            ) : (
              <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
                <p className="font-medium text-foreground">Before using Gemini&apos;s free tier</p>
                <ul className="list-disc space-y-1 pl-4 text-foreground/85">
                  <li>Google uses free-tier prompts and responses to improve its products, and human reviewers may read them. Google&apos;s terms advise against sending personal information to the free tier.</li>
                  <li>ProRez sends your job titles, verified accomplishments, skills and the job posting. It never sends your name, email, phone, address or links, and replaces employer and project names with placeholders{g.pseudonymize ? "" : " (currently turned off: PROREZ_GEMINI_PSEUDONYMIZE=false)"}. Your work history can still be recognizable.</li>
                  <li>Requests are sent with <code>store: false</code>; nothing is kept for follow-up turns. Not available for users in the EEA, Switzerland or the UK on the free tier.</li>
                </ul>
                <ActionForm action={studioAction} submit="I understand — use Gemini" successText="Gemini is on. New AI runs default to Gemini with GPT-6 Luna as fallback.">
                  <Hidden values={{ intent: "ai_consent", grant: "1" }} />
                </ActionForm>
              </div>
            )}
          </>
        )}
        {usage.length ? (
          <div>
            <p className="font-medium">Today (Pacific day, as recorded by ProRez)</p>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {usage.map((u) => (
                <li key={`${u.provider}:${u.model}`} className="flex justify-between gap-2">
                  <span>{PROVIDER_LABEL[u.provider] ?? u.provider} {u.model ? <span className="opacity-75">{u.model}</span> : null}</span>
                  <span className="tabular-nums">{u.requests} req · {fmt(u.inputTokens + u.outputTokens)} tokens{u.costUsd ? ` · $${u.costUsd.toFixed(3)}` : ""}</span>
                </li>
              ))}
            </ul>
            {g.configured ? <p className="mt-1 text-[11px] text-muted-foreground">Google&apos;s actual remaining quota is shown in AI Studio (aistudio.google.com/rate-limit); ProRez can only count what it sent.</p> : null}
          </div>
        ) : null}
      </div>
    </details>
  );
}
