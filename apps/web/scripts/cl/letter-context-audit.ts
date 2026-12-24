/**
 * Offline prompt audit for the v4 cover letter calls (0 model calls: the requests are captured, never sent).
 * Prints sizes and counts only. `--dump <dir>` also writes the full prompts, which hold private evidence: use a folder
 * outside the repository.
 *
 *   npx tsx --env-file=.env.supabase.local scripts/cl/letter-context-audit.ts [--dump <dir>] [--label <name>]
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { mentions, satisfiers } from "../../lib/ats/taxonomy";
import { structuredText } from "../../lib/profile/types";
import { letterPosting } from "../../lib/intelligence/letter-context";
import { interpretJob } from "../../lib/intelligence/job";
import { getPrisma } from "../../lib/db/client";
import { intelConfigFromEnv, modelFor } from "../../lib/intelligence/config";
import { defaultMakeProvider, runLetterGeneration, runLetterReview, type MakeProvider } from "../../lib/intelligence/pipeline";
import { letterFitFor, type IntelTaskContext } from "../../lib/intelligence/tasks";
import { buildLetterV4Context, recentOpenings } from "../../lib/studio/letter-v4-context";
import { letterSettings } from "../../lib/studio/letter-settings";
import { loadEvidence } from "../../lib/studio/master";
import { defaultFormat } from "../../lib/studio/format";
import { letterScaffold, loadJobContext, ownedLetter, ownedResume } from "../../lib/studio/service";

const TARGETS = [{ key: "affirm", match: "affirm", title: "" }, { key: "xsolla", match: "xsolla", title: "" }, { key: "gdmsi", match: "general dynamics|gdms", title: "embedded software" }, { key: "rivian", match: "rivian", title: "" }];
const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : null);
const norm = (x: string) => x.toLowerCase().replace(/[“”"‘’']/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
/** Posting concepts (taxonomy ids) that the given text shows, directly or through a satisfying skill. */
const conceptsIn = (text: string, wanted: string[]) => { const f = new Set(mentions(text).map((m) => m.id)); return wanted.filter((id) => f.has(id) || satisfiers(id).some((x) => f.has(x.id))); };
const sections = (prompt: string) => Object.fromEntries([...prompt.matchAll(/^<([a-z_]+)[^>]*>[\s\S]*?^<\/\1>/gm)].map((m) => [m[1], m[0].length]));

