import path from "node:path";
import { describe, expect, it } from "vitest";
import { codexChildEnv, resolveCodexBinary, type CodexResolveDeps } from "./providers";

const J = (...p: string[]) => path.join(...p);
const fake = (platform: NodeJS.Platform, files: string[], dirs: Record<string, string[]> = {}, arch = "x64"): CodexResolveDeps => {
  const set = new Set(files.map((f) => path.normalize(f)));
  return { platform, arch, home: J("home", "u"), exists: (p) => set.has(path.normalize(p)), readdir: (p) => { const d = dirs[path.normalize(p)]; if (!d) throw new Error("ENOENT"); return d; } };
};
const NPM = J("C:", "Users", "u", "AppData", "Roaming", "npm");
const VENDORED = J(NPM, "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");

describe("resolveCodexBinary", () => {
  it("win32: never returns the extensionless npm shim or the .cmd launcher; uses the vendored native exe", () => {
    const d = fake("win32", [J(NPM, "codex"), J(NPM, "codex.cmd"), J(NPM, "codex.ps1"), VENDORED]);
    expect(resolveCodexBinary({ PATH: NPM }, d)).toBe(VENDORED);
  });
  it("win32: with only the shim and launchers it returns null instead of an unspawnable file", () => {
    expect(resolveCodexBinary({ PATH: NPM }, fake("win32", [J(NPM, "codex"), J(NPM, "codex.cmd")]))).toBeNull();
  });
  it("win32: prefers a codex.exe directly on PATH and splits PATH on semicolons", () => {
    const direct = J("D:", "tools", "codex.exe");
    expect(resolveCodexBinary({ PATH: `${J("C:", "nothing")};${J("D:", "tools")}` }, fake("win32", [direct, VENDORED]))).toBe(direct);
  });
  it("win32: finds the newest VS Code extension binary under bin/windows-x86_64", () => {
    const root = J("home", "u", ".vscode", "extensions");
    const newest = J(root, "openai.chatgpt-26.2.0-win32-x64", "bin", "windows-x86_64", "codex.exe");
    const d = fake("win32", [newest, J(root, "openai.chatgpt-26.1.0-win32-x64", "bin", "windows-x86_64", "codex.exe")], { [root]: ["openai.chatgpt-26.1.0-win32-x64", "openai.chatgpt-26.2.0-win32-x64", "other"] });
    expect(resolveCodexBinary({ PATH: "" }, d)).toBe(newest);
  });
  it("win32 arm64 uses the arm64 package and triple", () => {
    const arm = J(NPM, "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-arm64", "vendor", "aarch64-pc-windows-msvc", "bin", "codex.exe");
    expect(resolveCodexBinary({ PATH: NPM }, fake("win32", [arm], {}, "arm64"))).toBe(arm);
  });
  it("PROREZ_CODEX_BIN wins and must exist", () => {
    const bin = J("X", "codex.exe");
    expect(resolveCodexBinary({ PROREZ_CODEX_BIN: bin, PATH: NPM }, fake("win32", [bin, VENDORED]))).toBe(bin);
    expect(resolveCodexBinary({ PROREZ_CODEX_BIN: bin }, fake("win32", [VENDORED]))).toBeNull();
  });
  it("POSIX behaviour is unchanged: PATH `codex`, then the extension's bin/<os>-<arch>/codex", () => {
    const onPath = J("/usr", "local", "bin", "codex");
    expect(resolveCodexBinary({ PATH: J("/usr", "local", "bin") }, fake("linux", [onPath]))).toBe(onPath);
    const root = J("home", "u", ".vscode", "extensions"); const ext = J(root, "openai.chatgpt-1.0.0", "bin", "linux-x86_64", "codex");
    expect(resolveCodexBinary({ PATH: "" }, fake("linux", [ext], { [root]: ["openai.chatgpt-1.0.0"] }))).toBe(ext);
    expect(resolveCodexBinary({ PATH: "" }, fake("freebsd", []))).toBeNull();
  });
});

describe("codexChildEnv", () => {
  const app = { DATABASE_URL: "postgres://secret", OPENAI_API_KEY: "sk-secret", GEMINI_API_KEY: "g", PROREZ_GITHUB_PERSONAL_TOKEN: "t", SystemRoot: "C:Windows", USERPROFILE: "C:Users", APPDATA: "a", LOCALAPPDATA: "l", TEMP: "t", TMP: "t", HOME: "h" };
  it("win32 adds only profile and system variables, never an application secret", () => {
    const env = codexChildEnv(app, "win32", "fallback") as Record<string, string>;
    expect(Object.keys(env).sort()).toEqual(["APPDATA", "HOME", "LANG", "LOCALAPPDATA", "PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE"]);
    expect(JSON.stringify(env)).not.toMatch(/secret|sk-|postgres|token/i);
  });
  it("POSIX stays minimal and passes CODEX_HOME when set", () => {
    expect(Object.keys(codexChildEnv(app, "linux", "fb") as object).sort()).toEqual(["HOME", "LANG", "PATH"]);
    expect((codexChildEnv({ ...app, CODEX_HOME: "/c" }, "linux", "fb") as Record<string, string>).CODEX_HOME).toBe("/c");
  });
});
