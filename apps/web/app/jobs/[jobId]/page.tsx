import type { Metadata } from "next";
import { JobDescription } from "@/components/jobs/job-description";
import { assessDescription } from "@/lib/jobs/description";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, ListFilter, Minus } from "lucide-react";
import { FitScore } from "@/components/fit-score";
import { FutureAction } from "@/components/future-action";
import { PageHeader } from "@/components/page-header";
import { DetailSkeleton } from "@/components/page-skeletons";
import { JobManagement } from "@/components/jobs/job-management";
import { FreshnessBadge, SightingFreshness } from "@/components/jobs/sighting-freshness";
import { PreviewNotice } from "@/components/states";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getApplicationForJob,
  getJobSightings,
  getJobSources,
  getJobWithMatch,
  getProfileMatchForJob,
  getSearchProfile,
} from "@/lib/data";
import { formatDate, formatDateTime, formatDuration, formatLocation } from "@/lib/format";
import { formatLatency } from "@/lib/ats/metrics";
import {
  ARRANGEMENT_LABELS,
  DISCIPLINE_LABELS,
  DISCOVERY_STATUS,
  JOB_TYPE_LABELS,
  MODE_LABELS,
  PREPARATION_STATUS,
  SOURCE_PROVIDER_LABELS,
  SUBMISSION_STATUS,
} from "@/lib/labels";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { resolveDataSource } from "@/lib/repositories/source";
import { BuildProjectButton } from "@/components/projects/build-project-button";
import { PrepareApplicationButton } from "@/components/studio/prepare-application-button";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { rankJob, recommendationLabels } from "@/lib/recommend/engine";
import { recommendationProfile } from "@/lib/recommend/service";

export async function generateMetadata({ params }: PageProps<"/jobs/[jobId]">): Promise<Metadata> {
  const { jobId } = await params;
  const item = await getJobWithMatch(jobId);
  return { title: item ? `${item.job.title} — ${item.job.company}` : "Job not found" };
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{label}</dt>
      <dd className="text-[13.5px] text-foreground">{children}</dd>
    </div>
  );
}

export default function JobDetailPage({ params }: PageProps<"/jobs/[jobId]">) {
  return (
    <Suspense fallback={<DetailSkeleton label="Loading job…" />}>
      <JobDetail params={params} />
    </Suspense>
  );
}

