"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { personalItemAction } from "@/app/settings/voice/actions";
import { VOICE_KINDS, WRITER_CERTAINTY } from "@/lib/studio/voice-kinds";
import type { VoiceItem, VoiceProfile } from "@/lib/studio/voice-profile";

const CERTAINTY_LABEL: Record<string, string> = {
  confirmed_fact: "Confirmed fact", confirmed_aspiration: "Aspiration", documented_evidence: "Documented",
  supported_interpretation: "Interpretation (needs review)", unconfirmed_inference: "Inference (needs review)",
};
const usable = (i: VoiceItem) => i.status === "owner_confirmed" && (!i.certainty || WRITER_CERTAINTY.has(i.certainty));

/**
 * Cover Letter Studio V2 Personal Intelligence: what only the owner can say (origin, values, ambitions, anecdotes,
 * interests). Items that need review never reach the writer until promoted here.
 */
export function PersonalIntelligenceEditor({ initial }: { initial: VoiceProfile }) {
  const [profile, setProfile] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ text: "", title: "", tags: "" });
  const [add, setAdd] = useState({ kind: "interest" as VoiceItem["kind"], text: "", title: "", tags: "" });
  const [status, setStatus] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (input: unknown, done?: () => void) => start(async () => {
    setStatus(null);
    const r = await personalItemAction(input);
    if (r.ok) { setProfile(r.profile); done?.(); setStatus("Saved."); } else setStatus(r.message);
  });
  const tags = (s: string) => s.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  const review = profile.items.filter((i) => !usable(i));
  const active = profile.items.filter(usable);

  const row = (i: VoiceItem) => (
    <li key={i.id} className="rounded-md border p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {i.ref ? <Badge variant="outline" className="font-mono">{i.ref}</Badge> : null}
        <Badge variant="secondary">{i.kind}</Badge>
        <span className="text-xs text-muted-foreground">{CERTAINTY_LABEL[i.certainty ?? (i.status === "owner_confirmed" ? "confirmed_fact" : "unconfirmed_inference")]}{i.scope !== "reusable" ? ` · ${i.scope}${i.scopeKey ? `: ${i.scopeKey}` : ""}` : ""}</span>
        {i.title ? <span className="font-medium">{i.title}</span> : null}
      </div>
      {editing === i.id ? (
        <div className="mt-2 space-y-2">
          <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title" aria-label="Title" />
          <Textarea value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} rows={3} aria-label="Text" />
          <Input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder="Tags, comma separated" aria-label="Tags" />
          <div className="flex gap-2">
            <Button size="sm" disabled={pending || !draft.text.trim()} onClick={() => run({ op: "edit", id: i.id, text: draft.text, title: draft.title || undefined, tags: tags(draft.tags) }, () => setEditing(null))}>Save</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{i.text}</p>
      )}
      {i.tags?.length ? <p className="mt-1 text-xs text-muted-foreground">Tags: {i.tags.join(", ")}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {!usable(i) ? (
          <>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => run({ op: "promote", id: i.id, certainty: i.kind === "aspiration" || i.kind === "learning" || i.kind === "goal" ? "confirmed_aspiration" : "confirmed_fact" })}>Confirm as true</Button>
            {i.kind !== "aspiration" ? <Button size="sm" variant="outline" disabled={pending} onClick={() => run({ op: "promote", id: i.id, certainty: "confirmed_aspiration" })}>Confirm as aspiration</Button> : null}
          </>
        ) : (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => run({ op: "unconfirm", id: i.id })}>Mark unconfirmed</Button>
        )}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEditing(i.id); setDraft({ text: i.text, title: i.title ?? "", tags: (i.tags ?? []).join(", ") }); }}>Edit</Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run({ op: "remove", id: i.id })}>Remove</Button>
      </div>
    </li>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Personal Intelligence</CardTitle>
        <CardDescription>
          Your origin, values, ambitions, anecdotes and interests. The v4 cover letter writer picks only the few items that fit each job.
          Aspirations are written as future learning, never as skills. Items that need review are never used until you confirm them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {review.length ? (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Needs your review ({review.length})</h3>
            <ul className="space-y-2">{review.map(row)}</ul>
          </section>
        ) : null}
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">In use ({active.length})</h3>
          {active.length ? <ul className="space-y-2">{active.map(row)}</ul> : <p className="text-sm text-muted-foreground">Nothing yet. Import your profile with scripts/cl/personal-intelligence.ts or add items below.</p>}
        </section>
        <section className="space-y-2 rounded-md border border-dashed p-3">
          <h3 className="text-sm font-semibold">Add an item</h3>
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <NativeSelect value={add.kind} onChange={(e) => setAdd({ ...add, kind: e.target.value as VoiceItem["kind"] })} aria-label="Kind">
              {VOICE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </NativeSelect>
            <Input value={add.title} onChange={(e) => setAdd({ ...add, title: e.target.value })} placeholder="Title (optional)" aria-label="New item title" />
          </div>
          <Textarea value={add.text} onChange={(e) => setAdd({ ...add, text: e.target.value })} rows={3} placeholder="In your own words" aria-label="New item text" />
          <Input value={add.tags} onChange={(e) => setAdd({ ...add, tags: e.target.value })} placeholder="Tags, comma separated (e.g. robotics, embedded)" aria-label="New item tags" />
          <Button size="sm" disabled={pending || !add.text.trim()} onClick={() => run({ op: "add", kind: add.kind, text: add.text, title: add.title || undefined, tags: tags(add.tags) }, () => setAdd({ ...add, text: "", title: "", tags: "" }))}>Add</Button>
        </section>
        {status ? <p className="text-sm text-muted-foreground" role="status">{status}</p> : null}
      </CardContent>
    </Card>
  );
}
