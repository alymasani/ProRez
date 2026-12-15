"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { saveVoiceProfileV2Action } from "@/app/settings/voice/actions";
import type { VoiceProfile } from "@/lib/studio/voice-profile";

export function VoiceProfileV2Form({ initial }: { initial: VoiceProfile }) {
  const [profile, setProfile] = useState<VoiceProfile>(initial);
  const [formality, setFormality] = useState<"" | "formal" | "balanced" | "conversational">(initial.style.formality ?? "balanced");
  const [technicalDepthCap, setTechnicalDepthCap] = useState<"light" | "moderate" | "deep">(initial.style.technicalDepthCap ?? "moderate");
  const [naturalRegister, setNaturalRegister] = useState(initial.style.naturalRegister ?? "");
  const [dislikedPhrasesText, setDislikedPhrasesText] = useState(initial.style.dislikedPhrases.join(", "));
  const [dislikedPatternsText, setDislikedPatternsText] = useState((initial.style.dislikedPatterns ?? []).join("\n"));

  const [exLabel, setExLabel] = useState("");
  const [exVerdict, setExVerdict] = useState<"approved" | "rejected">("approved");
  const [exReason, setExReason] = useState("");
  const [exText, setExText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(opts?: { addExemplar?: boolean; removeExemplarId?: string }) {
    setStatus(null);
    startTransition(async () => {
      const res = await saveVoiceProfileV2Action({
        formality: formality || null,
        technicalDepthCap,
        naturalRegister: naturalRegister || null,
        dislikedPhrases: dislikedPhrasesText.split(",").map((s) => s.trim()).filter(Boolean),
        dislikedPatterns: dislikedPatternsText.split("\n").map((s) => s.trim()).filter(Boolean),
        newExemplar: opts?.addExemplar && exText.trim()
          ? {
              label: exLabel || (exVerdict === "approved" ? "Owner sample" : "Rejected AI excerpt"),
              text: exText,
              verdict: exVerdict,
              reason: exReason,
              origin: exVerdict === "approved" ? "owner_written" : "ai_rejected",
            }
          : null,
        removeExemplarId: opts?.removeExemplarId ?? null,
      });
      if (res.ok) {
        setProfile(res.profile);
        if (opts?.addExemplar) {
          setExLabel("");
          setExReason("");
          setExText("");
        }
        setStatus("Voice Profile v2.0 saved to Supabase (independent of Application Profile).");
      } else {
        setStatus(res.message);
      }
    });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Writing Register &amp; Guardrails</CardTitle>
          <CardDescription>
            Controls how cover letters sound, kept separate from your personal motivations and Application Profile.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">Formality</span>
              <NativeSelect value={formality} onChange={(e) => setFormality(e.target.value as typeof formality)}>
                <option value="balanced">Balanced (recommended)</option>
                <option value="conversational">Conversational</option>
                <option value="formal">Formal</option>
              </NativeSelect>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">Technical depth cap</span>
              <NativeSelect value={technicalDepthCap} onChange={(e) => setTechnicalDepthCap(e.target.value as typeof technicalDepthCap)}>
                <option value="moderate">Moderate (recommended — problem &amp; decision, not design doc)</option>
                <option value="light">Light</option>
                <option value="deep">Deep</option>
              </NativeSelect>
            </label>
          </div>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Natural register description</span>
            <Input
              value={naturalRegister}
              onChange={(e) => setNaturalRegister(e.target.value)}
              placeholder="Plain, collegial engineer-to-engineer note — direct and concrete, no essay-style reflection."
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Disliked phrases (comma-separated)</span>
            <Input
              value={dislikedPhrasesText}
              onChange={(e) => setDislikedPhrasesText(e.target.value)}
              placeholder="I find satisfaction in, Those distinctions are relevant to, I want to bring that approach to"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Disliked patterns (one per line)</span>
            <Textarea
              rows={3}
              value={dislikedPatternsText}
              onChange={(e) => setDislikedPatternsText(e.target.value)}
              placeholder={"Forced personal introspection\nManufactured employer bridge at the end of every paragraph"}
            />
          </label>
          <Button type="button" disabled={pending} onClick={() => save()}>
            {pending ? "Saving…" : "Save style preferences"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Writing Samples &amp; Rejected Excerpts</CardTitle>
          <CardDescription>
            Stored privately in Supabase (never committed to GitHub). Approved samples must be genuinely written by you;
            rejected excerpts show the writer what to avoid and why.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(profile.styleExemplars ?? []).length > 0 ? (
            <ul className="divide-y rounded-md border">
              {(profile.styleExemplars ?? []).map((ex) => (
                <li key={ex.id} className="space-y-1 p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{ex.label}</span>
                      <Badge variant={ex.verdict === "approved" ? "default" : "outline"}>
                        {ex.verdict === "approved" ? "approved owner sample" : "rejected example"}
                      </Badge>
                    </div>
                    <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => save({ removeExemplarId: ex.id })}>
                      Remove
                    </Button>
                  </div>
                  {ex.reason ? <p className="text-xs text-muted-foreground">Why: {ex.reason}</p> : null}
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{ex.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No writing exemplars saved yet.</p>
          )}

          <div className="space-y-3 rounded-md border p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="font-medium">Label</span>
                <Input value={exLabel} onChange={(e) => setExLabel(e.target.value)} placeholder="e.g. Project email or Rejected Affirm paragraph" />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Type</span>
                <NativeSelect value={exVerdict} onChange={(e) => setExVerdict(e.target.value as "approved" | "rejected")}>
                  <option value="approved">Approved owner-written sample</option>
                  <option value="rejected">Rejected example (what to avoid)</option>
                </NativeSelect>
              </label>
            </div>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Reason (why it sounds right or wrong)</span>
              <Input value={exReason} onChange={(e) => setExReason(e.target.value)} placeholder="e.g. Direct and plain; no forced reflection" />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Excerpt text</span>
              <Textarea rows={4} value={exText} onChange={(e) => setExText(e.target.value)} placeholder="Paste 60–200 words…" />
            </label>
            <Button type="button" variant="outline" disabled={pending || !exText.trim()} onClick={() => save({ addExemplar: true })}>
              Add excerpt
            </Button>
          </div>
          {status ? <p className="text-sm text-emerald-700 dark:text-emerald-400">{status}</p> : null}
        </CardContent>
      </Card>
    </div>
  );
}
