/**
 * Import saved LinkedIn job-alert emails (.eml, .html or .txt files the owner saved from their own mailbox).
 *
 *   npx tsx --env-file=<env> scripts/linkedin/import-alerts.ts <folder-or-file>... [--apply]
 *
 * Default is a DRY RUN (prints decisions, writes nothing). --apply also requires PROREZ_LINKEDIN_DISCOVERY=on.
 * No network access: the files are read locally; LinkedIn is never contacted.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { parseLinkedInInput } from "../../lib/jobs/linkedin/parse";
import { ingestLinkedIn, linkedinDiscoveryEnabled } from "../../lib/jobs/linkedin/service";

/** The decoded text/html (or text/plain) part of a simple .eml; quoted-printable decoded. Other files as is. */
export function emailBody(raw: string): string {
  if (!/^(?:from|received|mime-version|subject):/im.test(raw.slice(0, 2000))) return raw;
  const qp = (s: string) => s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  const parts = raw.split(/\r?\n--[^\r\n]+\r?\n/);
  const pick = parts.find((p) => /content-type:\s*text\/html/i.test(p)) ?? parts.find((p) => /content-type:\s*text\/plain/i.test(p)) ?? raw;
  const [head, ...body] = pick.split(/\r?\n\r?\n/);
  const text = body.join("\n\n");
  if (/content-transfer-encoding:\s*base64/i.test(head)) return Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
  return /quoted-printable/i.test(head) ? qp(text) : text;
}

function files(args: string[]): string[] {
  return args.flatMap((a) => (statSync(a).isDirectory() ? readdirSync(a).filter((f) => /\.(eml|html?|txt)$/i.test(f)).map((f) => path.join(a, f)) : [a]));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const targets = files(process.argv.slice(2).filter((a) => !a.startsWith("--")));
  if (!targets.length) throw new Error("Give one or more .eml/.html/.txt files or folders.");
  if (apply && !linkedinDiscoveryEnabled()) throw new Error("PROREZ_LINKEDIN_DISCOVERY is not on; nothing imported.");
  const items = targets.flatMap((f) => parseLinkedInInput(emailBody(readFileSync(f, "utf8"))));
  const unique = [...new Map(items.map((i) => [i.jobId, i])).values()];
  console.log(`${targets.length} file(s), ${unique.length} LinkedIn job(s).`);
  for (let i = 0; i < unique.length; i += 50) {
    const r = await ingestLinkedIn(getPrisma(), unique.slice(i, i + 50), { dryRun: !apply, via: "script" });
    for (const o of r.outcomes) console.log(`${o.decision.padEnd(14)} ${o.linkedinJobId} ${o.title ?? "?"} @ ${o.company ?? "?"}: ${o.reason}`);
    console.log(`created ${r.created}, attached ${r.attached}, refreshed ${r.refreshed}, review ${r.review}, skipped ${r.skipped}${r.dryRun ? " (DRY RUN)" : ""}`);
  }
}

if (process.argv[1]?.endsWith("import-alerts.ts")) main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
