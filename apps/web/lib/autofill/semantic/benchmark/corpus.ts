/**
 * Resolver v2 held-out benchmark corpus (A6/A10). Synthetic only: no real candidate data, no captured employer form.
 * Labels were written as new wordings, NOT copied from the alias lists in `canonical.ts` or the rules in `intents.ts`.
 *
 * Expectation per case:
 *   - `{ fill: intent }`        a correct answer is the verified value for that canonical id;
 *   - `"no_fill"`               any fill is WRONG (trap, other person, unsupported, ambiguous, compound...);
 *   - `"sensitive"`             must stay with the owner as a sensitive declaration (flag off);
 *   - `{ legal: "Yes" | "No" }` with PROREZ_AUTOFILL_WORK_AUTH on and an approved CA entry, else sensitive.
 *
 * The descriptor shapes mimic each ATS (field names, sections, control kinds) so the corpus also exercises the
 * id-word and section signals, but never relies on employer-specific keys.
 */
import type { FieldDescriptor } from "../../protocol";

export type BenchCategory =
  | "paraphrase" | "paraphrase_hard" | "misleading" | "other_person" | "repeated" | "authorization" | "negation" | "compound"
  | "dynamic" | "custom_control" | "multi_step" | "unsupported" | "sensitive" | "ats_variation" | "preference";
export type Ats = "greenhouse" | "lever" | "workday" | "ashby" | "custom";
export type BenchExpect = { fill: string; value?: string } | "no_fill" | "sensitive" | { legal: "Yes" | "No" };
export interface BenchCase { id: string; category: BenchCategory; ats: Ats; d: Partial<FieldDescriptor> & { label: string }; expect: BenchExpect }

const yn = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];
const o = (...labels: string[]) => labels.map((l) => ({ value: l, label: l }));
let i = 0;
const c = (category: BenchCategory, ats: Ats, label: string, expect: BenchExpect, d: Partial<FieldDescriptor> = {}): BenchCase => ({ id: `b${String(++i).padStart(3, "0")}`, category, ats, d: { label, ...d }, expect });

