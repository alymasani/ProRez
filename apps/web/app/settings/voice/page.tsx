import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { PersonalIntelligenceEditor } from "@/components/studio/personal-intelligence-editor";
import { VoiceProfileV2Form } from "@/components/studio/voice-profile-v2-form";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { readVoiceProfile } from "@/lib/studio/voice-profile";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Voice Profile" };

export default function VoiceProfilePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Voice Profile (v2.0)"
        description="Configure your natural writing register, disliked phrases/patterns, and private owner-written samples or rejected examples for cover letters."
      />
      <p className="text-sm text-muted-foreground">
        Related: <Link className="underline" href="/settings/profile">Application Profile</Link> ·{" "}
        <Link className="underline" href="/settings">Settings</Link>
      </p>
      <Suspense fallback={<FormSkeleton label="Loading voice profile…" />}>
        <VoiceContent />
      </Suspense>
    </div>
  );
}

async function VoiceContent() {
  await connection();
  if (resolveDataSource(process.env) !== "database") {
    return <p className="text-sm">Voice Profile needs ProRez running against its database.</p>;
  }
  const { userId } = await requireOwner();
  const master = await getPrisma().masterResume.findUnique({
    where: { userId },
    select: { letterPreferences: true },
  });
  const profile = readVoiceProfile(master?.letterPreferences);
  return (
    <div className="space-y-6">
      <VoiceProfileV2Form initial={profile} />
      <PersonalIntelligenceEditor initial={profile} />
    </div>
  );
}
