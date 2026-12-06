"use server";

/** Repository connection workflow mutations (M16H). Tokens are read server-side only and never returned to the browser. */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { createGithubClient } from "@/lib/github/client";
import { connectionByName } from "@/lib/github/credentials";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { cancelJob, configureRepository, disconnectRepository, linkRepository, PROVIDERS, retryJob, setProviderConsent, startAnalysis, startIndexing } from "@/lib/repo-ai/workflow";

const gate = async () => { const g = await requireMutationAccess(); return !g.ok ? fail(g.code, g.message) : g.actor.userId ? { userId: g.actor.userId } : fail("forbidden", "Sign in to manage repositories."); };
const denied = (x: unknown): x is MutationResult<never> => typeof x === "object" && x !== null && "ok" in x;
const S = (f: FormData, n: string) => String(f.get(n) ?? "").trim();
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const done = (value: Record<string, unknown> = {}): MutationResult<Record<string, unknown>> => { refresh(); return { ok: true, value }; };

export async function repoAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const g = await gate(); if (denied(g)) return g;
  const db = getPrisma(); const id = S(form, "repositoryId");
  try {
    switch (S(form, "intent")) {
      case "link": {
        const conn = connectionByName(S(form, "connection")); const owner = S(form, "owner"), name = S(form, "name");
        if (!conn || !NAME.test(owner) || !NAME.test(name)) return fail("validation", "Unknown connection or repository.");
        // Re-read the repository from GitHub (read-only GET) instead of trusting browser-supplied metadata.
        const info = await createGithubClient(conn, (url, init) => fetch(url, init)).getRepo(owner, name);
        const r = await linkRepository(db, { userId: g.userId, connection: conn.name, info, experienceId: S(form, "experienceId") || null });
        return r.ok ? done({ id: r.id }) : fail("validation", r.error);
      }
      case "configure": {
        const p = z.object({ branch: z.string().max(120).optional(), excludeGlobs: z.string().max(8000).optional(), subsystemMap: z.string().max(20000).optional(), disclosure: z.enum(["undecided", "allowed", "denied"]).optional(), status: z.enum(["linked", "paused", "excluded"]).optional() }).safeParse({ branch: S(form, "branch") || undefined, excludeGlobs: form.has("excludeGlobs") ? String(form.get("excludeGlobs")) : undefined, subsystemMap: form.has("subsystemMap") ? String(form.get("subsystemMap")) : undefined, disclosure: S(form, "disclosure") || undefined, status: S(form, "status") || undefined });
        if (!p.success) return fail("validation", "Invalid settings.");
        const exp = form.has("experienceId") ? (S(form, "experienceId") || null) : undefined;
        const r = await configureRepository(db, g.userId, id, { ...p.data, ...(exp !== undefined ? { experienceId: exp } : {}) });
        return r.ok ? done() : fail("validation", r.error);
      }
      case "consent": {
        const provider = S(form, "provider"); const grant = S(form, "grant") === "grant";
        if (grant && S(form, "acknowledge") !== "yes") return fail("validation", "Confirm that you understand what will be sent before granting a provider.");
        const r = await setProviderConsent(db, g.userId, id, provider, grant);
        return r.ok ? done() : fail("validation", r.error);
      }
      case "index": { const r = await startIndexing(db, g.userId, id); return r.ok ? done({ jobId: r.jobId, existing: r.existing }) : fail("validation", r.reason); }
      case "analyze": {
        const providers = form.getAll("providers").map(String).filter((p) => (PROVIDERS as readonly string[]).includes(p));
        const n = (k: string) => Number(S(form, k));
        const budget = { maxCalls: n("maxCalls"), maxInputTokens: n("maxInputTokens"), maxOutputTokens: n("maxOutputTokens"), maxCostUsd: n("maxCostUsd") };
        if (S(form, "acknowledge") !== "yes") return fail("validation", "Confirm that selected repository content may be sent to the chosen providers.");
        if (!providers.length) return fail("validation", "Choose at least one provider you have authorised for this repository.");
        if (Object.values(budget).some((v) => !Number.isFinite(v) || v <= 0)) return fail("validation", "Enter an explicit positive budget for calls, input tokens, output tokens and cost. There are no defaults.");
        const r = await startAnalysis(db, g.userId, id, providers, budget, form.getAll("subsystems").map(String).slice(0, 40));
        return r.ok ? done({ jobId: r.jobId, existing: r.existing }) : fail("validation", r.reason);
      }
      case "cancel": return (await cancelJob(db, g.userId, S(form, "jobId"))) ? done() : fail("not_found", "That job is not active.");
      case "retry": { const r = await retryJob(db, g.userId, S(form, "jobId")); return r.ok ? done({ jobId: r.jobId }) : fail("validation", r.reason); }
      case "disconnect": { const r = await disconnectRepository(db, g.userId, id); return r.ok ? done() : fail("not_found", "Repository not found."); }
      default: return fail("validation", "Unknown action.");
    }
  } catch (e) {
    return fail("unexpected", e instanceof Error && /GitHub|token|access/i.test(e.message) ? e.message.slice(0, 160) : "The request could not be completed.");
  }
}
