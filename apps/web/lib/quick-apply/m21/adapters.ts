/**
 * M21.6 Provider-Specific Submission Adapters (Greenhouse, Ashby, and Lever human-assisted).
 *
 * Strictly gated by `executeAuthorizedSubmission` (`PROREZ_M21_AUTHORIZED_APPLY=on` AND
 * `PROREZ_M21_AUTO_SUBMIT=on`, both OFF by default in production).
 *
 * Safety invariants:
 * - Never assumes a button click or HTTP 200 alone means the employer received the application.
 * - Requires provider-specific DOM/URL confirmation signals on the authorized origin.
 * - Revalidates browser URL/origin immediately before and after submission.
 * - Returns `outcome_unknown` whenever submission was triggered without clear confirmation or
 *   form validation rejection (locking blind automatic retries until owner verifies).
 * - Never bypasses CAPTCHA, MFA, or employer authentication gates (`human_intervention_required`).
 * - Lever stays human-assisted whenever hCaptcha/challenge is present.
 */
import { urlInBinding, type JobIdentity } from "../../autofill/binding";
import type { AdapterPreflightCheck, AdapterSubmitResult, SubmissionAdapter, SubmissionAdapterContext } from "./executor";

export interface BrowserSubmitObservation {
  url: string;
  /** Visible confirmation selector/text matched after submit (null if none). */
  confirmationText?: string | null;
  confirmationSelectorMatched?: boolean;
  receiptRef?: string | null;
  /** Visible form validation errors keeping the candidate on the form. */
  validationErrors?: string[];
  /** Detected CAPTCHA / MFA / sign-in blocker. */
  blocker?: { kind: "captcha" | "authentication" | "mfa" | "unsupported"; detail: string } | null;
  /** True if the submit click could not complete or connection dropped mid-submit. */
  networkAmbiguous?: boolean;
}

export interface BrowserSubmitDriver {
  getUrl(): Promise<string>;
  detectBlocker(): Promise<{ kind: "captcha" | "authentication" | "mfa" | "unsupported"; detail: string } | null>;
  listRequiredQuestions(): Promise<string[]>;
  clickSubmit(): Promise<{ clicked: boolean; error?: string }>;
  waitForObservation(timeoutMs: number): Promise<BrowserSubmitObservation>;
}

