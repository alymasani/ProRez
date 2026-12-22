import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { jobKeyboard } from "../telegram/job-actions";
import { callbackSecret, isQuickApplyData, packageCallback, parseQuickApplyCallback, planCallback, startCallback, REVISION_BOUND } from "./callbacks";
import { defaultLetterMode, quickApplyEnabled, quickApplyPrefs } from "./config";
import { packageKeyboard, planKeyboard, planText, progressText, readyText } from "./messages";
import { eligibilityConcerns, letterRequested } from "./preflight";
import { classifyFailure, safeHttps, type PackageView } from "./service";

const secret = callbackSecret({ PROREZ_QUICK_APPLY_SECRET: "a-test-secret-of-sufficient-length" })!;

describe("callbacks", () => {
  it("round-trips signed package actions within Telegram's 64-byte limit", () => {
    const id = randomUUID();
    for (const action of ["status", "approve", "cancel", "retry", "regenerate", "regenerate_confirm", "documents", "open_employer", "desktop", "submitted", "submitted_confirm"] as const) {
      const data = packageCallback(action, id, 1234, secret);
      expect(data.length).toBeLessThanOrEqual(64);
      expect(parseQuickApplyCallback(data, secret)).toEqual({ kind: "package", action, packageId: id, revision: 1234 });
    }
  });
  it("rejects tampered, re-targeted, unsigned and wrong-key payloads", () => {
    const id = randomUUID(), other = randomUUID();
    const data = packageCallback("approve", id, 3, secret);
    expect(parseQuickApplyCallback(data.replace(":3:", ":4:"), secret)).toBeNull(); // revision edited
    expect(parseQuickApplyCallback(data.replace(id.replaceAll("-", ""), other.replaceAll("-", "")), secret)).toBeNull(); // package edited
    expect(parseQuickApplyCallback(`Pc${data.slice(2)}`, secret)).toBeNull(); // action edited
    expect(parseQuickApplyCallback(data, null)).toBeNull();
    expect(parseQuickApplyCallback(data, callbackSecret({ PROREZ_QUICK_APPLY_SECRET: "another-secret-entirely-1234" }))).toBeNull();
    expect(parseQuickApplyCallback(`${data}x`, secret)).toBeNull();
    expect(parseQuickApplyCallback(undefined, secret)).toBeNull();
  });
  it("parses alert-scoped plan/start buttons and keeps job buttons separate", () => {
    const o = randomUUID();
    expect(parseQuickApplyCallback(planCallback(o), secret)).toEqual({ kind: "plan", outboxId: o });
    expect(parseQuickApplyCallback(startCallback(o, true, false), secret)).toEqual({ kind: "start", outboxId: o, letter: true, reuse: false });
    expect(parseQuickApplyCallback(startCallback(o, false, true), secret)).toEqual({ kind: "start", outboxId: o, letter: false, reuse: true });
    expect(isQuickApplyData(`s:${o}`)).toBe(false);
    expect(isQuickApplyData(planCallback(o))).toBe(true);
    expect(isQuickApplyData(packageCallback("status", o, 1, secret))).toBe(true);
  });
  it("derives a key from the bot token without exposing it, and binds the dangerous actions to a revision", () => {
    const a = callbackSecret({ TELEGRAM_BOT_TOKEN: "123:abc" })!;
    expect(a.toString("hex")).not.toContain("abc");
    expect(callbackSecret({})).toBeNull();
    expect([...REVISION_BOUND].sort()).toEqual(["approve", "documents", "m21_approve", "m21_needs_improvement", "regenerate_confirm", "submitted_confirm"]);
  });
});

