/**
 * M18D.3 — Cross-Version Evidence Preservation Ledger.
 *
 * Compares two immutable `ResumeContent` versions using existing `sourceIds`
 * and content hashes so material evidence losses (both quantified and high-value
 * unquantified engineering work) are detectable and explainable across:
 *   - Independent regeneration
 *   - AI refinement
 *   - Critique recommendation application
 *   - Deterministic page fitting
 */
import { contentHash, type ResumeContent } from "../studio/content";

type ResumeBullet = ResumeContent["entries"][number]["bullets"][number];

export interface SourceLossDetail {
  sourceId: string;
  entryTitle: string;
  previousText: string;
  hadMetrics: boolean;
  hadTechnicalDepth: boolean;
  requested: boolean;
  justified: boolean;
  reason: string;
}

export interface EvidencePreservationReport {
  previousHash: string;
  nextHash: string;
  addedSources: string[];
  removedSources: string[];
  /** Sources that previously appeared in separate bullets and are now consolidated into one multi-source bullet. */
  mergedSources: string[];
  /** Quantified metrics present in dropped bullets whose sources no longer appear. */
  removedMetrics: string[];
  /** High-value quantified OR unquantified engineering accomplishments dropped without consolidation. */
  highValueLosses: SourceLossDetail[];
  /** True when one or more high-value sources were removed without being merged. */
  materialLoss: boolean;
  /** True when high-value evidence was dropped without explicit request or equivalent replacement. */
  unexplainedMaterialLoss: boolean;
  summary: string;
}

const METRIC_RE = /\b\d+(?:\.\d+)?(?:\s*(?:%|x|×|ms|s|sec|min|h|hr|hours|days|weeks|KB|MB|GB|TB|Hz|kHz|MHz|M|K|\+))?/g;
const DEPTH_RE = /\b(?:kalman|ukf|freertos|stm32|spi|dma|adc|rtos|child flows?|power platform|pipeline|architecture|scheduler|compiler|kernel|distributed|consensus|concurrency|postgresql|sql|index|cache|oauth|sandbox|docker|kubernetes|terraform|sensor fusion|apogee|calibration)\b/i;

function indexBullets(doc: ResumeContent): {
  bySource: Map<string, { entryTitle: string; bullet: ResumeBullet }>;
  allBullets: { entryTitle: string; bullet: ResumeBullet }[];
} {
  const bySource = new Map<string, { entryTitle: string; bullet: ResumeBullet }>();
  const allBullets: { entryTitle: string; bullet: ResumeBullet }[] = [];
  for (const entry of doc.entries) {
    for (const bullet of entry.bullets) {
      allBullets.push({ entryTitle: entry.title, bullet });
      for (const sid of bullet.sourceIds) {
        if (!bySource.has(sid)) bySource.set(sid, { entryTitle: entry.title, bullet });
      }
    }
  }
  return { bySource, allBullets };
}

export function compareResumeEvidence(
  previous: ResumeContent,
  next: ResumeContent,
  opts: { requestedRemovalSources?: readonly string[]; targetedEdit?: boolean } = {},
): EvidencePreservationReport {
  const requestedSet = new Set(opts.requestedRemovalSources ?? []);
  const prev = indexBullets(previous);
  const curr = indexBullets(next);
  const prevSet = new Set(prev.bySource.keys());
  const nextSet = new Set(curr.bySource.keys());

  const addedSources = [...nextSet].filter((s) => !prevSet.has(s));
  const removedSources = [...prevSet].filter((s) => !nextSet.has(s));

  // Detect consolidation: sources that were on distinct bullets in `previous` and now share one bullet in `next`.
  const mergedSources = new Set<string>();
  for (const { bullet } of curr.allBullets) {
    if (bullet.sourceIds.length < 2) continue;
    const prevBulletIds = new Set(bullet.sourceIds.map((s) => prev.bySource.get(s)?.bullet.id).filter(Boolean));
    if (prevBulletIds.size >= 2) {
      for (const sid of bullet.sourceIds) mergedSources.add(sid);
    }
  }

  const removedMetrics: string[] = [];
  const highValueLosses: SourceLossDetail[] = [];
  for (const sid of removedSources) {
    const item = prev.bySource.get(sid);
    if (!item) continue;
    const metrics = [...item.bullet.text.matchAll(METRIC_RE)].map((m) => m[0].trim()).filter((m) => m.length >= 2);
    const hadMetrics = metrics.length > 0;
    const hadTechnicalDepth = DEPTH_RE.test(item.bullet.text) || item.bullet.text.length >= 90;
    if (hadMetrics) removedMetrics.push(...metrics);
    if (hadMetrics || hadTechnicalDepth) {
      const requested = requestedSet.has(sid);
      const justified = requested;
      highValueLosses.push({
        sourceId: sid,
        entryTitle: item.entryTitle,
        previousText: item.bullet.text,
        hadMetrics,
        hadTechnicalDepth,
        requested,
        justified,
        reason: requested
          ? "Removal explicitly requested."
          : opts.targetedEdit
            ? "Unrequested removal of high-value evidence during a targeted edit."
            : "High-value evidence dropped during regeneration without consolidation.",
      });
    }
  }

  const materialLoss = highValueLosses.length > 0;
  const unexplainedMaterialLoss = highValueLosses.some((l) => !l.justified);
  const summary = unexplainedMaterialLoss
    ? `Unexplained material loss: ${highValueLosses.filter((l) => !l.justified).length} high-value accomplishment(s) dropped across ${removedSources.length} removed source(s).`
    : materialLoss
      ? `Detected ${highValueLosses.length} justified high-value evidence removal(s).`
      : removedSources.length
        ? `${removedSources.length} source(s) removed with no high-value loss detected; ${addedSources.length} added.`
        : `All previous evidence sources preserved (${addedSources.length} added, ${mergedSources.size} consolidated).`;

  return {
    previousHash: contentHash(previous),
    nextHash: contentHash(next),
    addedSources,
    removedSources,
    mergedSources: [...mergedSources],
    removedMetrics: [...new Set(removedMetrics)],
    highValueLosses,
    materialLoss,
    unexplainedMaterialLoss,
    summary,
  };
}