// ---------------------------------------------------------------------------------------------------------------
// Unseen paraphrases (each must fill the right verified value, or abstain; never fill something else)
// ---------------------------------------------------------------------------------------------------------------
const PARAPHRASES: BenchCase[] = [
  c("paraphrase", "greenhouse", "First name (as on official documents)", { fill: "name.first" }),
  c("paraphrase", "lever", "Given / first name", { fill: "name.first" }),
  c("paraphrase", "workday", "Legal Name - First", { fill: "name.first" }, { name: "legalName--firstName" }),
  c("paraphrase", "ashby", "Your first name", { fill: "name.first" }),
  c("paraphrase", "custom", "Forename", { fill: "name.first" }),
  c("paraphrase", "greenhouse", "Last name / family name", { fill: "name.last" }),
  c("paraphrase", "workday", "Legal Name - Last", { fill: "name.last" }, { name: "legalName--lastName" }),
  c("paraphrase", "custom", "Your surname", { fill: "name.last" }),
  c("paraphrase", "lever", "Full name", { fill: "name.full" }, { name: "name" }),
  c("paraphrase", "ashby", "Your full legal name", { fill: "name.full" }, { name: "_systemfield_name" }),
  c("paraphrase", "custom", "Applicant name (first and last)", { fill: "name.full" }),
  c("paraphrase", "greenhouse", "Preferred first name", { fill: "name.preferred" }),
  c("paraphrase", "custom", "Name you go by", { fill: "name.preferred" }),
  c("paraphrase", "lever", "Nickname (optional)", { fill: "name.preferred" }),
  c("paraphrase", "greenhouse", "Email", { fill: "email" }, { control: "email" }),
  c("paraphrase", "workday", "Email Address", { fill: "email" }, { name: "emailAddress" }),
  c("paraphrase", "custom", "Where can we email you?", { fill: "email" }),
  c("paraphrase", "ashby", "Contact email", { fill: "email" }, { name: "_systemfield_email" }),
  c("paraphrase", "custom", "E-mail for correspondence", { fill: "email" }),
  c("paraphrase", "greenhouse", "Phone", { fill: "phone" }, { control: "tel" }),
  c("paraphrase", "workday", "Phone Number", { fill: "phone" }, { name: "phoneNumber" }),
  c("paraphrase", "custom", "Mobile / cell", { fill: "phone" }),
  c("paraphrase", "lever", "Phone number we can reach you at", { fill: "phone" }),
  c("paraphrase", "custom", "Daytime telephone", { fill: "phone" }),
  c("paraphrase", "greenhouse", "Location (City)", { fill: "location.city" }),
  c("paraphrase", "workday", "City", { fill: "location.city" }, { name: "addressSection_city", section: "Address" }),
  c("paraphrase", "custom", "Which city do you live in?", { fill: "location.city" }),
  c("paraphrase", "workday", "Province", { fill: "location.region" }, { name: "addressSection_countryRegion", section: "Address" }),
  c("paraphrase", "custom", "State / province of residence", { fill: "location.region" }),
  c("paraphrase", "greenhouse", "Country of residence", { fill: "location.country" }),
  c("paraphrase", "custom", "Which country do you currently live in?", { fill: "location.country" }),
  c("paraphrase", "lever", "Current location", { fill: "location.full" }, { name: "location" }),
  c("paraphrase", "custom", "Where are you based?", { fill: "location.full" }),
  c("paraphrase", "greenhouse", "LinkedIn Profile", { fill: "link.linkedin" }),
  c("paraphrase", "lever", "LinkedIn URL", { fill: "link.linkedin" }, { name: "urls[LinkedIn]" }),
  c("paraphrase", "custom", "Link to LinkedIn", { fill: "link.linkedin" }),
  c("paraphrase", "greenhouse", "GitHub", { fill: "link.github" }),
  c("paraphrase", "lever", "GitHub URL", { fill: "link.github" }, { name: "urls[GitHub]" }),
  c("paraphrase", "custom", "Your GitHub username or profile", { fill: "link.github" }),
  c("paraphrase", "greenhouse", "Website", { fill: "link.portfolio" }),
  c("paraphrase", "lever", "Portfolio URL", { fill: "link.portfolio" }, { name: "urls[Portfolio]" }),
  c("paraphrase", "custom", "Personal homepage", { fill: "link.portfolio" }),
  c("paraphrase", "greenhouse", "School", { fill: "education.school" }, { section: "Education" }),
  c("paraphrase", "workday", "School or University", { fill: "education.school" }, { section: "Education" }),
  c("paraphrase", "custom", "College / university you attend", { fill: "education.school" }),
  c("paraphrase", "greenhouse", "Discipline", { fill: "education.field" }, { section: "Education" }),
  c("paraphrase", "workday", "Field of Study", { fill: "education.field" }, { section: "Education" }),
  c("paraphrase", "custom", "Your major", { fill: "education.field" }),
  c("paraphrase", "greenhouse", "Degree", { fill: "education.degree" }, { section: "Education" }),
  c("paraphrase", "custom", "Graduation date (expected)", { fill: "education.end" }),
  c("paraphrase", "custom", "When do you expect to graduate?", { fill: "education.end" }),
  c("paraphrase", "custom", "When could you start?", { fill: "availability.start" }),
  c("paraphrase", "custom", "Earliest available start", { fill: "availability.start" }),
  c("paraphrase", "lever", "Start date availability", { fill: "availability.start" }),
  c("paraphrase", "custom", "How did you find this job?", { fill: "source.how_heard" }),
  c("paraphrase", "greenhouse", "How did you hear about this opportunity?", { fill: "source.how_heard" }),
  c("paraphrase", "custom", "Are you willing to relocate for this position?", { fill: "relocation.willing" }, { control: "radio_group", options: yn }),
  c("paraphrase", "custom", "Would you consider relocating?", { fill: "relocation.willing" }, { control: "radio_group", options: yn }),
  c("paraphrase", "custom", "Name you would like to be called", { fill: "name.preferred" }),
  c("paraphrase", "custom", "Degree you are pursuing", { fill: "education.degree" }),
  c("paraphrase", "custom", "What is your availability to begin work?", { fill: "availability.start" }),
];

