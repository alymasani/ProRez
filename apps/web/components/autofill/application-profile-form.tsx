"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveApplicationProfileAction } from "@/app/settings/profile/actions";
import {
  JURISDICTIONS,
  type ApplicationProfile,
  type JurisdictionCode,
  type WorkAuthorizationEntry,
} from "@/lib/autofill/application-profile";
import { formatDate } from "@/lib/format";

const JURISDICTION_LABELS: Record<JurisdictionCode, string> = {
  CA: "Canada (CA)",
  US: "United States (US)",
  GB: "United Kingdom (GB)",
  EU: "European Union (EU)",
};

function boolToSelect(v: boolean | null | undefined): "" | "yes" | "no" {
  if (v === true) return "yes";
  if (v === false) return "no";
  return "";
}

function selectToBool(v: string): boolean | null {
  if (v === "yes") return true;
  if (v === "no") return false;
  return null;
}

export interface MasterProfileHints {
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
}

export function ApplicationProfileForm({
  initial,
  masterHints,
}: {
  initial: ApplicationProfile;
  masterHints: MasterProfileHints;
}) {
  const [legalFirstName, setLegalFirstName] = useState(initial.legalFirstName ?? "");
  const [middleName, setMiddleName] = useState(initial.middleName ?? "");
  const [legalLastName, setLegalLastName] = useState(initial.legalLastName ?? "");
  const [preferredName, setPreferredName] = useState(initial.preferredName ?? "");
  const [email, setEmail] = useState(initial.email ?? "");
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [city, setCity] = useState(initial.city ?? "");
  const [provinceOrState, setProvinceOrState] = useState(initial.provinceOrState ?? "");
  const [country, setCountry] = useState(initial.country ?? "");
  const [linkedinUrl, setLinkedinUrl] = useState(initial.linkedinUrl ?? "");
  const [githubUrl, setGithubUrl] = useState(initial.githubUrl ?? "");
  const [portfolioUrl, setPortfolioUrl] = useState(initial.portfolioUrl ?? "");
  const [currentEmployer, setCurrentEmployer] = useState(initial.currentEmployer ?? "");
  const [currentTitle, setCurrentTitle] = useState(initial.currentTitle ?? "");
  const [referralSource, setReferralSource] = useState(initial.commonPreferences.referralSource ?? "");
  const [openToRelocate, setOpenToRelocate] = useState<"" | "yes" | "no">(
    boolToSelect(initial.commonPreferences.openToRelocate),
  );

  const [workAuth, setWorkAuth] = useState<Record<JurisdictionCode, WorkAuthorizationEntry>>(() => {
    const map = {} as Record<JurisdictionCode, WorkAuthorizationEntry>;
    for (const j of JURISDICTIONS) {
      const existing = initial.workAuthorizationByJurisdiction.find((e) => e.jurisdiction === j);
      map[j] = existing ?? {
        jurisdiction: j,
        legallyAuthorized: null,
        requiresSponsorship: null,
        confirmedAt: null,
      };
    }
    return map;
  });

  const [updatedAt, setUpdatedAt] = useState<string | null>(initial.updatedAt ?? null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function updateAuth(
    jurisdiction: JurisdictionCode,
    field: "legallyAuthorized" | "requiresSponsorship",
    val: string,
  ) {
    setWorkAuth((prev) => ({
      ...prev,
      [jurisdiction]: {
        ...prev[jurisdiction],
        [field]: selectToBool(val),
        confirmedAt: null,
      },
    }));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    startTransition(async () => {
      const workAuthorizationByJurisdiction = JURISDICTIONS.map((j) => workAuth[j]).filter(
        (entry) => entry.legallyAuthorized !== null || entry.requiresSponsorship !== null,
      );
      const res = await saveApplicationProfileAction({
        legalFirstName,
        middleName,
        legalLastName,
        preferredName,
        email,
        phone,
        city,
        provinceOrState,
        country,
        linkedinUrl,
        githubUrl,
        portfolioUrl,
        currentEmployer,
        currentTitle,
        commonPreferences: {
          referralSource,
          openToRelocate: selectToBool(openToRelocate),
        },
        workAuthorizationByJurisdiction,
      });
      if (res.ok) {
        setUpdatedAt(res.profile.updatedAt ?? null);
        setStatus({ ok: true, text: "Application profile saved to Supabase." });
      } else {
        setStatus({ ok: false, text: res.message });
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Legal &amp; Preferred Name</CardTitle>
          <CardDescription>
            Confirmed explicitly here for Autofill and M21 preflight. ProRez never guesses legal first or last name by
            splitting your résumé header{masterHints.fullName ? ` (Master Profile: "${masterHints.fullName}")` : ""}.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium">Legal first name</span>
            <Input value={legalFirstName} onChange={(e) => setLegalFirstName(e.target.value)} autoComplete="given-name" />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Middle name (optional)</span>
            <Input value={middleName} onChange={(e) => setMiddleName(e.target.value)} autoComplete="additional-name" />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Legal last name</span>
            <Input value={legalLastName} onChange={(e) => setLegalLastName(e.target.value)} autoComplete="family-name" />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Preferred name (optional)</span>
            <Input
              value={preferredName}
              onChange={(e) => setPreferredName(e.target.value)}
              placeholder="Leave blank unless you want it filled"
            />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Contact &amp; Location</CardTitle>
          <CardDescription>
            Overrides Master Profile values when set. Province/state supports alias matching (e.g. AB ↔ Alberta, ON ↔
            Ontario).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium">Email</span>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={masterHints.email ?? "name@example.com"}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Phone</span>
            <Input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={masterHints.phone ?? "+1 555-0100"}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">City</span>
            <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Edmonton" />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Province or State</span>
            <Input
              value={provinceOrState}
              onChange={(e) => setProvinceOrState(e.target.value)}
              placeholder="e.g. Alberta or AB"
            />
          </label>
          <label className="space-y-1 text-sm sm:col-span-2">
            <span className="font-medium">Country</span>
            <Input value={country} onChange={(e) => setCountry(e.target.value)} placeholder="e.g. Canada" />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Links &amp; Current Employment</CardTitle>
          <CardDescription>
            Used for LinkedIn, GitHub, portfolio, and current employer/title fields when present on employer forms.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm sm:col-span-2">
            <span className="font-medium">LinkedIn URL</span>
            <Input
              type="url"
              value={linkedinUrl}
              onChange={(e) => setLinkedinUrl(e.target.value)}
              placeholder="https://linkedin.com/in/..."
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">GitHub URL</span>
            <Input
              type="url"
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              placeholder="https://github.com/..."
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Portfolio / Website URL</span>
            <Input
              type="url"
              value={portfolioUrl}
              onChange={(e) => setPortfolioUrl(e.target.value)}
              placeholder="https://..."
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Current employer (optional)</span>
            <Input value={currentEmployer} onChange={(e) => setCurrentEmployer(e.target.value)} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Current title (optional)</span>
            <Input value={currentTitle} onChange={(e) => setCurrentTitle(e.target.value)} />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Common Application Preferences</CardTitle>
          <CardDescription>
            Non-sensitive recurring preferences used only when the form explicitly asks these questions.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium">Default referral source (&ldquo;How did you hear about us?&rdquo;)</span>
            <Input
              value={referralSource}
              onChange={(e) => setReferralSource(e.target.value)}
              placeholder="e.g. Company career page or LinkedIn"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Open to relocate</span>
            <NativeSelect
              aria-label="Open to relocate"
              value={openToRelocate}
              onChange={(e) => setOpenToRelocate(e.target.value as "" | "yes" | "no")}
            >
              <option value="">Not set (ask me each time)</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </NativeSelect>
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Work Authorization &amp; Sponsorship</CardTitle>
            <Badge variant="outline">sensitive · reference only, never auto-filled</Badge>
          </div>
          <CardDescription>
            Jurisdiction-specific confirmations are shown as read-only reference during application review. ProRez
            never auto-fills work authorization, visa sponsorship, or legal attestation fields onto employer forms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {JURISDICTIONS.map((j) => {
            const entry = workAuth[j];
            return (
              <div key={j} className="grid gap-3 rounded-md border p-3 sm:grid-cols-3 sm:items-center">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium">{JURISDICTION_LABELS[j]}</div>
                  {entry.confirmedAt ? (
                    <div className="text-xs text-muted-foreground">Confirmed {formatDate(entry.confirmedAt)}</div>
                  ) : (
                    <div className="text-xs text-muted-foreground">Not confirmed</div>
                  )}
                </div>
                <label className="space-y-1 text-xs">
                  <span className="text-muted-foreground">Legally authorized to work</span>
                  <NativeSelect
                    aria-label={`${j} legally authorized`}
                    value={boolToSelect(entry.legallyAuthorized)}
                    onChange={(e) => updateAuth(j, "legallyAuthorized", e.target.value)}
                  >
                    <option value="">Unset</option>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </NativeSelect>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-muted-foreground">Requires visa sponsorship</span>
                  <NativeSelect
                    aria-label={`${j} requires sponsorship`}
                    value={boolToSelect(entry.requiresSponsorship)}
                    onChange={(e) => updateAuth(j, "requiresSponsorship", e.target.value)}
                  >
                    <option value="">Unset</option>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </NativeSelect>
                </label>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save Application Profile"}
        </Button>
        {updatedAt ? (
          <span className="text-xs text-muted-foreground">Last saved {formatDate(updatedAt)}</span>
        ) : null}
        {status ? (
          <span className={`text-sm ${status.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>
            {status.text}
          </span>
        ) : null}
      </div>
    </form>
  );
}
