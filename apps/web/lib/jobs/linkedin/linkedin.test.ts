/** Workstream C: LinkedIn discovery, offline (synthetic alert fixtures; no network, no LinkedIn access). */
import { describe, expect, it } from "vitest";
import { emailBody } from "../../../scripts/linkedin/import-alerts";
import type { DuplicateCandidate } from "../duplicates";
import { EMPTY_FILTERS, filterJobs, parseFilters, serializeFilters } from "../filters";
import type { JobWithMatch } from "../../types";
import { decideLinkedIn } from "./decide";
import { inferJobType, inferTerm, normalizeLinkedIn, parseLinkedInLocation } from "./normalize";
import { canonicalLinkedInUrl, linkedinJobId, parseLinkedInInput } from "./parse";
import { linkedinSearchLinks } from "./search-urls";

const TEXT_ALERT = `Your job alert for software intern in Canada
30 new jobs match your preferences.

Software Developer Intern (Summer 2027)
Northlight Robotics
Calgary, Alberta, Canada (Hybrid)
Easy Apply
View job: https://www.linkedin.com/comm/jobs/view/4012345678/?trackingId=abc%3D%3D&refId=xyz

Embedded Software Co-op
Prairie Avionics
Edmonton, AB (On-site)
View job: https://www.linkedin.com/comm/jobs/view/4012345679/?trk=eml-email_job_alert

Senior Software Engineer
Big Bank
Toronto, Ontario, Canada
View job: https://www.linkedin.com/comm/jobs/view/4012345680/

Software Engineer Intern
Faraway Inc
Seattle, Washington, United States
View job: https://www.linkedin.com/comm/jobs/view/4012345681/

See all jobs https://www.linkedin.com/comm/jobs/search?keywords=intern
Unsubscribe https://www.linkedin.com/comm/psettings/email-unsubscribe`;

const HTML_ALERT = `<html><body><table><tr><td>
<a href="https://www.linkedin.com/comm/jobs/view/4099990001/?trackingId=t&amp;refId=r">Machine Learning Intern</a>
<p>Maple AI &middot; Toronto, Ontario, Canada (Remote)</p>
<p>Actively recruiting</p>
</td></tr><tr><td>
<a href="https://www.linkedin.com/comm/jobs/view/4099990002/"><span>Junior DevOps Engineer</span></a>
<div>Cloudline</div><div>Vancouver, BC (Hybrid)</div><div>Easy Apply</div>
</td></tr></table>
<a href="https://www.linkedin.com/comm/jobs/view/4099990001/">View job</a>
<a href="https://www.linkedin.com/comm/psettings/email-unsubscribe">Unsubscribe</a></body></html>`;

describe("LinkedIn link and alert parsing", () => {
  it("extracts job ids from every LinkedIn job-link form and nothing else", () => {
    expect(linkedinJobId("https://www.linkedin.com/jobs/view/4012345678/")).toBe("4012345678");
    expect(linkedinJobId("https://ca.linkedin.com/jobs/view/software-developer-intern-at-northlight-4012345678?trk=x")).toBe("4012345678");
    expect(linkedinJobId("https://www.linkedin.com/comm/jobs/view/4012345678/?trackingId=a")).toBe("4012345678");
    expect(linkedinJobId("https://www.linkedin.com/jobs/search/?currentJobId=4012345678&keywords=x")).toBe("4012345678");
    expect(linkedinJobId("https://evil.example/jobs/view/4012345678")).toBeNull();
    expect(linkedinJobId("https://www.linkedin.com/in/someone")).toBeNull();
    expect(canonicalLinkedInUrl("4012345678")).toBe("https://linkedin.com/jobs/view/4012345678");
  });

  it("reads a plain-text alert: title, company, location, Easy Apply; tracking stripped; footer links ignored", () => {
    const items = parseLinkedInInput(TEXT_ALERT);
    expect(items.map((i) => i.jobId)).toEqual(["4012345678", "4012345679", "4012345680", "4012345681"]);
    expect(items[0]).toMatchObject({ title: "Software Developer Intern (Summer 2027)", company: "Northlight Robotics", location: "Calgary, Alberta, Canada (Hybrid)", easyApply: true, url: "https://linkedin.com/jobs/view/4012345678", provenance: "linkedin_alert" });
    expect(items[1]).toMatchObject({ title: "Embedded Software Co-op", company: "Prairie Avionics", easyApply: null });
  });

  it("reads an HTML alert (anchor text = title, 'Company · Location' line) and merges repeated links", () => {
    const items = parseLinkedInInput(HTML_ALERT);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ jobId: "4099990001", title: "Machine Learning Intern", company: "Maple AI", location: "Toronto, Ontario, Canada (Remote)" });
    expect(items[1]).toMatchObject({ title: "Junior DevOps Engineer", company: "Cloudline", location: "Vancouver, BC (Hybrid)", easyApply: true });
  });

  it("bare pasted links give id-only items (no invented metadata)", () => {
    const items = parseLinkedInInput("https://www.linkedin.com/jobs/view/4011111111/\nhttps://www.linkedin.com/jobs/view/4011111111/?ref=dup");
    expect(items).toEqual([{ jobId: "4011111111", url: "https://linkedin.com/jobs/view/4011111111", title: null, company: null, location: null, easyApply: null, provenance: "linkedin_url" }]);
  });

  it("decodes a quoted-printable .eml body", () => {
    const eml = `From: LinkedIn <jobs@example.invalid>\nSubject: alert\nMIME-Version: 1.0\nContent-Type: multipart/alternative; boundary="b"\n\n--b\nContent-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: quoted-printable\n\n<a href=3D"https://www.linkedin.com/comm/jobs/view/4022222222/">Data Science =\nIntern</a><p>Acme Data</p><p>Calgary, AB</p>\n--b--`;
    expect(parseLinkedInInput(emailBody(eml))[0]).toMatchObject({ jobId: "4022222222", title: "Data Science Intern", company: "Acme Data" });
  });
});

