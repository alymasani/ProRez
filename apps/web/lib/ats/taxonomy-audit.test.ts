/**
 * 2026-12-21 ATS scoring audit (docs/m22/ATS_SCORING_AUDIT.md §3, §8): part-number aliases, valid hierarchical relations,
 * transferable-only relations and the negatives that must stay distinct. Deterministic, no model call.
 */
import { describe, expect, it } from "vitest";
import { conceptIds, RELATED, SATISFIES, satisfiers, TRANSFERS, transfers } from "./taxonomy";

const sat = (from: string, to: string) => satisfiers(to).find((s) => s.id === from)?.confidence ?? 0;

describe("part numbers match their family", () => {
  it("STM32 parts and Cortex cores", () => {
    expect(conceptIds("Flight computer on an STM32H743")).toContain("stm32");
    expect(conceptIds("STM32H7 firmware")).toContain("stm32");
    expect(conceptIds("STM32F4 discovery board")).toContain("stm32");
    expect(conceptIds("ARM Cortex-M7")).toContain("arm");
    expect(conceptIds("a Cortex-M4 core")).toContain("arm");
  });
  it("never invents a part from prose", () => {
    expect(conceptIds("STM32ish board")).not.toContain("stm32");
    expect(conceptIds("the cortex of the brain")).not.toContain("arm");
  });
});

describe("valid hierarchical relations", () => {
  it.each([
    ["stm32", "arm"], ["stm32", "microcontrollers"], ["freertos", "realtime-systems"], ["freertos", "rtos"], ["spi", "comm-protocols"],
    ["ble", "comm-protocols"], ["pubsub", "event-driven"], ["terraform", "iac"], ["k3s", "kubernetes"], ["jenkins", "ci"],
    ["git", "version-control"], ["python", "programming-language"],
  ])("%s demonstrates %s (≥ 0.85)", (from, to) => expect(sat(from, to)).toBeGreaterThanOrEqual(0.85));
  it("recognises the broader requirement wording", () => {
    expect(conceptIds("experience with real-time systems")).toContain("realtime-systems");
    expect(conceptIds("communication protocols such as SPI and I2C")).toEqual(expect.arrayContaining(["comm-protocols", "spi", "i2c"]));
    expect(conceptIds("event-driven architecture")).toContain("event-driven");
    expect(conceptIds("infrastructure as code")).toContain("iac");
    expect(conceptIds("version control")).toContain("version-control");
    expect(conceptIds("proficiency in a programming language")).toContain("programming-language");
    expect(conceptIds("participate in code reviews")).toContain("code-review");
  });
});

describe("transferable only, never a demonstration", () => {
  it("flight-data replay → software validation is half credit at most and absent from SATISFIES", () => {
    expect(transfers("software-validation").find((t) => t.id === "data-replay")?.confidence).toBeLessThanOrEqual(0.5);
    expect(sat("data-replay", "software-validation")).toBe(0);
    for (const [, , c] of TRANSFERS) expect(c).toBeLessThanOrEqual(0.5);
    for (const [from, to] of TRANSFERS) expect(SATISFIES.some(([a, b]) => a === from && b === to)).toBe(false);
  });
});

describe("negatives stay distinct", () => {
  it("C ≠ C++, Docker ≠ Kubernetes, JavaScript ≠ Java", () => {
    expect(conceptIds("C++")).not.toContain("c");
    expect(conceptIds("C")).not.toContain("cpp");
    expect(sat("c", "cpp")).toBe(0);
    expect(sat("docker", "kubernetes")).toBe(0);
    expect(RELATED.some(([a, b]) => a === "docker" && b === "kubernetes")).toBe(true);
    expect(sat("javascript", "java")).toBe(0);
  });
  it("a language never satisfies a specific other language through the generic concept", () => {
    expect(sat("python", "java")).toBe(0);
    expect(sat("programming-language", "python")).toBe(0);
  });
});
