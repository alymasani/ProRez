/** Maps submitted form fields to the 13 M16G review actions (no parallel review system). Pure and unit-tested; the server action only authenticates and calls `reviewContribution`. */
import { z } from "zod";
import type { Action } from "./lifecycle";
import { CONTRIBUTION_KINDS } from "./ownership";

interface FormLike { get(name: string): FormDataEntryValue | null; getAll(name: string): FormDataEntryValue[] }
const str = (f: FormLike, n: string) => String(f.get(n) ?? "").trim();
const uuid = z.uuid();
const STATUS = ["implemented", "tested", "experimental", "planned", "abandoned", "unknown"] as const;

export const REVIEW_INTENTS = ["approve_claims", "reject_claims", "approve", "reject", "reopen", "confirm_ownership", "correct", "add_context", "set_disclosure", "supersede", "mark_stale", "resolve_stale", "revoke"] as const;

export function parseReviewForm(f: FormLike): { ok: true; contributionId: string; action: Action } | { ok: false; error: string } {
  const contributionId = str(f, "contributionId");
  if (!uuid.safeParse(contributionId).success) return { ok: false, error: "Missing contribution." };
  const intent = str(f, "intent"); const reason = str(f, "reason").slice(0, 300);
  const ok = (action: Action) => ({ ok: true as const, contributionId, action });
  switch (intent) {
    case "approve_claims": case "reject_claims": {
      const ids = f.getAll("claimId").map(String).filter((x) => uuid.safeParse(x).success);
      if (!ids.length) return { ok: false, error: "Select at least one claim." };
      return ok(intent === "approve_claims" ? { type: "approve_claims", claimIds: ids } : { type: "reject_claims", claimIds: ids, reason: reason || "rejected by owner" });
    }
    case "approve": case "reopen": return ok({ type: intent });
    case "reject": return ok({ type: "reject", reason: reason || "rejected by owner" });
    case "revoke": return ok({ type: "revoke", reason: reason || "revoked by owner" });
    case "mark_stale": return ok({ type: "mark_stale", reason: reason || "marked outdated by owner" });
    case "confirm_ownership": {
      const kind = str(f, "kind");
      if (!(CONTRIBUTION_KINDS as readonly string[]).includes(kind)) return { ok: false, error: "Choose your role." };
      return ok({ type: "confirm_ownership", kind: kind as (typeof CONTRIBUTION_KINDS)[number], note: str(f, "note").slice(0, 600) });
    }
    case "correct": {
      const fields: Extract<Action, { type: "correct" }>["fields"] = {};
      for (const k of ["problem", "implementation", "mechanism", "outcome", "validation"] as const) if (f.get(k) !== null && str(f, `${k}Changed`) === "1") fields[k] = str(f, k) || null;
      if (str(f, "title")) fields.title = str(f, "title");
      const st = str(f, "implementationStatus"); if (st) { if (!(STATUS as readonly string[]).includes(st)) return { ok: false, error: "Invalid status." }; fields.implementationStatus = st as (typeof STATUS)[number]; }
      if (str(f, "limitations")) fields.limitations = str(f, "limitations").split("\n").map((x) => x.trim()).filter(Boolean);
      return ok({ type: "correct", fields, reason: reason || "owner correction" });
    }
    case "add_context": return ok({ type: "add_context", text: str(f, "text").slice(0, 800) });
    case "set_disclosure": { const d = str(f, "disclosure"); if (!["public", "confidential", "redacted"].includes(d)) return { ok: false, error: "Invalid disclosure." }; return ok({ type: "set_disclosure", disclosure: d as "public" | "confidential" | "redacted" }); }
    case "supersede": { const by = str(f, "byId"); if (by !== "(owner)" && !uuid.safeParse(by).success) return { ok: false, error: "Choose the contribution that replaces this one." }; return ok({ type: "supersede", byId: by, reason: reason || "duplicate" }); }
    case "resolve_stale": { const r = str(f, "resolution"); if (!["keep_historical", "re_review", "supersede"].includes(r)) return { ok: false, error: "Choose a resolution." }; return ok({ type: "resolve_stale", resolution: r as "keep_historical" | "re_review" | "supersede" }); }
    default: return { ok: false, error: "Unknown action." };
  }
}

/** Bulk mode: only factual claim decisions and quality labels. Ownership, disclosure and approval of the contribution are never bulk operations. */
export const BULK_INTENTS = ["approve_claims", "reject", "classify"] as const;
export function parseBulkForm(f: FormLike): { ok: true; intent: (typeof BULK_INTENTS)[number]; ids: string[]; label?: string } | { ok: false; error: string } {
  const intent = str(f, "bulkIntent") as (typeof BULK_INTENTS)[number];
  if (!BULK_INTENTS.includes(intent)) return { ok: false, error: "That action cannot be applied in bulk. Ownership, confidentiality and final approval are decided one item at a time." };
  const ids = [...new Set(f.getAll("select").map(String).filter((x) => uuid.safeParse(x).success))].slice(0, 100);
  if (!ids.length) return { ok: false, error: "Select at least one item." };
  return { ok: true, intent, ids, label: str(f, "label") || undefined };
}
