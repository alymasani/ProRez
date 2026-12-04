/**
 * ATS platform profiles (ATS-1). Only what each vendor documents publicly,
 * with the source and the date it was checked. Features are "documented",
 * "configurable" (exists, the employer decides whether to use it) or
 * "unknown". No proprietary scoring is modelled and no platform changes the
 * alignment index: a profile only adds advice.
 */
export type AtsPlatform = "greenhouse" | "lever" | "ashby" | "workday" | "smartrecruiters" | "generic";
export type Availability = "documented" | "configurable" | "unknown";
export interface PlatformFeature { availability: Availability; note: string; source: string | null }
export interface PlatformProfile {
  id: AtsPlatform; name: string; verified: string;
  parsing: PlatformFeature; keywordSearch: PlatformFeature; semanticMatching: PlatformFeature;
  recruiterCriteria: PlatformFeature; knockoutQuestions: PlatformFeature;
  advice: string[];
}

const VERIFIED = "2026-11-30";
const GH_PARSE = "https://support.greenhouse.io/hc/en-us/articles/200989175-Unsuccessful-resume-parse";

export const PROFILES: Record<AtsPlatform, PlatformProfile> = {
  greenhouse: {
    id: "greenhouse", name: "Greenhouse", verified: VERIFIED,
    parsing: { availability: "documented", note: "Résumés over 2.5 MB are attached but not parsed. Columns, tables, headers/footers, graphics and contact details in a header, footer or text box can cause a failed or partial parse. Accepts .pdf, .doc, .docx, .rtf, .txt.", source: GH_PARSE },
    keywordSearch: { availability: "documented", note: "Recruiters can run full-text and Boolean searches over résumé text and notes; keywords must match exactly, and can be marked Required (AND) or Preferred (OR).", source: "https://support.greenhouse.io/hc/en-us/articles/115004600186-Search-resumes-for-keywords" },
    semanticMatching: { availability: "unknown", note: "No public documentation of semantic skill matching for résumé search.", source: null },
    recruiterCriteria: { availability: "configurable", note: "Keyword filtering is set up by the employer per search.", source: "https://www.greenhouse.com/product-features/greenhouse-talent-filtering-keyword-search" },
    knockoutQuestions: { availability: "unknown", note: "Application questions exist; automatic rejection rules are not confirmed in the official pages reviewed.", source: null },
    advice: ["Use the exact terms from the posting (search is literal): write both the acronym and the full name once where natural.", "Keep contact details in the body, not a header or footer."],
  },
  lever: {
    id: "lever", name: "Lever", verified: VERIFIED,
    parsing: { availability: "documented", note: "Résumés saved as images (JPG, PNG) cannot be parsed; if text cannot be selected it is likely not parseable.", source: "https://help.lever.co/hc/en-us/articles/20087345054749-Understanding-Resume-Parsing" },
    keywordSearch: { availability: "documented", note: "Keyword and Boolean search across the database, with a filter limited to parsed résumé text.", source: "https://help.lever.co/hc/en-us/articles/20087317030685" },
    semanticMatching: { availability: "unknown", note: "Not documented publicly.", source: null },
    recruiterCriteria: { availability: "documented", note: "Advanced search can filter by years of experience computed from dates parsed from the résumé.", source: "https://help.lever.co/hc/en-us/articles/20087212721309" },
    knockoutQuestions: { availability: "unknown", note: "Not covered in the pages reviewed.", source: null },
    advice: ["Write every role's dates in a consistent \"Mon YYYY – Mon YYYY\" form: years of experience are computed from parsed dates."],
  },
  ashby: {
    id: "ashby", name: "Ashby", verified: VERIFIED,
    parsing: { availability: "documented", note: "Uploaded résumés are parsed to fill candidate details; files must be 16 MB or smaller for full-text search and auto-fill (50 MB upload limit). Optional enhanced parsing for complex layouts.", source: "https://docs.ashbyhq.com/application-forms" },
    keywordSearch: { availability: "documented", note: "Full-text search over résumés within the size limit.", source: "https://docs.ashbyhq.com/application-forms" },
    semanticMatching: { availability: "configurable", note: "Optional AI-assisted application review looks for evidence that a candidate meets employer-defined criteria (Meets / Does not meet).", source: "https://www.ashbyhq.com/product-updates/ai-assisted-application-review" },
    recruiterCriteria: { availability: "configurable", note: "Criteria for AI-assisted review are defined by the employer.", source: "https://www.ashbyhq.com/product-updates/ai-assisted-application-review" },
    knockoutQuestions: { availability: "configurable", note: "Auto-reject rules can archive candidates based on answers to global application questions (enterprise plan).", source: "https://docs.ashbyhq.com/global-application-questions-and-global-auto-reject-rules" },
    advice: ["Make each requirement's evidence explicit in a bullet: criteria-based review looks for evidence, not keyword counts.", "Answer eligibility questions carefully; auto-reject rules act on answers, not the résumé."],
  },
  workday: {
    id: "workday", name: "Workday", verified: VERIFIED,
    parsing: { availability: "documented", note: "Résumé parsing fills profile fields for review, but does not auto-fill Skills or Languages; candidates add skills on the application.", source: "https://doc.workday.com/admin-guide/en-us/human-capital-management/recruiting/candidates/set-up-prospects-and-candidates/hdc1552497830785.html" },
    keywordSearch: { availability: "unknown", note: "Not covered in the pages reviewed.", source: null },
    semanticMatching: { availability: "configurable", note: "Candidate Skills Match uses machine learning to compare skills from the application with skills on the requisition.", source: "https://doc.workday.com/admin-guide/en-us/human-capital-management/recruiting/candidates/candidate-skills-match/bmj1604095304483.html" },
    recruiterCriteria: { availability: "configurable", note: "Condition rules can advance or decline candidates using application, requisition and questionnaire data.", source: "https://doc.workday.com/admin-guide/en-us/human-capital-management/recruiting/candidates/prospect-and-candidate-management/uwd1485375819245.html" },
    knockoutQuestions: { availability: "configurable", note: "Disqualification questions (e.g. work eligibility, sponsorship) can decline candidates automatically if the employer configures it.", source: "https://doc.workday.com/workday-education/en-us/course-manuals/recruiting-for-administrators/the-job-application-business-process.html" },
    advice: ["Re-enter your key skills in the application's Skills field: Workday does not fill Skills from the résumé.", "Check every auto-filled field (dates, titles) before submitting."],
  },
  smartrecruiters: {
    id: "smartrecruiters", name: "SmartRecruiters", verified: VERIFIED,
    parsing: { availability: "unknown", note: "No public candidate-facing parsing documentation found.", source: null },
    keywordSearch: { availability: "documented", note: "A candidate search API exists for employers.", source: "https://developers.smartrecruiters.com/reference/candidatesall-1" },
    semanticMatching: { availability: "unknown", note: "Not documented publicly for résumé matching.", source: null },
    recruiterCriteria: { availability: "configurable", note: "Screening questions are configured per job.", source: "https://developers.smartrecruiters.com/docs/get-application-screening-questions-and-privacy-policies" },
    knockoutQuestions: { availability: "configurable", note: "Knockout questions (e.g. availability, right to work) can be configured from a question library.", source: "https://www.smartrecruiters.com/resources/article/7-ways-to-make-high-volume-hiring-easier/" },
    advice: ["Expect screening questions on availability and right to work; answer them consistently with your résumé."],
  },
  generic: {
    id: "generic", name: "Unknown ATS", verified: VERIFIED,
    parsing: { availability: "unknown", note: "Unknown system: assume a conventional text parser.", source: null },
    keywordSearch: { availability: "unknown", note: "Most systems offer keyword search; matching may be literal.", source: null },
    semanticMatching: { availability: "unknown", note: "Unknown.", source: null },
    recruiterCriteria: { availability: "unknown", note: "Unknown.", source: null },
    knockoutQuestions: { availability: "unknown", note: "Unknown.", source: null },
    advice: ["Single column, standard headings, real text, contact details in the body, exact posting terms where your evidence supports them."],
  },
};

/** The ATS behind a posting from its URLs (board host), or generic. */
export function detectPlatform(urls: readonly (string | null | undefined)[]): AtsPlatform {
  for (const u of urls) {
    if (!u) continue;
    let host = "";
    try { host = new URL(u).hostname.toLowerCase(); } catch { continue; }
    if (/(^|\.)greenhouse\.io$/.test(host)) return "greenhouse";
    if (/(^|\.)lever\.co$/.test(host)) return "lever";
    if (/(^|\.)ashbyhq\.com$/.test(host)) return "ashby";
    if (/myworkdayjobs\.com$|(^|\.)workday\.com$/.test(host)) return "workday";
    if (/(^|\.)smartrecruiters\.com$/.test(host)) return "smartrecruiters";
  }
  return "generic";
}
