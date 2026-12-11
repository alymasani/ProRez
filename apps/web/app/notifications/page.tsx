import { Suspense } from "react";
import { connection } from "next/server";
import { PageHeader } from "@/components/page-header";
import { ActionForm } from "@/components/action-form";
import { PreviewNotice } from "@/components/states";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { roleCategories } from "@/lib/recommend/engine";
import { telegramLinkConfig } from "@/lib/telegram/api";
import { defaultNotifications, regions } from "@/lib/telegram/alerts";
import { notificationAction } from "./actions";
import { ConnectTelegram } from "./connect-button";

const switches = {
  enabled: "Enable notifications", instantAlerts: "Instant alerts", dailyDigest: "Daily digest", weeklyDigest: "Weekly digest",
  bestAlerts: "Best Match alerts", transferableAlerts: "Transferable Opportunity alerts", growthDigest: "Growth Opportunity digests", stretchAlerts: "Stretch Opportunity alerts",
  technicalInternships: "All Canadian software and computing internships (ignore relevance score and category)",
} as const;
const time = (minute: number | null) => minute === null ? "" : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export default function NotificationsPage() {
  return <div className="space-y-6">
    <PageHeader title="Notifications" description="Connect Telegram and manage job alerts and digests." />
    <Suspense fallback={<p>Loading your notification settings…</p>}><Content /></Suspense>
  </div>;
}

async function Content() {
  if (resolveDataSource(process.env) !== "database") {
    return (
      <PreviewNotice title="Database required for notifications">
        Connect a database to manage notifications.
      </PreviewNotice>
    );
  }
  await connection();
  const { userId } = await requireOwner();
  const db = getPrisma();
  const saving = getMutationAvailability().enabled;
  let configured = false;
  try { configured = !!telegramLinkConfig(); } catch { /* show setup status */ }
  const [telegram, saved, deliveries] = await Promise.all([
    db.telegramConnection.findUnique({ where: { userId }, select: { username: true, active: true } }),
    db.notificationPreferences.findUnique({ where: { userId } }),
    db.notificationOutbox.findMany({
      where: { userId }, take: 20, orderBy: { createdAt: "desc" },
      select: { id: true, type: true, status: true, attempts: true, createdAt: true, lastError: true },
    }),
  ]);
  const prefs = saved ?? defaultNotifications;
  return <>
    <Card><CardHeader><CardTitle><h2>Telegram connection</h2></CardTitle></CardHeader><CardContent className="space-y-3">
      <p>{telegram ? `Connected${telegram.username ? ` as @${telegram.username}` : ""}${telegram.active ? "" : " · paused"}` : "No chat connected."}</p>
      {!configured ? <p className="text-sm text-muted-foreground">Telegram linking is disabled or the app is missing a bot username.</p> : null}
      {saving && configured ? <ConnectTelegram connected={!!telegram} /> : null}
      {saving && telegram ? <div className="flex flex-wrap gap-2">
        {configured ? <ActionForm action={notificationAction} submit="Queue test notification"><input type="hidden" name="intent" value="test" /></ActionForm> : null}
        <ActionForm action={notificationAction} submit="Disconnect Telegram" danger confirmation="Disconnect this Telegram chat?"><input type="hidden" name="intent" value="disconnect" /></ActionForm>
      </div> : null}
    </CardContent></Card>
    {saving ? <Card><CardHeader><CardTitle><h2>Alert and digest preferences</h2></CardTitle></CardHeader><CardContent>
      <ActionForm action={notificationAction} submit="Save notification settings">
        <input type="hidden" name="intent" value="preferences" />
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          {Object.entries(switches).map(([key, label]) => <label key={key}><input type="checkbox" name={key} defaultChecked={prefs[key as keyof typeof switches]} /> {label}</label>)}
        </div>
        <fieldset className="space-y-1 text-sm"><legend>Geography</legend>
          <div className="flex flex-wrap gap-3">{regions.map((region) => <label key={region}><input type="checkbox" name="regions" value={region} defaultChecked={prefs.regions.includes(region)} /> {region.replaceAll("_", " ")}</label>)}</div>
        </fieldset>
        <fieldset className="space-y-1 text-sm"><legend>Role filters</legend>
          <div className="flex flex-wrap gap-3">{roleCategories.map((role) => <label key={role}><input type="checkbox" name="roles" value={role} defaultChecked={prefs.roleCategories.includes(role)} /> {role.replaceAll("_", " ")}</label>)}</div>
        </fieldset>
        <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
          <label>Minimum relevance<Input type="number" name="minRelevance" min={0} max={100} required defaultValue={prefs.minRelevance} /></label>
          <label>Local digest hour (0–23)<Input type="number" name="digestHour" min={0} max={23} required defaultValue={prefs.digestHour} /></label>
          <label>Time zone<Input name="timeZone" maxLength={80} required defaultValue={prefs.timeZone} /></label>
          <label>Quiet hours start<Input type="time" name="quietStart" defaultValue={time(prefs.quietStart)} /></label>
          <label>Quiet hours end<Input type="time" name="quietEnd" defaultValue={time(prefs.quietEnd)} /></label>
        </div>
      </ActionForm>
    </CardContent></Card> : null}
    <Card><CardHeader><CardTitle><h2>Recent delivery history</h2></CardTitle></CardHeader><CardContent>
      {deliveries.length ? <ul className="divide-y text-sm">
        {deliveries.map((item) => <li className="space-y-1 py-3" key={item.id}>
          <p>{item.type.replaceAll("_", " ")} · {item.status} · {item.attempts} attempts</p>
          <p className="text-muted-foreground">{item.createdAt.toISOString()}{item.lastError ? ` · ${item.lastError}` : ""}</p>
        </li>)}
      </ul> : <p>No delivery history yet.</p>}
    </CardContent></Card>
  </>;
}
