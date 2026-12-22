import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { ExtensionDevices } from "@/components/autofill/extension-devices";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { autofillEnabled, bridgeApiEnabled, listDevices } from "@/lib/autofill/service";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Browser extension" };

export default function ExtensionSettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Browser extension" description="ProRez Autofill fills employer application forms from an approved application package. It never submits; you review and submit yourself." />
      <Suspense fallback={<FormSkeleton label="Loading devices…" />}>
        <Devices />
      </Suspense>
      <p className="text-sm text-muted-foreground">Confirmed identity &amp; preferences live in your <Link className="underline" href="/settings/profile">Application Profile</Link>; reusable question answers are in your <Link className="underline" href="/settings/answers">Answer Bank</Link>.</p>
    </div>
  );
}

async function Devices() {
  await connection();
  if (!autofillEnabled() && !bridgeApiEnabled()) return <p className="text-sm">ProRez Autofill is turned off on this server. To turn it on, set <code>PROREZ_EXTENSION_IDS</code> to the extension&apos;s ID (see docs/m20/M20_OWNER_ACTIONS.md).</p>;
  if (resolveDataSource(process.env) !== "database") return <p className="text-sm">The extension needs ProRez running against its database.</p>;
  const { userId } = await requireOwner();
  const devices = await listDevices(getPrisma(), userId);
  return <ExtensionDevices devices={devices.map((d) => ({ id: d.id, label: d.label, status: d.status, createdAt: d.createdAt.toISOString(), lastUsedAt: d.lastUsedAt?.toISOString() ?? null, expiresAt: d.expiresAt?.toISOString() ?? null }))} />;
}
