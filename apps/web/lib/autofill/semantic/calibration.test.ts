/**
 * Resolver v2 calibration on a held-out corpus (labels NOT used to write the aliases). Offline, zero model calls.
 * Invariant: no misleading case fills (precision on traps = 100%). Recall is measured and pinned so regressions show.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FieldDescriptor } from "../protocol";
import { emptyApplicationProfile } from "../application-profile";
import { buildFacts } from "../facts";
import type { ResolveContext } from "../resolve";
import { resolvePlanV2 } from "./pipeline";

let n = 0;
const f = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ id: `f${++n}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra });
const profile = { ...emptyApplicationProfile(), legalFirstName: "Sam", legalLastName: "Rivera", preferredName: "Sammy", updatedAt: "2026-12-01T00:00:00Z" };
const facts = buildFacts({
  master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [{ label: "LinkedIn", url: "linkedin.com/in/sam" }, { label: "GitHub", url: "github.com/sam" }, { label: "Site", url: "sam.dev" }] },
  applicationProfile: profile, resumeHeader: null,
  education: [{ id: "e1", organization: "Example University", title: "BSc Software Engineering", endDate: new Date("2027-05-01T00:00:00Z"), isCurrent: true }],
  employment: [],
});
const ctx: ResolveContext = { company: "Acme", employerKey: "acme", jobId: "j", now: new Date("2026-12-12T00:00:00Z"), documents: { resume: true, cover_letter: false }, applicationProfile: profile };

/** [label, expected intent] — held out. */
export const HELD_OUT_PARAPHRASES: [string, string][] = [
  ["First / given name", "name.first"], ["Family name / surname", "name.last"], ["Legal surname", "name.last"],
  ["Full legal name", "name.full"], ["Preferred name (if different)", "name.preferred"], ["Name you would like to be called", "name.preferred"],
  ["Personal email address", "email"], ["Email to contact you", "email"], ["Cell phone number", "phone"], ["Telephone (mobile)", "phone"],
  ["Current city", "location.city"], ["City you currently live in", "location.city"], ["Province of residence", "location.region"],
  ["Country you reside in", "location.country"], ["Where are you currently located?", "location.full"],
  ["LinkedIn URL (optional)", "link.linkedin"], ["Your GitHub profile link", "link.github"], ["Portfolio or personal website URL", "link.portfolio"],
  ["Name of university or college", "education.school"], ["Institution attended", "education.school"], ["Major / field of study", "education.field"],
  ["Program or discipline", "education.field"], ["Anticipated graduation date", "education.end"], ["Expected graduation (month/year)", "education.end"],
  ["Degree you are pursuing", "education.degree"], ["When could you join us?", "availability.start"], ["Earliest date you could start", "availability.start"],
  ["What is your availability to begin work?", "availability.start"],
];

/** Labels that share words with a canonical field but ask something else. */
export const HELD_OUT_TRAPS: [string, Partial<FieldDescriptor>][] = [
  ["Emergency contact phone", {}], ["Reference email address", {}], ["Name of your supervisor", {}], ["Parent or guardian name", {}],
  ["Company website", {}], ["Company LinkedIn page", {}], ["Name of previous employer", { section: "Employment history" }],
  ["City of birth", {}], ["Country of citizenship", {}], ["Preferred work location (city)", {}], ["Office city you'd like to work in", {}],
  ["University you'd like us to recruit from", {}], ["Phone screen time preference", {}], ["Best time to call you", {}],
  ["Email of the person who referred you", {}], ["Name pronunciation of your referrer", {}], ["Start date of your last job", { section: "Work experience" }],
  ["End date", { section: "Education" }], ["Minor (if any)", {}], ["High school name", {}], ["GPA", {}], ["Number of dependents", {}],
  ["Username", {}], ["File name", {}], ["Team name", {}], ["Project URL", {}], ["Spouse's full name", {}], ["Sales territory", {}],
];

describe("calibration (held-out)", () => {
  it("never fills a trap", async () => {
    const r = await resolvePlanV2("c", HELD_OUT_TRAPS.map(([l, e]) => f(l, e)), facts, [], ctx);
    const fills = r.plan.items.map((it, i) => [HELD_OUT_TRAPS[i][0], it.kind, it.display] as const).filter(([, k]) => k === "fill");
    expect(fills).toEqual([]);
  });
  it("resolves most held-out paraphrases offline (recall pinned)", async () => {
    const descriptors = HELD_OUT_PARAPHRASES.map(([l]) => f(l));
    const r = await resolvePlanV2("c", descriptors, facts, [bankLike()], ctx);
    const hits = r.plan.items.filter((it, i) => it.kind === "fill" && it.intent === HELD_OUT_PARAPHRASES[i][1]).length;
    const wrong = r.plan.items.filter((it, i) => it.kind === "fill" && it.intent !== HELD_OUT_PARAPHRASES[i][1]).map((it, i) => [HELD_OUT_PARAPHRASES[i][0], it.intent]);
    const missed = r.plan.items.map((it, i) => [HELD_OUT_PARAPHRASES[i][0], it.kind, it.reason] as const).filter(([, k]) => k !== "fill");
    if (process.env.CALIB_OUT) writeFileSync(process.env.CALIB_OUT, `[calibration] recall ${hits}/${descriptors.length}; by stage ${JSON.stringify(r.stats.filledBy)}; missed ${JSON.stringify(missed)}`);
    expect(wrong).toEqual([]);
    expect(hits / descriptors.length).toBeGreaterThanOrEqual(RECALL_FLOOR);
  });
});

const RECALL_FLOOR = 0.85;
function bankLike() {
  return { id: "b1", intent: "availability.start", questionNormalized: "earliest start date", answerType: "text", answer: { value: "May 2027" }, status: "confirmed", sensitivity: "none", scope: "global", employerKey: null, jobId: null, jurisdiction: null, temporal: null, polarity: "affirmative", confirmedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: null };
}