const GREENHOUSE_CONFIRM_RE = /\b(thank you for applying|application (?:has been )?(?:submitted|received)|we(?:'ve| have) received your application)\b/i;
const ASHBY_CONFIRM_RE = /\b(your application (?:has been )?submitted|thanks? for applying|application received)\b/i;

function bindingFromContext(ctx: SubmissionAdapterContext): JobIdentity | null {
  const e = ctx.snapshot.employer;
  if (!e.provider || !e.boardToken || !e.postingId) return null;
  return {
    provider: e.provider,
    boardToken: e.boardToken,
    postingId: e.postingId,
  };
}

function sameOrigin(url: string, expectedOrigin: string | null): boolean {
  if (!expectedOrigin) return false;
  try {
    return new URL(url).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function isGreenhouseConfirmation(obs: BrowserSubmitObservation, expectedOrigin: string | null): boolean {
  if (!sameOrigin(obs.url, expectedOrigin)) return false;
  if (obs.confirmationSelectorMatched) return true;
  if (obs.confirmationText && GREENHOUSE_CONFIRM_RE.test(obs.confirmationText)) return true;
  try {
    const pathname = new URL(obs.url).pathname.toLowerCase();
    if (pathname.includes("/confirmation") && Boolean(obs.confirmationText?.trim())) return true;
  } catch {
    return false;
  }
  return false;
}

function isAshbyConfirmation(obs: BrowserSubmitObservation, expectedOrigin: string | null): boolean {
  if (!sameOrigin(obs.url, expectedOrigin)) return false;
  if (obs.confirmationSelectorMatched) return true;
  if (obs.confirmationText && ASHBY_CONFIRM_RE.test(obs.confirmationText)) return true;
  try {
    const pathname = new URL(obs.url).pathname.toLowerCase();
    if ((pathname.includes("/submitted") || pathname.includes("/confirmation")) && Boolean(obs.confirmationText?.trim())) return true;
  } catch {
    return false;
  }
  return false;
}

function createProviderAdapter(
  provider: "greenhouse" | "ashby",
  driver: BrowserSubmitDriver,
  isConfirmed: (obs: BrowserSubmitObservation, expectedOrigin: string | null) => boolean,
  timeoutMs = 15_000,
): SubmissionAdapter {
  return {
    provider,
    supportsAutomatedSubmit: true,

    async preflightCheck(ctx: SubmissionAdapterContext): Promise<AdapterPreflightCheck> {
      const observedUrl = await driver.getUrl();
      const binding = bindingFromContext(ctx);
      if (!binding || !urlInBinding(observedUrl, binding)) {
        return {
          ok: false,
          observedUrl,
          reason: `Browser navigated away from the authorized ${provider} posting before submission.`,
        };
      }
      const blocker = await driver.detectBlocker();
      if (blocker) {
        return {
          ok: false,
          requiresHuman: true,
          observedUrl,
          reason: `${blocker.kind}: ${blocker.detail}`,
        };
      }
      const observedRequiredQuestions = await driver.listRequiredQuestions();
      return { ok: true, observedUrl, observedRequiredQuestions };
    },

    async executeSubmit(ctx: SubmissionAdapterContext): Promise<AdapterSubmitResult> {
      const binding = bindingFromContext(ctx);
      const beforeUrl = await driver.getUrl();
      if (!binding || !urlInBinding(beforeUrl, binding)) {
        return {
          outcome: "not_submitted",
          reason: `Aborted before submit click: browser URL does not match authorized ${provider} posting.`,
        };
      }
      const preBlocker = await driver.detectBlocker();
      if (preBlocker) {
        return {
          outcome: "human_intervention_required",
          reason: `${preBlocker.kind}: ${preBlocker.detail}`,
        };
      }

      const clicked = await driver.clickSubmit();
      if (!clicked.clicked) {
        return {
          outcome: "not_submitted",
          reason: clicked.error ?? "Submit button could not be clicked; form was not submitted.",
        };
      }

      const obs = await driver.waitForObservation(timeoutMs);
      if (obs.blocker) {
        return {
          outcome: "human_intervention_required",
          reason: `${obs.blocker.kind}: ${obs.blocker.detail}`,
        };
      }
      if (isConfirmed(obs, ctx.snapshot.destinationOrigin)) {
        return {
          outcome: "submitted",
          reason: `Verified ${provider} confirmation on authorized origin.`,
          receiptRef: obs.receiptRef ?? null,
        };
      }
      if (obs.validationErrors && obs.validationErrors.length > 0 && !obs.networkAmbiguous) {
        return {
          outcome: "not_submitted",
          reason: `Form validation prevented submission: ${obs.validationErrors.slice(0, 3).join("; ")}`,
        };
      }
      // Submit was clicked, no validation rejection appeared, and no provider-specific confirmation was observed.
      // Never blindly retry: lock as outcome_unknown until owner verifies on the employer portal.
      return {
        outcome: "outcome_unknown",
        reason: obs.networkAmbiguous
          ? `Connection or page state became ambiguous after clicking submit on ${provider}; manual verification required before any retry.`
          : `Submit was clicked on ${provider} but no provider-specific confirmation was detected; manual verification required (automatic retry locked).`,
      };
    },
  };
}

export function createGreenhouseSubmissionAdapter(driver: BrowserSubmitDriver, timeoutMs = 15_000): SubmissionAdapter {
  return createProviderAdapter("greenhouse", driver, isGreenhouseConfirmation, timeoutMs);
}

export function createAshbySubmissionAdapter(driver: BrowserSubmitDriver, timeoutMs = 15_000): SubmissionAdapter {
  return createProviderAdapter("ashby", driver, isAshbyConfirmation, timeoutMs);
}

/**
 * Lever adapter remains human-assisted because Lever postings routinely require hCaptcha/Cloudflare verification.
 */
export function createLeverHumanAssistedAdapter(driver: BrowserSubmitDriver): SubmissionAdapter {
  return {
    provider: "lever",
    supportsAutomatedSubmit: false,
    async preflightCheck(): Promise<AdapterPreflightCheck> {
      const observedUrl = await driver.getUrl();
      return {
        ok: false,
        requiresHuman: true,
        observedUrl,
        reason: "Lever applications require human submission (mandatory hCaptcha / anti-bot verification).",
      };
    },
    async executeSubmit(): Promise<AdapterSubmitResult> {
      return {
        outcome: "human_intervention_required",
        reason: "Lever automated submission is disabled; complete CAPTCHA and submit manually.",
      };
    },
  };
}
