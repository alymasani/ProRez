/**
 * M12 regression tests: bidirectional page optimization, rendered-utilization
 * metrics (estimated path), semantic fact verification, version comparison,
 * follow-up review helpers and model allocation. No real model calls.
 */
import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import { guardResume } from "../studio/facts";
import { baseResume, type Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import type { GenerateRequest, StudioProvider } from "../studio/providers";
import { benchmarkEvidence } from "../studio/benchmark-fixtures";
import { bulletLineCapacity } from "../studio/fit";
import { followUpDedupeKey } from "../studio/service";
import { compareResumeReviews, scoreDelta, type ResumeReviewLike } from "./compare";
import { fillStatus, intelConfigFromEnv, modelFor, pageFillFromEnv, REVIEW_NOISE } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { judgeCorrection, runGeneration, type DraftStats } from "./pipeline";
import { EXPAND_SYSTEM } from "./prompts";
import { layoutMetrics, unifyRecommendations, unusedAccomplishments } from "./review";
import { atsCompatibility } from "./ats-engine";
import { contentHash } from "../studio/content";
import { resumeForReview } from "./prompts";
import { rebindResumeResult } from "./tasks";
import type { ResumeIntelResult } from "./pipeline";

const job = (description: string, over: Partial<JobContext> = {}): JobContext => ({
  id: "job-1", title: "Embedded Software Intern", company: "Acme", description, responsibilities: [], qualifications: [], postingUrl: null, hash: "jobhash1", locations: "Calgary, AB", ...over,
});
const J = job("Requirements:\n- C or C++ firmware for microcontrollers\n- Experience with RTOS\nNice to have:\n- CAN bus");

function fakeProvider(reply: (req: GenerateRequest<unknown>) => unknown, calls: GenerateRequest<unknown>[] = []): StudioProvider {
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>) {
      calls.push(req as GenerateRequest<unknown>);
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 1000, outputTokens: 200, costUsd: 0, costNote: "plan" };
      const parsed = req.schema.safeParse(reply(req as GenerateRequest<unknown>));
      return parsed.success ? { ok: true as const, value: parsed.data, usage } : { ok: false as const, error: "bad structure", usage };
    },
  };
}

describe("page fill configuration (M12C)", () => {
  it("classifies fill against a configurable target range", () => {
    const cfg = pageFillFromEnv({});
    expect(cfg).toMatchObject({ min: 0.925, max: 0.95, maxCorrectivePasses: 1 });
    expect(fillStatus(1, 0.6, 1, cfg).status).toBe("underfilled");
    expect(fillStatus(1, 0.94, 1, cfg).status).toBe("within_target");
    expect(fillStatus(1, 0.99, 1, cfg).status).toBe("full");
    expect(fillStatus(2, 0.1, 1, cfg).status).toBe("overflow");
    expect(fillStatus(1, 0.9, 2, cfg)).toMatchObject({ status: "underfilled", fill: 0.45 });
    expect(pageFillFromEnv({ PROREZ_INTEL_FILL_MIN: "0.8", PROREZ_INTEL_CORRECTIVE_PASSES: "0" })).toMatchObject({ min: 0.8, maxCorrectivePasses: 0 });
  });
  it("labels fill as estimated without a rendered PDF and measured with one", () => {
    const e = benchmarkEvidence();
    const c = baseResume(e, interpretJob(J).concepts, 1);
    const est = layoutMetrics(c, "jakes", 1);
    expect(est.fillBasis).toBe("estimated");
    expect(est.freeLines).toBeNull();
    const measured = layoutMetrics(c, "jakes", null, { basis: "measured_pdf", pages: [{ page: 1, widthPt: 612, heightPt: 792, usableHeightPt: 730, contentTopPt: 32, contentBottomPt: 600, bottomWhitespacePt: 163, utilization: 0.78, lines: 37, lastLine: "x" }], lastPageUtilization: 0.78, lineHeightPt: 13.5, freeLines: 12, orphanedHeadings: [], clippedItems: 0, overlappingItems: 0, spill: null });
    expect(measured).toMatchObject({ fillBasis: "measured", pagesBasis: "measured", fillOfLastPage: 0.78, freeLines: 12, fillStatus: "underfilled" });
  });
  it("plans bullet space per template from the calibrated estimate", () => {
    const c = baseResume(benchmarkEvidence(), interpretJob(J).concepts, 1);
    const jakes = bulletLineCapacity(c, "jakes", 1), compact = bulletLineCapacity(c, "compact", 1);
    expect(jakes.lines).toBeGreaterThan(15);
    expect(compact.lines).toBeGreaterThan(jakes.lines);
    expect(bulletLineCapacity(c, "jakes", 2).lines).toBeGreaterThan(jakes.lines * 2);
  });
});

