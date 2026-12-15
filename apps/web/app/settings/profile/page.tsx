import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { ApplicationProfileForm } from "@/components/autofill/application-profile-form";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { readApplicationProfile } from "@/lib/autofill/application-profile";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Application Profile" };

export default function ApplicationProfilePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Application Profile"
        description="Centralized, explicitly confirmed identity, contact, links, and application preferences extending your Master Profile. Used by ProRez Autofill and M21 portal preflight."
      />
      <p className="text-sm text-muted-foreground">
        Related: <Link className="underline" href="/settings/extension">Browser extension</Link> ·{" "}
        <Link className="underline" href="/settings/answers">Answer Bank</Link> ·{" "}
        <Link className="underline" href="/settings">Settings</Link>
      </p>
      <Suspense fallback={<FormSkeleton label="Loading application profile…" />}>
        <ProfileContent />
      </Suspense>
    </div>
  );
}

async function ProfileContent() {
  await connection();
  if (resolveDataSource(process.env) !== "database") {
    return <p className="text-sm">Application Profile needs ProRez running against its database.</p>;
  }
  const { userId } = await requireOwner();
  const master = await getPrisma().masterResume.findUnique({
    where: { userId },
    select: { fullName: true, email: true, phone: true, location: true, letterPreferences: true },
  });
  const profile = readApplicationProfile(master?.letterPreferences);
  return (
    <ApplicationProfileForm
      initial={profile}
      masterHints={{
        fullName: master?.fullName ?? null,
        email: master?.email ?? null,
        phone: master?.phone ?? null,
        location: master?.location ?? null,
      }}
    />
  );
}