/** Everything on this page, including its title, comes from the job record. */
async function JobDetail({ params }: { params: PageProps<"/jobs/[jobId]">["params"] }) {
  const { jobId } = await params;
  const item = await getJobWithMatch(jobId);
  if (!item) notFound();

  const { job, match } = item;
  const [sources, application, profileMatch, sightings, careerInsights] = await Promise.all([
    getJobSources(),
    getApplicationForJob(job.id),
    getProfileMatchForJob(job.id),
    getJobSightings(job.id),
    !job.isDemo && resolveDataSource(process.env) === "database"
      ? requireOwner().then(({ userId }) => {
        const db = getPrisma();
        return Promise.all([
          recommendationProfile(db, userId),
          db.notificationOutbox.findFirst({
            where: { userId, status: "sent", sentAt: { not: null }, OR: [
              { jobId: job.id },
              { type: { in: ["digest_daily", "digest_weekly"] }, payload: { path: ["jobIds"], array_contains: [job.id] } },
            ] },
            select: { sentAt: true }, orderBy: { sentAt: "desc" },
          }),
        ]);
      })
      : null,
  ]);
  const [skillsProfile, delivery] = careerInsights ?? [];
  const skillsMatch = skillsProfile?.profile.claims.length
    ? rankJob({ ...job, locations: job.locations.map((loc) => ({ ...loc, arrangementStated: loc.arrangementStated !== false })) }, skillsProfile.profile)
    : null;
  const source = sources.find((s) => s.id === job.sourceId) ?? null;
  // Look up each matched profile individually so archived ones still resolve.
  const matchedProfiles = profileMatch
    ? await Promise.all(profileMatch.entries.map((e) => getSearchProfile(e.profileId)))
    : [];
  const profilesById = new Map(matchedProfiles.filter((p) => p !== null).map((p) => [p.id, p]));
  const descriptionCheck = assessDescription(job.description);
  const originalPostingUrl = safeHttpUrl(job.postingUrl);
  const mutation = getMutationAvailability();

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/jobs">
          <ArrowLeft /> All jobs
        </Link>
      </Button>

      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusBadge meta={DISCOVERY_STATUS[job.discoveryStatus]} srPrefix="Discovery status:" />
            <Badge variant="secondary">{JOB_TYPE_LABELS[job.jobType]}</Badge>
            <DemoBadge when={job.isDemo} label="Demo posting" />
          </span>
        }
        title={job.title}
        description={`${job.company} · ${job.locations.map(formatLocation).join(" · ")}`}
        actions={
          <>
            {!job.isDemo && resolveDataSource(process.env) === "database" ? <PrepareApplicationButton jobId={job.id} existing={!!application} disabledReason={mutation.enabled ? null : mutation.reason} /> : null}
            {!job.isDemo && resolveDataSource(process.env) === "database" ? <BuildProjectButton jobId={job.id} disabledReason={mutation.enabled ? null : mutation.reason} /> : null}
            <FutureAction variant="default" size="default">Full Build</FutureAction>
            <FutureAction size="default">Quick Apply</FutureAction>
            <FutureAction size="default" variant="ghost">Skip</FutureAction>
          </>
        }
      />

      {/* Demo status comes from the record (isDemo), independent of which workflows exist yet. */}
      {job.isDemo ? (
        <PreviewNotice title="Demo posting — actions are not active yet">
          This company and role are fictional. Full Build, Quick Apply, and Skip will start generation workflows in a
          later milestone; nothing is generated or submitted from this page.
        </PreviewNotice>
      ) : resolveDataSource(process.env) === "database" ? (
        <PreviewNotice title="Prepare your application">
          Use Prepare application to tailor your résumé and cover letter from your verified evidence, check and download them, then apply on the
          employer&apos;s site. ProRez never submits applications for you.
        </PreviewNotice>
      ) : (
        <PreviewNotice title="Application workflows are not available yet">
          Full Build, Quick Apply, and Skip arrive in a later milestone; nothing is generated or submitted from this page.
          {job.postingUrl ? " To apply now, use the original posting." : null}
        </PreviewNotice>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <JobManagement job={job} application={application} writable={mutation.enabled} readOnlyReason={mutation.reason} />
          <Card>
            <CardHeader>
              <CardTitle>About the role</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {descriptionCheck.message && !job.isDemo ? (
                <p role="note" className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
                  {descriptionCheck.message}
                </p>
              ) : null}
              {/* The complete employer-provided text is the source of truth; the
                  summary is derived from it, so it is only shown when there is no text. */}
              {job.description ? (
                <JobDescription text={job.description} />
              ) : job.summary ? (
                <p className="text-sm leading-relaxed">{job.summary}</p>
              ) : null}
              {/* Structured sections exist only when the source supplied them; never render an empty heading. */}
              {job.responsibilities.length > 0 || job.qualifications.length > 0 ? (
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  {job.responsibilities.length > 0 ? (
                    <section>
                      <h3 className="mb-2 text-sm font-medium">Responsibilities</h3>
                      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
                        {job.responsibilities.map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {job.qualifications.length > 0 ? (
                    <section>
                      <h3 className="mb-2 text-sm font-medium">Qualifications</h3>
                      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
                        {job.qualifications.map((q) => (
                          <li key={q}>{q}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Posting details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Detail label="Company">{job.company}</Detail>
                <Detail label="Employment type">{JOB_TYPE_LABELS[job.jobType]}</Detail>
                <Detail label="Duration">{formatDuration(job.durationMonths)}</Detail>
                <Detail label="Term">{job.term ?? "Not specified"}</Detail>
                <Detail label="Locations">
                  <ul>
                    {job.locations.map((l) => (
                      <li key={`${l.city}-${l.arrangement}`}>
                        {formatLocation(l)} · {ARRANGEMENT_LABELS[l.arrangement]}
                      </li>
                    ))}
                  </ul>
                </Detail>
                <Detail label="Disciplines">{job.disciplines.map((d) => DISCIPLINE_LABELS[d]).join(", ")}</Detail>
                <Detail label="Source">{source ? SOURCE_PROVIDER_LABELS[source.provider] : "Unknown"}</Detail>
                <Detail label="Posted">{formatDate(job.postedAt)}</Detail>
                <Detail label="Discovered">
                  <time dateTime={job.discoveredAt}>{formatDateTime(job.discoveredAt)}</time>
                </Detail>
                <Detail label="Posting URL">
                  {job.postingUrl && job.isDemo ? (
                    <span className="block break-all font-mono text-xs text-muted-foreground">
                      {job.postingUrl}
                      <span className="mt-0.5 block font-sans">Placeholder address — not a real listing.</span>
                    </span>
                  ) : originalPostingUrl ? (
                    <a
                      href={originalPostingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block break-all text-sm underline underline-offset-2"
                    >
                      View original posting{source ? ` on ${SOURCE_PROVIDER_LABELS[source.provider]}` : ""}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    "—"
                  )}
                </Detail>
              </dl>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Where this job was seen</CardTitle>
              <CardDescription>
                Every sighting of this posting. Discovery latency is shown only when the provider reports when the
                posting was first published.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y rounded-lg border text-sm" aria-label="Job sightings">
                {sightings.map((s) => (
                  <li key={s.id} className="space-y-1 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {SOURCE_PROVIDER_LABELS[s.provider]}
                        {s.boardName ? ` · ${s.boardName}` : ""}
                      </span>
                      <FreshnessBadge sighting={s} />
                    </div>
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-2">
                      <div>Posting id: <span className="font-mono">{s.postingId ?? "—"}</span></div>
                      <div>
                        Provider publication:{" "}
                        {s.providerPublishedAt
                          ? `${formatDateTime(s.providerPublishedAt)}${s.publishedAtKind === "first_published" ? "" : s.publishedAtKind === "last_published" ? " (last republished)" : " (last updated)"}`
                          : "not reported"}
                      </div>
                      <div>First detected: {formatDateTime(s.firstSeenAt)}</div>
                      <div>Last seen: {formatDateTime(s.lastSeenAt)}</div>
                      <div>Discovery latency: {formatLatency(s.discoveryLatencyMs)}</div>
                      {s.closedAt ? <div>Closed: {formatDateTime(s.closedAt)}</div> : null}
                    </dl>
                    {s.boardName && !job.isDemo ? <SightingFreshness sighting={s} jobId={job.id} canRecheck={mutation.enabled} /> : null}
                    {s.sourceUrl && /^https?:\/\//.test(s.sourceUrl) && !job.isDemo ? (
                      <a
                        href={s.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="block break-all text-xs text-primary hover:underline"
                      >
                        {s.sourceUrl}
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Candidate fit</CardTitle>
              <CardDescription>
                {job.isDemo
                  ? "Fictional score for demonstration — not computed by any model."
                  : match
                    ? "Candidate-fit score recorded for this job."
                    : skillsMatch
                      ? "An estimate based on your Master Skills and the published requirements."
                      : "Add skills to compare your experience with this posting."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {skillsMatch ? (
                <div className="space-y-2 text-sm">
                  <Badge variant="outline">{recommendationLabels[skillsMatch.category]} · {skillsMatch.score}/100</Badge>
                  <p>{skillsMatch.explanation}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {skillsMatch.requirements.skills.filter(({ status }) => status !== "unknown").map((skill) => (
                      <li key={skill.skillId}>{skill.name} · {skill.priority} · {skill.status.replaceAll("_", " ")}</li>
                    ))}
                    {skillsMatch.gates.map((gate) => <li key={gate}>{gate}</li>)}
                  </ul>
                  <Link href="/recommendations" className="underline">See recommendations</Link>
                </div>
              ) : <FitScore score={match?.fitScore ?? null} />}
              {match ? (
                <>
                  <div>
                    <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Matched skills</h3>
                    <ul className="flex flex-wrap gap-1.5">
                      {match.matchedSkills.map((s) => (
                        <li key={s}>
                          <Badge variant="success">
                            <Check aria-hidden="true" /> {s}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {match.missingSkills.length > 0 ? (
                    <div>
                      <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Gaps</h3>
                      <ul className="flex flex-wrap gap-1.5">
                        {match.missingSkills.map((s) => (
                          <li key={s}>
                            <Badge variant="muted">
                              <Minus aria-hidden="true" /> {s}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                    {match.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </>
              ) : !skillsMatch && !job.isDemo ? (
                <Link href="/skills" className="text-sm underline">Open Master Skills</Link>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Matching search profiles</CardTitle>
              <CardDescription>
                One canonical result per job, even when several profiles match — so it produces a single notification.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {profileMatch ? (
                <ul className="space-y-3">
                  {profileMatch.entries.map((entry) => {
                    const profile = profilesById.get(entry.profileId);
                    return (
                      <li key={entry.profileId} className="space-y-1.5 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            href={`/profiles/${entry.profileId}`}
                            className="flex min-w-0 items-center gap-2 font-medium hover:underline"
                          >
                            <ListFilter className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="truncate">{profile?.name ?? entry.profileId}</span>
                          </Link>
                          <span className="flex shrink-0 gap-1">
                            {entry.rank === 0 ? <Badge variant="info">Primary</Badge> : null}
                            <StatusBadge
                              meta={
                                entry.status === "eligible"
                                  ? { label: "Eligible", tone: "success" }
                                  : { label: "Needs review", tone: "warning" }
                              }
                              srPrefix="Match status:"
                            />
                          </span>
                        </div>
                        <ul className="list-disc space-y-0.5 pl-6 text-xs text-muted-foreground">
                          {entry.reasons.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                        <p className="pl-6 text-xs text-muted-foreground">
                          Evaluated against v{entry.profileVersion}
                          {entry.relevance !== null ? ` · relevance ${entry.relevance}/100` : ""}
                          {profile?.archivedAt ? " · profile archived" : ""}
                        </p>
                      </li>
                    );
                  })}
                  <li className="border-t pt-2 text-xs text-muted-foreground">
                    Rules {profileMatch.engineVersion} · evaluated {formatDateTime(profileMatch.evaluatedAt)}. Notification:{" "}
                    {delivery?.sentAt ? `sent ${formatDateTime(delivery.sentAt.toISOString())}`
                      : profileMatch.notifiedAt ? `sent ${formatDateTime(profileMatch.notifiedAt)}` : "not sent"}.
                    Relevance here ranks search profiles.
                  </li>
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No enabled search profile matches this job{job.discoveryStatus === "dismissed" || job.discoveryStatus === "expired" ? " (inactive postings are not evaluated)" : ""}.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Application</CardTitle>
            </CardHeader>
            <CardContent>
              {application ? (
                <dl className="space-y-3">
                  <Detail label="Mode">{MODE_LABELS[application.mode]}</Detail>
                  <Detail label="Preparation">
                    <StatusBadge meta={PREPARATION_STATUS[application.preparationStatus]} />
                  </Detail>
                  <Detail label="Submission">
                    <StatusBadge meta={SUBMISSION_STATUS[application.submissionStatus]} />
                  </Detail>
                  <Button asChild variant="outline" size="sm" className="mt-1">
                    <Link href="/applications">View applications</Link>
                  </Button>
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">No application has been started for this job.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Only absolute http(s) links are rendered as clickable. */
function safeHttpUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}