async function main() {
  const db = getPrisma();
  const { userId } = await db.masterResume.findFirstOrThrow({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  const evidence = await loadEvidence(db, userId);
  const cfg = intelConfigFromEnv(); const quality = cfg.defaultMode; const options = { tone: "conversational" as const, length: "standard" as const, instructions: "" };
  const items = evidence.experiences.filter((x) => x.source !== "project_builder").flatMap((x) => x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified"));
  const eligible = items.map((a) => a.id);
  const supporting = [...new Set(items.flatMap((a) => (a.structured ? [a.structured.mechanism, a.structured.validation, a.structured.outcome, ...a.structured.limitations] : [])).filter((x): x is string => !!x).map(norm))];
  const apps = await db.application.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, select: { id: true, jobId: true, job: { select: { company: true } } } });
  const rows: Record<string, unknown>[] = []; const sent: string[][] = [];
  for (const t of TARGETS) {
    const app = apps.find((a) => new RegExp(t.match, "i").test(a.job?.company ?? ""));
    const jobId = app?.jobId ?? (t.title ? (await db.jobPosting.findMany({ where: { title: { contains: t.title, mode: "insensitive" } }, select: { id: true, company: true } })).find((j) => new RegExp(t.match, "i").test(j.company))?.id : undefined);
    const job = jobId ? await loadJobContext(db, jobId) : null;
    if (!job) { console.log(`${t.key}: posting not found (skipped)`); continue; }
    const latest = app ? await db.resumeArtifact.findFirst({ where: { userId, applicationId: app.id }, orderBy: [{ approvedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], select: { id: true } }) : null;
    const resume = latest ? await ownedResume(db, userId, latest.id) : null;
    const ls = letterSettings(evidence, app?.id ?? "", job);
    const base = buildLetterV4Context(ls, job, evidence, await recentOpenings(db, userId, app?.id ?? ""));
    const ctx = { db, userId, applicationId: app?.id ?? "", job, evidence, payload: {}, signal: new AbortController().signal, pseudonyms: [], record: async () => undefined } as IntelTaskContext;
    const v4 = { ...base, fit: await letterFitFor(ctx, quality, defaultMakeProvider(), resume?.parsed ?? null) };
    const got: { system: string; prompt: string }[] = [];
    const capture: MakeProvider = (choice) => ({ name: "capture", model: choice.model, generate: async (r: { system: string; prompt: string }) => { got.push({ system: r.system, prompt: r.prompt }); return { ok: false, error: "audit", cancelled: false, usage: { provider: "capture", model: null, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "", latencyMs: 0 } }; } }) as unknown as ReturnType<MakeProvider>;
    await runLetterGeneration({ evidence, job, resume: resume?.parsed ?? null, options, mode: quality, choice: modelFor(quality, cfg, "letterGenerate"), makeProvider: capture, writer: "v4", voice: ls.voice, employerNotes: ls.employerNotes, companyDisplay: ls.display, v4 });
    const lastLetter = app ? await db.coverLetterArtifact.findFirst({ where: { userId, applicationId: app.id }, orderBy: { createdAt: "desc" }, select: { id: true } }) : null;
    // No letter yet (GDMSI): a stand-in that cites one item of each of the four newest jobs/projects, for sizing only.
    const letter = lastLetter ? (await ownedLetter(db, userId, lastLetter.id))!.parsed : letterScaffold(evidence, job, options, evidence.experiences.filter((x) => x.accomplishments.some((a) => eligible.includes(a.id))).slice(0, 4).map((x, i) => { const a = x.accomplishments.find((y) => eligible.includes(y.id))!; return { id: `p${i}`, text: a.text, sourceIds: [a.id], origin: "ai" as const }; }) as never, new Date(), {} as never);
    await runLetterReview({ letter: { id: "audit", version: 1, content: letter }, resume: resume ? { id: resume.id, content: resume.parsed } : null, evidence, job, mode: quality, choice: modelFor(quality, cfg, "letterReview"), makeProvider: capture, template: defaultFormat("cover_letter" as never) as never, renderer: null, review: "v4", voice: ls.voice, guard: { ...ls.guard, motivations: [...(ls.guard.motivations ?? []), ...base.motivations] }, others: [], v4: { ...v4, plan: null } } as never);
    const stats = (r: { system: string; prompt: string }) => ({ total: r.system.length + r.prompt.length, system: r.system.length, items: (r.prompt.match(/^ {2}A\d+: /gm) ?? []).length, ...sections(r.prompt) });
    // Retention: what each prompt still contains, checked against the record, the stored job analysis and the full posting.
    const itemLines = (p: string) => (p.match(/^ {2}A\d+: .*$/gm) ?? []).join("\n");
    const wanted = [...new Set(interpretJob(job).requirements.filter((x) => !x.negated).flatMap((x) => x.groupIds.flat()))];
    const recordConcepts = conceptsIn(items.map((a) => `${a.text}\n${a.structured ? `${structuredText(a.structured)}\n${a.structured.limitations.join("\n")}` : ""}`).join("\n"), wanted);
    const analyses = await db.documentCheck.findMany({ where: { userId, jobDescriptionHash: job.hash, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, select: { result: true } });
    const reqs = [...new Set([...interpretJob(job).requirements.map((x) => norm(x.text)), ...analyses.flatMap((c) => ((c.result as { requirements?: { text: string }[] }).requirements ?? []).map((x) => norm(x.text)))])].filter((x) => norm(job.description).includes(x));
    const keep = (p: string) => { const n = norm(p); return {
      evidenceItems: `${items.filter((a) => n.includes(norm(a.text))).length}/${items.length}`, supportingFacts: `${supporting.filter((x) => n.includes(x)).length}/${supporting.length}`,
      postingRequirements: `${reqs.filter((x) => n.includes(x)).length}/${reqs.length}`, requirementConceptsShown: `${conceptsIn(itemLines(p), wanted).length}/${recordConcepts.length} of ${wanted.length} asked`, lost: reqs.filter((x) => !n.includes(x)) }; };
    rows.push({ retention: { writer: keep(got[0].prompt), reviewer: keep(got[1].prompt) }, key: t.key, resume: !!resume, realLetter: !!lastLetter, fit: v4.fit.length > 0, eligible: eligible.length, writer: stats(got[0]), reviewer: stats(got[1]) });
    sent.push(got.map((x) => `${x.system}\n${x.prompt}`));
    const kept = new Set(letterPosting(job.description).split("\n").map(norm));
    if (process.argv.includes("--removed")) console.log(`== ${t.key}: posting lines removed\n${job.description.split("\n").filter((l) => l.trim() && !kept.has(norm(l))).map((l) => `  ${l.trim().slice(0, 130)}`).join("\n")}`);
    const dir = arg("--dump");
    if (dir) got.forEach((r, i) => writeFileSync(path.join(dir, `${arg("--label") ?? "audit"}-${t.key}-${i ? "reviewer" : "writer"}.txt`), `${r.system}\n=====\n${r.prompt}`));
  }
  const prefix = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  if (sent.length > 1) console.log("shared opening text between jobs (chars):", JSON.stringify({ writer: Math.min(...sent.slice(1).map((x) => prefix(sent[0][0], x[0]))), reviewer: Math.min(...sent.slice(1).map((x) => prefix(sent[0][1], x[1]))) }));
  for (const x of rows) console.log(JSON.stringify(x));
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
