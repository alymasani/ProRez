import { describe, expect, it } from "vitest";
import { classify, createGithubClient, GithubError, type FetchLike } from "./client";
import { connectionByName, describeConnections, loadGithubConnections } from "./credentials";
import { grantAnalysis, mayAnalyse, mayDisclose, revokeAnalysis } from "./consent";
import { confirmedIdentities, decide, discoverLocal, fromAuthorHistory, fromLogin, isOwnCommit, mergeCandidates, parseIdentities } from "./identity";
import { containsSecret, isSensitivePath, redactSecrets, REDACTED } from "./secrets";

const FAKE = "github_pat_" + "A1b2C3d4E5".repeat(7);
const hdr = (h: Record<string, string> = {}) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

describe("credentials", () => {
  const env = { PROREZ_GITHUB_PERSONAL_TOKEN: "tok-personal-123456", PROREZ_GITHUB_ACMEORG_TOKEN: "tok-org-1234567", PROREZ_GITHUB_ACMEORG_OWNER: "acme", GITHUB_TOKEN: "publish-token-xyz" };
  it("loads multiple connections and never exposes the token when serialised", () => {
    const cs = loadGithubConnections(env);
    expect(cs.map((c) => c.name)).toEqual(["acmeorg", "personal"]);
    expect(JSON.stringify(cs)).not.toContain("tok-");
    expect(JSON.stringify(describeConnections(cs))).not.toContain("tok-");
    expect(connectionByName("personal", env)?.token).toBe("tok-personal-123456");
  });
  it("never reuses the M5 publishing token", () => {
    expect(loadGithubConnections({ GITHUB_TOKEN: "x-publish-token", PROREZ_GITHUB_PERSONAL_TOKEN: "x-publish-token" })).toEqual([]);
    expect(loadGithubConnections({ GITHUB_TOKEN: "only-publishing" })).toEqual([]);
  });
});

describe("client", () => {
  const conn = connectionByName("personal", { PROREZ_GITHUB_PERSONAL_TOKEN: "tok-personal-123456" })!;
  it("sends GET only, to api.github.com, with a bearer token", async () => {
    const calls: { url: string; method: string; auth: string }[] = [];
    const f: FetchLike = async (url, init) => { calls.push({ url, method: init.method, auth: init.headers.Authorization }); return { status: 200, headers: hdr(), json: async () => ({ id: 1, name: "r", owner: { login: "me" }, private: true, fork: false, archived: false, default_branch: "main" }), text: async () => "" }; };
    const r = await createGithubClient(conn, f).getRepo("me", "r");
    expect(r).toMatchObject({ owner: "me", visibility: "private", defaultBranch: "main" });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url.startsWith("https://api.github.com/")).toBe(true);
  });
  it("classifies failures", () => {
    expect(classify(401, hdr(), "").health).toBe("auth_failed");
    expect(classify(404, hdr(), "").health).toBe("not_found");
    expect(classify(403, hdr({ "x-ratelimit-remaining": "0" }), "").health).toBe("rate_limited");
    expect(classify(429, hdr({ "retry-after": "30" }), "").retryAfterSec).toBe(30);
    expect(classify(403, hdr(), "forbidden").health).toBe("access_revoked");
    expect(classify(500, hdr(), "").health).toBe("error");
  });
  it("throws a classified error and never includes the token in it", async () => {
    const f: FetchLike = async () => ({ status: 401, headers: hdr(), json: async () => ({}), text: async () => "bad" });
    const err = await createGithubClient(conn, f).login().catch((e) => e);
    expect(err).toBeInstanceOf(GithubError);
    expect(String(err.message)).not.toContain("tok-");
  });
});

