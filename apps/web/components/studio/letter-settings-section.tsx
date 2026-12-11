import { ActionForm } from "@/components/action-form";
import { Input, Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { Workspace } from "@/lib/studio/load";
import { Field, Hidden } from "./bits";
import { RailSection } from "./resume-panel";

type Question = { text: string; scope: "reusable" | "company" | "role"; why: string };
const SCOPE_LABEL: Record<Question["scope"], string> = { reusable: "all future letters", company: "letters to this employer", role: "letters for similar roles" };
const selectClass = "h-9 rounded-md border border-input bg-card px-2.5 text-xs shadow-xs dark:bg-surface-subtle/60";

/** CL4: the letter's requirement, the employer's display name, and optional answers to motivation questions. */
export function LetterSettingsSection({ ws }: { ws: Workspace }) {
  if (!ws.app) return null;
  const cfg = ws.letterSettings;
  const latest = ws.runs.find((r) => r.task === "cover_letter" && r.status === "succeeded");
  const questions = ((latest?.result as { questions?: Question[] } | null)?.questions ?? []).slice(0, 2);
  return (
    <RailSection title="Letter settings" hint={ws.letterPackage.message}>
      <ActionForm action={studioAction} submit="Save letter settings">
        <Hidden values={{ intent: "letter_settings", applicationId: ws.app.id }} />
        <Field label="Cover letter for this application">
          <select name="requirement" defaultValue={cfg.requirement} className={selectClass}>
            <option value="optional">Optional</option>
            <option value="required">Required by the posting</option>
            <option value="omitted">Not sending one</option>
          </select>
        </Field>
        <Field label="Employer name on the letter" hint={`Shown in the recipient line and file name. The job record keeps “${cfg.company}”.`}>
          <Input name="displayName" defaultValue={cfg.displayName ?? ""} placeholder={cfg.company} maxLength={200} className="h-9 text-xs" />
        </Field>
        <Field label="Why this application (optional)" hint="Used only for this application's letter. Nothing here is invented or reused elsewhere.">
          <Textarea name="notes" rows={2} defaultValue={cfg.notes} maxLength={2000} className="min-h-0 text-xs" />
        </Field>
      </ActionForm>
      {questions.length ? (
        <div className="mt-3 space-y-3 border-t border-border/70 pt-3">
          <p className="text-xs text-muted-foreground">Optional questions from the last draft. Unanswered questions never block the letter.</p>
          {questions.map((q) => (
            <ActionForm key={q.text} action={studioAction} submit="Save answer">
              <Hidden values={{ intent: "letter_settings", applicationId: ws.app!.id, question: q.text }} />
              <Field label={q.text}>
                <Textarea name="answer" rows={2} maxLength={2000} className="min-h-0 text-xs" />
              </Field>
              <Field label="Use this answer for">
                <select name="saveFor" defaultValue="application" className={selectClass}>
                  <option value="application">This application only</option>
                  <option value={q.scope}>Also {SCOPE_LABEL[q.scope]}</option>
                </select>
              </Field>
            </ActionForm>
          ))}
        </div>
      ) : null}
    </RailSection>
  );
}
