"use client";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createPairingCodeAction, revokeDeviceAction } from "@/app/settings/extension/actions";
import { formatDateTime } from "@/lib/format";

interface Device { id: string; label: string; status: string; createdAt: string; lastUsedAt: string | null; expiresAt: string | null }

export function ExtensionDevices({ devices }: { devices: Device[] }) {
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fmt = (s: string | null) => (s ? formatDateTime(s) : "never");
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Pair the extension</CardTitle>
          <CardDescription>Create a one-time code and enter it in the ProRez Autofill side panel. Codes expire after 10 minutes and work once.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Button disabled={pending} onClick={() => start(async () => { setError(null); const r = await createPairingCodeAction(); if (r.ok) setCode(r.value); else setError(r.message); })}>Create pairing code</Button>
          {code ? <p className="text-lg font-mono tracking-widest" data-testid="pairing-code">{code.code}</p> : null}
          {code ? <p className="text-xs text-muted-foreground">Valid until {formatDateTime(code.expiresAt)}.</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Paired devices</CardTitle></CardHeader>
        <CardContent>
          {devices.length === 0 ? <p className="text-sm text-muted-foreground">No paired extension.</p> : (
            <ul className="divide-y">
              {devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span>{d.label} · {d.status} · paired {fmt(d.createdAt)} · last used {fmt(d.lastUsedAt)}{d.expiresAt ? ` · expires ${fmt(d.expiresAt)}` : ""}</span>
                  {d.status === "active" ? <Button variant="outline" size="sm" disabled={pending} onClick={() => start(async () => { await revokeDeviceAction(d.id); })}>Revoke</Button> : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
