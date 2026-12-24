"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { LiveRun, RunKind, RunProgress } from "@/lib/studio/run-progress";

export interface ActiveRunSnapshot {
  id: string;
  status: string;
  kind: RunKind | null;
  createdAt: string;
  progress: RunProgress | null;
}

interface StatusResponse {
  activeRuns: { id: string; task: string | null; status: string; summary: string | null; kind: RunKind | null; createdAt: string; progress: RunProgress | null }[];
  tracked: {
    id: string;
    task: string | null;
    status: string;
    summary: string | null;
    errorMessage: string | null;
    finishedAt: string | null;
    checkId: string | null;
    skipped: string | null;
    cached: boolean;
    kind: RunKind | null;
    createdAt: string;
    progress: RunProgress | null;
  }[];
  latestCheckId: string | null;
  latestResumeId: string | null;
  latestLetterId: string | null;
}

interface StudioLiveSyncContextValue {
  trackRun: (runId: string) => void;
  trackFromActionResult: (value: unknown) => void;
  liveStatuses: Record<string, string>;
  hasTrackedRuns: boolean;
  /** Every run this page has seen active, with its step; finished ones stay until the page is left. */
  runs: LiveRun[];
}

const StudioLiveSyncContext = createContext<StudioLiveSyncContextValue>({
  trackRun: () => undefined,
  trackFromActionResult: () => undefined,
  liveStatuses: {},
  hasTrackedRuns: false,
  runs: [],
});

export function useStudioLiveSync() {
  return useContext(StudioLiveSyncContext);
}

const isTerminal = (status: string) => status === "succeeded" || status === "failed" || status === "cancelled";

/**
 * Replaces blind periodic router.refresh() on the Application Studio page (LIVE-02).
 *
 * - Polls the lightweight /apply/status endpoint ONLY while at least one run is active
 *   or recently queued from the client. Idle pages make zero requests.
 * - Pauses when the tab is hidden and immediately re-checks on visibilitychange, focus,
 *   and online recovery.
 * - Calls router.refresh() ONLY when a run changes state (queued → running → terminal)
 *   or a new check/version lands, preserving unsaved editor drafts while waiting.
 */
