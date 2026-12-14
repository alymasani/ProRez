import { describe, expect, it } from "vitest";
import { classifyAccess, isIdentityProviderHost, type AccessSignals } from "./access";

const sig = (o: Partial<AccessSignals>): AccessSignals => ({ host: "acme.wd3.myworkdayjobs.com", passwordFields: 0, codeFields: 0, captcha: false, ssoButtons: 0, texts: [], pageText: "", applicationFields: 0, ...o });

describe("M20E access classifier (deterministic, page labels only)", () => {
  it("application form → form_ready, even with a CAPTCHA under it (Lever)", () => {
    expect(classifyAccess(sig({ applicationFields: 11 })).state).toBe("form_ready");
    const lever = classifyAccess(sig({ host: "jobs.lever.co", applicationFields: 11, captcha: true }));
    expect(lever.state).toBe("form_ready");
    expect(lever.reasons.join(" ")).toMatch(/CAPTCHA/);
  });
  it("sign-in vs registration vs verification are told apart (minimal pairs)", () => {
    expect(classifyAccess(sig({ passwordFields: 1, texts: ["Sign In", "Forgot your password?"] })).state).toBe("authentication_required");
    expect(classifyAccess(sig({ passwordFields: 2, texts: ["Create Account", "Verify New Password"] })).state).toBe("registration_required");
    expect(classifyAccess(sig({ passwordFields: 1, texts: ["Create Account"] })).state).toBe("registration_required");
    expect(classifyAccess(sig({ passwordFields: 1, texts: ["Create Account", "Already have an account? Sign In"] })).state).toBe("authentication_required");
    expect(classifyAccess(sig({ codeFields: 1, texts: ["Enter verification code"] })).state).toBe("verification_required");
    expect(classifyAccess(sig({ pageText: "We have sent you an email. Check your email to verify your account." })).state).toBe("verification_required");
  });
  it("SSO-only, identity-provider and expired-session pages need sign-in", () => {
    expect(classifyAccess(sig({ ssoButtons: 2, texts: ["Sign in with Google", "Sign in with Microsoft"] })).state).toBe("authentication_required");
    const idp = classifyAccess(sig({ host: "accounts.google.com", applicationFields: 0 }));
    expect(idp).toMatchObject({ state: "authentication_required", identityProvider: true });
    expect(classifyAccess(sig({ pageText: "Your session has expired. Please sign in again." }))).toMatchObject({ state: "authentication_required", expired: true });
  });
  it("a CAPTCHA or block page before the form needs a human", () => {
    expect(classifyAccess(sig({ captcha: true })).state).toBe("human_intervention_required");
    expect(classifyAccess(sig({ pageText: "Checking your browser before accessing the site." })).state).toBe("human_intervention_required");
  });
  it("an application form that merely mentions signing in is still a form; an empty page is no_form", () => {
    expect(classifyAccess(sig({ applicationFields: 6, texts: ["Sign in to autofill with MyGreenhouse"], ssoButtons: 1 })).state).toBe("form_ready");
    expect(classifyAccess(sig({})).state).toBe("no_form");
  });
  it("identity providers are recognised by exact host, not by substring", () => {
    expect(isIdentityProviderHost("login.microsoftonline.com")).toBe(true);
    expect(isIdentityProviderHost("acme.okta.com")).toBe(true);
    expect(isIdentityProviderHost("accounts.google.com.evil.example")).toBe(false);
    expect(isIdentityProviderHost("jobs.ashbyhq.com")).toBe(false);
  });
});
