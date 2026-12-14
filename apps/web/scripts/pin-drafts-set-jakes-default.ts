/**
 * Owner-approved 2026-12-14: make Jake's résumé the default for new documents without changing how existing drafts look.
 *
 * 1. Every application of the owner that holds an unapproved résumé or cover-letter draft, or a legacy approval without
 *    a format snapshot, and has no saved application format is pinned to the format it resolves to today (the global default), via saveApplicationFormat.
 * 2. The global template preference becomes "jakes", via saveTemplatePreference.
 * Approved versions are untouched (they render from their own approval snapshot). No AI call, no content change.
 *
 *   node node_modules/tsx/dist/cli.mjs --env-file=.env.supabase.local scripts/pin-drafts-set-jakes-default.ts           # dry run
 *   node node_modules/tsx/dist/cli.mjs --env-file=.env.supabase.local scripts/pin-drafts-set-jakes-default.ts --apply
 */
import { createPrismaClient } from "../lib/db/client";
import { applicationFormat, type FormatPreferences } from "../lib/studio/format";
import { saveApplicationFormat, saveTemplatePreference } from "../lib/studio/service";

const apply = process.argv.includes("--apply");

async function main() {
  const db = createPrismaClient(process.env.DATABASE_URL ?? "");
  try {
    const owner = await db.appUser.findFirstOrThrow({ where: { role: "owner" }, select: { id: true } });
    const master = await db.masterResume.findUniqueOrThrow({ where: { userId: owner.id }, select: { letterPreferences: true } });
    const prefs = (master.letterPreferences ?? {}) as FormatPreferences;
    const pinned = new Set(Object.keys(prefs.applicationFormats ?? {}));
    const where = { userId: owner.id, approvedAt: null, content: { not: null as never }, applicationId: { not: null } } as const;
    const [resumes, letters] = await Promise.all([
      db.resumeArtifact.findMany({ where, select: { applicationId: true } }),
      db.coverLetterArtifact.findMany({ where, select: { applicationId: true } }),
    ]);
    const draftsPerApp = new Map<string, { resumes: number; letters: number }>();
    for (const r of resumes) { const c = draftsPerApp.get(r.applicationId!) ?? { resumes: 0, letters: 0 }; c.resumes++; draftsPerApp.set(r.applicationId!, c); }
    for (const l of letters) { const c = draftsPerApp.get(l.applicationId!) ?? { resumes: 0, letters: 0 }; c.letters++; draftsPerApp.set(l.applicationId!, c); }
    // Approvals made before format snapshots existed render with the application's CURRENT format: pin those too.
    const legacy = [
      ...(await db.resumeArtifact.findMany({ where: { userId: owner.id, approvedAt: { not: null }, applicationId: { not: null } }, select: { applicationId: true, approval: true } })),
      ...(await db.coverLetterArtifact.findMany({ where: { userId: owner.id, approvedAt: { not: null }, applicationId: { not: null } }, select: { applicationId: true, approval: true } })),
    ].filter((v) => !(v.approval as { format?: unknown } | null)?.format);
    for (const v of legacy) if (!draftsPerApp.has(v.applicationId!)) draftsPerApp.set(v.applicationId!, { resumes: 0, letters: 0 });
    const toPin = [...draftsPerApp].filter(([app]) => !pinned.has(app));
    const plan = toPin.map(([app, n]) => ({ app: app.slice(0, 8), ...n, format: applicationFormat(prefs, app) }));
    console.log(JSON.stringify({
      globalTemplateNow: prefs.template ?? "(unset → jakes)",
      applicationsAlreadyPinned: pinned.size,
      applicationsWithDrafts: draftsPerApp.size,
      draftResumes: resumes.length, draftLetters: letters.length,
      toPin: plan.map((p) => ({ app: p.app, resumes: p.resumes, letters: p.letters, template: p.format.template, density: p.format.density })),
      apply,
    }, null, 1));
    if (!apply) return;
    for (const [app] of toPin) await saveApplicationFormat(db, owner.id, app, applicationFormat(prefs, app));
    await saveTemplatePreference(db, owner.id, "jakes");
    const after = (await db.masterResume.findUniqueOrThrow({ where: { userId: owner.id }, select: { letterPreferences: true } })).letterPreferences as FormatPreferences;
    const unchanged = toPin.every(([app]) => JSON.stringify(applicationFormat(after, app)) === JSON.stringify(applicationFormat(prefs, app)));
    console.log(JSON.stringify({ globalTemplate: after.template, pinnedNow: Object.keys(after.applicationFormats ?? {}).length, draftsResolveToSameFormat: unchanged }));
  } finally {
    await db.$disconnect();
  }
}
void main();
