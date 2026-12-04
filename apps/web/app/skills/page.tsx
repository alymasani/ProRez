import type { ReactNode } from "react";
import { Suspense } from "react";
import { connection } from "next/server";
import { PageHeader } from "@/components/page-header";
import { ActionForm } from "@/components/action-form";
import { PreviewNotice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { experienceKinds, loadSkills, supportedSkill, verifications } from "@/lib/skills/service";
import { updateSkillsAction } from "./actions";

const human = (value: string) => value.replaceAll("_", " ");
const date = (value: Date | null | undefined) => value?.toISOString().slice(0, 10) ?? "";
const options = (values: readonly string[]) => values.map((value) => <option key={value} value={value}>{human(value)}</option>);
type Profile = Awaited<ReturnType<typeof loadSkills>>;
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm">{label}{children}</label>;
}
function Remove({ type, id }: { type: string; id: string }) {
  return <ActionForm action={updateSkillsAction} submit="Remove" danger confirmation="Remove this profile record?">
    <input type="hidden" name="intent" value="remove" /><input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={id} />
  </ActionForm>;
}
function SkillEditor({ catalog, skill }: { catalog: Profile[0]; skill?: Profile[1][number] }) {
  return <ActionForm action={updateSkillsAction} submit={skill ? "Save skill" : "Add skill"} reset={!skill}>
    <input type="hidden" name="intent" value="skill" /><input type="hidden" name="version" value={skill?.version ?? 0} />
    {skill ? <input type="hidden" name="skillId" value={skill.skillId} /> : <Field label="Catalogue skill"><NativeSelect name="skillId" required defaultValue="">
      <option value="" disabled>Choose a skill</option>{catalog.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.category}</option>)}
    </NativeSelect></Field>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Verification"><NativeSelect name="verification" defaultValue={skill?.verification ?? "unverified"}>{options(verifications)}</NativeSelect></Field>
      <Field label="Self-assessed proficiency (1–5)"><Input name="selfProficiency" type="number" min={1} max={5} defaultValue={skill?.selfProficiency ?? ""} /></Field>
      <Field label="Evidence proficiency (1–5)"><Input name="evidenceProficiency" type="number" min={1} max={5} defaultValue={skill?.evidenceProficiency ?? ""} /></Field>
      <Field label="Years"><Input name="years" type="number" min={0} max={60} step="any" defaultValue={skill?.years ?? ""} /></Field>
      <Field label="First used"><Input name="firstUsed" type="date" defaultValue={date(skill?.firstUsed)} /></Field>
      <Field label="Last used"><Input name="lastUsed" type="date" defaultValue={date(skill?.lastUsed)} /></Field>
      <Field label="Interest (0–3)"><Input name="interest" type="number" min={0} max={3} required defaultValue={skill?.interest ?? 1} /></Field>
      <label className="flex items-center gap-2 text-sm"><input name="learningGoal" type="checkbox" defaultChecked={skill?.learningGoal} /> Learning goal</label>
    </div>
    <Field label="Skill notes"><Textarea name="notes" maxLength={2000} defaultValue={skill?.notes} /></Field>
  </ActionForm>;
}

function ExperienceEditor({ item }: { item?: Profile[2][number] }) {
  return <ActionForm action={updateSkillsAction} submit={item ? "Save experience" : "Add experience"} reset={!item}>
    <input type="hidden" name="intent" value="experience" /><input type="hidden" name="id" value={item?.id ?? ""} />
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Experience type"><NativeSelect name="kind" defaultValue={item?.kind ?? "employment"}>{options(experienceKinds)}</NativeSelect></Field>
      <Field label="Title"><Input name="title" maxLength={200} required defaultValue={item?.title} /></Field>
      <Field label="Organization or institution"><Input name="organization" defaultValue={item?.organization ?? ""} /></Field>
      <Field label="Role, degree or program"><Input name="role" defaultValue={item?.role ?? ""} /></Field>
      <Field label="Location"><Input name="location" defaultValue={item?.location ?? ""} /></Field>
      <Field label="Start date"><Input type="date" name="startDate" defaultValue={date(item?.startDate)} /></Field>
      <Field label="End date"><Input type="date" name="endDate" defaultValue={date(item?.endDate)} /></Field>
      <Field label="Completion or test status"><Input name="completion" defaultValue={item?.completion ?? ""} /></Field>
      <Field label="Repository or evidence URL"><Input type="url" name="url" defaultValue={item?.url ?? ""} /></Field>
      <label className="flex items-center gap-2 text-sm"><input name="isCurrent" type="checkbox" defaultChecked={item?.isCurrent} /> Ongoing</label>
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Description, duties or coursework"><Textarea name="description" defaultValue={item?.description} /></Field>
      <Field label="Achievements (one per line)"><Textarea name="achievements" defaultValue={item?.achievements.join("\n")} /></Field>
      <Field label="Technologies (one per line)"><Textarea name="technologies" defaultValue={item?.technologies.join("\n")} /></Field>
    </div>
  </ActionForm>;
}