describe("normalization and application method", () => {
  it("parses Canadian locations with arrangements; non-Canadian locations are rejected", () => {
    expect(parseLinkedInLocation("Calgary, Alberta, Canada (Hybrid)")).toEqual({ city: "Calgary", province: "AB", arrangement: "hybrid" });
    expect(parseLinkedInLocation("Edmonton, AB (On-site)")).toEqual({ city: "Edmonton", province: "AB", arrangement: "onsite" });
    expect(parseLinkedInLocation("Toronto, Ontario, Canada")).toEqual({ city: "Toronto", province: "ON", arrangement: "onsite", arrangementStated: false });
    expect(parseLinkedInLocation("Canada (Remote)")).toEqual({ city: "Remote", province: null, arrangement: "remote" });
    expect(parseLinkedInLocation("Seattle, Washington, United States")).toBeNull();
  });
  it("infers job type and term from the title only", () => {
    expect(inferJobType("Embedded Software Co-op")).toBe("co_op");
    expect(inferJobType("Software Developer Intern")).toBe("internship");
    expect(inferJobType("New Grad Software Engineer")).toBe("new_grad");
    expect(inferJobType("Software Developer")).toBeNull();
    expect(inferTerm("Software Developer Intern (Summer 2027)")).toBe("Summer 2027");
  });
  it("classifies external supported / unsupported / Easy Apply / unknown; never accepts a LinkedIn link as the employer page", () => {
    const item = parseLinkedInInput(TEXT_ALERT)[0];
    expect(normalizeLinkedIn(item).applicationMethod).toBe("easy_apply");
    expect(normalizeLinkedIn(item, "https://boards.greenhouse.io/northlight/jobs/123456?gh_src=linkedin").applicationMethod).toBe("external_supported");
    expect(normalizeLinkedIn(item, "https://careers.northlight.example/jobs/1").applicationMethod).toBe("external_unsupported");
    expect(normalizeLinkedIn({ ...item, easyApply: null }).applicationMethod).toBe("unknown");
    expect(normalizeLinkedIn(item, "https://www.linkedin.com/jobs/view/1234567/").external).toBeNull();
    const n = normalizeLinkedIn(item, "https://boards.greenhouse.io/northlight/jobs/123456?gh_src=linkedin");
    expect(n.external?.canonical).not.toContain("gh_src");
    expect(n.provenance).toMatchObject({ title: "linkedin_alert", jobType: "inferred", applicationMethod: "owner" });
  });
});

const cand = (over: Partial<DuplicateCandidate>): DuplicateCandidate => ({ jobId: "job-a", company: "Northlight Robotics", title: "Software Developer Intern (Summer 2027)", locations: [{ city: "Calgary", province: "AB", arrangement: "hybrid" }], discoveryStatus: "discovered", dedupeKey: "northlight-robotics|software-developer-intern-summer-2027|calgary-ab", canonicalUrls: [], atsPostings: [], ...over });