describe("config", () => {
  const saved = process.env.PROREZ_QUICK_APPLY;
  afterEach(() => { if (saved === undefined) delete process.env.PROREZ_QUICK_APPLY; else process.env.PROREZ_QUICK_APPLY = saved; });
  it("is off by default", () => {
    expect(quickApplyEnabled({})).toBe(false);
    expect(quickApplyEnabled({ PROREZ_QUICK_APPLY: "on" })).toBe(true);
  });
  it("defaults are safe and malformed preferences fall back", () => {
    expect(quickApplyPrefs({})).toEqual({ defaultLetterMode: "auto", sendDocuments: false, waitForCritique: true, maxConcurrent: 3, dailyLimit: null, respectQuietHours: false, notifyBlockers: false });
    expect(quickApplyPrefs({ quickApply: { sendDocuments: "yes" } }).sendDocuments).toBe(false);
    expect(defaultLetterMode(quickApplyPrefs({}), true)).toBe("with_letter");
    expect(defaultLetterMode(quickApplyPrefs({}), false)).toBe("resume_only");
    expect(defaultLetterMode(quickApplyPrefs({ quickApply: { defaultLetterMode: "with_letter" } }), false)).toBe("with_letter");
  });
  it("alert keyboard keeps the existing buttons and adds Quick Apply only when enabled", () => {
    const o = randomUUID();
    const off = jobKeyboard(o, { id: "j1", postingUrl: "https://jobs.example.com/1" }, "https://prorez.example.com", false);
    const on = jobKeyboard(o, { id: "j1", postingUrl: "https://jobs.example.com/1" }, "https://prorez.example.com", true);
    expect(JSON.stringify(off)).not.toContain("Quick Apply");
    expect(on.inline_keyboard[0][0]).toEqual({ text: "⚡ Quick Apply (prepare package)", callback_data: `q:${o}` });
    expect(on.inline_keyboard.slice(1)).toEqual([[{ text: "View job", url: "https://prorez.example.com/jobs/j1" }, { text: "Apply ↗ (employer site)", url: "https://jobs.example.com/1" }], off.inline_keyboard[1]]);
  });
});

describe("preflight", () => {
  it("quotes eligibility wording and never invents it", () => {
    const c = eligibilityConcerns("You must be legally eligible to work in Canada. Candidates must be currently enrolled in a co-op program. This is a 16-month internship. Must be located in Ontario.");
    expect(c.map((x) => x.id)).toEqual(["work_authorization", "enrolment", "term_length", "location"]);
    expect(c[0].quote).toMatch(/legally eligible to work in Canada/);
    expect(eligibilityConcerns("Build data pipelines in Python.")).toEqual([]);
  });
  it("detects explicit cover-letter requests", () => {
    expect(letterRequested("Please include a cover letter with your application.")).toBe(true);
    expect(letterRequested("A cover letter is required.")).toBe(true);
    expect(letterRequested("We use Python.")).toBe(false);
  });
  it("classifies provider failures without retrying usage limits", () => {
    expect(classifyFailure("Codex usage limit reached; try again in 2 hours")).toBe("usage_limit");
    expect(classifyFailure("HTTP 429 Too Many Requests")).toBe("usage_limit");
    expect(classifyFailure("Cancelled.")).toBe("cancelled");
    expect(classifyFailure("The job description changed while generation was queued.")).toBe("inputs_changed");
    expect(classifyFailure("schema mismatch")).toBe("other");
    expect(safeHttps("http://x.example.com")).toBeNull();
    expect(safeHttps("https://u:p@x.example.com")).toBeNull();
  });
});

function view(over: Partial<PackageView> & { status?: string } = {}): PackageView {
  const pkg = { id: randomUUID(), status: over.status ?? "review_ready", revision: 2, letterMode: "with_letter", error: null } as unknown as PackageView["package"];
  return {
    package: pkg, job: { id: "j1", title: "Data Intern", company: "Acme", locations: "Calgary AB", applicationUrl: "https://jobs.example.com/1" },
    stages: [
      { id: "resume", label: "Résumé", status: "succeeded", detail: "v3", runId: "r1" },
      { id: "review", label: "ATS + hiring-manager review", status: "succeeded", detail: null, runId: "r2" },
      { id: "letter", label: "Cover letter", status: "failed", detail: "Codex usage limit reached", runId: "r3" },
      { id: "letter_review", label: "Cover letter review", status: "pending", detail: null, runId: null },
    ],
    resume: { id: "res-1", version: "3", approved: false, hash: "h" }, letter: null,
    scores: { qualification: 48, qualificationStatus: "assessed", hiring: 71, verdict: "ready_after_fixes", letter: null, current: true },
    blocking: [], warnings: [], risks: ["Kubernetes (not shown)"], submitted: false, ...over,
  };
}

