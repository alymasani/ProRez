"use client";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { fieldMappingAction } from "@/app/settings/mappings/actions";
import { formatDate } from "@/lib/format";

export interface MappingRow {
  id: string; question: string; controlClass: string; canonicalId: string | null; status: string; source: string; confidence: number;
  scope: string; hits: number; fillVerifiedCount: number; contradictions: number; approvals: number; statusReason: string | null;
  expiresAt: string | null; version: number; updatedAt: string; qualifiers: string;
}
export interface UnresolvedRow { id: string; question: string; createdAt: string }

const STATUS_LABEL: Record<string, string> = {
  proposed: "AI suggestion (unreviewed)", confirmed: "confirmed by an approved review", verified: "set by you", rejected: "not a profile field", disabled: "disabled",
};

function Row({ m, canonical }: { m: MappingRow; canonical: { id: string; description: string }[] }) {
  const [target, setTarget] = useState(m.canonicalId ?? "");
  const [scope, setScope] = useState(m.scope);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const act = (action: Record<string, unknown>) =>
    start(async () => { const r = await fieldMappingAction({ id: m.id, action }); setMsg(r.ok ? "Saved." : r.message); });
  const expired = m.status === "proposed" && m.expiresAt && new Date(m.expiresAt) <= new Date();
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{m.question}</span>
        <Badge variant={m.status === "verified" || m.status === "confirmed" ? "default" : "outline"}>{expired ? "expired suggestion (will be re-evaluated)" : STATUS_LABEL[m.status] ?? m.status}</Badge>
        <span className="text-sm">→ {m.canonicalId ?? "no profile field"}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        {m.controlClass} · {m.scope}{m.qualifiers ? ` · ${m.qualifiers}` : ""} · confidence {m.confidence.toFixed(2)} · used {m.hits}× · approvals {m.approvals} · read-back fills {m.fillVerifiedCount}
        {m.contradictions ? ` · contradicted ${m.contradictions}×` : ""}{m.statusReason ? ` · ${m.statusReason}` : ""} · v{m.version} · updated {formatDate(m.updatedAt)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Correct field" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Choose the right field…</option>
          {canonical.map((c) => <option key={c.id} value={c.id}>{c.id}</option>)}
        </NativeSelect>
        <Button size="sm" disabled={pending || !target} onClick={() => act({ action: "correct", canonicalId: target })}>Correct</Button>
        {m.status === "proposed" && m.canonicalId ? <Button size="sm" variant="outline" disabled={pending} onClick={() => act({ action: "confirm" })}>Confirm</Button> : null}
        <Button size="sm" variant="outline" disabled={pending} onClick={() => act({ action: "reject" })}>Not a profile field</Button>
        {m.status === "disabled"
          ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => act({ action: "enable" })}>Enable</Button>
          : <Button size="sm" variant="ghost" disabled={pending} onClick={() => act({ action: "disable" })}>Disable</Button>}
        <Input aria-label="Scope" className="w-64" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="global | provider:greenhouse | host:example.com" />
        <Button size="sm" variant="outline" disabled={pending || scope === m.scope} onClick={() => act({ action: "scope", scope })}>Change scope</Button>
      </div>
      {msg ? <p className="text-xs" role="status">{msg}</p> : null}
    </li>
  );
}

export function FieldMappingList({ mappings, unresolved, canonical }: { mappings: MappingRow[]; unresolved: UnresolvedRow[]; canonical: { id: string; description: string }[] }) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Saved mappings ({mappings.length})</CardTitle>
          <CardDescription>Unreviewed AI suggestions expire after 30 days and are re-evaluated; disabled and rejected mappings are never used to fill.</CardDescription>
        </CardHeader>
        <CardContent>
          {mappings.length ? <ul className="divide-y">{mappings.map((m) => <Row key={m.id} m={m} canonical={canonical} />)}</ul> : <p className="text-sm text-muted-foreground">No mappings yet: they appear after resolver v2 meets unfamiliar questions.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Unresolved questions ({unresolved.length})</CardTitle>
          <CardDescription>Questions ProRez could not answer from verified information. They reach you as exceptions in the application review.</CardDescription>
        </CardHeader>
        <CardContent>
          {unresolved.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{unresolved.map((u) => <li key={u.id}>{u.question} <span className="text-xs text-muted-foreground">({formatDate(u.createdAt)})</span></li>)}</ul> : <p className="text-sm text-muted-foreground">None.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