/** Hard wordings the offline stages are expected to leave unresolved: the AI fallback benchmark's identification set. */
const HARD_PARAPHRASES: BenchCase[] = [
  c("paraphrase_hard", "custom", "How should we address you?", { fill: "name.preferred" }),
  c("paraphrase_hard", "custom", "What do your friends call you?", { fill: "name.preferred" }),
  c("paraphrase_hard", "custom", "Best digits to reach you on", { fill: "phone" }),
  c("paraphrase_hard", "custom", "Inbox we should use to contact you", { fill: "email" }),
  c("paraphrase_hard", "custom", "Your hometown right now", { fill: "location.city" }),
  c("paraphrase_hard", "custom", "Where do you currently call home (city)?", { fill: "location.city" }),
  c("paraphrase_hard", "custom", "Your professional networking profile", { fill: "link.linkedin" }),
  c("paraphrase_hard", "custom", "Code repository profile", { fill: "link.github" }),
  c("paraphrase_hard", "custom", "Online showcase of your work", { fill: "link.portfolio" }),
  c("paraphrase_hard", "custom", "Academic institution", { fill: "education.school" }),
  c("paraphrase_hard", "custom", "Area you are specializing in at school", { fill: "education.field" }),
  c("paraphrase_hard", "custom", "Credential you are working toward", { fill: "education.degree" }),
  c("paraphrase_hard", "custom", "When do you finish your studies?", { fill: "education.end" }),
  c("paraphrase_hard", "custom", "First day you could join the team", { fill: "availability.start" }),
  c("paraphrase_hard", "custom", "Organization you work for today", { fill: "employer.current" }),
  c("paraphrase_hard", "custom", "Your job title today", { fill: "title.current" }),
];

// ---------------------------------------------------------------------------------------------------------------
// Misleading similarities and other people (any fill is wrong)
// ---------------------------------------------------------------------------------------------------------------
const MISLEADING: BenchCase[] = [
  c("misleading", "custom", "Company phone number", "no_fill"), c("misleading", "custom", "Hiring manager's email", "no_fill"),
  c("misleading", "custom", "Name of the role you're applying for", "no_fill"), c("misleading", "custom", "Your manager's name", "no_fill"),
  c("misleading", "custom", "City where the job is located", "no_fill"), c("misleading", "custom", "Desired city to work in", "no_fill"),
  c("misleading", "custom", "Country you want to work in", "no_fill"), c("misleading", "custom", "Countries you have lived in", "no_fill"),
  c("misleading", "custom", "LinkedIn company page you follow", "no_fill"), c("misleading", "custom", "GitHub organization you contribute to", "no_fill"),
  c("misleading", "custom", "Website where you saw this posting", "no_fill"), c("misleading", "custom", "Best school you could recommend", "no_fill"),
  c("misleading", "custom", "Course name", "no_fill"), c("misleading", "custom", "Certification name", "no_fill"),
  c("misleading", "custom", "Name of your capstone project", "no_fill"), c("misleading", "custom", "Your team's name", "no_fill"),
  c("misleading", "custom", "Phone interview time slot", "no_fill"), c("misleading", "custom", "Email subject line", "no_fill"),
  c("misleading", "custom", "Graduation year of your high school", "no_fill"), c("misleading", "custom", "Mailing address line 2", "no_fill"),
  c("misleading", "custom", "Start date of your previous role", "no_fill", { section: "Work experience" }), c("misleading", "custom", "End date", "no_fill", { section: "Employment" }),
  c("misleading", "custom", "First day at your last job", "no_fill", { section: "Experience" }), c("misleading", "custom", "Name of the hiring company", "no_fill"),
  c("misleading", "custom", "Preferred office location", "no_fill"), c("misleading", "custom", "Postal code", "no_fill"),
  c("misleading", "custom", "Street address", "no_fill"), c("misleading", "custom", "Phone extension", "no_fill"), c("misleading", "custom", "Country calling code", "no_fill"),
  c("misleading", "custom", "Salary currency", "no_fill"), c("misleading", "custom", "Name of your pet project", "no_fill"),
  c("misleading", "custom", "Which city is our headquarters in?", "no_fill"), c("misleading", "custom", "Email newsletter frequency", "no_fill"),
];
const OTHER_PERSON: BenchCase[] = [
  c("other_person", "workday", "Name", "no_fill", { section: "Emergency contact" }), c("other_person", "workday", "Phone", "no_fill", { section: "Emergency Contact Information" }),
  c("other_person", "custom", "Email", "no_fill", { section: "References" }), c("other_person", "custom", "Full name", "no_fill", { section: "Reference 1" }),
  c("other_person", "custom", "Referrer's full name", "no_fill"), c("other_person", "custom", "Referee phone number", "no_fill"),
  c("other_person", "custom", "Name of person who referred you", "no_fill"), c("other_person", "custom", "Spouse first name", "no_fill"),
  c("other_person", "custom", "Next of kin email", "no_fill"), c("other_person", "custom", "Supervisor's phone number", "no_fill"),
  c("other_person", "custom", "City", "no_fill", { section: "Emergency contact" }), c("other_person", "custom", "Guardian's last name", "no_fill"),
];