describe("messages", () => {
  it("labels scores as internal estimates and shows partial packages honestly", () => {
    const t = readyText(view());
    expect(t).toMatch(/internal estimate — not the employer's ATS ranking or a hiring probability/);
    expect(t).toMatch(/Qualification match \(provisional, full posting\): 48%/);
    expect(t).not.toMatch(/ATS \(deterministic\)/); // older reviews without a deterministic score: no line, never a substitute
    const withAts = readyText(view({ scores: { qualification: 48, qualificationStatus: "assessed", hiring: 71, verdict: "ready_after_fixes", letter: null, current: true, ats: 88, utilization: 0.81 } }));
    expect(withAts).toMatch(/ATS \(deterministic\): 88%/);
    expect(withAts).toMatch(/Evidence utilization: 81% of what your record supports/);
    expect(t).toMatch(/Hiring-manager review: 71% — verdict: ready after fixes/);
    expect(t).toMatch(/Failed steps: cover letter/);
    expect(t).toMatch(/Nothing has been sent to the employer/);
    expect(t).not.toMatch(/\d+% complete|minutes? (?:left|remaining)/);
  });
  it("never shows a stale score as current", () => {
    const t = readyText(view({ scores: { qualification: 90, qualificationStatus: "assessed", hiring: 90, verdict: "ready", letter: null, current: false } }));
    expect(t).toMatch(/Not assessed for this version yet/);
    expect(t).not.toMatch(/90%/);
  });
  it("progress lists stages without invented percentages", () => {
    const t = progressText(view({ status: "preparing" }));
    expect(t).toMatch(/^Preparing application package/);
    expect(t).toMatch(/• Résumé: complete \(v3\)/);
    expect(t).toMatch(/• Cover letter: failed/);
    expect(t).toMatch(/Failure: Codex usage limit reached/);
    expect(t).not.toMatch(/%/);
  });
  it("offers state-appropriate, signed, revision-bound actions", () => {
    const v = view();
    const k = packageKeyboard(v, secret, "https://prorez.example.com/jobs/j1/apply");
    const labels = k.inline_keyboard.flat().map((b) => b.text);
    expect(labels).toEqual(["Review in ProRez", "Approve package", "Send PDFs here", "Retry failed step", "Continue on desktop", "Regenerate…"]);
    for (const b of k.inline_keyboard.flat()) if ("callback_data" in b) expect(parseQuickApplyCallback(b.callback_data, secret)).toMatchObject({ kind: "package", packageId: v.package.id, revision: 2 });
    const approved = packageKeyboard(view({ status: "approved" }), secret, null).inline_keyboard.flat().map((b) => b.text);
    expect(approved).toContain("I submitted it");
    expect(approved).not.toContain("Approve package");
  });
  it("plan explains what will happen before any generation", () => {
    const t = planText({ title: "Data Intern", company: "Acme", defaultMode: "resume_only", letterRequested: true, concerns: [{ id: "work_authorization", label: "Work authorization", quote: "legally eligible to work in Canada" }], draftVersion: "2", model: "gpt-6.2-sol (medium)" });
    expect(t).toMatch(/ProRez never submits anything/);
    expect(t).toMatch(/The posting asks for a cover letter/);
    expect(t).toMatch(/résumé v2/);
    const k = planKeyboard(randomUUID(), "resume_only", true);
    expect(k.inline_keyboard[0][0].text).toBe("★ Résumé only");
    expect(k.inline_keyboard[1][0].text).toBe("Reuse existing résumé draft");
  });
});
