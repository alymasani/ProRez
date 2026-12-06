export const QUALITY_LABEL_TEXT: Record<string, string> = {
  valuable_accomplishment: "Valuable engineering accomplishment",
  low_value_observation: "Valid but low-value observation",
  duplicate: "Duplicate accomplishment",
  incorrect_interpretation: "Incorrect technical interpretation",
  incorrect_ownership: "Incorrect ownership",
  unsupported_or_misleading: "Unsupported or misleading claim",
};
export const STATE_LABEL: Record<string, string> = { extracted: "Extracted", needs_review: "Needs review", approved: "Approved", rejected: "Rejected", superseded: "Superseded", stale: "Outdated" };
export const HISTORICAL_TEXT: Record<string, { tone: "success" | "info" | "warning" | "danger" | "muted"; label: string; help: string }> = {
  current: { tone: "muted", label: "Sources current", help: "The cited files still match the repository." },
  source_changed: { tone: "info", label: "Source changed", help: "Completed work stays valid as of the analysed commit. Statements about what the code does now may be outdated; look again if you rely on them." },
  needs_confirmation: { tone: "warning", label: "Source removed: confirm", help: "All cited files are gone. This is excluded from résumés until you confirm it is historical work, re-review it, or retire it." },
  historical_confirmed: { tone: "success", label: "Confirmed historical work", help: "You confirmed this is completed work even though the code has since changed or been removed." },
  stale_proposal: { tone: "warning", label: "Outdated proposal", help: "The cited code changed before you approved this; re-review or retire it." },
  revoked: { tone: "danger", label: "Revoked", help: "You withdrew your approval. It is not used in résumés." },
  inactive: { tone: "muted", label: "Inactive", help: "Rejected or superseded." },
};