export default function SkillsPage({ searchParams }: PageProps<"/skills">) {
  return <div className="space-y-6">
    <PageHeader title="Master Skills" description="Manage technical skills, professional experience and the evidence behind each claim." />
    <Suspense fallback={<p>Loading your skills…</p>}><Content searchParams={searchParams} /></Suspense>
  </div>;
}

async function Content({ searchParams }: { searchParams: PageProps<"/skills">["searchParams"] }) {
  if (resolveDataSource(process.env) !== "database") {
    return (
      <PreviewNotice title="Database required for Master Skills">
        Connect a database to manage your professional profile.
      </PreviewNotice>
    );
  }
  await connection();
  const { userId } = await requireOwner();
  const params = await searchParams;
  const filter = (name: string) => typeof params[name] === "string" ? params[name].slice(0, 120).trim() : "";
  const query = filter("q"), category = filter("category"), verification = filter("verification");
  const [catalog, skills, experiences, evidence] = await loadSkills(getPrisma(), userId, query, category, verification);
  const saving = getMutationAvailability().enabled;
  const allSkills = query || category || verification ? await getPrisma().userSkill.findMany({ where: { userId }, include: { skill: true }, take: 300 }) : skills;
  return <>
    <div className="surface-card grid grid-cols-2 divide-y divide-border/80 overflow-hidden rounded-xl border border-border bg-card sm:grid-cols-4 sm:divide-x sm:divide-y-0">
      <div className="p-3.5">
        <p className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Total skills</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">{allSkills.length}</p>
        <p className="text-[11px] text-muted-foreground">{allSkills.length} skills</p>
      </div>
      <div className="p-3.5">
        <p className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Confirmed</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
          {allSkills.filter((row) => supportedSkill(row.verification)).length}
        </p>
        <p className="text-[11px] text-muted-foreground">{allSkills.filter((row) => supportedSkill(row.verification)).length} confirmed or supported</p>
      </div>
      <div className="p-3.5">
        <p className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">To review</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums dark:text-amber-400">
          {allSkills.filter((row) => ["unverified", "inferred"].includes(row.verification)).length}
        </p>
        <p className="text-[11px] text-muted-foreground">{allSkills.filter((row) => ["unverified", "inferred"].includes(row.verification)).length} to review</p>
      </div>
      <div className="p-3.5">
        <p className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Experience</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-foreground tabular-nums">{experiences.length}</p>
        <p className="text-[11px] text-muted-foreground">{experiences.length} experience records</p>
      </div>
    </div>
    <Card><CardHeader><CardTitle><h2>Skills</h2></CardTitle></CardHeader><CardContent className="space-y-4">
      <form method="get" action="/skills" className="flex flex-wrap items-end gap-3">
        <Field label="Search skills"><Input name="q" type="search" defaultValue={query} /></Field>
        <Field label="Category"><NativeSelect name="category" defaultValue={category}><option value="">All</option>{options([...new Set(catalog.map((s) => s.category))].sort())}</NativeSelect></Field>
        <Field label="Verification"><NativeSelect name="verification" defaultValue={verification}><option value="">All</option>{options(verifications)}</NativeSelect></Field>
        <Button type="submit" variant="outline">Filter skills</Button>
      </form>
      {saving ? <details><summary className="cursor-pointer">Add a skill</summary><div className="mt-3"><SkillEditor catalog={catalog} /></div></details> : null}
      {!skills.length ? <p>No skills match this view.</p> : null}
      <ul className="divide-y">
        {skills.map((skill) => <li key={skill.id} className="space-y-2 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-foreground">{skill.skill.name}</h3>
            <Badge variant="secondary">{skill.skill.category}</Badge>
            <Badge variant={supportedSkill(skill.verification) ? "success" : "warning"}>{human(skill.verification)}</Badge>
            {skill.learningGoal ? <Badge variant="info">Learning goal</Badge> : null}
          </div>
          {skill.notes ? <p className="whitespace-pre-wrap text-[13px] text-muted-foreground">{skill.notes}</p> : null}
          {saving ? <details><summary className="cursor-pointer text-xs font-medium text-primary">Edit {skill.skill.name}</summary><div className="mt-2 space-y-3">
            <SkillEditor key={skill.version} catalog={catalog} skill={skill} /><Remove type="skill" id={skill.skillId} />
          </div></details> : null}
        </li>)}
      </ul>
    </CardContent></Card>
    <Card><CardHeader><CardTitle><h2>Professional experience</h2></CardTitle></CardHeader><CardContent className="space-y-4">
      {saving ? <>
        <details><summary className="cursor-pointer">Add experience</summary><div className="mt-3"><ExperienceEditor /></div></details>
        <ActionForm action={updateSkillsAction} submit="Import existing projects"><input type="hidden" name="intent" value="import" /></ActionForm>
      </> : null}
      {!experiences.length ? <p>No experience records yet.</p> : null}
      <ul className="divide-y">
        {experiences.map((item) => <li key={item.id} className="space-y-2 py-3">
          <h3 className="font-medium">{item.title}</h3>
          <p className="text-sm text-muted-foreground">{[human(item.kind), item.organization, item.source === "imported" ? "Imported project" : null].filter(Boolean).join(" · ")}</p>
          {item.description ? <p className="whitespace-pre-wrap text-sm">{item.description}</p> : null}
          {saving ? <details><summary className="cursor-pointer text-sm">Edit experience</summary><div className="mt-2 space-y-3"><ExperienceEditor key={item.updatedAt.toISOString()} item={item} /><Remove type="experience" id={item.id} /></div></details> : null}
        </li>)}
      </ul>
    </CardContent></Card>
    <Card><CardHeader><CardTitle><h2>Skill evidence</h2></CardTitle></CardHeader><CardContent className="space-y-4">
      {saving && allSkills.length > 0 && experiences.length > 0 ? <ActionForm action={updateSkillsAction} submit="Save evidence" reset>
        <input type="hidden" name="intent" value="evidence" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Skill"><NativeSelect name="skillId" required>{allSkills.map((row) => <option key={row.id} value={row.skillId}>{row.skill.name}</option>)}</NativeSelect></Field>
          <Field label="Experience"><NativeSelect name="experienceId" required>{experiences.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}</NativeSelect></Field>
          <Field label="Evidence type"><NativeSelect name="evidenceType">{options(["employment", "project", "education", "document", "certification", "hackathon", "open_source", "research", "training", "work_sample"])}</NativeSelect></Field>
          <Field label="Evidence verification"><NativeSelect name="verification" defaultValue="unverified">{options(["unverified", "user_confirmed", "inferred", "rejected"])}</NativeSelect></Field>
        </div>
        <Field label="Supporting text"><Textarea name="supportingText" required maxLength={2000} /></Field>
      </ActionForm> : null}
      {!evidence.length ? <p>Add a skill and an experience to create an evidence link.</p> : null}
      <ul className="divide-y">
        {evidence.map((row) => <li key={row.id} className="space-y-2 py-3">
          <p className="font-medium">{row.skill.name} · {experiences.find((item) => item.id === row.experienceId)?.title ?? "Experience"}</p>
          <p className="text-sm">{row.supportingText} · {human(row.verification)}</p>
          {saving ? <Remove type="evidence" id={row.id} /> : null}
        </li>)}
      </ul>
    </CardContent></Card>
  </>;
}
