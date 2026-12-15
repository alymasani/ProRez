/**
 * Verified employer display-name normalization.
 *
 * Maps raw ATS board identifiers (e.g. Workday board tokens like "Capitalonecareers") to clean,
 * verified human-readable display names for Telegram alerts, Quick Apply panels, cover letter checks,
 * and dashboard views, without mutating canonical database identities or merging distinct employers.
 */
const VERIFIED_BOARD_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  capitalonecareers: "Capital One",
  capital_one: "Capital One",
  "capital-one": "Capital One",
  rivianvw: "Rivian & Volkswagen Group",
  gdmsi: "General Dynamics Mission Systems",
};

export function displayEmployerName(company: string | null | undefined): string {
  const raw = (company ?? "").trim();
  if (!raw) return "";
  const key = raw.toLowerCase().replace(/\s+/g, "");
  return VERIFIED_BOARD_DISPLAY_NAMES[key] ?? raw;
}