describe("corrective pass acceptance (M12D)", () => {
  const s = (o: Partial<DraftStats>): DraftStats => ({ pages: 1, fill: 0.6, fillBasis: "measured", fillStatus: "underfilled", freeLines: 12, bullets: 7, blocking: 0, ats: 80, ...o });
  it("never accepts an expansion just because utilization rose", () => {
    expect(judgeCorrection("expand", s({}), s({ fill: 0.9 }), 1, 1)).toEqual([]);
    expect(judgeCorrection("expand", s({}), s({ fill: 0.9, blocking: 1 }), 1, 1).join()).toMatch(/unsupported/);
    expect(judgeCorrection("expand", s({}), s({ fill: 0.95 }), 0.7, 1).join()).toMatch(/drops 30%/);
    expect(judgeCorrection("expand", s({}), s({ fill: 0.95, ats: 70 }), 1, 1).join()).toMatch(/lowers ATS/);
    expect(judgeCorrection("expand", s({}), s({ pages: 2, fill: 1.1 }), 1, 1).join()).toMatch(/2 pages/);
    expect(judgeCorrection("expand", s({}), s({ fill: 0.61 }), 1, 1).join()).toMatch(/materially more/);
    expect(judgeCorrection("condense", s({ pages: 2 }), s({ pages: 2 }), 1, 1).join()).toMatch(/page count/);
  });
});