export function StudioLiveSyncProvider({
  jobId,
  activeRuns,
  latestCheckId,
  latestResumeId,
  latestLetterId,
  children,
}: {
  jobId: string;
  activeRuns: readonly ActiveRunSnapshot[];
  latestCheckId: string | null;
  latestResumeId: string | null;
  latestLetterId: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const [trackedIds, setTrackedIds] = useState<string[]>([]);
  const [liveStatuses, setLiveStatuses] = useState<Record<string, string>>({});
  const [seenRuns, setSeenRuns] = useState<Record<string, LiveRun>>({});

  // Keep latest server-rendered snapshot in refs so the poller compares accurately
  // without restarting its timer on every unrelated re-render.
  const serverSigRef = useRef("");
  const serverMetaRef = useRef({ latestCheckId, latestResumeId, latestLetterId });
  const activeSignature = useMemo(
    () => activeRuns.map((r) => `${r.id}:${r.status}`).sort().join(","),
    [activeRuns],
  );

  useEffect(() => {
    serverSigRef.current = activeSignature;
    serverMetaRef.current = { latestCheckId, latestResumeId, latestLetterId };
  }, [activeSignature, latestCheckId, latestResumeId, latestLetterId]);

  const mergedStatuses = useMemo(() => {
    const next: Record<string, string> = {};
    for (const r of activeRuns) next[r.id] = r.status;
    return { ...next, ...liveStatuses };
  }, [activeRuns, liveStatuses]);

  const runs = useMemo(() => {
    const all: Record<string, LiveRun> = {};
    for (const r of activeRuns) all[r.id] = { ...r, error: null };
    return Object.values({ ...all, ...seenRuns });
  }, [activeRuns, seenRuns]);

  const trackRun = useCallback((runId: string) => {
    if (!runId) return;
    setTrackedIds((prev) => (prev.includes(runId) ? prev : [...prev.slice(-7), runId]));
    setLiveStatuses((prev) => (prev[runId] ? prev : { ...prev, [runId]: "queued" }));
  }, []);

  const trackFromActionResult = useCallback((value: unknown) => {
    if (!value || typeof value !== "object") return;
    const v = value as { id?: unknown; review?: { scheduled?: unknown; runId?: unknown } };
    if (typeof v.id === "string" && v.id.startsWith("run-")) trackRun(v.id);
    if (v.review?.scheduled && typeof v.review.runId === "string" && v.review.runId) {
      trackRun(v.review.runId);
    }
  }, [trackRun]);

  const watchedIds = useMemo(() => {
    const set = new Set<string>(trackedIds);
    for (const r of activeRuns) set.add(r.id);
    return [...set];
  }, [activeRuns, trackedIds]);

  const watchedKey = watchedIds.join(",");

  useEffect(() => {
    if (!watchedIds.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let step = 0;
    const delays = [1000, 1500, 2200, 3000];
    const lastSeenStatus = new Map<string, string>();
    for (const r of activeRuns) lastSeenStatus.set(r.id, r.status);

    const schedule = (ms?: number) => {
      if (cancelled || document.hidden) return;
      if (timer) clearTimeout(timer);
      const wait = ms ?? delays[Math.min(step, delays.length - 1)];
      timer = setTimeout(() => { void poll(); }, wait);
    };

    const poll = async () => {
      if (cancelled || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const qs = watchedIds.length ? `?runIds=${encodeURIComponent(watchedIds.join(","))}` : "";
        const res = await fetch(`/jobs/${encodeURIComponent(jobId)}/apply/status${qs}`, {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!res.ok || cancelled) {
          step = Math.min(step + 1, delays.length - 1);
          schedule();
          return;
        }
        const data = (await res.json()) as StatusResponse;
        if (cancelled) return;

        let changed = false;
        const completedIds: string[] = [];
        const statusPatch: Record<string, string> = {};

        for (const r of data.activeRuns) {
          statusPatch[r.id] = r.status;
          if (lastSeenStatus.get(r.id) !== r.status) {
            lastSeenStatus.set(r.id, r.status);
            changed = true;
          }
        }
        for (const t of data.tracked) {
          statusPatch[t.id] = t.status;
          if (lastSeenStatus.get(t.id) !== t.status) {
            lastSeenStatus.set(t.id, t.status);
            changed = true;
          }
          if (isTerminal(t.status)) completedIds.push(t.id);
        }

        const liveSig = data.activeRuns.map((r) => `${r.id}:${r.status}`).sort().join(",");
        if (liveSig !== serverSigRef.current) changed = true;
        if (
          data.latestCheckId !== serverMetaRef.current.latestCheckId ||
          data.latestResumeId !== serverMetaRef.current.latestResumeId ||
          data.latestLetterId !== serverMetaRef.current.latestLetterId
        ) {
          changed = true;
        }

        const seen: Record<string, LiveRun> = {};
        for (const r of data.activeRuns) seen[r.id] = { id: r.id, kind: r.kind, status: r.status, createdAt: r.createdAt, progress: r.progress, error: null };
        for (const t of data.tracked) seen[t.id] = { id: t.id, kind: t.kind, status: t.status, createdAt: t.createdAt, progress: t.progress, error: t.errorMessage };
        if (Object.keys(seen).length) setSeenRuns((prev) => ({ ...prev, ...seen }));

        if (Object.keys(statusPatch).length) {
          setLiveStatuses((prev) => ({ ...prev, ...statusPatch }));
        }

        if (changed) {
          step = 0;
          router.refresh();
        } else {
          step = Math.min(step + 1, delays.length - 1);
        }

        if (completedIds.length) {
          setTrackedIds((prev) => prev.filter((id) => !completedIds.includes(id)));
        }

        const stillActive =
          data.activeRuns.length > 0 ||
          watchedIds.some((id) => {
            const tr = data.tracked.find((x) => x.id === id);
            return tr ? !isTerminal(tr.status) : false;
          });
        if (stillActive) schedule();
      } catch {
        step = Math.min(step + 1, delays.length - 1);
        schedule();
      } finally {
        inFlight = false;
      }
    };

    const wake = () => {
      if (cancelled || document.hidden) return;
      step = 0;
      if (timer) clearTimeout(timer);
      void poll();
    };

    schedule(800);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, watchedKey, router]);

  const value = useMemo(
    () => ({ trackRun, trackFromActionResult, liveStatuses: mergedStatuses, hasTrackedRuns: trackedIds.length > 0, runs }),
    [trackRun, trackFromActionResult, mergedStatuses, trackedIds.length, runs],
  );

  return <StudioLiveSyncContext.Provider value={value}>{children}</StudioLiveSyncContext.Provider>;
}
