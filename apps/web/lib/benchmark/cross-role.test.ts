/**
 * Offline readiness for the cross-role architecture experiment (no model calls): a scripted provider stands in for the model.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { intelConfigFromEnv, modelFor, pageFillFromEnv } from "../intelligence/config";
import { applyEligibility } from "../intelligence/eligibility";
import { freshResumeOutputSchema } from "../intelligence/fresh-generation";
import { contentHash, type ResumeContent } from "../studio/content";
import type { Evidence, EvidenceExperience } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import type { StudioProvider } from "../studio/providers";
import { sampleEvidence } from "../studio/test-fixtures";
import { availableUnits, captureAts, captureDirect, captureLeanWriter, cappedStep, crossSteps, leanWriterBound, runCross, scriptedProvider, writeCrossPackets, type CrossEnv } from "./cross-role";
import { evidenceSourceText } from "./m16j";

const acc = (id: string, text: string) => ({ id, text, verification: "verified" as const, note: "", archived: false, position: 0 });
const ID = (n: number, p = "f") => `${p}3000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM_ENTRY = ID(2);
const proj = (id: string, title: string, description: string, accs: ReturnType<typeof acc>[]): EvidenceExperience => ({
  id, kind: "project", title, organization: null, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description, technologies: ["C", "FreeRTOS"], source: "imported", accomplishments: accs,
});
function snapshot(): Evidence {
  const ev = sampleEvidence();
  ev.experiences.push(
    proj(ID(1), "Console Build", "Dates: Date to confirm", [acc(ID(1, "b"), "Built a handheld console on an Arduino Mega with a display and speakers")]),
    proj(TEAM_ENTRY, "Team Capstone", "Team capstone: embedded safety device. Personal scope to confirm.", [acc(ID(2, "b"), "Implemented a FreeRTOS sensor pipeline on an STM32H7"), acc(ID(3, "b"), "Built the device's BLE telemetry link")]),
  );
  return applyEligibility(ev, "expanded").evidence;
}
const JOB: JobContext = {
  id: "job-x", title: "Embedded Software Developer", company: "Acme Systems", hash: "job-hash-x", postingUrl: null, locations: "Calgary",
  description: "Build embedded firmware in C and C++ under FreeRTOS. Debug hardware, write tests, review code.",
  responsibilities: [], qualifications: [],
};
const env = (evidence = snapshot()): CrossEnv => ({
  evidence, userId: "owner", layout: "classic", now: new Date("2026-12-09T00:00:00Z"),
  choice: { ...modelFor("professional", intelConfigFromEnv({}), "generate"), provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "gpt-6.2-sol (medium)" },
  id: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" }, fill: { ...pageFillFromEnv({}), maxCorrectivePasses: 0 },
});

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "cross-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const read = <T,>(f: string) => JSON.parse(readFileSync(f, "utf8")) as T;
const live = (p: StudioProvider) => (): StudioProvider => p;

describe("cross-role harness (offline, scripted provider)", () => {
  it("plans 4 steps per posting (12 for three postings) and every architecture gets the same eligible snapshot", async () => {
    expect(crossSteps(["affirm", "embedded", "mldata"]).map((s) => s.id)).toHaveLength(12);
    expect(crossSteps(["p"]).map((s) => s.kind)).toEqual(["generate", "generate", "ats_context", "writer"]);
    const e = env();
    const teamText = "Implemented a FreeRTOS sensor pipeline on an STM32H7";
    const [v1, v2, ats, writer] = [await captureDirect(e, JOB, "v1"), await captureDirect(e, JOB, "v2"), await captureAts(e, JOB), await captureLeanWriter(e, JOB, null)];
    for (const r of [v1, v2, ats, writer]) expect(r.prompt).toContain(teamText);
    expect(v1.system).not.toBe(v2.system); // each direct version keeps its own writing instructions
    expect(v1.units).toBe(availableUnits(e.evidence).length); // Direct sends every eligible unit
    expect(writer.prompt).toMatch(/<context>TEAM WORK, personal scope unconfirmed/); // M15 sees the whole rule (not truncated)
    expect(leanWriterBound(writer).est).toBeGreaterThan(writer.est);

    const s = scriptedProvider();
    const { records } = await runCross({ env: e, postings: { p: JOB }, dir: tmp(), live: live(s.provider), caps: {}, renderer: null, session: "t" });
    expect(records.map((r) => [r.arm, r.ok])).toEqual([["v1", true], ["v2", true], ["lean", true]]);
    expect(new Set(records.map((r) => r.evidenceHash)).size).toBe(1);
    const lean = records.find((r) => r.arm === "lean")!.selection!;
    expect([...lean.retrieved, ...lean.filtered.map((f) => f.id)].sort()).toEqual([...lean.available].sort()); // every unit accounted for
    for (const r of records) expect(r.selection!.selected.every((id) => r.selection!.available.includes(id))).toBe(true);
  });

  it("no unsupported individual ownership of team work passes, in any architecture", async () => {
    const s = scriptedProvider({ ownership: true });
    const dir = tmp();
    const { records } = await runCross({ env: env(), postings: { p: JOB }, dir, live: live(s.provider), caps: {}, renderer: null, session: "t" });
    for (const r of records.filter((x) => x.arm !== "lean")) expect(r.blocking.some((b) => b.startsWith("attribution_mismatch"))).toBe(true);
    const lean = records.find((r) => r.arm === "lean")!;
    const content = read<ResumeContent>(path.join(dir, "p", "lean", "content.json"));
    const teamBullets = content.entries.filter((x) => x.experienceId === TEAM_ENTRY).flatMap((x) => x.bullets);
    expect(teamBullets.some((b) => /single-handedly/.test(b.text))).toBe(false);
    const bank = read<{ rejected: { text: string; reasons: string[] }[] }>(path.join(dir, "p", "lean", "bank.json"));
    expect(bank.rejected.some((x) => /single-handedly/.test(x.text))).toBe(true);
    expect(lean.blocking).toEqual([]);
  });

  it("completed responses are recovered without another provider call", async () => {
    const dir = tmp(), e = env();
    const first = scriptedProvider();
    const a = await runCross({ env: e, postings: { p: JOB }, dir, live: live(first.provider), caps: {}, renderer: null, session: "1" });
    expect(first.calls).toEqual(["generate", "generate", "ats", "writer"]);
    const offline = await runCross({ env: e, postings: { p: JOB }, dir, live: null, caps: {}, renderer: null, session: "2" });
    expect(offline.replays).toHaveLength(4);
    expect(offline.records.map((r) => r.document)).toEqual(["unchanged", "unchanged", "unchanged"]);
    for (const arm of ["v1", "v2", "lean"]) expect(offline.records.find((r) => r.arm === arm)!.ok).toBe(true);
    const again = scriptedProvider();
    await runCross({ env: e, postings: { p: JOB }, dir, live: live(again.provider), caps: {}, renderer: null, session: "3" });
    expect(again.calls).toEqual([]); // a resumed live run sends nothing that is journaled
    expect(a.records.map((r) => r.ok)).toEqual([true, true, true]);
  });

  it("a failed arm neither stops nor invalidates completed arms; a resume sends only the missing call", async () => {
    const dir = tmp(), e = env();
    const flaky = scriptedProvider({ fail: (k) => k === "ats" });
    const r1 = await runCross({ env: e, postings: { p: JOB }, dir, live: live(flaky.provider), caps: {}, renderer: null, session: "1" });
    expect(r1.records.map((r) => [r.arm, r.ok])).toEqual([["v1", true], ["v2", true], ["lean", false]]);
    expect(flaky.calls).toEqual(["generate", "generate", "ats"]); // writer never sent without an interpretation
    const v1Before = readFileSync(path.join(dir, "p", "v1", "content.json"), "utf8");
    const fixed = scriptedProvider();
    const r2 = await runCross({ env: e, postings: { p: JOB }, dir, live: live(fixed.provider), caps: {}, renderer: null, session: "2" });
    expect(fixed.calls).toEqual(["ats", "writer"]);
    expect(r2.records.every((r) => r.ok)).toBe(true);
    expect(readFileSync(path.join(dir, "p", "v1", "content.json"), "utf8")).toBe(v1Before);

    // A later failing attempt (inputs changed, offline: nothing journaled) keeps the completed status and files.
    const changed = env(); changed.evidence = { ...changed.evidence, experiences: changed.evidence.experiences.slice(0, -1) };
    const r3 = await runCross({ env: changed, postings: { p: JOB }, dir, live: null, caps: {}, renderer: null, session: "3" });
    expect(r3.records.every((r) => !r.ok)).toBe(true);
    for (const arm of ["v1", "v2", "lean"]) {
      expect(read<{ ok: boolean }>(path.join(dir, "p", arm, "status.json")).ok).toBe(true);
      expect(existsSync(path.join(dir, "p", arm, "error-3.json"))).toBe(true);
    }
    expect(readFileSync(path.join(dir, "p", "v1", "content.json"), "utf8")).toBe(v1Before);
  });

  it("a request over its per-call cap is refused before sending", async () => {
    const s = scriptedProvider(), refusals: string[] = [];
    const p = cappedStep(s.provider, "p:v1", 10, refusals);
    const r = await p.generate({ system: "x".repeat(100), prompt: "y", schema: freshResumeOutputSchema });
    expect(r.ok).toBe(false);
    expect(s.calls).toEqual([]);
    expect(refusals).toHaveLength(1);
  });

  it("blind packets: job description, three résumés under random codes, review form; key and identities sealed outside", async () => {
    const dir = tmp(), e = env();
    await runCross({ env: e, postings: { p: JOB }, dir, live: live(scriptedProvider().provider), caps: {}, renderer: null, session: "1" });
    const docs = (["v1", "v2", "lean"] as const).map((arm) => ({ arm, content: read<ResumeContent>(path.join(dir, "p", arm, "content.json")) }));
    const out = path.join(dir, "report");
    const r = await writeCrossPackets({ out, posting: "p", job: JOB, docs, seed: "s1", sourceText: evidenceSourceText(e.evidence), runTokens: ["job-hash-x", contentHash(e.evidence).slice(0, 12)] });
    expect(r.written).toHaveLength(3);
    const files = readdirSync(r.folder).sort();
    expect(files).toEqual(["JOB.md", "REVIEW_FORM.md", "Resume-K.md", "Resume-L.md", "Resume-M.md"]);
    const all = files.map((f) => readFileSync(path.join(r.folder, f), "utf8")).join("\n");
    expect(all).not.toMatch(/Direct V\d|M15|Lean|POLICY_V|resume-fresh|tokens|latency/i);
    expect(readFileSync(path.join(r.folder, "JOB.md"), "utf8")).toContain(JOB.description);
    expect(readFileSync(path.join(r.folder, "REVIEW_FORM.md"), "utf8")).toMatch(/Experience allocation[\s\S]*Factual integrity/);
    const key = read<{ key: Record<string, string> }>(path.join(out, "sealed", "p-key.json"));
    expect(Object.values(key.key).sort()).toHaveLength(3);
    // A résumé that names the experiment is withheld, not shipped.
    const leaky = docs.map((d, i) => (i ? d : { ...d, content: { ...d.content, entries: d.content.entries.map((x, k) => (k === d.content.entries.length - 1 ? { ...x, bullets: [...x.bullets, { id: "leak", text: "Composed by the M15 pipeline", sourceIds: [], origin: "ai" as const }] } : x)) } }));
    const r2 = await writeCrossPackets({ out: path.join(dir, "report2"), posting: "p", job: JOB, docs: leaky, seed: "s1", sourceText: evidenceSourceText(e.evidence), runTokens: [] });
    expect(Object.keys(r2.withheld)).toHaveLength(1);
    expect(r2.written).toHaveLength(2);
  });
});
