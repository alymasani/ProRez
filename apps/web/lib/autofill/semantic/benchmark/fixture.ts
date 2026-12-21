/** Synthetic profile, facts and context for the resolver v2 benchmark (no real candidate data). */
import type { FieldDescriptor } from "../../protocol";
import { applicationProfileSchema } from "../../application-profile";
import { buildFacts } from "../../facts";
import type { BankEntry, ResolveContext } from "../../resolve";
import type { BenchCase } from "./corpus";

const RECENT = "2026-12-01T00:00:00Z";
export const BENCH_PROFILE = applicationProfileSchema.parse({
  legalFirstName: "Sam", legalLastName: "Rivera", preferredName: "Sammy", currentEmployer: "Northstar Labs", currentTitle: "Software Intern",
  commonPreferences: { referralSource: "LinkedIn", openToRelocate: true, workArrangements: ["hybrid", "onsite"], confirmedAt: RECENT },
  internship: { availableFrom: "2027-05", availableUntil: "2027-12", preferredDurationMonths: 8, confirmedAt: RECENT },
  workAuthorizationByJurisdiction: [{ jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, autofillApproved: true, confirmedAt: RECENT }],
  updatedAt: RECENT,
});
export const BENCH_FACTS = buildFacts({
  master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [{ label: "LinkedIn", url: "linkedin.com/in/sam" }, { label: "GitHub", url: "github.com/sam" }, { label: "Site", url: "sam.dev" }] },
  applicationProfile: BENCH_PROFILE, resumeHeader: null,
  education: [{ id: "e1", organization: "Example University", title: "BSc Software Engineering", endDate: new Date("2027-05-01T00:00:00Z"), isCurrent: true }],
  employment: [],
});
export const BENCH_BANK: BankEntry[] = [];
export const benchCtx = (workAuth: boolean): ResolveContext => ({ company: "Acme", employerKey: "acme", jobId: "j", now: new Date("2026-12-18T00:00:00Z"), documents: { resume: true, cover_letter: false }, applicationProfile: BENCH_PROFILE, workAuth });
export const descriptorOf = (c: BenchCase): FieldDescriptor => ({ id: c.id, control: "text", labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...c.d });
/** Ground truth for AI identification: the expected canonical id, or null when no profile field applies. */
export const expectedId = (c: BenchCase): string | null => (typeof c.expect === "object" && "fill" in c.expect ? c.expect.fill : null);
