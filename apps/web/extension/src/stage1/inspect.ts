/**
 * M20 Stage 1 read-only inspector, bundled by scripts/m20/stage1-core.ts and evaluated in a page by Playwright.
 * Runs the extension's own scanner and structure report; never types, clicks, uploads or submits. Values are dropped.
 */
import { adapterFor } from "../content/adapters";
import { scanWithStructure } from "../content/structure";

(globalThis as unknown as { __prorezStage1: () => unknown }).__prorezStage1 = () => {
  const adapter = adapterFor(location.hostname);
  const { scanned, structure } = scanWithStructure(document, adapter);
  return {
    host: location.hostname,
    path: location.pathname.slice(0, 200),
    provider: adapter?.id ?? null,
    fields: scanned.map((s) => ({ ...s.descriptor, currentValue: null })),
    structure,
  };
};
