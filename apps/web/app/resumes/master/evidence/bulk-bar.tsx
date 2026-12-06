"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { QUALITY_LABEL_TEXT } from "./labels";
import { bulkAction } from "./actions";

/** Bulk factual decisions only. Ownership, confidentiality and final approval are never bulk operations. */
export function BulkBar() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [label, setLabel] = useState("low_value_observation");
  const run = (bulkIntent: string) => {
    const fd = new FormData(); fd.set("bulkIntent", bulkIntent); fd.set("label", label);
    document.querySelectorAll<HTMLInputElement>("input[name=select]:checked").forEach((el) => fd.append("select", el.value));
    start(async () => { const r = await bulkAction(fd); setMsg(r.ok ? String((r.value as { message?: string }).message ?? "Done.") : r.message); });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-surface-subtle/50 p-2 text-xs" role="group" aria-label="Bulk actions for selected items">
      <span className="font-medium">Selected items:</span>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run("approve_claims")}>Approve open claims</Button>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => window.confirm("Reject the selected proposals?") && run("reject")}>Reject</Button>
      <select aria-label="Quality label" value={label} onChange={(e) => setLabel(e.target.value)} className="h-8 rounded-md border bg-background px-2">
        {Object.entries(QUALITY_LABEL_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run("classify")}>Label</Button>
      {msg ? <span role="status" className="basis-full text-muted-foreground">{msg}</span> : null}
    </div>
  );
}
