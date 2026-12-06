/**
 * Identity discovery (M16D). Produces CANDIDATE aliases (names, emails, GitHub logins) from the local git config,
 * the authenticated login and repository author histories. Nothing is auto-confirmed: candidates are stored with
 * status "candidate" and only the owner can move them to "confirmed" or "rejected". Only confirmed entries count
 * toward attribution (see lib/profile). Multiple names, emails and accounts are supported.
 */
export type IdentityKind = "name" | "email" | "github";
export type IdentityStatus = "candidate" | "confirmed" | "rejected";
export interface Identity { kind: IdentityKind; value: string; status: IdentityStatus; source: string }

const norm = (k: IdentityKind, v: string) => (k === "name" ? v.trim().replace(/\s+/g, " ") : v.trim().toLowerCase());
const key = (i: Pick<Identity, "kind" | "value">) => `${i.kind}:${norm(i.kind, i.value).toLowerCase()}`;
const NOREPLY = /^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$/i;

export function parseIdentities(raw: unknown): Identity[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is Identity => !!x && typeof x === "object" && ["name", "email", "github"].includes((x as Identity).kind) && typeof (x as Identity).value === "string" && ["candidate", "confirmed", "rejected"].includes((x as Identity).status));
}

/** Merges new candidates into the stored list. Existing decisions (confirmed/rejected) are never overwritten. */
export function mergeCandidates(existing: readonly Identity[], found: readonly { kind: IdentityKind; value: string; source: string }[]): Identity[] {
  const out = [...existing];
  const seen = new Set(out.map(key));
  for (const f of found) {
    const value = norm(f.kind, f.value);
    if (!value || seen.has(key({ kind: f.kind, value }))) continue;
    seen.add(key({ kind: f.kind, value }));
    out.push({ kind: f.kind, value, status: "candidate", source: f.source });
    // A GitHub no-reply address also reveals the login.
    const m = f.kind === "email" ? NOREPLY.exec(value) : null;
    if (m && !seen.has(key({ kind: "github", value: m[1] }))) { seen.add(key({ kind: "github", value: m[1] })); out.push({ kind: "github", value: m[1].toLowerCase(), status: "candidate", source: `${f.source} (noreply)` }); }
  }
  return out;
}

export function decide(list: readonly Identity[], kind: IdentityKind, value: string, status: Exclude<IdentityStatus, "candidate">): Identity[] {
  const k = key({ kind, value });
  return list.map((i) => (key(i) === k ? { ...i, status } : i));
}

/** Local git config → candidates. `run` is injected (tests pass a stub; production uses execFile "git config --get"). */
export async function discoverLocal(run: (args: string[]) => Promise<string>): Promise<{ kind: IdentityKind; value: string; source: string }[]> {
  const out: { kind: IdentityKind; value: string; source: string }[] = [];
  for (const [k, kind] of [["user.name", "name"], ["user.email", "email"], ["github.user", "github"]] as const) {
    const v = (await run(["config", "--get", k]).catch(() => "")).trim();
    if (v) out.push({ kind, value: v, source: "local git config" });
  }
  return out;
}

export const fromLogin = (login: string) => [{ kind: "github" as const, value: login, source: "authenticated GitHub login" }];

/** Author history → candidates, ranked by commit count so the owner sees the likeliest aliases first. */
export function fromAuthorHistory(repoLabel: string, commits: readonly { authorLogin: string | null; authorName: string | null; authorEmail: string | null }[], knownLogin?: string) {
  const counts = new Map<string, { kind: IdentityKind; value: string; n: number }>();
  for (const c of commits) {
    if (knownLogin && c.authorLogin && c.authorLogin.toLowerCase() !== knownLogin.toLowerCase()) continue; // only the owner's own commits when the login is known
    for (const [kind, value] of [["github", c.authorLogin], ["name", c.authorName], ["email", c.authorEmail]] as const) {
      if (!value) continue;
      const k = key({ kind, value }); const cur = counts.get(k);
      counts.set(k, { kind, value, n: (cur?.n ?? 0) + 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.n - a.n).map((c) => ({ kind: c.kind, value: c.value, source: `author history of ${repoLabel} (${c.n} commits)` }));
}

export const confirmedIdentities = (list: readonly Identity[]) => list.filter((i) => i.status === "confirmed");
export function isOwnCommit(list: readonly Identity[], c: { authorLogin: string | null; authorName: string | null; authorEmail: string | null }): boolean {
  const conf = confirmedIdentities(list);
  const has = (kind: IdentityKind, v: string | null) => !!v && conf.some((i) => i.kind === kind && norm(kind, i.value).toLowerCase() === norm(kind, v).toLowerCase());
  return has("github", c.authorLogin) || has("email", c.authorEmail) || has("name", c.authorName);
}
