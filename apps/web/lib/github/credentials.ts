/**
 * GitHub credential loading (M16D). Dedicated fine-grained READ-ONLY tokens, separate from the M5 publishing
 * integration (which uses GITHUB_TOKEN / GH_TOKEN and is never read here).
 *
 * Environment (names only; values live in .env.* files that are git-ignored):
 *   PROREZ_GITHUB_<NAME>_TOKEN   one per connection, e.g. PROREZ_GITHUB_PERSONAL_TOKEN, PROREZ_GITHUB_ACMEORG_TOKEN
 *   PROREZ_GITHUB_<NAME>_OWNER   optional: the account/org the token is scoped to (informational)
 * The connection name is lower-cased ("personal"); `repositories.connection` stores it, never the token.
 */
export interface GithubConnection {
  name: string;
  owner: string | null;
  /** Never serialise, log or return to the browser. */
  readonly token: string;
}

const KEY = /^PROREZ_GITHUB_([A-Z0-9]+)_TOKEN$/;
const FORBIDDEN_FALLBACKS = ["GITHUB_TOKEN", "GH_TOKEN"];

export function loadGithubConnections(env: Readonly<Record<string, string | undefined>> = process.env): GithubConnection[] {
  const out: GithubConnection[] = [];
  for (const [k, v] of Object.entries(env)) {
    const m = KEY.exec(k);
    if (!m || !v?.trim()) continue;
    const name = m[1].toLowerCase();
    // The M5 publishing token must never be reused as a read connection.
    if (FORBIDDEN_FALLBACKS.some((f) => env[f] && env[f] === v)) continue;
    out.push(Object.defineProperty({ name, owner: env[`PROREZ_GITHUB_${m[1]}_OWNER`]?.trim() || null } as GithubConnection, "token", { value: v.trim(), enumerable: false }));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function connectionByName(name: string, env?: Readonly<Record<string, string | undefined>>): GithubConnection | null {
  return loadGithubConnections(env).find((c) => c.name === name) ?? null;
}

/** Safe to show to the owner: names and scope only. */
export const describeConnections = (cs: readonly GithubConnection[]) => cs.map((c) => ({ name: c.name, owner: c.owner, configured: true }));
