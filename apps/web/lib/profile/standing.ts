/**
 * Student standing, derived from the verified education record and its dates (never from wording or a model).
 * "Currently enrolled" is a fact about dates: a programme that has started and not ended. A finished, future or undated
 * programme never counts as enrolment, and a year of study is never guessed (co-op terms make it unknowable from dates).
 */
export interface EducationRecord { id: string; kind: string; title: string; organization: string | null; startDate: Date | string | null; endDate: Date | string | null; isCurrent: boolean }
export type StudyState = "enrolled" | "completed" | "future" | "unknown";
export type StudyLevel = "undergraduate" | "graduate" | "other";
export interface Standing { id: string; title: string; state: StudyState; level: StudyLevel; expected: string | null }

const time = (d: Date | string | null) => { if (!d) return null; const t = new Date(d).getTime(); return Number.isNaN(t) ? null : t; };
const levelOf = (title: string): StudyLevel =>
  /\b(?:master|ph\.?\s?d|doctor(?:ate|al)|m\.?\s?sc|m\.?\s?eng|m\.?\s?a\.?\s?sc|mba)\b/i.test(title) ? "graduate"
    : /\b(?:bachelor(?:'?s)?|b\.?\s?sc|b\.?\s?eng|b\.?\s?a\.?\s?sc|b\.?\s?comm?|b\.?s\.?|b\.?a\.?|undergraduate)\b/i.test(title) ? "undergraduate" : "other";

export function standingOf(x: EducationRecord, at: Date): Standing {
  const s = time(x.startDate), e = time(x.endDate), now = at.getTime();
  const state: StudyState = s !== null && s > now ? "future"
    : e !== null && e <= now ? "completed"
    : s !== null && (e !== null || x.isCurrent) ? "enrolled" : "unknown";
  return { id: x.id, title: x.title, state, level: levelOf(x.title), expected: state === "enrolled" && e !== null ? new Date(e).toISOString().slice(0, 7) : null };
}
export const standings = (xs: readonly EducationRecord[], at: Date): Standing[] => xs.filter((x) => x.kind === "education").map((x) => standingOf(x, at));

export interface StudyAsk { enrolment: boolean; completed: boolean; degree: boolean; graduateOnly: boolean; yearOfStudy: boolean }
/** What an education requirement asks about standing. */
export function studyAsk(text: string): StudyAsk {
  const graduate = /\b(?:graduate (?:student|degree|program(?:me)?|studies)|master'?s?|ph\.?\s?d|doctoral)\b/i.test(text.replace(/\bundergraduate\b/gi, " "));
  const yearOfStudy = /\b(?:(?:first|second|third|fourth|fifth|final|1st|2nd|3rd|4th|5th)[^.;]{0,30}\byears?\b|penultimate year)/i.test(text);
  return {
    enrolment: yearOfStudy || /\b(?:enrol(?:l)?(?:ed|ment|ling)|pursuing|seeking (?:an? )?[^.;]{0,30}degree|working towards?|will (?:obtain|complete|graduate)|expect(?:ed|ing)? (?:to )?(?:graduat|complet)\w*|currently in (?:the|your|a)|(?:current|registered|full[- ]time|university|college|post-?secondary|undergraduate|returning) students?)\b/i.test(text),
    completed: /\b(?:completed|completion of|graduated|holds?|obtained|earned|recent graduates?)\b/i.test(text),
    degree: /\b(?:degree|diploma|bachelor|master|b\.?sc|b\.?eng)/i.test(text),
    graduateOnly: graduate && !/\b(?:undergraduate|bachelor|b\.?sc|b\.?eng|diploma)/i.test(text),
    yearOfStudy,
  };
}