describe("bidirectional generation (mocked provider)", () => {
  const e = benchmarkEvidence();
  const base = baseResume(e, interpretJob(J).concepts, 1);
  const choice = modelFor("professional", intelConfigFromEnv({}), "generate");
  const pack = evidencePack(e, interpretJob(J), J.description, { current: base });
  const A = (id: string) => pack.aliases.toAlias.get(id)!;
  const emb = "11111111-1111-1111-1111-111111111101", back = "11111111-1111-1111-1111-111111111102";
  const strategy = { roleFocus: "Embedded C firmware", lead: [], excluded: [], spacePlan: "Experience first", risks: [] };
  const thin = { summary: null, order: [A(emb)], skills: null, gaps: [], strategy,
    entries: [{ entry: A(emb), reason: "core", bullets: [{ text: "Implemented DMA-driven SPI sensor drivers in C on STM32 microcontrollers under FreeRTOS, cutting polling overhead by 40%", sources: [A("a-emb-1")] }] }] };
  const full = { ...thin, order: [A(emb), A(back)], entries: [
    { entry: A(emb), reason: "core", bullets: [
      { text: "Implemented DMA-driven SPI sensor drivers in C on STM32 microcontrollers under FreeRTOS, cutting polling overhead by 40%", sources: [A("a-emb-1")] },
      { text: "Built a CAN bus telemetry decoder and packet logger in C++ with automated pytest hardware-in-the-loop regression checks", sources: [A("a-emb-2")] },
      { text: "Simulated Unscented Kalman Filter altitude estimation in Python against recorded flight logs", sources: [A("a-emb-3")] }] },
    { entry: A(back), reason: "testing", bullets: [{ text: "Built FastAPI REST endpoints backed by PostgreSQL and Docker Compose with 35 integration tests in pytest", sources: [A("a-back-2")] }] }] };
  const expanding = (req: GenerateRequest<unknown>) => (req.system.startsWith(EXPAND_SYSTEM.slice(0, 40)) ? full : thin);

  it("spends one bounded expand pass on an underfilled draft and keeps it only when better", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    const r = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider(expanding, calls), template: "jakes", renderer: null });
    if (!r.ok) throw new Error(r.error);
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain("<unused_evidence>");
    expect(calls[1].prompt).toContain(A("a-emb-2"));
    expect(r.correction).toMatchObject({ kind: "expand", status: "accepted" });
    expect(r.correction.after!.fill).toBeGreaterThan(r.correction.before.fill);
    expect(r.pages.fillBasis).toBe("estimated");
    expect(r.usage.calls).toBe(2);
  });
  it("never lets an expansion drop first-draft content: only its new bullets are merged into the first draft", async () => {
    const swap = { ...thin, entries: [{ entry: A(back), reason: "x", bullets: [
      { text: "Optimized Python ETL batch workflows and PostgreSQL indexes, reducing report runtime from 2 minutes to 15 seconds", sources: [A("a-back-1")] },
      { text: "Built FastAPI REST endpoints backed by PostgreSQL and Docker Compose with 35 integration tests in pytest", sources: [A("a-back-2")] }] }], order: [A(back)] };
    const calls: GenerateRequest<unknown>[] = [];
    const r = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider((req) => (req.system.startsWith(EXPAND_SYSTEM.slice(0, 40)) ? swap : thin), calls), template: "jakes", renderer: null });
    if (!r.ok) throw new Error(r.error);
    // The revision pass sees the draft in its own output format (aliases), not review locators.
    expect(calls[1].prompt).toContain(`"entry":"${A(emb)}"`);
    expect(calls[1].prompt).toContain(`"sources":["${A("a-emb-1")}"]`);
    expect(r.correction.reasons.join()).toMatch(/only its new bullets were merged/);
    const texts = r.proposal.changes.flatMap((c) => c.after);
    expect(texts.some((t) => t.startsWith("Implemented DMA-driven SPI"))).toBe(true);
    if (r.correction.status === "accepted") expect(texts.some((t) => t.startsWith("Built FastAPI REST endpoints"))).toBe(true);
  });
  it("removes an added bullet the fact guard flags and keeps the rest of the expansion", async () => {
    const tainted = { ...full, entries: full.entries.map((x) => x.entry === A(back) ? { ...x, bullets: [...x.bullets, { text: "Optimized Python ETL batch workflows, cutting runtime by 97% for 40 analysts", sources: [A("a-back-1")] }] } : x) };
    const r = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider((req) => (req.system.startsWith(EXPAND_SYSTEM.slice(0, 40)) ? tainted : thin)), template: "jakes", renderer: null });
    if (!r.ok) throw new Error(r.error);
    expect(r.correction.reasons.join()).toMatch(/removed 1 added bullet/);
    expect(r.correction.status).toBe("accepted");
    expect(r.correction.after!.blocking).toBe(r.correction.before.blocking);
    const texts = r.proposal.changes.flatMap((c) => c.after);
    expect(texts.some((t) => t.includes("97%"))).toBe(false);
    expect(r.correction.after!.bullets).toBeGreaterThan(r.correction.before.bullets);
  });
  it("rejects an expansion with nothing new to merge", async () => {
    const worse = { ...thin, entries: [{ entry: A(emb), reason: "x", bullets: [{ text: "Wrote SPI drivers in C", sources: [A("a-emb-1")] }] }] };
    const r = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider((req) => (req.system.startsWith(EXPAND_SYSTEM.slice(0, 40)) ? worse : thin)), template: "jakes", renderer: null });
    if (!r.ok) throw new Error(r.error);
    expect(r.correction.status).toBe("rejected");
    expect(r.correction.reasons.join()).toMatch(/materially/);
  });
  it("makes no corrective call when passes are disabled or no verified evidence is left", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    const off = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider(expanding, calls), template: "jakes", renderer: null, fill: { ...pageFillFromEnv({}), maxCorrectivePasses: 0 } });
    if (!off.ok) throw new Error(off.error);
    expect(calls).toHaveLength(1);
    expect(off.correction.status).toBe("skipped");
    // Every verified accomplishment already used: white space stays white.
    const everything = { ...full, order: [...full.order, A("11111111-1111-1111-1111-111111111103"), A("11111111-1111-1111-1111-111111111104")], entries: [
      { entry: A(emb), reason: "x", bullets: full.entries[0].bullets },
      { entry: A(back), reason: "x", bullets: [
        { text: "Optimized Python ETL batch workflows and PostgreSQL indexes, reducing report runtime from 2 minutes to 15 seconds", sources: [A("a-back-1")] },
        { text: "Built FastAPI REST endpoints backed by PostgreSQL and Docker Compose with 35 integration tests in pytest", sources: [A("a-back-2")] },
        { text: "Automated nightly Linux cron health checks and structured JSON logging for 4 internal services", sources: [A("a-back-3")] }] },
      { entry: A("11111111-1111-1111-1111-111111111103"), reason: "x", bullets: [{ text: "Built a TypeScript and React live telemetry dashboard consuming WebSocket frames at 20 Hz", sources: [A("a-fs-1")] }, { text: "Implemented a Node.js ingestion service persisting flight packets into PostgreSQL with REST query endpoints", sources: [A("a-fs-2")] }] },
      { entry: A("11111111-1111-1111-1111-111111111104"), reason: "x", bullets: [{ text: "Trained PyTorch and scikit-learn classifiers on 12,000 labeled sensor windows using Pandas feature pipelines", sources: [A("a-ml-1")] }, { text: "Evaluated precision-recall tradeoffs across 5 cross-validation folds in reproducible Python notebooks", sources: [A("a-ml-2")] }] }] };
    const calls2: GenerateRequest<unknown>[] = [];
    const exhausted = await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider(() => everything, calls2), template: "jakes", renderer: null });
    if (!exhausted.ok) throw new Error(exhausted.error);
    expect(calls2).toHaveLength(1);
    expect(exhausted.correction.status === "not_needed" || exhausted.correction.reasons.join().includes("no further verified evidence")).toBe(true);
  });
  it("tells the writer the measured space budget instead of fixed bullet quotas", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    await runGeneration({ base, evidence: e, job: J, mode: "professional", choice, makeProvider: () => fakeProvider(() => thin, calls), template: "jakes", renderer: null, fill: { ...pageFillFromEnv({}), maxCorrectivePasses: 0 } });
    expect(calls[0].prompt).toMatch(/about \d+ lines of bullets/);
    expect(calls[0].prompt).not.toMatch(/14-18 bullets/);
    expect(calls[0].prompt).toContain("(shown)");
  });
});

