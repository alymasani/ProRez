/** Git authorship hints for the pilot evaluation. Paths cited by the model are repository-root relative, so the pathspec must be anchored at the repository top: a plain pathspec resolves against the current directory and silently matches nothing when the app lives in a subdirectory (apps/web). */
export const authorLogArgs = (rev: string, repoPath: string): string[] => ["log", "--format=%an", rev, "--", `:(top)${repoPath}`];
export function countAuthors(logOutput: string | null): [string, number][] {
  const n = new Map<string, number>();
  for (const x of (logOutput ?? "").split("\n").filter(Boolean)) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n];
}
