import { expect, it } from "vitest";
import { normalizeSkill, skillCatalog, skillRelationships } from "./catalog";
import { analyzeRequirements } from "../recommend/engine";

const job = (description: string) => analyzeRequirements({
  title: "Software Developer Co-op", summary: "", description, qualifications: [], responsibilities: [],
  experienceRequirement: null, jobType: "co_op", locations: [],
} as unknown as Parameters<typeof analyzeRequirements>[0]);
const found = (text: string) => job(text).skills.map((s) => s.skillId).sort();

it("has unique ids and no alias claimed by two skills", () => {
  expect(new Set(skillCatalog.map((s) => s.id)).size).toBe(skillCatalog.length);
  const owner = new Map<string, string>();
  for (const skill of skillCatalog) for (const alias of skill.aliases) {
    const key = normalizeSkill(alias);
    expect(owner.get(key) ?? skill.id, `alias "${alias}"`).toBe(skill.id);
    owner.set(key, skill.id);
  }
  const ids = new Set(skillCatalog.map((s) => s.id));
  for (const [from, to] of skillRelationships) expect(ids.has(from) && ids.has(to), `${from} -> ${to}`).toBe(true);
});

it("recognises resume skills in postings", () => {
  expect(found("Requirements: Flask or Spring Boot, Pandas, Power BI and an Unscented Kalman Filter over SPI.")).toEqual(
    ["flask", "kalman", "pandas", "power-bi", "spi", "spring-boot"],
  );
});

it("does not match ordinary prose", () => {
  expect(found("You will excel in a fast-paced team. Start date: Spring 2027. Please express interest by email.")).toEqual([]);
});

it("resolves the M16 AI technologies by name or alias, as vocabulary only (no proficiency is implied)", () => {
  const byName = new Map(skillCatalog.flatMap((s) => s.aliases.map((a) => [normalizeSkill(a), s.id] as const)));
  for (const [name, id] of [["Zod", "zod"], ["Gemini Developer API", "gemini-api"], ["Gemini API", "gemini-api"], ["Claude Code CLI", "claude-code-cli"], ["Prisma", "prisma"]] as const) expect(byName.get(normalizeSkill(name)), name).toBe(id);
});
