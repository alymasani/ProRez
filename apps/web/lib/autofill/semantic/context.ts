/**
 * Resolver v2 field context: everything the identification stages may use about one field, computed once.
 * Inputs are the validated descriptors (labels, aria, legend, placeholder, describedBy, identifiers, section,
 * control, options, length limits, repeat group). Pure; server-side only.
 */
import { createHash } from "node:crypto";
import type { ControlKind, FieldDescriptor } from "../protocol";
import { extractFacets, fieldText, normalizeQuestion, sensitiveCategory, type Facets, type SensitiveCategory } from "../intents";
import { concepts } from "./canonical";
import { isCompoundQuestion, isLongFormQuestion } from "./transform";

export type ControlClass = "text" | "choice" | "boolean" | "file" | "other";

export interface FieldContext {
  d: FieldDescriptor;
  /** Normalized question with the employer replaced by {employer} (the knowledge-base and Answer Bank key). */
  question: string;
  /** Combined normalized text: label, html label, aria, legend, placeholder, identifiers. */
  hay: string;
  section: string;
  describedBy: string;
  /** Concepts of the field's own text (choice controls: own label only, never group or section context). */
  concepts: string[];
  facets: Facets;
  yesNo: boolean;
  compound: boolean;
  longForm: boolean;
  sensitive: SensitiveCategory | null;
  controlClass: ControlClass;
  optionsSignature: string;
  /** Knowledge-base key: question | control class | options signature. */
  mappingKey: string;
  /** Set when an earlier field in the same scan has the same question, control and section (not a repeat group). */
  duplicateOf: string | null;
}

const YES_NO = /^(are|is|was|were|do|does|did|have|has|had|will|would|can|could|should|may)\b/;
const CHOICE: ControlKind[] = ["select", "combobox", "radio_group"];

export function controlClass(d: FieldDescriptor): ControlClass {
  if (d.control === "file") return "file";
  if (d.control === "checkbox") return "boolean";
  if (CHOICE.includes(d.control)) return "choice";
  if (["text", "email", "tel", "url", "number", "textarea"].includes(d.control)) return "text";
  return "other";
}

/** Order-independent signature of a choice field's options ("" for text fields). */
export function optionsSignature(d: FieldDescriptor): string {
  const labels = d.options.map((o) => normalizeQuestion(o.label)).filter((l) => l && !/^(select|choose|please select)/.test(l)).sort();
  if (!labels.length) return "";
  return createHash("sha256").update(labels.join("\n")).digest("hex").slice(0, 16);
}

export function mappingKeyOf(question: string, cls: ControlClass, sig: string): string {
  return `${question}|${cls}|${sig}`;
}

export function buildFieldContext(d: FieldDescriptor, company: string): FieldContext {
  const t = fieldText(d);
  const question = normalizeQuestion(d.label, company);
  const own = [d.label, d.labels.html, d.labels.aria].filter(Boolean).join(" | ");
  const ownPlus = [own, d.labels.placeholder].filter(Boolean).join(" | ");
  const cls = controlClass(d);
  const sig = optionsSignature(d);
  return {
    d, question, hay: t.hay, section: t.section, describedBy: normalizeQuestion(d.labels.describedBy ?? ""),
    concepts: concepts(normalizeQuestion(cls === "choice" ? own : ownPlus, company)),
    facets: extractFacets(d.label),
    yesNo: YES_NO.test(t.label),
    compound: isCompoundQuestion(d.label),
    longForm: isLongFormQuestion(d.label, d.control, d.maxLength),
    sensitive: sensitiveCategory(d),
    controlClass: cls, optionsSignature: sig, mappingKey: mappingKeyOf(question, cls, sig),
    duplicateOf: null,
  };
}

/** Contexts for one scan, with duplicate-label detection (same question + control + section, outside repeat groups). */
export function buildFieldContexts(descriptors: FieldDescriptor[], company: string): FieldContext[] {
  const seen = new Map<string, string>();
  return descriptors.map((d) => {
    const fc = buildFieldContext(d, company);
    if (!d.repeat && fc.question && d.control !== "file") {
      const k = `${fc.question}|${d.control}|${fc.section}`;
      const first = seen.get(k);
      if (first) fc.duplicateOf = first; else seen.set(k, d.id);
    }
    return fc;
  });
}
