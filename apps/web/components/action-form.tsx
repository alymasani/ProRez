"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { MutationResult } from "@/lib/mutations/result";

export function ActionForm({ action, children, submit, danger = false, confirmation, reset = false }: {
  action: (data: FormData) => Promise<MutationResult<unknown>>;
  children?: ReactNode;
  submit: string;
  danger?: boolean;
  confirmation?: string;
  reset?: boolean;
}) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (confirmation && !window.confirm(confirmation)) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      setNotice(null);
      start(async () => {
        try {
          const result = await action(data);
          if (result.ok && reset) form.reset();
          setNotice({ ok: result.ok, text: result.ok ? "Saved." : result.message });
        } catch {
          setNotice({ ok: false, text: "The request could not be completed. Try again." });
        }
      });
    }}>
      <fieldset disabled={pending} className="space-y-3">
        {children}
        <Button variant={danger ? "destructive" : "outline"} size="sm" type="submit">{pending ? "Saving…" : submit}</Button>
      </fieldset>
      {notice ? <p className="text-sm" role={notice.ok ? "status" : "alert"}>{notice.text}</p> : null}
    </form>
  );
}
