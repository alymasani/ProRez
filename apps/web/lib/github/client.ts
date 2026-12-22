/**
 * Read-only GitHub REST client (M16D). GET only; the token is sent solely to api.github.com; fetch is injected so
 * tests never touch the network. Errors are classified into the states stored in `repositories.health`.
 */
import type { GithubConnection } from "./credentials";

export type GithubHealth = "ok" | "auth_failed" | "rate_limited" | "not_found" | "access_revoked" | "error";
export class GithubError extends Error {
  constructor(readonly health: Exclude<GithubHealth, "ok">, readonly status: number, message: string, readonly retryAfterSec: number | null = null) { super(message); }
}

export type FetchLike = (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{ status: number; headers: { get(n: string): string | null }; json(): Promise<unknown>; text(): Promise<string> }>;
const API = "https://api.github.com";

export interface RepoInfo { id: number; owner: string; name: string; visibility: "public" | "private" | "internal"; isFork: boolean; isArchived: boolean; defaultBranch: string | null; pushedAt?: string | null; size?: number }
export interface CommitInfo { sha: string; authorLogin: string | null; authorName: string | null; authorEmail: string | null; date: string | null; message: string }

export function classify(status: number, headers: { get(n: string): string | null }, body: string): GithubError {
  const remaining = headers.get("x-ratelimit-remaining");
  const retry = Number(headers.get("retry-after")) || null;
  if (status === 429 || (status === 403 && (remaining === "0" || /rate limit/i.test(body)))) return new GithubError("rate_limited", status, "GitHub rate limit reached.", retry);
  if (status === 401) return new GithubError("auth_failed", status, "The GitHub token was rejected (expired or revoked).");
  if (status === 403) return new GithubError("access_revoked", status, "The token no longer has access to this resource.");
  if (status === 404) return new GithubError("not_found", status, "Not found, or the token cannot see it.");
  return new GithubError("error", status, `GitHub returned ${status}.`);
}

export function createGithubClient(conn: GithubConnection, fetchImpl: FetchLike) {
  async function get<T>(path: string): Promise<T> {
    if (!path.startsWith("/")) throw new Error("path must start with /");
    const res = await fetchImpl(`${API}${path}`, { method: "GET", headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${conn.token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "prorez-readonly" } });
    if (res.status >= 200 && res.status < 300) return (await res.json()) as T;
    throw classify(res.status, res.headers, await res.text().catch(() => ""));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const repo = (r: any): RepoInfo => ({ id: r.id, owner: r.owner?.login, name: r.name, visibility: r.visibility ?? (r.private ? "private" : "public"), isFork: !!r.fork, isArchived: !!r.archived, defaultBranch: r.default_branch ?? null, pushedAt: r.pushed_at ?? null, size: typeof r.size === "number" ? r.size : undefined });
  const seg = encodeURIComponent;
  const repoPath = (o: string, n: string) => `/repos/${seg(o)}/${seg(n)}`;
  return {
    /** Immutable head of a branch: commit sha and root tree sha. */
    getBranch: async (o: string, n: string, branch: string) => { const r = await get<{ sha: string; commit?: { tree?: { sha?: string } } }>(`${repoPath(o, n)}/commits/${seg(branch)}`); return { sha: r.sha, treeSha: r.commit?.tree?.sha ?? "" }; },
    /** Recursive tree of one tree sha. Only regular blobs are returned (no symlinks or submodules). */
    getTree: async (o: string, n: string, treeSha: string) => {
      const r = await get<{ truncated?: boolean; tree?: { path: string; type: string; mode: string; sha: string; size?: number }[] }>(`${repoPath(o, n)}/git/trees/${seg(treeSha)}?recursive=1`);
      return { truncated: !!r.truncated, entries: (r.tree ?? []).filter((t) => t.type === "blob" && t.mode !== "120000").map((t) => ({ path: t.path, blobSha: t.sha, size: t.size ?? 0 })) };
    },
    /** Blob text (utf8). Content is untrusted data; it is never executed. */
    getBlob: async (o: string, n: string, sha: string): Promise<string | null> => { const r = await get<{ content?: string; encoding?: string }>(`${repoPath(o, n)}/git/blobs/${seg(sha)}`); return r.encoding === "base64" && typeof r.content === "string" ? Buffer.from(r.content, "base64").toString("utf8") : null; },
    /** Pull requests (any state), newest first. Author login and merge state only. */
    listPulls: async (o: string, n: string, opts: { page?: number; perPage?: number } = {}) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (await get<Record<string, any>[]>(`${repoPath(o, n)}/pulls?state=all&sort=updated&direction=desc&per_page=${Math.min(100, opts.perPage ?? 50)}&page=${opts.page ?? 1}`)).map((p) => ({ number: Number(p.number), authorLogin: (p.user?.login ?? null) as string | null, merged: !!p.merged_at, title: String(p.title ?? "").slice(0, 200) })),
    /** Logins that reviewed one pull request. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listReviewers: async (o: string, n: string, pull: number) => [...new Set((await get<Record<string, any>[]>(`${repoPath(o, n)}/pulls/${pull}/reviews?per_page=100`)).map((r) => String(r.user?.login ?? "")).filter(Boolean))],
    login: async () => (await get<{ login: string }>("/user")).login,
    listRepos: async (page = 1) => (await get<unknown[]>(`/user/repos?per_page=100&page=${page}&affiliation=owner,collaborator,organization_member&sort=pushed`)).map(repo),
    getRepo: async (owner: string, name: string) => repo(await get(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`)),
    /** Repositories where `login` authored pull requests (finds contributions to repositories the owner is not a collaborator on). */
    searchPullRequestRepos: async (login: string, page = 1) => {
      if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new Error("invalid login");
      const r = await get<{ total_count?: number; items?: { repository_url?: string }[] }>(`/search/issues?q=${encodeURIComponent(`author:${login} type:pr`)}&per_page=100&page=${page}`);
      const names = (r.items ?? []).map((i) => /\/repos\/([^/]+)\/([^/]+)$/.exec(i.repository_url ?? "")).filter((m): m is RegExpExecArray => !!m).map((m) => ({ owner: decodeURIComponent(m[1]), name: decodeURIComponent(m[2]) }));
      return { total: r.total_count ?? names.length, repos: names };
    },
    listCommits: async (owner: string, name: string, opts: { branch?: string; author?: string; page?: number; path?: string; perPage?: number; since?: string } = {}): Promise<CommitInfo[]> => {
      const q = new URLSearchParams({ per_page: String(Math.min(100, opts.perPage ?? 100)), page: String(opts.page ?? 1) });
      if (opts.since) q.set("since", opts.since);
      if (opts.path) q.set("path", opts.path);
      if (opts.branch) q.set("sha", opts.branch);
      if (opts.author) q.set("author", opts.author);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (await get<Record<string, any>[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits?${q}`)).map((c) => ({
        sha: c.sha, authorLogin: c.author?.login ?? null, authorName: c.commit?.author?.name ?? null, authorEmail: c.commit?.author?.email ?? null, date: c.commit?.author?.date ?? null, message: String(c.commit?.message ?? "").split("\n")[0].slice(0, 200),
      }));
    },
  };
}