describe("deterministic underfill recommendation (M12D)", () => {
  it("offers verbatim unused verified accomplishments of shown entries, fact-guarded and applicable", () => {
    const e = benchmarkEvidence();
    const c = baseResume(e, interpretJob(J).concepts, 1);
    const trimmed: ResumeContent = { ...c, entries: c.entries.map((x) => (x.section === "education" ? x : { ...x, bullets: x.bullets.slice(0, 1) })) };
    expect(unusedAccomplishments(trimmed, e).length).toBeGreaterThan(2);
    const layout = layoutMetrics(trimmed, "jakes", 1);
    expect(layout.fillStatus).toBe("underfilled");
    const ats = atsCompatibility({ content: trimmed, documentHash: contentHash(trimmed), job: J, evidence: e, file: null });
    const pack = evidencePack(e, interpretJob(J), J.description, { current: trimmed });
    const u = unifyRecommendations({ review: null, ats, layout, content: trimmed, evidence: e, aliases: pack.aliases, locators: resumeForReview(trimmed).locators, document: { id: "v1", version: 1 }, jobHash: J.hash });
    const rec = u.recommendations.find((r) => r.title.startsWith("Use the free space"));
    expect(rec).toBeDefined();
    expect(rec!.autoApplicable).toBe(true);
    expect(rec!.operations.every((o) => o.op === "add_bullet")).toBe(true);
    const texts = e.experiences.flatMap((x) => x.accomplishments.map((a) => a.text));
    expect(rec!.operations.every((o) => o.op === "add_bullet" && texts.includes(o.text))).toBe(true);
  });
});

