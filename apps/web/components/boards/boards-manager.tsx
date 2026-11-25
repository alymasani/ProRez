"use client";

import { useState, useTransition, type FormEvent } from "react";
import { LoaderCircle, Plus, WandSparkles } from "lucide-react";
import { createBoardAction, deleteBoardAction, setBoardEnabledAction, syncBoardAction, updateBoardAction } from "@/app/boards/actions";
import { describedBy, Field } from "@/components/forms/field";
import { PreviewNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { canonicalBoardUrl, isValidBoardToken, parseBoardUrl } from "@/lib/boards/board-url";
import { formatPollInterval } from "@/lib/boards/health";
import { POLL_INTERVAL } from "@/lib/boards/schema";
import { SOURCE_PROVIDER_LABELS } from "@/lib/labels";
import type { Page } from "@/lib/pagination";
import { TOKEN_ATS_PROVIDERS, type AtsProvider, type EmployerBoard, type EmployerBoardWithRun, type SyncHistoryRun } from "@/lib/types";
import { CareerUrlImporter } from "@/components/boards/career-url-importer";
import { POLL_OPTIONS, RegisteredBoardsCard, SyncHistoryCard, type BoardRowActions } from "@/components/boards/board-tables";

type Notice = { tone: "success" | "error"; text: string } | null;

const EMPTY_FORM: { url: string; provider: AtsProvider; employerName: string; boardToken: string; pollIntervalMinutes: number; region: "eu" | null } = {
  url: "",
  provider: "greenhouse",
  employerName: "",
  boardToken: "",
  pollIntervalMinutes: POLL_INTERVAL.default,
  region: null,
};

export function BoardsManager({
  boards,
  runs,
  saving,
}: {
  boards: Page<EmployerBoardWithRun>;
  runs: Page<SyncHistoryRun>;
  saving: { enabled: boolean; reason: string | null };
}) {
  const [syncingId, setSyncingId] = useState<string | null>(null);

  async function sync(board: EmployerBoard) {
    setSyncingId(board.id);
    setNotice(null);
    try {
      const result = await syncBoardAction(board.id);
      if (!result.ok) {
        setNotice({ tone: "error", text: result.message });
      } else if (result.value.status === "failed") {
        setNotice({ tone: "error", text: `Sync of ${board.employerName} failed: ${result.value.errorMessage ?? "unknown error"} Imported postings were kept; you can retry.` });
      } else {
        const v = result.value;
        const counts = `${v.fetched} published, ${v.eligible} eligible, ${v.created} new, ${v.updated} changed, ${v.unchanged} unchanged, ${v.reactivated} reactivated, ${v.duplicate} already known, ${v.missing} missing, ${v.closed} inactivated; not imported: ${v.filteredLocation} outside Canada, ${v.filteredEmploymentType} not entry-level${v.errorCount ? `, ${v.errorCount} errors` : ""}`;
        setNotice(
          v.status === "partial"
            ? { tone: "error", text: `Synced ${board.employerName} partially: ${counts}. ${v.errorMessage ?? ""}`.trim() }
            : { tone: "success", text: `Synced ${board.employerName}: ${counts}.` },
        );
      }
    } catch {
      setNotice({ tone: "error", text: "The sync request failed. Nothing was lost; please retry." });
    } finally {
      setSyncingId(null);
    }
  }

  const [form, setForm] = useState(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Notice>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [urlHint, setUrlHint] = useState<string | null>(null);

  const token = form.boardToken.trim().toLowerCase();
  const region = form.provider === "lever" ? form.region : null;
  const preview = token && isValidBoardToken(token) ? canonicalBoardUrl(form.provider, token, region) : null;

  function fillFromUrl() {
    const parsed = parseBoardUrl(form.url);
    if (!parsed) {
      setUrlHint("That doesn't look like a Greenhouse, Lever, Ashby or SmartRecruiters board URL. For other careers pages, use Import a careers page.");
      return;
    }
    if (!(TOKEN_ATS_PROVIDERS as readonly string[]).includes(parsed.provider)) {
      setUrlHint(`That is a ${SOURCE_PROVIDER_LABELS[parsed.provider]} URL: use Import a careers page above.`);
      return;
    }
    setUrlHint(`Detected ${SOURCE_PROVIDER_LABELS[parsed.provider]}${parsed.region ? " (EU region)" : ""} board “${parsed.boardToken}”.`);
    setForm((f) => ({ ...f, provider: parsed.provider, boardToken: parsed.boardToken, region: parsed.region ?? null }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setFieldErrors({});
    startTransition(async () => {
      const { url: _url, ...fields } = form;
      void _url;
      // New boards start enabled; they can be paused from the table.
      const result = await createBoardAction({ ...fields, region: fields.provider === "lever" ? fields.region : null, enabled: true });
      if (result.ok) {
        setForm(EMPTY_FORM);
        setUrlHint(null);
        setNotice({ tone: "success", text: `Registered ${result.value.employerName} (${SOURCE_PROVIDER_LABELS[result.value.provider]}).` });
      } else {
        setFieldErrors(result.fieldErrors ?? {});
        setNotice({ tone: "error", text: [result.message, ...(result.formErrors ?? [])].join(" ") });
      }
    });
  }

  function toggle(board: EmployerBoard, enabled: boolean) {
    setPendingId(board.id);
    startTransition(async () => {
      const result = await setBoardEnabledAction(board.id, enabled);
      setPendingId(null);
      setNotice(result.ok ? null : { tone: "error", text: result.message });
    });
  }

  function remove(board: EmployerBoard) {
    if (!window.confirm(`Remove ${board.employerName} (${SOURCE_PROVIDER_LABELS[board.provider]}) from the registry?`)) return;
    setPendingId(board.id);
    startTransition(async () => {
      const result = await deleteBoardAction(board.id);
      setPendingId(null);
      setNotice(result.ok ? { tone: "success", text: `Removed ${board.employerName}.` } : { tone: "error", text: result.message });
    });
  }

  async function edit(board: EmployerBoard, values: { employerName: string; pollIntervalMinutes: number }): Promise<string | null> {
    setNotice(null);
    const result = await updateBoardAction(board.id, values);
    if (!result.ok) return [result.message, ...Object.values(result.fieldErrors ?? {})].join(" ");
    setNotice({ tone: "success", text: `Saved ${result.value.employerName} (${SOURCE_PROVIDER_LABELS[result.value.provider]}).` });
    return null;
  }

  const rowActions: BoardRowActions = {
    saving: saving.enabled,
    syncingId,
    pendingId,
    sync: (board) => void sync(board),
    toggle,
    remove,
    edit,
  };

  return (
    <div className="space-y-6">
      {saving.enabled ? null : <PreviewNotice title="Read-only demo boards">{saving.reason}</PreviewNotice>}

      {notice ? (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={
            notice.tone === "error"
              ? "rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              : "rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-emerald-800 dark:text-emerald-300"
          }
        >
          {notice.text}
        </p>
      ) : null}

      <RegisteredBoardsCard data={boards} actions={rowActions} />

      <SyncHistoryCard data={runs} />

      <CareerUrlImporter saving={saving} />

      <Card>
        <CardHeader>
          <CardTitle>Add a board by identifier</CardTitle>
          <CardDescription>For Greenhouse, Lever, Ashby and SmartRecruiters: paste a board URL to fill in the details, or enter them directly. Workday sites and company career pages are added with Import a careers page above.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} noValidate className="space-y-4">
            <fieldset disabled={!saving.enabled || isPending} className="space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Field id="board-url" label="Board URL" hint={urlHint ?? "e.g. https://job-boards.greenhouse.io/yourcompany"}>
                    <Input
                      {...describedBy("board-url", undefined, true)}
                      type="url"
                      value={form.url}
                      onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                    />
                  </Field>
                </div>
                <Button type="button" variant="outline" onClick={fillFromUrl} disabled={!form.url.trim()} className="sm:mb-5">
                  <WandSparkles /> Fill from URL
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field id="board-provider" label="Provider" required error={fieldErrors.provider}>
                  <NativeSelect
                    {...describedBy("board-provider", fieldErrors.provider)}
                    value={form.provider}
                    onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value as AtsProvider }))}
                  >
                    {TOKEN_ATS_PROVIDERS.map((p) => (
                      <option key={p} value={p}>
                        {SOURCE_PROVIDER_LABELS[p]}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field id="board-employer" label="Employer name" required error={fieldErrors.employerName}>
                  <Input
                    {...describedBy("board-employer", fieldErrors.employerName)}
                    value={form.employerName}
                    onChange={(e) => setForm((f) => ({ ...f, employerName: e.target.value }))}
                  />
                </Field>
                <Field
                  id="board-token"
                  label="Board identifier"
                  required
                  hint={preview ? `Canonical URL: ${preview}` : "The part of the board URL after the domain."}
                  error={fieldErrors.boardToken}
                >
                  <Input
                    {...describedBy("board-token", fieldErrors.boardToken, true)}
                    value={form.boardToken}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(e) => setForm((f) => ({ ...f, boardToken: e.target.value }))}
                  />
                </Field>
                <Field id="board-poll" label="Check every" required error={fieldErrors.pollIntervalMinutes}>
                  <NativeSelect
                    {...describedBy("board-poll", fieldErrors.pollIntervalMinutes)}
                    value={form.pollIntervalMinutes}
                    onChange={(e) => setForm((f) => ({ ...f, pollIntervalMinutes: Number(e.target.value) }))}
                  >
                    {POLL_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {formatPollInterval(m).replace("every ", "")}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            </fieldset>
            <div className="flex justify-end">
              {saving.enabled ? (
                <Button type="submit" disabled={isPending}>
                  {isPending ? <LoaderCircle className="animate-spin" /> : <Plus />}
                  {isPending ? "Saving…" : "Register board"}
                </Button>
              ) : (
                // Saving is switched off by configuration (fixture mode or local
                // mutations disabled) — not an unbuilt feature, so no "Soon" badge.
                <Button type="button" disabled title={saving.reason ?? undefined}>
                  <Plus /> Register board
                  <span className="sr-only">({saving.reason})</span>
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