describe("consent", () => {
  const priv = { visibility: "private", status: "linked", aiAuthorization: {}, disclosure: "undecided" };
  it("allows only local analysis by default, for private AND public repos, and blocks Gemini", () => {
    expect(mayAnalyse(priv, "local").allowed).toBe(true);
    expect(mayAnalyse(priv, "gemini").allowed).toBe(false);
    expect(mayAnalyse({ ...priv, visibility: "public" }, "gemini").allowed).toBe(false);
  });
  it("authorisation is per provider and revocable", () => {
    const g = grantAnalysis({}, "gemini", new Date("2026-12-05T00:00:00Z"));
    expect(mayAnalyse({ ...priv, aiAuthorization: g }, "gemini").allowed).toBe(true);
    expect(mayAnalyse({ ...priv, aiAuthorization: g }, "codex").allowed).toBe(false);
    expect(mayAnalyse({ ...priv, aiAuthorization: revokeAnalysis(g, "gemini") }, "gemini").allowed).toBe(false);
  });
  it("excluded/paused repositories block even a grant; analysis consent never implies disclosure", () => {
    const g = grantAnalysis({}, "gemini", new Date());
    expect(mayAnalyse({ ...priv, status: "excluded", aiAuthorization: g }, "gemini").allowed).toBe(false);
    expect(mayAnalyse({ ...priv, status: "paused", aiAuthorization: g }, "local").allowed).toBe(false);
    expect(mayDisclose({ ...priv, aiAuthorization: g } as never)).toBe(false);
    expect(mayDisclose({ disclosure: "allowed", status: "linked" })).toBe(true);
  });
  it("malformed stored authorisation is treated as none", () => {
    expect(mayAnalyse({ ...priv, aiAuthorization: ["gemini"] }, "gemini").allowed).toBe(false);
    expect(mayAnalyse({ ...priv, aiAuthorization: null }, "gemini").allowed).toBe(false);
  });
});

describe("secret filter", () => {
  it("detects and redacts credentials, keeps clean lines", () => {
    const text = `const a = 1;\nconst t = "${FAKE}";\nok`;
    expect(containsSecret(text)).toBe(true);
    const r = redactSecrets(text);
    expect(r.text).toBe(`const a = 1;\n${REDACTED}\nok`);
    expect(r.redactedLines).toBe(1);
    expect(r.text).not.toContain(FAKE);
  });
  it("redacts ProRez's own known values and flags sensitive paths", () => {
    expect(redactSecrets("x = my-own-secret-value-9999", ["my-own-secret-value-9999"]).redactedLines).toBe(1);
    for (const p of [".env", "config/.env.production", "deploy/key.pem", "home/.npmrc"]) expect(isSensitivePath(p), p).toBe(true);
    for (const p of [".env.example", "src/index.ts", "README.md"]) expect(isSensitivePath(p), p).toBe(false);
  });
});

describe("identity discovery", () => {
  it("builds candidates only, never confirmed; merges without overwriting decisions", async () => {
    const local = await discoverLocal(async ([, , k]) => ({ "user.name": "Alex Doe", "user.email": "12345+alexd@users.noreply.github.com" } as Record<string, string>)[k] ?? "");
    let list = mergeCandidates([], [...local, ...fromLogin("alexd")]);
    expect(list.every((i) => i.status === "candidate")).toBe(true);
    expect(list.filter((i) => i.kind === "github")).toHaveLength(1); // noreply login de-duplicated with authenticated login
    expect(confirmedIdentities(list)).toHaveLength(0);
    list = decide(list, "email", "12345+alexd@users.noreply.github.com", "confirmed");
    list = decide(list, "name", "Alex Doe", "rejected");
    const again = mergeCandidates(list, [{ kind: "name", value: "alex  doe", source: "x" }, { kind: "name", value: "A. Doe", source: "history" }]);
    expect(again.find((i) => i.value === "Alex Doe")?.status).toBe("rejected");
    expect(again.find((i) => i.value === "A. Doe")?.status).toBe("candidate");
  });
  it("supports multiple confirmed identities and attributes commits only via confirmed ones", () => {
    let list = mergeCandidates([], [{ kind: "email", value: "a@work.com", source: "h" }, { kind: "email", value: "a@home.com", source: "h" }, { kind: "github", value: "alexd", source: "h" }]);
    const c = { authorLogin: null, authorName: "Someone", authorEmail: "a@work.com" };
    expect(isOwnCommit(list, c)).toBe(false); // candidate does not count
    list = decide(decide(list, "email", "A@work.com", "confirmed"), "email", "a@home.com", "confirmed");
    expect(isOwnCommit(list, c)).toBe(true);
    expect(isOwnCommit(list, { authorLogin: null, authorName: null, authorEmail: "a@home.com" })).toBe(true);
    expect(isOwnCommit(list, { authorLogin: "stranger", authorName: "S", authorEmail: "s@x.com" })).toBe(false);
  });
  it("ranks author-history candidates by frequency and parses stored JSON defensively", () => {
    const h = fromAuthorHistory("me/r", [{ authorLogin: "alexd", authorName: "Alex", authorEmail: "a@x.com" }, { authorLogin: "alexd", authorName: "Alex", authorEmail: "b@x.com" }]);
    expect(h[0].value === "alexd" || h[0].value === "Alex").toBe(true);
    expect(parseIdentities("garbage")).toEqual([]);
    expect(parseIdentities([{ kind: "name", value: "A", status: "confirmed", source: "s" }, { kind: "bad" }])).toHaveLength(1);
  });
});