describe("semantic fact verification (M12F)", () => {
  const e = benchmarkEvidence();
  const c = baseResume(e, interpretJob(J).concepts, 1);
  const withBullet = (text: string, sources: string[], expId = "11111111-1111-1111-1111-111111111102"): ResumeContent =>
    ({ ...c, entries: c.entries.map((x) => (x.experienceId === expId ? { ...x, bullets: [{ id: "b-test", text, sourceIds: sources, origin: "ai" as const, locked: false }] } : x)) });
  const withSkill = (item: string): ResumeContent => ({ ...c, skills: [{ group: "Testing", items: [item] }] });
  // Only issues the edit introduces (the fixture's base already carries a "verify" item).
  const baseIds = new Set(guardResume(c, e).map((i) => i.id));
  const blockingFor = (content: ResumeContent, ev: Evidence = e) => guardResume(content, ev).filter((i) => i.severity === "blocking" && !baseIds.has(i.id) && i.kind !== "needs_verification");

  it("accepts accurate abstraction: pytest evidence supports 'automated testing' in prose", () => {
    expect(blockingFor(withBullet("Built FastAPI REST endpoints with automated testing in pytest (35 integration tests)", ["a-back-2"]))).toEqual([]);
  });
  it("supports a listed technique the records state directly, worded differently", () => {
    expect(blockingFor(withSkill("Hardware-in-the-loop testing"))).toEqual([]);
  });
  it("refuses hardware-in-the-loop when the records only show hardware tests or simulation", () => {
    const ev = benchmarkEvidence();
    ev.experiences[0].accomplishments[1].text = "Built a CAN bus telemetry decoder and packet logger in C++ with bench hardware regression checks";
    const issues = blockingFor(withBullet("Validated firmware with hardware-in-the-loop testing", ["a-emb-1"], ev.experiences[0].id), ev);
    expect(issues.some((i) => /Hardware-in-the-loop/i.test(i.message))).toBe(true);
    expect(blockingFor(withSkill("HIL testing"), ev).length).toBeGreaterThan(0);
  });
  it("does not insert a broad discipline as a skill on indirect evidence (needs confirmation)", () => {
    const issues = blockingFor(withSkill("Backend engineering"));
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe("uncertain_claim");
    expect(issues[0].message).toMatch(/FastAPI/);
  });
  it("still blocks rejected and absent skills (adversarial)", () => {
    expect(blockingFor(withSkill("Kubernetes")).some((i) => i.kind === "unsupported_skill")).toBe(true);
    expect(blockingFor(withBullet("Provisioned Terraform modules with 99.99% uptime", ["a-back-1"])).map((i) => i.kind)).toEqual(expect.arrayContaining(["unsupported_skill", "unsupported_number"]));
    expect(blockingFor(withBullet("Implemented sorting algorithms for packet replay", ["a-back-1"]))).toEqual([]);
  });
});

describe("version comparison (M12B)", () => {
  const review = (over: Partial<ResumeReviewLike> & { h?: number; a?: number | null; lv?: number } = {}): ResumeReviewLike => ({
    versions: { job: "j", evidence: "e", prompt: "hiring-review-v2", template: "jakes", pageTarget: 1 },
    model: { provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "gpt-6.2-sol (medium)" }, createdAt: "2026-12-04T00:00:00Z",
    ats: { score: over.a === undefined ? 80 : over.a, basis: "rendered_file" },
    hiring: { score: over.h ?? 70, rubric: { id: "hiring-review-v2" }, categories: { impact: { level: over.lv ?? 3, label: "Impact" } } },
    layout: { pages: 1, fillOfLastPage: 0.7, fillBasis: "measured", pagesBasis: "measured" }, factual: { blocking: 0, warnings: 0 }, ...over,
  });
  const cmp = (b: ResumeReviewLike, c: ResumeReviewLike | null, state: "current" | "running" = "current") =>
    compareResumeReviews({ baseline: { versionId: "v1", version: "1", checkId: "c1", result: b }, current: { versionId: "v2", version: "2", state, result: c }, weights: { ats: 0.4, hiring: 0.6 }, applied: ["Lead with X"] });

  it("claims nothing while the new review is pending", () => {
    const r = cmp(review(), null, "running");
    expect(r.pending).toMatch(/running/);
    expect(r.scores.every((s) => s.d.verdict === "pending" && s.d.after === null)).toBe(true);
  });
  it("separates real changes from review noise and reports regressions as clearly as gains", () => {
    const up = cmp(review(), review({ h: 80, a: 84 }));
    expect(up.scores.find((s) => s.key === "hiring")!.d).toMatchObject({ delta: 10, verdict: "improved" });
    expect(up.scores.find((s) => s.key === "ats")!.d).toMatchObject({ delta: 4, verdict: "improved" });
    expect(cmp(review(), review({ h: 72 })).scores.find((s) => s.key === "hiring")!.d.verdict).toBe("within_noise");
    const down = cmp(review(), review({ h: 60, lv: 2 }));
    expect(down.scores.find((s) => s.key === "hiring")!.d).toMatchObject({ delta: -10, verdict: "regressed" });
    expect(down.categories[0]).toMatchObject({ before: 3, after: 2, delta: -1 });
    expect(scoreDelta(70, 70 + REVIEW_NOISE.hiringPoints, REVIEW_NOISE.hiringPoints, true, false).verdict).toBe("within_noise");
  });
  it("flags changed reviewer, rubric or inputs instead of comparing directly", () => {
    const other = cmp(review(), review({ h: 90, model: { provider: "codex", model: "gpt-6-luna", effort: "medium", label: "gpt-6-luna (medium)" } }));
    expect(other.caveats.join()).toMatch(/reviewer changed/);
    expect(other.scores.find((s) => s.key === "hiring")!.d.verdict).toBe("not_comparable");
    expect(other.scores.find((s) => s.key === "ats")!.d.verdict).toBe("unchanged");
    const rub = cmp({ ...review(), hiring: { ...review().hiring, rubric: { id: "hiring-review-v1" } } }, review());
    expect(rub.caveats.join()).toMatch(/rubric changed/);
    expect(cmp(review(), review({ versions: { ...review().versions, evidence: "e2" } })).caveats.join()).toMatch(/master résumé changed/);
  });
});

