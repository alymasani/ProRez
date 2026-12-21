/**
 * Writing skills for the studio's AI workers. Each skill is a SKILL.md file in
 * lib/studio/skills/<name>/ that the owner can edit; the worker reads it on
 * each task and appends it to the system prompt, for every provider (GPT-6
 * Luna, Claude Code, GPT API). The fact rules in proposals.ts always win: the
 * skill shapes wording and selection, and the fact guard re-checks the output.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

export const SKILLS = ["resume-writer", "cover-letter-writer", "cover-letter-writer-v2", "cover-letter-writer-v3", "cover-letter-writer-v4"] as const;
export type SkillName = typeof SKILLS[number];

export const skillPath = (name: SkillName, root = path.join(/*turbopackIgnore: true*/ process.cwd(), "lib", "studio", "skills")) => path.join(root, name, "SKILL.md");

/** The skill body without its YAML front matter; empty when the file is missing. */
export function skillBody(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}

export async function loadSkill(name: SkillName, root?: string): Promise<string> {
  return skillBody(await readFile(skillPath(name, root), "utf8").catch(() => ""));
}

/** Appends a skill to a system prompt; the rules above it take precedence. */
export function withSkill(system: string, name: SkillName, body: string): string {
  if (!body) return system;
  return `${system}\n\n<skill name="${name}">\n${body}\n</skill>\nFollow the skill above for selection, structure and wording. Where it conflicts with the rules above, the rules win.`;
}
