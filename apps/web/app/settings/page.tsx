import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { SettingsForm } from "@/components/settings/settings-form";
import { authMode } from "@/lib/auth/mode";
import { Button } from "@/components/ui/button";
import { signOutAction } from "@/app/login/actions";
import { getAppSettings, getJobSources } from "@/lib/data";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        actions={authMode(process.env) === "supabase" ? <form action={signOutAction}><Button variant="outline" type="submit">Sign out</Button></form> : null}
        description="Persistent search defaults, notification preferences, workflow defaults, and enabled job sources."
      />
      <p className="text-sm text-muted-foreground">
        Profiles &amp; autofill: <Link className="underline" href="/settings/profile">Application Profile</Link> · <Link className="underline" href="/settings/voice">Voice Profile</Link> · <Link className="underline" href="/settings/extension">ProRez Autofill extension</Link> · <Link className="underline" href="/settings/answers">Answer Bank</Link> · <Link className="underline" href="/settings/mappings">Field mappings</Link>
      </p>
      <Suspense fallback={<FormSkeleton label="Loading settings…" />}>
        <SettingsContent />
      </Suspense>
    </div>
  );
}

async function SettingsContent() {
  const [settings, sources, telegram] = await Promise.all([
    getAppSettings(),
    getJobSources(),
    resolveDataSource(process.env) === "database"
      ? requireOwner().then(({ userId }) => getPrisma().telegramConnection.findUnique({ where: { userId }, select: { active: true } }))
      : null,
  ]);
  const telegramStatus = telegram ? telegram.active ? "Connected" : "Paused" : "Not connected";
  return <SettingsForm initialSettings={settings} initialSources={sources} telegramStatus={telegramStatus} />;
}