describe("follow-up review helpers and model allocation (M12A/M12H)", () => {
  it("uses the manual review's dedupe key so a click and the automatic run share one task", () => {
    expect(followUpDedupeKey("resume", "res-1", "professional")).toBe("intel_review:res-1:professional");
    expect(followUpDedupeKey("cover_letter", "cl-1", "deep", "res-2")).toBe("intel_letter_review:cl-1:res-2:deep");
  });
  it("re-binds a review of byte-identical content to a restored version without a model call", () => {
    const r = { versions: { document: "old" }, recommendations: [{ id: "rec-1", documentId: "old", documentVersion: 2 }], usage: { cache: "miss", calls: 1, inputTokens: 9, outputTokens: 9 } } as unknown as ResumeIntelResult;
    const b = rebindResumeResult(r, "new", 5);
    expect(b.versions.document).toBe("new");
    expect(b.recommendations[0]).toMatchObject({ documentId: "new", documentVersion: 5 });
    expect(b.usage).toMatchObject({ cache: "hit", calls: 0 });
  });
  it("can run writing and critique on different models, never silently", () => {
    const cfg = intelConfigFromEnv({ PROREZ_INTEL_WRITER_MODEL: "gpt-6-luna", PROREZ_INTEL_CRITIC_MODEL: "gpt-6.2-sol" });
    expect(modelFor("professional", cfg, "generate")).toMatchObject({ model: "gpt-6-luna", effort: "medium" });
    expect(modelFor("professional", cfg, "hiringReview")).toMatchObject({ model: "gpt-6.2-sol", effort: "medium" });
    expect(modelFor("deep", intelConfigFromEnv({}), "letterReview")).toMatchObject({ model: "gpt-6.3-astra", effort: "high" });
  });
});

describe("M12 ATS recognition", () => {
  it("reads CAN with protocol context as the bus, never the modal verb", async () => {
    const { mentions } = await import("../ats/taxonomy");
    expect(mentions("Replayed recorded CAN traffic on the bench").map((m) => m.id)).toContain("can");
    expect(mentions("Designed a CAN message scheduler").map((m) => m.id)).toContain("can");
    expect(mentions("Engineers can message the team and can traffic data").map((m) => m.id)).not.toContain("can");
  });
  it("scores required items that name Kafka, Spark or safety standards instead of dropping them", () => {
    const interp = interpretJob({ title: "Intern", company: "Synthetic", description: "Must have:\n- Experience with message queues such as Kafka or RabbitMQ\n- Experience with Spark or Databricks\n- Familiarity with DO-178C or ISO 26262", qualifications: [], responsibilities: [] });
    expect(interp.concepts).toEqual(expect.arrayContaining(["kafka", "rabbitmq", "spark", "databricks", "safety-standards"]));
  });
});

describe("M12F: skills items against the records", () => {
  it("accepts vendor-prefixed service names the records state without the prefix, never partial words", async () => {
    const { itemInCorpus } = await import("../studio/facts");
    const corpus = "Deployed the services to AWS ECS with S3-backed exports and CloudWatch alarms";
    for (const item of ["Amazon ECS", "Amazon S3", "Amazon CloudWatch", "AWS ECS"]) expect(itemInCorpus(corpus, item)).toBe(true);
    expect(itemInCorpus(corpus, "Amazon EKS")).toBe(false);
    expect(itemInCorpus("Used S3 buckets", "Amazon S")).toBe(false);
  });
  it("reads 'SPI and I2C drivers' as device-driver work", async () => {
    const { mentions } = await import("../ats/taxonomy");
    expect(mentions("Wrote DMA-driven SPI and I2C drivers in C").map((m) => m.id)).toContain("device-drivers");
  });
});
