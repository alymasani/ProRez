import { describe, expect, it } from "vitest";
import type { FieldDescriptor } from "./protocol";
import { multiStepSignals, summarizeStructure, unsupportedReason } from "./structure";
import { resolveField } from "./resolve";

const field = (over: Partial<FieldDescriptor>): FieldDescriptor => ({
  id: "f0", control: "text", label: "Question", labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [],
  required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...over,
});
const ctx = { company: "Acme", employerKey: "acme", jobId: "j1", now: new Date("2026-12-12T00:00:00Z"), documents: { resume: true, cover_letter: false } };

describe("form structure summary", () => {
  it("counts required and optional fields per control and lists unsupported controls with the resolver's reasons", () => {
    const fields = [
      field({ id: "f0", label: "First name", required: true }),
      field({ id: "f1", control: "checkbox_group", label: "Which locations?" }),
      field({ id: "f2", control: "date", label: "Available start date", required: true }),
      field({ id: "f3", label: "School", repeat: { group: "education", index: 1 } }),
      field({ id: "f4", control: "combobox", label: "Country", options: [] }),
      field({ id: "f5", control: "file", label: "Resume", required: true }),
    ];
    const s = summarizeStructure({ provider: "lever", fields, excluded: { honeypot: 1, captcha: 2 }, multiStep: { likely: false, signals: [] }, frames: { embedded: 0, sources: [] }, submitControls: 1 });
    expect(s).toMatchObject({ fields: 6, required: 3, optional: 3, fileInputs: 1, submitControls: 1, excluded: { honeypot: 1, captcha: 2 } });
    expect(s.byControl).toMatchObject({ text: 2, checkbox_group: 1, date: 1, combobox: 1, file: 1 });
    expect(s.unsupported.map((u) => u.fieldId)).toEqual(["f1", "f2", "f3", "f4"]);
  });

  it("agrees with the resolver: what the report calls unsupported is never planned as a fill", () => {
    for (const d of [field({ control: "checkbox_group", label: "Which locations?" }), field({ control: "date", label: "Graduation date" }), field({ control: "month", label: "Start month" })]) {
      expect(unsupportedReason(d)).not.toBeNull();
      expect(resolveField(d, {}, [], ctx).kind).not.toBe("fill");
    }
    expect(unsupportedReason(field({ label: "Email", control: "email" }))).toBeNull();
  });

  it("recognises multi-step forms from Next/Continue buttons and step text, not from Submit", () => {
    expect(multiStepSignals(["Submit application"], "Apply for this job", 0).likely).toBe(false);
    const m = multiStepSignals(["Save and Continue", "Back"], "Step 2 of 5 · My Experience", 0);
    expect(m.likely).toBe(true);
    expect(m.signals).toEqual(["button: Save and Continue", "text: Step 2 of 5"]);
    expect(multiStepSignals([], "", 3).signals).toEqual(["step indicators: 3"]);
  });
});