describe("cross-source decisions", () => {
  const n = normalizeLinkedIn(parseLinkedInInput(TEXT_ALERT)[0]);
  it("an already-linked LinkedIn id only refreshes", () => {
    expect(decideLinkedIn(n, "job-x", [])).toEqual({ action: "already_linked", jobId: "job-x" });
  });
  it("same company, title and location as a board job → attach (one job, two sources)", () => {
    expect(decideLinkedIn(n, null, [cand({})])).toMatchObject({ action: "attach", jobId: "job-a" });
  });
  it("the same ATS posting (employer link supplied) → attach, even with a different title", () => {
    const withExt = normalizeLinkedIn(parseLinkedInInput(TEXT_ALERT)[0], "https://boards.greenhouse.io/northlight/jobs/555");
    expect(decideLinkedIn(withExt, null, [cand({ title: "SWE Intern", dedupeKey: "other", atsPostings: [{ provider: "greenhouse", boardToken: "northlight", postingId: "555" }] })])).toMatchObject({ action: "attach" });
  });
  it("same title elsewhere (multiple locations) → review, never a silent merge", () => {
    expect(decideLinkedIn(n, null, [cand({ locations: [{ city: "Toronto", province: "ON", arrangement: "onsite" }], dedupeKey: "northlight-robotics|software-developer-intern-summer-2027|toronto-on" })])).toMatchObject({ action: "review" });
  });
  it("different internship terms are different jobs", () => {
    const fall = normalizeLinkedIn({ ...parseLinkedInInput(TEXT_ALERT)[0], title: "Software Developer Intern (Fall 2027)" });
    const d = decideLinkedIn(fall, null, [cand({})]);
    expect(d.action === "attach").toBe(false);
  });
  it("same title with different requisition ids is never merged", () => {
    const a = normalizeLinkedIn({ ...parseLinkedInInput(TEXT_ALERT)[0], title: "Software Developer Intern R-10234" });
    const d = decideLinkedIn(a, null, [cand({ title: "Software Developer Intern R-10234", dedupeKey: "northlight-robotics|software-developer-intern-r-10234|calgary-ab" }), cand({ jobId: "job-b", title: "Software Developer Intern R-99999", dedupeKey: "northlight-robotics|software-developer-intern-r-99999|calgary-ab" })]);
    expect(d).toMatchObject({ action: "attach", jobId: "job-a" });
  });
  it("a recruiting agency listing (different company) does not merge", () => {
    const agency = normalizeLinkedIn({ ...parseLinkedInInput(TEXT_ALERT)[0], company: "TalentBridge Staffing" });
    expect(decideLinkedIn(agency, null, [cand({})])).toEqual({ action: "create" });
  });
  it("missing metadata and non-Canadian jobs are skipped", () => {
    expect(decideLinkedIn(normalizeLinkedIn(parseLinkedInInput("https://www.linkedin.com/jobs/view/4011111111/")[0]), null, [])).toMatchObject({ action: "skip" });
    expect(decideLinkedIn(normalizeLinkedIn(parseLinkedInInput(TEXT_ALERT)[3]), null, [])).toMatchObject({ action: "skip" });
  });
});

describe("alert search links and the source filter", () => {
  it("builds LinkedIn search links from search profiles (recent first, experience and workplace filters)", () => {
    const links = linkedinSearchLinks([{ name: "Intern SWE", titleKeywords: ["software intern"], jobTypes: ["internship"], provinces: ["AB"], arrangements: ["hybrid", "remote"] }]);
    expect(links).toHaveLength(1);
    const u = new URL(links[0].url);
    expect(u.hostname).toBe("www.linkedin.com");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ keywords: "software intern", location: "Alberta, Canada", f_TPR: "r86400", f_E: "1", f_WT: "3,2" });
  });
  it("filters jobs by discovery source and round-trips through the URL", () => {
    const j = (id: string, sourceIds: string[]): JobWithMatch => ({ job: { id, sourceId: sourceIds[0], sourceIds, discoveryStatus: "discovered", discoveredAt: "2026-12-01T00:00:00Z", locations: [], jobType: "internship", durationMonths: null, disciplines: [], title: id, company: "c" }, match: null } as unknown as JobWithMatch);
    const items = [j("li", ["src-linkedin"]), j("both", ["src-greenhouse", "src-linkedin"]), j("board", ["src-greenhouse"])];
    const ids = (sources: ("linkedin" | "linkedin_only" | "employer")[]) => filterJobs(items, { ...EMPTY_FILTERS, sources }).map((x) => x.job.id).sort();
    expect(ids(["linkedin_only"])).toEqual(["li"]);
    expect(ids(["linkedin"])).toEqual(["both", "li"]);
    expect(ids(["employer"])).toEqual(["board", "both"]);
    expect(ids([])).toEqual(["board", "both", "li"]);
    expect(parseFilters(serializeFilters({ ...EMPTY_FILTERS, sources: ["linkedin_only"] })).sources).toEqual(["linkedin_only"]);
  });
});