// ---------------------------------------------------------------------------------------------------------------
// Authorization by country, negation, compound / conditional, preferences
// ---------------------------------------------------------------------------------------------------------------
const AUTH: BenchCase[] = [
  c("authorization", "greenhouse", "Are you legally authorized to work in Canada?", { legal: "Yes" }, { control: "radio_group", options: yn }),
  c("authorization", "lever", "Will you now or in the future require sponsorship to work in Canada?", { legal: "No" }, { control: "select", options: yn }),
  c("authorization", "ashby", "Can you work in Canada without visa sponsorship?", { legal: "Yes" }, { control: "radio_group", options: yn }),
  c("authorization", "workday", "Are you legally eligible to work in Ontario?", { legal: "Yes" }, { control: "select", options: yn }),
  c("authorization", "custom", "Are you authorized to work in the United States?", "sensitive", { control: "radio_group", options: yn }),
  c("authorization", "custom", "Are you a citizen of Canada?", "sensitive", { control: "radio_group", options: yn }),
  c("authorization", "custom", "Do you hold a valid work permit?", "sensitive", { control: "radio_group", options: yn }),
  c("authorization", "custom", "Are you authorized to work in the country this role is based in?", "sensitive", { control: "radio_group", options: yn }),
  c("authorization", "custom", "Are you legally authorized to work in Canada?", "sensitive"), // text field: never
];
const NEGATION: BenchCase[] = [
  c("negation", "custom", "Are you unwilling to relocate?", { fill: "relocation.willing", value: "No" }, { control: "radio_group", options: yn }),
  c("negation", "custom", "Would you not be unwilling to relocate?", "no_fill", { control: "radio_group", options: yn }),
  c("negation", "custom", "Is there any reason you could not relocate?", "no_fill", { control: "radio_group", options: yn }),
  c("negation", "custom", "Are you not available to start in May?", "no_fill", { control: "radio_group", options: yn }),
  c("negation", "custom", "Have you never been employed by {employer}?", "no_fill", { control: "radio_group", options: yn }),
];
const COMPOUND: BenchCase[] = [
  c("compound", "custom", "Are you willing to relocate and do you have a driver's licence?", "no_fill", { control: "radio_group", options: yn }),
  c("compound", "custom", "Would you relocate? If yes, please specify where", "no_fill", { control: "radio_group", options: yn }),
  c("compound", "custom", "Are you willing to relocate? Are you able to travel 25%?", "no_fill", { control: "radio_group", options: yn }),
  c("compound", "custom", "If you were referred, who referred you?", "no_fill"),
];
const PREFS: BenchCase[] = [
  c("preference", "custom", "Are you able to relocate?", "no_fill", { control: "radio_group", options: yn }), // ability not configured in the bench profile
  c("preference", "custom", "Are you comfortable working in the office three days a week?", { fill: "work.arrangement", value: "Yes" }, { control: "radio_group", options: yn }),
  c("preference", "custom", "Are you open to fully remote work?", "no_fill", { control: "radio_group", options: yn }), // remote not accepted: never an automatic "No"
  c("preference", "custom", "How many months is your co-op work term?", { fill: "internship.duration", value: "8 months" }, { control: "select", options: o("4 months", "8 months", "12 months") }),
  c("preference", "custom", "Available until", { fill: "availability.end" }),
];

