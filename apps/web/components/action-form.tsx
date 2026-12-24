"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { MutationResult } from "@/lib/mutations/result";

export function ActionForm({ action, children, submit, danger = false, primary = false, confirmation, reset = false, onSuccess, successText = "Saved.", disabled = false, clearNoticeKey }: {
  action: (data: FormData) => Promise<MutationResult<unknown>>;
  children?: ReactNode;
  submit: string;
  danger?: boolean;
  /** The main action of its area: a filled button. */
  primary?: boolean;
  confirmation?: string;
  reset?: boolean;
  onSuccess?: (value: unknown) => void;
  /** Message shown after a successful submit (default "Saved."), or built from the action's result. */
  successText?: string | ((value: unknown) => string);
  /** Disables only the submit button (fields stay editable); a string is shown as the button's tooltip. */
  disabled?: boolean | string;
  /** When this key changes, any stale inline status notice (e.g. "Queued...") clears automatically. */
  clearNoticeKey?: string | number | boolean | null;
}) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string; key: string | number | boolean | null | undefined } | null>(null);
  const visibleNotice = notice && (clearNoticeKey === undefined || notice.key === clearNoticeKey) ? notice : null;
  return (
    <form className="min-w-0 w-full space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (confirmation && !window.confirm(confirmation)) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      const submitKey = clearNoticeKey;
      setNotice(null);
      start(async () => {
        try {
          const result = await action(data);
          if (result.ok && reset) form.reset();
          if (result.ok) onSuccess?.(result.value);
          setNotice({ ok: result.ok, text: result.ok ? (typeof successText === "function" ? successText(result.value) : successText) : result.message, key: submitKey });
        } catch {
          setNotice({ ok: false, text: "The request could not be completed. Try again.", key: submitKey });
        }
      });
    }}>
      <fieldset disabled={pending} className="min-w-0 w-full space-y-3">
        {children}
        <Button variant={danger ? "destructive" : primary ? "default" : "outline"} size="sm" type="submit" disabled={!!disabled} title={typeof disabled === "string" ? disabled : undefined}>{pending ? "Saving…" : submit}</Button>
      </fieldset>
      {visibleNotice ? <p className="text-sm" role={visibleNotice.ok ? "status" : "alert"}>{visibleNotice.text}</p> : null}
    </form>
  );
}
