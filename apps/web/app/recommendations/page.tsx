import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { PageHeader } from "@/components/page-header";
import { ActionForm } from "@/components/action-form";
import { PreviewNotice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { rankJob, recommendationCategories, recommendationLabels, roleCategories } from "@/lib/recommend/engine";
import { listRecommendations, readWeights, refreshRecommendations } from "@/lib/recommend/service";
import { updateRecommendationAction } from "./actions";

type Category = typeof recommendationCategories[number];
const geoLabels = ["", "Calgary", "Calgary area", "Calgary hybrid", "Alberta remote", "Alberta", "Canada-wide remote", "Other Canadian location", "Location unknown"];
const roleNames = { software: "Software engineering", embedded: "Embedded and systems", data_ai: "Data and AI", infrastructure: "Infrastructure and security", qa_automation: "QA and automation" };
const weightNames = { direct: "Direct skills", transfer: "Transferable skills", geography: "Geography", seniority: "Career level", interests: "Career interests" };
function href(value: string | null) {
  if (!value) return null;
  try { return new URL(value).protocol === "https:" ? value : null; } catch { return null; }
}

export default function RecommendationsPage({ searchParams }: PageProps<"/recommendations">) {
  return <div className="space-y-6">
    <PageHeader title="Job recommendations" description="Explore Canadian software roles using your confirmed skills and transferable experience." />
    <Suspense fallback={<p>Loading recommendations…</p>}><Content searchParams={searchParams} /></Suspense>
  </div>;
}

async function Content({ searchParams }: { searchParams: PageProps<"/recommendations">["searchParams"] }) {
  if (resolveDataSource(process.env) !== "database") {
    return (
      <PreviewNotice title="Database required for recommendations">
        Connect a database to see recommendations for your profile.
      </PreviewNotice>
    );
  }
  await connection();
  const { userId } = await requireOwner();
  const db = getPrisma();
  const saving = getMutationAvailability().enabled;
  const { category } = await searchParams;
  const selected = recommendationCategories.find((c) => c === category);
  if (saving) await refreshRecommendations(db, userId);
  const [recommendations, prefs, sources] = await Promise.all([
    listRecommendations(db, userId, selected),
    db.recommendationPreferences.findUnique({ where: { userId } }),
    db.jobSource.findMany({ select: { id: true, label: true } }),
  ]);
  return <>
    <nav className="flex flex-wrap gap-1.5" aria-label="Recommendation categories">
      <Link
        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
          !selected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
        }`}
        aria-current={!selected ? "page" : undefined}
        href="/recommendations"
      >
        All
      </Link>
      {recommendationCategories.map((c) => (
        <Link
          key={c}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            selected === c
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
          }`}
          aria-current={selected === c ? "page" : undefined}
          href={`/recommendations?category=${c}`}
        >
          {recommendationLabels[c]}
        </Link>
      ))}
    </nav>
    {saving ? <Card><CardContent><details>
      <summary className="cursor-pointer font-medium">Recommendation preferences</summary>
      <div className="mt-3">
        <ActionForm action={updateRecommendationAction} submit="Save preferences">
          <input type="hidden" name="intent" value="preferences" />
          <label className="block max-w-72 text-sm">Career level<NativeSelect name="careerLevel" defaultValue={prefs?.careerLevel ?? "early_career"}>
            <option value="student">Student</option><option value="early_career">Early career</option><option value="intermediate">Intermediate</option>
          </NativeSelect></label>
          <fieldset className="flex flex-wrap gap-4 text-sm"><legend className="mb-1">Career interests</legend>
            {roleCategories.map((role) => <label key={role}><input type="checkbox" name="roles" value={role} defaultChecked={prefs?.roleCategories.includes(role)} /> {roleNames[role]}</label>)}
          </fieldset>
          <div className="flex flex-wrap gap-4 text-sm">
            <label><input type="checkbox" name="workAuthorized" defaultChecked={prefs?.hasCanadianWorkAuthorization} /> Authorized to work in Canada</label>
            <label><input type="checkbox" name="clearance" defaultChecked={prefs?.hasSecurityClearance} /> Holds security clearance</label>
          </div>
          <div className="grid gap-2 sm:grid-cols-5">
            {Object.entries(readWeights(prefs?.weights)).map(([key, value]) => <label className="text-sm" key={key}>{weightNames[key as keyof typeof weightNames]}<Input name={key} type="number" min={0} max={100} step="any" defaultValue={value} required /></label>)}
          </div>
        </ActionForm>
      </div>
    </details></CardContent></Card> : null}
    {recommendations.length === 0 ? <p>No recommendations in this view. <Link href="/skills" className="underline">Add confirmed skills</Link> to compare with available postings.</p> : null}
    {recommendations.map((row) => {
      const details = row.requirements as unknown as ReturnType<typeof rankJob>["requirements"];
      const gates = row.gates as string[];
      const url = href(row.job.postingUrl);
      const source = sources.find((item) => item.id === row.job.primarySourceId);
      const signals = details.skills.filter((item) => item.status !== "unknown");
      return <Card key={row.jobId}>
        <CardHeader>
          <div className="flex flex-wrap gap-2"><Badge variant="secondary">{recommendationLabels[row.category as Category]}</Badge><Badge variant="outline">Relevance {row.score}/100</Badge></div>
          <CardTitle><Link className="underline-offset-4 hover:underline" href={`/jobs/${row.jobId}`}>{row.job.title}</Link></CardTitle>
          <p className="text-sm text-muted-foreground">{row.job.company} · {geoLabels[row.geoTier]} · {row.job.jobType.replaceAll("_", " ")}{source ? ` · ${source.label}` : ""}</p>
          <p className="text-xs text-muted-foreground">{row.job.locations.map((loc) => `${loc.city}${loc.province ? `, ${loc.province}` : ""} (${loc.arrangementStated ? loc.arrangement : "work arrangement unspecified"})`).join(" · ")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm">{row.explanation}</p>
          {gates.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{gates.map((gate) => <li key={gate}>{gate}</li>)}</ul> : null}
          {signals.length ? <details>
            <summary className="cursor-pointer text-sm font-medium">Skill matches and missing requirements</summary>
            <ul className="space-y-2 pt-2 text-sm">{signals.map((signal) => <li key={signal.skillId}>
              <p>{signal.name} · {signal.priority} · {signal.status.replaceAll("_", " ")}{signal.fromSkill && signal.status.endsWith("_transfer") ? ` from ${signal.fromSkill}` : ""}</p>
              <p className="text-muted-foreground">{signal.excerpt}</p>
              {signal.userSkillId ? <Link href="/skills" className="underline">View Master Skills</Link> : null}
              {signal.evidence.map((item) => <p className="text-muted-foreground" key={item.id}>{item.text}</p>)}
            </li>)}</ul>
          </details> : null}
          {url ? <a className="inline-block text-sm underline" href={url} target="_blank" rel="noopener noreferrer">Original application</a> : null}
          {row.job.recommendationFeedback[0]?.feedback === "relevant" ? <p className="text-xs text-muted-foreground">Marked relevant</p> : null}
          {saving ? <div className="flex flex-wrap gap-2">
            {(row.job.discoveryStatus === "saved" ? ["relevant", "irrelevant", "dismissed"] : ["save", "relevant", "irrelevant", "dismissed"]).map((intent) =>
              <ActionForm key={intent} action={updateRecommendationAction} submit={{ save: "Save job", relevant: "Relevant", irrelevant: "Irrelevant", dismissed: "Dismiss" }[intent]!}>
                <input type="hidden" name="id" value={row.jobId} /><input type="hidden" name="intent" value={intent} />
              </ActionForm>)}
          </div> : null}
        </CardContent>
      </Card>;
    })}
  </>;
}