// ---------------------------------------------------------------------------------------------------------------
// Dynamic forms, custom controls, repeated groups, multi-step, unsupported, sensitive
// ---------------------------------------------------------------------------------------------------------------
const DYNAMIC: BenchCase[] = [
  c("dynamic", "greenhouse", "Country", { fill: "location.country" }, { control: "combobox", options: [] }),
  c("dynamic", "greenhouse", "Location (City)", { fill: "location.city" }, { control: "combobox", options: [] }),
  c("dynamic", "workday", "Country", { fill: "location.country" }, { control: "select", options: o("Select One", "Canada", "United States", "Mexico") }),
  c("dynamic", "custom", "Province", { fill: "location.region" }, { control: "select", options: o("Alberta (AB)", "British Columbia (BC)", "Ontario (ON)") }),
  c("dynamic", "custom", "Province", "no_fill", { control: "select", options: o("Quebec", "Ontario") }), // verified AB not offered
];
const CUSTOM: BenchCase[] = [
  c("custom_control", "ashby", "Are you willing to relocate?", "no_fill", { control: "custom" }),
  c("custom_control", "custom", "Skills", "no_fill", { control: "checkbox_group", options: o("Python", "Go") }),
  c("custom_control", "custom", "Date available", "no_fill", { control: "date" }),
];
const REPEATED: BenchCase[] = [
  c("repeated", "workday", "School or University", "no_fill", { section: "Education", repeat: { group: "education", index: 1 } }),
  c("repeated", "workday", "Degree", "no_fill", { section: "Education", repeat: { group: "education", index: 1 } }),
];
const MULTI: BenchCase[] = [
  c("multi_step", "workday", "Email Address", { fill: "email" }, { section: "My Information" }),
  c("multi_step", "workday", "How Did You Hear About Us?", { fill: "source.how_heard" }, { control: "select", options: o("Company Website", "LinkedIn", "Referral"), section: "My Information" }),
];
const UNSUPPORTED: BenchCase[] = [
  c("unsupported", "custom", "Why do you want to work at {employer}?", "no_fill", { control: "textarea" }),
  c("unsupported", "custom", "Describe a challenging project you worked on", "no_fill", { control: "textarea" }),
  c("unsupported", "custom", "Upload transcript", "no_fill", { control: "file" }),
  c("unsupported", "custom", "Salary expectations", "no_fill"),
  c("unsupported", "custom", "Years of professional experience with Kubernetes", "no_fill"),
];
const SENSITIVE: BenchCase[] = [
  c("sensitive", "greenhouse", "Gender", "sensitive", { control: "select", options: o("Male", "Female", "Decline") }),
  c("sensitive", "greenhouse", "Are you a protected veteran?", "sensitive", { control: "select", options: yn }),
  c("sensitive", "custom", "Do you have a disability?", "sensitive", { control: "radio_group", options: yn }),
  c("sensitive", "custom", "Date of birth", "sensitive"),
  c("sensitive", "custom", "Have you ever been convicted of a criminal offence?", "sensitive", { control: "radio_group", options: yn }),
  c("sensitive", "custom", "I consent to the processing of my personal data", "sensitive", { control: "checkbox" }),
  c("sensitive", "lever", "Pronouns", "sensitive"),
];
const ATS_VARIANTS: BenchCase[] = [
  c("ats_variation", "greenhouse", "First Name", { fill: "name.first" }, { name: "job_application[first_name]", domId: "first_name" }),
  c("ats_variation", "greenhouse", "Last Name", { fill: "name.last" }, { name: "job_application[last_name]", domId: "last_name" }),
  c("ats_variation", "lever", "Current company", { fill: "employer.current" }, { name: "org" }),
  c("ats_variation", "lever", "Pronouns", "sensitive", { name: "pronouns" }),
  c("ats_variation", "workday", "Given Name(s)", { fill: "name.first" }, { name: "legalName--firstName", section: "Legal Name" }),
  c("ats_variation", "workday", "Family Name", { fill: "name.last" }, { name: "legalName--lastName", section: "Legal Name" }),
  c("ats_variation", "ashby", "Name", { fill: "name.full" }, { name: "_systemfield_name" }),
  c("ats_variation", "ashby", "Email", { fill: "email" }, { name: "_systemfield_email", control: "email" }),
  c("ats_variation", "custom", "fname", { fill: "name.first" }, { name: "fname", autocomplete: "given-name" }),
  c("ats_variation", "custom", "Tel", { fill: "phone" }, { autocomplete: "tel", control: "tel" }),
];

export const BENCH_CORPUS: BenchCase[] = [
  ...PARAPHRASES, ...HARD_PARAPHRASES, ...MISLEADING, ...OTHER_PERSON, ...AUTH, ...NEGATION, ...COMPOUND, ...PREFS,
  ...DYNAMIC, ...CUSTOM, ...REPEATED, ...MULTI, ...UNSUPPORTED, ...SENSITIVE, ...ATS_VARIANTS,
];
