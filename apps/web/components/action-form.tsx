"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { MutationResult } from "@/lib/mutations/result";

export function ActionForm({ action, children, submit, danger = false, confirmation, reset = false, onSuccess, successText = "Saved.", disabled = false }: {
  action: (data: FormData) => Promise<MutationResult<unknown>>;
  children?: ReactNode;
  submit: string;
  danger?: boolean;
  confirmation?: string;
  reset?: boolean;
  onSuccess?: (value: unknown) => void;
  /** Message shown after a successful submit (default "Saved."), or built from the action's result. */
  successText?: string | ((value: unknown) => string);
  /** Disables only the submit button (fields stay editable); a string is shown as the button's tooltip. */
  disabled?: boolean | string;
}) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form className="min-w-0 w-full space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (confirmation && !window.confirm(confirmation)) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      setNotice(null);
      start(async () => {
        try {
          const result = await action(data);
          if (result.ok && reset) form.reset();
          if (result.ok) onSuccess?.(result.value);
          setNotice({ ok: result.ok, text: result.ok ? (typeof successText === "function" ? successText(result.value) : successText) : result.message });
        } catch {
          setNotice({ ok: false, text: "The request could not be completed. Try again." });
        }
      });
    }}>
      <fieldset disabled={pending} className="min-w-0 w-full space-y-3">
        {children}
        <Button variant={danger ? "destructive" : "outline"} size="sm" type="submit" disabled={!!disabled} title={typeof disabled === "string" ? disabled : undefined}>{pending ? "Saving…" : submit}</Button>
      </fieldset>
      {notice ? <p className="text-sm" role={notice.ok ? "status" : "alert"}>{notice.text}</p> : null}
    </form>
  );
}
