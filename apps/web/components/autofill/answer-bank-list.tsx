"use client";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { reconfirmAnswerAction, retireAnswerAction, saveAnswerAction } from "@/app/settings/extension/actions";
import { formatDate } from "@/lib/format";

export interface AnswerRow { id: string; question: string; status: string; scope: string; sensitivity: string; answerType: string; answer: string | null; options: string[]; context: string; where: string; confirmedAt: string | null; expiresAt: string | null; version: number }

function Row({ e }: { e: AnswerRow }) {
  const [answer, setAnswer] = useState(e.answer ?? "");
  const [scope, setScope] = useState(e.scope as "global" | "employer" | "job");
  const [expires, setExpires] = useState(e.expiresAt?.slice(0, 10) ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const expired = e.expiresAt && new Date(e.expiresAt) <= new Date();
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{e.question}</span>
        <Badge variant={e.status === "confirmed" ? "default" : "outline"}>{expired ? "expired" : e.status}</Badge>
        {e.sensitivity === "sensitive" ? <Badge variant="outline">sensitive · never auto-filled</Badge> : null}
      </div>
      <p className="text-xs text-muted-foreground">{e.where}{e.context ? ` · ${e.context}` : ""}{e.confirmedAt ? ` · confirmed ${formatDate(e.confirmedAt)}` : ""} · v{e.version}</p>
      <div className="flex flex-wrap items-center gap-2">
        {e.options.length ? (
          <NativeSelect aria-label="Answer" value={answer} onChange={(ev) => setAnswer(ev.target.value)}>
            <option value="">Choose…</option>
            {e.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </NativeSelect>
        ) : <Input aria-label="Answer" className="max-w-md" value={answer} onChange={(ev) => setAnswer(ev.target.value)} />}
        <NativeSelect aria-label="Use for" value={scope} onChange={(ev) => setScope(ev.target.value as typeof scope)}>
          <option value="job">this job</option><option value="employer">this employer</option><option value="global">all applications</option>
        </NativeSelect>
        <Input aria-label="Expires" type="date" className="w-40" value={expires} onChange={(ev) => setExpires(ev.target.value)} />
        <Button size="sm" disabled={pending} onClick={() => start(async () => { const r = await saveAnswerAction({ id: e.id, answer, scope, expiresAt: expires || null }); setMsg(r.ok ? "Saved and confirmed." : r.message); })}>Save &amp; confirm</Button>
        {e.status === "confirmed" ? <Button size="sm" variant="outline" disabled={pending} onClick={() => start(async () => { const r = await reconfirmAnswerAction(e.id); setMsg(r.ok ? "Reconfirmed." : r.message); })}>Reconfirm</Button> : null}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => { await retireAnswerAction(e.id); })}>Delete</Button>
      </div>
      {msg ? <p className="text-xs" role="status">{msg}</p> : null}
    </li>
  );
}

export function AnswerBankList({ entries }: { entries: AnswerRow[] }) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">No saved answers yet. Questions ProRez Autofill could not answer appear here for you.</p>;
  const pending = entries.filter((e) => e.status !== "confirmed"), done = entries.filter((e) => e.status === "confirmed");
  return (
    <div className="space-y-4">
      {pending.length ? <Card><CardContent><h2 className="pt-3 text-sm font-semibold">Waiting for your answer ({pending.length})</h2><ul className="divide-y">{pending.map((e) => <Row key={e.id} e={e} />)}</ul></CardContent></Card> : null}
      {done.length ? <Card><CardContent><h2 className="pt-3 text-sm font-semibold">Confirmed ({done.length})</h2><ul className="divide-y">{done.map((e) => <Row key={e.id} e={e} />)}</ul></CardContent></Card> : null}
    </div>
  );
}
