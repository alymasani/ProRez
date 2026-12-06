/** GPT-6 Luna (Codex CLI) provider, writing skills and template plumbing — MOCKED transport; live run is in docs/MILESTONE_6.md. */
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { docxText, buildDocx, unzipEntry } from "./docx";
import { tailorOutputSchema } from "./proposals";
import { codexArgs, codexProvider, isProviderName, providerUnavailable, strictSchema, studioAiConfigFromEnv, type CodexRunner } from "./providers";
import { cliJsonSchema } from "../projects/providers/planner";
import { TEMPLATE_IDS, TEMPLATES, blocksToHtml, isTemplate, resumeBlocks } from "./render";
import { loadSkill, skillBody, withSkill } from "./writing-skills";
import { baseResume } from "./master";
import { sampleEvidence } from "./test-fixtures";

const schema = z.object({ text: z.string().max(20) });
const config = (env: Record<string, string> = {}) => studioAiConfigFromEnv({ PROREZ_CODEX_BIN: process.execPath, ...env });

describe("GPT-6 Luna via Codex", () => {
  it("defaults to gpt-6-luna and reports a missing CLI instead of falling back", () => {
    expect(config().codexModel).toBe("gpt-6-luna");
    expect(providerUnavailable("codex", studioAiConfigFromEnv({ PROREZ_CODEX_BIN: "/nonexistent/codex", PATH: "", HOME: "/nonexistent" }))).toMatch(/Codex CLI not found/);
    expect(isProviderName("codex") && isProviderName("gemini") && !isProviderName("gpt-api")).toBe(true);
  });

  it("runs with every tool disabled, read-only, ephemeral and without user config", () => {
    const args = codexArgs({ codexModel: "gpt-6-luna", codexEffort: "medium" }, "/w", "/s.json", "/o.json");
    for (const f of ["shell_tool", "code_mode_host", "browser_use", "computer_use", "apps", "plugins", "multi_agent"]) expect(args.join(" ")).toContain(`--disable ${f}`);
    expect(args).toEqual(expect.arrayContaining(["-s", "read-only", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--output-schema", "/s.json", "-m", "gpt-6-luna"]));
    expect(args.join(" ")).toContain(`web_search="disabled"`);
  });

  it("sends system + prompt on stdin, validates the output and records zero cost", async () => {
    let seen: Parameters<CodexRunner>[0] | null = null;
    const run: CodexRunner = async (input) => { seen = input; return { ok: true, output: JSON.stringify({ text: "ok" }), error: null, inputTokens: 100, outputTokens: 20, aborted: false }; };
    const r = await codexProvider(config(), { run }).generate({ system: "SYSTEM RULES", prompt: "THE TASK", schema });
    expect(r.ok && r.value).toEqual({ text: "ok" });
    expect(r.usage).toMatchObject({ provider: "codex", model: "gpt-6-luna", inputTokens: 100, outputTokens: 20, costUsd: 0 });
    expect(seen!.stdin).toMatch(/SYSTEM RULES[\s\S]*You have no tools[\s\S]*THE TASK/);
  });

  it("rejects output that breaks the zod limits and passes cancellation through", async () => {
    const long: CodexRunner = async () => ({ ok: true, output: JSON.stringify({ text: "x".repeat(50) }), error: null, inputTokens: 0, outputTokens: 0, aborted: false });
    const r = await codexProvider(config(), { run: long }).generate({ system: "s", prompt: "p", schema });
    expect(!r.ok && r.error).toMatch(/did not match/);
    const cancelled: CodexRunner = async () => ({ ok: false, output: null, error: "Cancelled.", inputTokens: 0, outputTokens: 0, aborted: true });
    const c = await codexProvider(config(), { run: cancelled }).generate({ system: "s", prompt: "p", schema });
    expect(!c.ok && c.cancelled).toBe(true);
  });

  it("makes schemas strict (all keys required, no extras) and keeps limits as descriptions", () => {
    const s = strictSchema({ type: "object", properties: { a: { type: "string", maxLength: 12 }, b: { type: "array", items: { type: "string" }, maxItems: 3 } } }) as { required: string[]; additionalProperties: boolean; properties: Record<string, unknown> };
    expect(s.required).toEqual(["a", "b"]);
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.a).toEqual({ type: "string", description: "at most 12 characters" });
    expect(JSON.stringify(s)).not.toMatch(/maxLength|maxItems/);
  });

  it("reduces aliases a model decorated with titles to the alias", () => {
    const r = tailorOutputSchema.parse({ summary: null, order: ["E3 – Avionics"], entries: [{ entry: "E3 (SOAR)", bullets: [{ text: "Built a thing", sources: ["A12: note"] }], reason: "" }], skills: null, gaps: [] });
    expect(r.order).toEqual(["E3"]);
    expect(r.entries[0].entry).toBe("E3");
    expect(r.entries[0].bullets[0].sources).toEqual(["A12"]);
  });

  it("accepts summaries citing more than 8 evidence aliases and produces a valid strict schema", () => {
    const summarySources = ["E1", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10", "A11"];
    const r = tailorOutputSchema.parse({ summary: { text: "Software engineer with automation and analytics experience.", sources: summarySources }, order: ["E1"], entries: [], skills: null, gaps: [] });
    expect(r.summary?.sources).toHaveLength(12);
    const strict = strictSchema(cliJsonSchema(tailorOutputSchema)) as { properties: Record<string, unknown>; additionalProperties: boolean };
    expect(strict.additionalProperties).toBe(false);
    expect(JSON.stringify(strict)).not.toMatch(/maxLength|maxItems/);
  });
});

describe("writing skills", () => {
  it("strip front matter, load from disk and append after the rules", async () => {
    expect(skillBody("---\nname: x\n---\n# Body\ntext")).toBe("# Body\ntext");
    const root = await mkdtemp(path.join(tmpdir(), "skills-"));
    await mkdir(path.join(root, "resume-writer"));
    await writeFile(path.join(root, "resume-writer", "SKILL.md"), "---\nname: resume-writer\n---\nUse strong verbs.");
    expect(await loadSkill("resume-writer", root)).toBe("Use strong verbs.");
    expect(await loadSkill("cover-letter-writer", root)).toBe("");
    const sys = withSkill("RULES", "resume-writer", "Use strong verbs.");
    expect(sys.indexOf("RULES")).toBeLessThan(sys.indexOf("Use strong verbs."));
    expect(sys).toMatch(/rules win/);
    expect(withSkill("RULES", "resume-writer", "")).toBe("RULES");
  });
  it("ship with the app", async () => {
    expect(await loadSkill("resume-writer")).toMatch(/Only facts in `<evidence>`/);
    expect(await loadSkill("cover-letter-writer")).toMatch(/Only facts in `<evidence>`/);
  });
});

describe("templates", () => {
  const blocks = resumeBlocks(baseResume(sampleEvidence(), []));
  it.each(TEMPLATE_IDS)("%s: HTML uses its own font and keeps every line of text", (t) => {
    const html = blocksToHtml(blocks, { title: "t", kind: "resume", template: t, preview: true });
    expect(html).toContain(`"${TEMPLATES[t].family}"`);
    expect(html).toContain(`/fonts/${TEMPLATES[t].dir}/`);
    expect(html).not.toMatch(/rgba\(220,38,38/); // no red page-break line
  });
  it.each(TEMPLATE_IDS)("%s: DOCX uses the template's Word font", (t) => {
    const bytes = buildDocx(blocks, { title: "t", author: "Sam", kind: "resume", template: t });
    expect(unzipEntry(bytes, "word/styles.xml")?.toString("utf8")).toContain(`w:ascii="${TEMPLATES[t].docxFont}"`);
    expect(docxText(bytes)).toContain("Sam Rivera");
  });
  it("validates template ids", () => {
    expect(isTemplate("modern") && !isTemplate("fancy") && !isTemplate(null)).toBe(true);
  });
});
