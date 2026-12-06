/**
 * Mandatory secret filter for repository content (M16D). Anything that looks like a credential is redacted before
 * the text is stored, shown, or handed to any analyser. Reuses the Project Builder rule set so there is one list.
 */
import { PLACEHOLDER, SECRET_RULES } from "../projects/qa";

export const REDACTED = "[REDACTED-SECRET]";

export function containsSecret(text: string, knownValues: readonly string[] = []): boolean {
  if (knownValues.some((v) => v.length >= 12 && text.includes(v))) return true;
  return text.split("\n").some((line) => SECRET_RULES.some(({ rule, re }) => re.test(line) && (rule !== "generic-assigned-secret" || !PLACEHOLDER.test(line))));
}

/** Line-level redaction: any line matching a rule (or containing a known value) is replaced wholesale. */
export function redactSecrets(text: string, knownValues: readonly string[] = []): { text: string; redactedLines: number } {
  let n = 0;
  const out = text.split("\n").map((line) => {
    if (containsSecret(line, knownValues)) { n++; return REDACTED; }
    return line;
  });
  return { text: out.join("\n"), redactedLines: n };
}

/** Files that must never be read at all, regardless of content. */
const SENSITIVE_PATH = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|ed25519|ecdsa)|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|\.npmrc|\.pypirc|\.netrc)$/i;
export const isSensitivePath = (p: string) => SENSITIVE_PATH.test(p) && !/\.(example|sample|template)$/i.test(p);
