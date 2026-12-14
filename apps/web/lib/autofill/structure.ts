/**
 * M20 form-structure summary (pure; shared by the content script, the side panel and the Stage 1 scan harness).
 * "Unsupported" mirrors the resolver's manual rules so the report and the fill plan agree.
 */
import type { ControlKind, FieldDescriptor, FormStructure, Provider } from "./protocol";

export function unsupportedReason(d: FieldDescriptor): string | null {
  if (d.control === "checkbox_group") return "Multiple-choice checkboxes are left for you";
  if (d.control === "custom") return "Custom button control (e.g. Yes/No buttons): answer it yourself";
  if (d.control === "date" || d.control === "month") return "Date pickers are left for you (format and widget vary by site)";
  if (d.repeat && d.repeat.index > 0) return `Entry ${d.repeat.index + 1} of a repeated section: fill it yourself`;
  if (d.control === "combobox" && d.options.length === 0) return "Custom dropdown whose options load only when opened: ProRez cannot check the choice in advance";
  return null;
}

const STEP_WORDS = /^(next|continue|save (and|&) continue|proceed|next step|continue to (next|step)\b.*)$/i;
const STEP_TEXT = /\bstep\s+\d+\s+(of|\/)\s+\d+\b/i;

/** Multi-step signals from visible button texts and page text (bounded inputs; no DOM access here). */
export function multiStepSignals(buttonTexts: string[], pageText: string, stepIndicators: number): FormStructure["multiStep"] {
  const signals: string[] = [];
  for (const t of buttonTexts) {
    const s = t.replace(/\s+/g, " ").trim();
    if (s.length <= 40 && STEP_WORDS.test(s) && !signals.includes(`button: ${s}`)) signals.push(`button: ${s}`);
  }
  const m = pageText.match(STEP_TEXT);
  if (m) signals.push(`text: ${m[0]}`);
  if (stepIndicators > 0) signals.push(`step indicators: ${stepIndicators}`);
  return { likely: signals.length > 0, signals: signals.slice(0, 8) };
}

export function summarizeStructure(input: {
  provider: Provider | null;
  fields: FieldDescriptor[];
  excluded: Record<string, number>;
  multiStep: FormStructure["multiStep"];
  frames: FormStructure["frames"];
  submitControls: number;
}): FormStructure {
  const byControl: Partial<Record<ControlKind, number>> = {};
  for (const f of input.fields) byControl[f.control] = (byControl[f.control] ?? 0) + 1;
  const required = input.fields.filter((f) => f.required).length;
  return {
    provider: input.provider,
    fields: input.fields.length,
    required,
    optional: input.fields.length - required,
    byControl,
    unsupported: input.fields.flatMap((f) => { const reason = unsupportedReason(f); return reason ? [{ fieldId: f.id, label: f.label.slice(0, 200), control: f.control, reason }] : []; }),
    excluded: { ...input.excluded },
    multiStep: input.multiStep,
    frames: input.frames,
    fileInputs: byControl.file ?? 0,
    submitControls: input.submitControls,
  };
}
