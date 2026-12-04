import { describe, expect, it } from "vitest";
import { decisionsFromForm, letterFromForm, resumeFromForm } from "./forms";
import { baseResume } from "./master";
import { sampleEvidence } from "./test-fixtures";
import type { LetterContent } from "./content";
import type { Proposal } from "./proposals";

const ev = sampleEvidence();
const form = (entries: [string, string][]) => { const f = new FormData(); for (const [k, v] of entries) f.append(k, v); return f; };

describe("resume editor form", () => {
  const base = baseResume(ev, []);
  const job = base.entries.find((e) => e.section === "experience")!;
  const proj = base.entries.find((e) => e.section === "projects")!;
  it("edits, drops and adds bullets, removes and adds entries, ignores foreign ids", () => {
    const [b1, b2] = job.bullets;
    const f = form([
      ["summary", "New summary"], ["pageLimit", "2"], ["skills", "Languages: Python, C++\nbad line"],
      [`present:${job.experienceId}`, "1"], [`inc:${job.experienceId}`, "on"], [`ord:${job.experienceId}`, "0"],
      [`bi:${job.experienceId}:${b1.id}`, "on"], [`bt:${job.experienceId}:${b1.id}`, b1.text],
      [`bi:${job.experienceId}:${b2.id}`, "on"], [`bt:${job.experienceId}:${b2.id}`, "Edited text"],
      [`addacc:${job.experienceId}`, "a1000000-0000-0000-0000-000000000004"], // another experience's accomplishment: ignored
      [`newb:${job.experienceId}`, "Hand-written bullet"],
      [`present:${proj.experienceId}`, "1"], // not included → removed
      ["addexp", "e1000000-0000-0000-0000-000000000003"], ["addexp", "not-a-real-id"],
      ["awardsShown", "1"], ["award", "Dean's List, Example University"], ["award", "Fake award"],
    ]);
    const r = resumeFromForm(base, f, ev);
    expect(r.summary).toMatchObject({ text: "New summary", origin: "manual" });
    expect(r.pageLimit).toBe(2);
    expect(r.skills).toEqual([{ group: "Languages", items: ["Python", "C++"] }]);
    const e = r.entries.find((x) => x.experienceId === job.experienceId)!;
    expect(e.bullets.map((b) => [b.text, b.origin, b.sourceIds.length])).toEqual([[b1.text, "master", 1], ["Edited text", "manual", 0], ["Hand-written bullet", "manual", 0]]);
    expect(r.entries.some((x) => x.experienceId === proj.experienceId)).toBe(false);
    // The AI-assisted project is added but its unverified bullets are not.
    expect(r.entries.find((x) => x.experienceId === "e1000000-0000-0000-0000-000000000003")?.bullets).toEqual([]);
    expect(r.awards).toEqual(["Dean's List, Example University"]);
  });
});

describe("letter editor and proposal decisions", () => {
  it("edits, removes and adds paragraphs", () => {
    const l: LetterContent = { kind: "cover_letter", header: ev.header, date: "d", recipient: { company: "Acme", lines: [] }, greeting: "Dear Hiring Team,", closing: "Sincerely,", signature: "Sam", tone: "formal", length: "short",
      paragraphs: [{ id: "p1", text: "One.", sourceIds: ["x"], origin: "ai" }, { id: "p2", text: "Two.", sourceIds: [], origin: "ai" }] };
    const r = letterFromForm(l, form([["p:0", "One edited."], ["p:1", "Two."], ["pdel:1", "on"], ["pnew", "Three."], ["greeting", ""]]));
    expect(r.paragraphs.map((p) => [p.text, p.origin])).toEqual([["One edited.", "manual"], ["Three.", "manual"]]);
    expect(r.greeting).toBe("Dear Hiring Team,");
  });
  it("drops citations whose content an edit removed", () => {
    const l: LetterContent = { kind: "cover_letter", header: ev.header, date: "d", recipient: { company: "Acme", lines: [] }, greeting: "Dear Hiring Team,", closing: "Sincerely,", signature: "Sam", tone: "formal", length: "short",
      paragraphs: [{ id: "p1", text: "I cut report generation time from 2 minutes to 15 seconds. I streamed sensor data from a C++ service to a React dashboard.", sourceIds: ["a1000000-0000-0000-0000-000000000001", "a1000000-0000-0000-0000-000000000004"], origin: "ai" }] };
    const r = letterFromForm(l, form([["p:0", "I cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs."]]), ev);
    expect(r.paragraphs[0].sourceIds).toEqual(["a1000000-0000-0000-0000-000000000001"]);
  });
  it("reads per-change and per-item decisions", () => {
    const p: Proposal = { gaps: [], dropped: [], changes: [{ id: "bullets:x", type: "bullets", title: "t", before: [], after: [], rationale: "", issues: [], items: [{ text: "a", sourceIds: [] }, { text: "b", sourceIds: [] }] }, { id: "summary", type: "summary", title: "s", before: [], after: [], rationale: "", issues: [] }] };
    const d = decisionsFromForm(p, form([["acc:bullets:x", "accept"], ["it:bullets:x:1", "on"], ["tx:bullets:x:1", " b  edited "], ["acc:summary", "reject"]]));
    expect(d["bullets:x"]).toEqual({ accept: true, items: [{ accept: false, text: "a" }, { accept: true, text: "b edited" }] });
    expect(d.summary.accept).toBe(false);
  });
});
