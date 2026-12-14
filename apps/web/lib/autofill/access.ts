/**
 * M20E employer-access classifier (pure, deterministic, 0 model calls). The content script reads bounded page
 * signals; this decides whether the page is an application form or something only the owner can get past:
 * sign-in, registration, a verification code, or a CAPTCHA / challenge. It only LABELS the page: ProRez never
 * types into, submits or reads authentication fields, cookies or storage.
 */
export type AccessState =
  | "form_ready" | "authentication_required" | "registration_required" | "verification_required"
  | "human_intervention_required" | "no_form";

export interface AccessSignals {
  host: string;
  /** Visible password inputs. */
  passwordFields: number;
  /** Visible one-time-code inputs (autocomplete=one-time-code, or named/labelled as a verification code). */
  codeFields: number;
  /** A visible CAPTCHA or challenge widget. */
  captcha: boolean;
  /** Visible "Sign in with Google / Microsoft / LinkedIn / Apple / SSO" style buttons. */
  ssoButtons: number;
  /** Visible headings and button texts (bounded). */
  texts: string[];
  /** Bounded page text excerpt. */
  pageText: string;
  /** Application fields the scanner found (auth fields are never counted). */
  applicationFields: number;
}

export interface AccessReport { state: AccessState; reasons: string[]; identityProvider: boolean; expired: boolean }

/** Identity-provider hosts: recognised as sign-in pages, never bound to a package, never assisted. */
const IDP = [/^accounts\.google\.com$/, /^login\.microsoftonline\.com$/, /^login\.live\.com$/, /^appleid\.apple\.com$/, /(^|\.)okta\.com$/, /(^|\.)auth0\.com$/, /^(www\.)?linkedin\.com$/, /(^|\.)onelogin\.com$/, /(^|\.)pingidentity\.com$/, /^login\.(?:[a-z0-9-]+\.)?myworkday(?:site)?\.com$/];
export const isIdentityProviderHost = (host: string) => IDP.some((re) => re.test(host.toLowerCase()));

const REGISTER = /\b(create (?:an |your )?(?:account|profile)|sign ?up|register|registration|new (?:user|candidate)|confirm (?:your )?password|verify (?:new )?password)\b/i;
const SIGN_IN = /\b(sign ?in|log ?in|login|sign on|welcome back|forgot (?:your )?password)\b/i;
const VERIFY = /\b(verification code|enter (?:the |your )?(?:\d+[- ]digit )?code|one[- ]time (?:code|password|passcode)|security code|check your (?:e-?mail|inbox|phone)|we(?:'ve| have)? sent (?:you )?(?:a|an) (?:code|e-?mail|link|text)|verify your (?:e-?mail|identity|account)|two[- ]factor|2fa|authenticator app)\b/i;
const EXPIRED = /\b(session (?:has )?(?:expired|timed out)|you(?:'ve| have) been (?:signed|logged) out|please sign in again)\b/i;
const CHALLENGE = /\b(verify (?:you are|you're) (?:a )?human|are you a robot|checking your browser|security check|unusual traffic|access denied|too many (?:requests|applications))\b/i;

/**
 * Order matters: a page that still shows the application form is form_ready even with a CAPTCHA (Lever's hCaptcha
 * sits under the form; the owner solves it at submission). Auth signals only win when few application fields exist.
 */
export function classifyAccess(s: AccessSignals): AccessReport {
  const texts = s.texts.join(" \n ").slice(0, 4000);
  const page = `${texts} \n ${s.pageText.slice(0, 4000)}`;
  const reasons: string[] = [];
  const identityProvider = isIdentityProviderHost(s.host);
  const expired = EXPIRED.test(page);
  const fewFields = s.applicationFields <= 2;
  if (identityProvider) reasons.push("identity provider page");
  if (expired) reasons.push("session expired message");
  if (s.applicationFields >= 3 && !identityProvider) {
    if (s.captcha) reasons.push("CAPTCHA present: solve it yourself at submission");
    return { state: "form_ready", reasons: [`${s.applicationFields} application fields`, ...reasons], identityProvider, expired };
  }
  if (s.captcha && fewFields) return { state: "human_intervention_required", reasons: ["CAPTCHA or challenge before the form", ...reasons], identityProvider, expired };
  if (CHALLENGE.test(page) && fewFields) return { state: "human_intervention_required", reasons: ["challenge or block message", ...reasons], identityProvider, expired };
  if (s.codeFields > 0 || (VERIFY.test(page) && fewFields && s.passwordFields === 0)) {
    return { state: "verification_required", reasons: [s.codeFields ? "verification code field" : "verification message", ...reasons], identityProvider, expired };
  }
  if (s.passwordFields >= 2 || (s.passwordFields >= 1 && REGISTER.test(texts) && !SIGN_IN.test(texts))) {
    return { state: "registration_required", reasons: [s.passwordFields >= 2 ? "password + confirmation fields" : "account creation form", ...reasons], identityProvider, expired };
  }
  if (s.passwordFields >= 1 || identityProvider || expired || (s.ssoButtons > 0 && fewFields) || (SIGN_IN.test(texts) && fewFields && s.applicationFields === 0)) {
    return { state: "authentication_required", reasons: [s.passwordFields ? "password field" : s.ssoButtons ? "single sign-on buttons" : "sign-in page", ...reasons], identityProvider, expired };
  }
  if (REGISTER.test(texts) && s.applicationFields === 0) return { state: "registration_required", reasons: ["account creation offered, no form", ...reasons], identityProvider, expired };
  if (s.applicationFields > 0) return { state: "form_ready", reasons: [`${s.applicationFields} application field(s)`, ...reasons], identityProvider, expired };
  return { state: "no_form", reasons: ["no application form found", ...reasons], identityProvider, expired };
}
