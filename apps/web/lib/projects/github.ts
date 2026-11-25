/**
 * GitHub access through the official `gh` CLI and the owner's existing OAuth
 * login (keyring). No tokens are read, stored, logged or embedded in remote
 * URLs: pushes use `gh auth git-credential` as git's credential helper.
 */
import { runProcess, type RunProcess } from "./process";

export interface GitHub {
  whoami(): Promise<string | null>;
  canPublishTo(owner: string, login: string): Promise<boolean>;
  repoExists(owner: string, name: string): Promise<boolean>;
  createRepo(owner: string, name: string, visibility: "private" | "public", description: string): Promise<string>;
  push(dir: string, owner: string, name: string, commit: string): Promise<void>;
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

export function ghCli(opts: { gh?: string; run?: RunProcess } = {}): GitHub {
  const gh = opts.gh ?? "/opt/homebrew/bin/gh";
  const run = opts.run ?? runProcess;
  const env = { HOME: process.env.HOME ?? "", USER: process.env.USER ?? "", PATH: "/usr/bin:/bin:/opt/homebrew/bin", GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" };
  const call = (args: string[], cwd?: string) => run(gh, args, { env, cwd, timeoutMs: 120_000 });
  return {
    async whoami() {
      const r = await call(["api", "user", "--jq", ".login"]);
      return r.code === 0 && NAME.test(r.stdout.trim()) ? r.stdout.trim() : null;
    },
    async canPublishTo(owner, login) {
      if (!NAME.test(owner)) return false;
      if (owner.toLowerCase() === login.toLowerCase()) return true;
      const r = await call(["api", `user/memberships/orgs/${owner}`, "--jq", ".role + \" \" + .state"]);
      return r.code === 0 && r.stdout.trim() === "admin active";
    },
    async repoExists(owner, name) {
      if (!NAME.test(owner) || !REPO.test(name)) throw new Error("Invalid repository name.");
      const r = await call(["api", `repos/${owner}/${name}`, "--jq", ".full_name"]);
      if (r.code === 0) return true;
      if (/HTTP 404|Not Found/i.test(r.stderr + r.stdout)) return false;
      throw new Error(`GitHub lookup failed: ${(r.stderr || r.stdout).slice(-200)}`);
    },
    async createRepo(owner, name, visibility, description) {
      if (!NAME.test(owner) || !REPO.test(name)) throw new Error("Invalid repository name.");
      const r = await call(["repo", "create", `${owner}/${name}`, visibility === "public" ? "--public" : "--private", "--description", description.slice(0, 340), "--disable-wiki"]);
      if (r.code !== 0) throw new Error(`Repository creation failed: ${(r.stderr || r.stdout).slice(-300)}`);
      return `https://github.com/${owner}/${name}`;
    },
    async push(dir, owner, name, commit) {
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid commit.");
      const git = (args: string[]) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", "-c", `credential.helper=!${gh} auth git-credential`, ...args], { cwd: dir, env, timeoutMs: 300_000 });
      const r = await git(["push", `https://github.com/${owner}/${name}.git`, `${commit}:refs/heads/main`]);
      if (r.code !== 0) throw new Error(`Push failed: ${r.stderr.replace(/https:\/\/[^@\s]+@/g, "https://***@").slice(-300)}`);
    },
  };
}
