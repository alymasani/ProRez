/**
 * Resolver v2 hardening (Workstream A3–A5): approval-bound mapping confirmation, knowledge expiry / scope /
 * qualifiers, Application Profile expansion (ability vs willingness, internship availability, work arrangements,
 * expected graduation) and explicitly approved work authorization answers. Zero model calls.
 */
import { describe, expect, it } from "vitest";
import type { FieldDescriptor, PlanItem } from "../protocol";
import { applicationProfileSchema, type ApplicationProfile } from "../application-profile";
import { buildFacts } from "../facts";
import { extractFacets } from "../intents";
import { resolveField, type ResolveContext } from "../resolve";
import { buildFieldContext } from "./context";
import { CANONICAL_VERSION, FieldKnowledge, mappingFromContext } from "./knowledge";
import { questionCountry, resolveLegalAnswer, workAuthAutofillEnabled } from "./legal";
import { reviewAnswerLines, REVIEW_MAX_INFERRED } from "../../quick-apply/m21/review";
import type { SnapshotAnswer } from "../../quick-apply/m21/snapshot";

let n = 0;
const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ id: `h${++n}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra });
const opts = (...labels: string[]) => labels.map((l) => ({ value: l, label: l }));
const yesNo = (label: string) => field(label, { control: "radio_group", options: opts("Yes", "No") });
const NOW = new Date("2026-12-18T00:00:00Z");
const RECENT = "2026-12-01T00:00:00Z";

const profile = (over: Record<string, unknown> = {}): ApplicationProfile => applicationProfileSchema.parse({
  legalFirstName: "Sam", legalLastName: "Rivera",
  commonPreferences: { openToRelocate: true, ableToRelocate: false, workArrangements: ["hybrid", "onsite"], confirmedAt: RECENT },
  internship: { availableFrom: "2027-05", availableUntil: "2027-12", preferredDurationMonths: 8, acceptableDurationsMonths: [4, 12], confirmedAt: RECENT },
  education: { expectedGraduation: "2028-04", confirmedAt: RECENT },
  workAuthorizationByJurisdiction: [
    { jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, autofillApproved: true, confirmedAt: RECENT },
    { jurisdiction: "US", legallyAuthorized: false, requiresSponsorship: true, autofillApproved: true, confirmedAt: RECENT },
  ],
  ...over,
});
const ctxFor = (ap: ApplicationProfile, over: Partial<ResolveContext> = {}): ResolveContext => ({ company: "Acme", employerKey: "acme", jobId: "j1", now: NOW, documents: { resume: true, cover_letter: false }, applicationProfile: ap, v2: true, workAuth: true, ...over });
const factsFor = (ap: ApplicationProfile) => buildFacts({ master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [] }, applicationProfile: ap, resumeHeader: null, education: [{ id: "e1", organization: "Example University", title: "BSc Software Engineering", endDate: new Date("2027-05-01T00:00:00Z"), isCurrent: true }], employment: [] });
const run = (d: FieldDescriptor, ap = profile(), over: Partial<ResolveContext> = {}): PlanItem => resolveField(d, factsFor(ap), [], ctxFor(ap, over));
const val = (it: PlanItem) => (it.value?.kind === "text" ? it.value.text : it.value?.kind === "option" ? it.value.option : null);

describe("A4/A5 work authorization: only explicitly approved, single-country, plain questions", () => {
  it("is off by default (flag) and keeps the field sensitive", () => {
    expect(workAuthAutofillEnabled({})).toBe(false);
    expect(run(yesNo("Are you legally authorized to work in Canada?"), profile(), { workAuth: false }).kind).toBe("sensitive");
    expect(run(yesNo("Are you legally authorized to work in Canada?"), profile(), { v2: false }).kind).toBe("sensitive");
  });
  const cases: [string, string | null][] = [
    ["Are you legally authorized to work in Canada?", "Yes"],
    ["Are you eligible to work in Ontario?", "Yes"],
    ["Will you now or in the future require sponsorship to work in Canada?", "No"],
    ["Will you require visa sponsorship to work in Canada?", "No"],
    ["Can you work in Canada without sponsorship?", "Yes"],
    ["Are you authorized to work in the United States?", "No"],
    ["Will you now or in the future require sponsorship for employment in the US?", "Yes"],
    ["Will you require sponsorship in the future to work in the US?", null], // "yes" may be about now only
    ["Are you a Canadian citizen or permanent resident?", null],
    ["What is your current immigration status in Canada?", null],
    ["Are you authorized to work in the country where this job is located?", null], // no named country
    ["Are you authorized to work in Canada and the United States?", null], // two countries
    ["Are you not authorized to work in Canada?", null], // negated legal question
    ["Are you authorized to work in Canada? If no, please explain", null], // compound
    ["Are you authorized to work in the United Kingdom?", null], // no GB entry
  ];
  for (const [q, want] of cases) {
    it(`${q} → ${want ?? "stays with the owner"}`, () => {
      const it = run(yesNo(q));
      if (want === null) expect(it.kind).toBe("sensitive");
      else { expect(it.kind).toBe("fill"); expect(val(it)).toBe(want); expect(it.legalCategory).toBeDefined(); expect(it.provenance?.label).toMatch(/approved for autofill/); }
    });
  }
  it("needs the per-country approval tick and a recent confirmation", () => {
    const notApproved = profile({ workAuthorizationByJurisdiction: [{ jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, autofillApproved: false, confirmedAt: RECENT }] });
    expect(run(yesNo("Are you legally authorized to work in Canada?"), notApproved).kind).toBe("sensitive");
    const stale = profile({ workAuthorizationByJurisdiction: [{ jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, autofillApproved: true, confirmedAt: "2025-06-01T00:00:00Z" }] });
    expect(run(yesNo("Are you legally authorized to work in Canada?"), stale).reason).toMatch(/reconfirm/);
  });
  it("never answers a legal question in a text field or checkbox", () => {
    expect(run(field("Are you legally authorized to work in Canada?")).kind).toBe("sensitive");
    expect(run(field("I am authorized to work in Canada", { control: "checkbox" })).kind).toBe("sensitive");
  });
  it("'sponsorship now' is a separate fact: unknown when only 'now or future = yes' is known", () => {
    const r = resolveLegalAnswer("Do you currently require sponsorship to work in the US?", "sponsorship", extractFacets("Do you currently require sponsorship to work in the US?"), profile(), NOW);
    expect(r.ok).toBe(false);
    const withNow = profile({ workAuthorizationByJurisdiction: [{ jurisdiction: "US", legallyAuthorized: false, requiresSponsorship: true, requiresSponsorshipNow: true, autofillApproved: true, confirmedAt: RECENT }] });
    expect(resolveLegalAnswer("Do you currently require sponsorship to work in the US?", "sponsorship", extractFacets("Do you currently require sponsorship to work in the US?"), withNow, NOW)).toMatchObject({ ok: true, value: true });
  });
  it("maps provinces to their country", () => {
    expect(questionCountry(extractFacets("eligible to work in Canada, in Ontario"))).toBe("CA");
    expect(questionCountry(extractFacets("work in Canada or the US"))).toBeNull();
  });
});

describe("A5 relocation: willingness vs ability, and safe inversion", () => {
  it("willingness and ability are different facts", () => {
    expect(val(run(yesNo("Are you willing to relocate?")))).toBe("Yes");
    expect(val(run(yesNo("Are you able to relocate?")))).toBe("No");
    expect(run(yesNo("Are you able to relocate?"), profile({ commonPreferences: { openToRelocate: true, confirmedAt: RECENT } })).kind).toBe("abstain");
  });
  it("inverts only a single, simple negation", () => {
    expect(val(run(yesNo("Are you unwilling to relocate?")))).toBe("No");
    expect(val(run(yesNo("Are you not able to relocate?")))).toBe("Yes");
    const unsafe = run(yesNo("Would you not be unwilling to relocate?"));
    expect(unsafe.kind).toBe("abstain");
    expect(unsafe.exception).toBe("negated");
  });
  it("stale preferences abstain instead of being reused", () => {
    const stale = profile({ commonPreferences: { openToRelocate: true, confirmedAt: "2026-01-01T00:00:00Z" } });
    expect(run(yesNo("Are you willing to relocate?"), stale).kind).toBe("abstain");
  });
});

describe("A4 internship availability, duration, arrangements and expected graduation", () => {
  it("start and end dates come from the confirmed internship window (month formats)", () => {
    expect(val(run(field("When can you start?")))).toBe("May 2027");
    expect(val(run(field("Available until", { labels: { placeholder: "MM/YYYY" } })))).toBe("12/2027");
  });
  it("stale internship availability abstains", () => {
    const stale = profile({ internship: { availableFrom: "2027-05", confirmedAt: "2026-05-01T00:00:00Z" } });
    expect(run(field("When can you start?"), stale).kind).toBe("abstain");
  });
  it("duration picks the unique preferred option, else the unique acceptable one, else abstains", () => {
    expect(val(run(field("How many months is your work term?", { control: "select", options: opts("4 months", "8 months", "12 months") })))).toBe("8 months");
    expect(val(run(field("Internship duration", { control: "select", options: opts("4 months", "6 months") })))).toBe("4 months");
    expect(run(field("Internship duration", { control: "select", options: opts("4 months", "12 months") })).kind).toBe("abstain");
    expect(val(run(field("Preferred internship length")))).toBe("8 months");
  });
  it("arrangements: Yes only for an accepted one, never an automatic No", () => {
    expect(val(run(yesNo("Are you comfortable working on-site 3 days a week?")))).toBe("Yes");
    expect(run(yesNo("Are you open to remote work?")).kind).toBe("abstain");
    expect(run(yesNo("Are you comfortable with remote or on-site work?")).kind).toBe("abstain");
    expect(val(run(field("Preferred work arrangement", { control: "select", options: opts("Remote", "Hybrid", "On-site") }), profile({ commonPreferences: { workArrangements: ["remote"], confirmedAt: RECENT } })))).toBe("Remote");
    expect(run(field("Preferred work arrangement", { control: "select", options: opts("Remote", "Hybrid", "On-site") })).kind).toBe("abstain"); // two accepted
  });
  it("expected graduation from the Application Profile wins over the master end date", () => {
    expect(val(run(field("Expected graduation date", { labels: { placeholder: "MM/YYYY" } })))).toBe("04/2028");
  });
});

describe("A3 knowledge base: expiry, canonical version, qualifiers, scope and precedence", () => {
  const fc = buildFieldContext(field("Your moniker"), "Acme");
  it("proposed mappings expire and are ignored from an older canonical vocabulary", () => {
    const m = mappingFromContext(fc, "name.preferred", "proposed", "ai", 0.9, NOW);
    expect(new FieldKnowledge([m], { now: NOW }).lookup(fc)).toMatchObject({ kind: "mapped" });
    expect(new FieldKnowledge([m], { now: new Date("2027-02-01T00:00:00Z") }).lookup(fc)).toBeNull();
    expect(new FieldKnowledge([{ ...m, canonicalVersion: "old" }], { now: NOW }).lookup(fc)).toBeNull();
    expect(m.canonicalVersion).toBe(CANONICAL_VERSION);
  });
  it("an AI 'no field' answer suppresses re-asking only for 14 days", () => {
    const none = mappingFromContext(fc, null, "proposed", "ai", 1, NOW);
    expect(new FieldKnowledge([none], { now: NOW }).lookup(fc)).toEqual({ kind: "none_cached" });
    expect(new FieldKnowledge([none], { now: new Date("2027-01-05T00:00:00Z") }).lookup(fc)).toBeNull();
  });
  it("qualifiers must match: a mapping made for Canada is not reused for the US", () => {
    const ca = buildFieldContext(field("Region of work in Canada"), "Acme");
    const m = { ...mappingFromContext(ca, "location.region", "verified", "owner", 1, NOW), qualifiers: { jurisdiction: "US", temporal: null, polarity: "affirmative" } };
    expect(new FieldKnowledge([m], { now: NOW }).lookup(ca)).toBeNull();
  });
  it("owner > confirmed > proposed; then the narrowest scope", () => {
    const proposed = { ...mappingFromContext(fc, "name.full", "proposed", "ai", 0.99, NOW), scope: "host:boards.greenhouse.io" };
    const confirmed = { ...mappingFromContext(fc, "name.preferred", "confirmed", "ai", 1, NOW), scope: "global" };
    const k = new FieldKnowledge([proposed, confirmed], { now: NOW, scope: { host: "boards.greenhouse.io" } });
    expect(k.lookup(fc)).toMatchObject({ intent: "name.preferred", status: "confirmed" });
    const host = { ...mappingFromContext(fc, "name.first", "confirmed", "ai", 1, NOW), scope: "host:boards.greenhouse.io" };
    expect(new FieldKnowledge([confirmed, host], { now: NOW, scope: { host: "boards.greenhouse.io" } }).lookup(fc)).toMatchObject({ intent: "name.first" });
    const disabled = { ...mappingFromContext(fc, "name.first", "disabled", "owner", 1, NOW) };
    expect(new FieldKnowledge([disabled], { now: NOW }).lookup(fc)).toBeNull();
  });
});

describe("A3 review display: only fully displayed inferred answers can confirm a mapping", () => {
  const ans = (i: number, over: Partial<SnapshotAnswer> = {}): SnapshotAnswer => ({ fieldId: `a${String(i).padStart(2, "0")}`, label: `Question ${i}`, intent: "email", value: `v${i}`, source: "profile", sensitive: false, ...over });
  it("lists inferred answers first and in full; routine ones are summarised", () => {
    const answers = [...Array.from({ length: 10 }, (_, i) => ans(i)), ans(50, { resolution: { stage: "ai", canonicalId: "name.preferred", mappingKey: "k|text|" } })];
    const r = reviewAnswerLines(answers);
    expect(r.lines[0]).toMatch(/Please check/);
    expect(r.lines[1]).toContain("Question 50: v50 (identified by AI as name.preferred)");
    expect(r.displayedInferred.map((a) => a.fieldId)).toEqual(["a50"]);
    expect(r.hiddenRoutine).toBe(2);
  });
  it("a truncated inferred line does not count as displayed", () => {
    const long = ans(1, { label: "Q".repeat(300), resolution: { stage: "knowledge", canonicalId: "email", mappingKey: "k|text|" } });
    expect(reviewAnswerLines([long]).displayedInferred).toEqual([]);
  });
  it("legal answers are always listed", () => {
    const r = reviewAnswerLines([ans(1, { category: "work_authorization", value: true })]);
    expect(r.lines.join("\n")).toContain("Question 1: Yes (work authorization, from your Application Profile)");
    expect(REVIEW_MAX_INFERRED).toBeGreaterThan(0);
  });
});
