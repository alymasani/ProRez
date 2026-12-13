/**
 * M20 job-identity binding. A session is bound to the provider-specific posting identity (provider, board token,
 * posting id: the same identity `detectAtsPosting` gives the job's observations), not to the ATS hostname: many
 * employers and jobs share job-boards.greenhouse.io. The extension may act only on URLs inside that posting's path
 * (the posting page and its /apply or /application sub-page) or Greenhouse's embedded form for that exact posting.
 */
import { detectAtsPosting } from "../jobs/url";
import type { Provider } from "./protocol";

export const WAVE1: readonly Provider[] = ["greenhouse", "lever", "ashby"];

export interface JobIdentity { provider: Provider; boardToken: string; postingId: string }
export interface Binding extends JobIdentity { origin: string; pathPrefix: string }

/** Identity of a page URL (posting page, application page, or Greenhouse embed), Wave 1 only. */
export function identityFromUrl(raw: string): Binding | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (url.hostname === "job-boards.greenhouse.io" || url.hostname === "boards.greenhouse.io") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "embed" && parts[1] === "job_app") {
      const board = (url.searchParams.get("for") ?? "").toLowerCase(), id = url.searchParams.get("token") ?? "";
      if (/^[a-z0-9][a-z0-9._-]{0,99}$/.test(board) && /^\d+$/.test(id)) return { provider: "greenhouse", boardToken: board, postingId: id, origin: url.origin, pathPrefix: "/embed/job_app" };
      return null;
    }
  }
  const ref = detectAtsPosting(url.href);
  if (!ref || !(WAVE1 as readonly string[]).includes(ref.provider)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const prefix = ref.provider === "greenhouse" ? `/${parts[0]}/jobs/${parts[2]}` : `/${parts[0]}/${parts[1]}`;
  return { provider: ref.provider as Provider, boardToken: ref.boardToken, postingId: ref.postingId, origin: url.origin, pathPrefix: prefix };
}

export const sameIdentity = (a: JobIdentity, b: JobIdentity) => a.provider === b.provider && a.boardToken.toLowerCase() === b.boardToken.toLowerCase() && a.postingId.toLowerCase() === b.postingId.toLowerCase();

/** Whether a URL is inside the bound posting (exact identity; another job on the same ATS host never matches). */
export function urlInBinding(raw: string, b: JobIdentity): boolean {
  const id = identityFromUrl(raw);
  return !!id && sameIdentity(id, b);
}
