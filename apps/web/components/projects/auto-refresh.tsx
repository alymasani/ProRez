"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-fetches server data while a build is active (persisted state only; no simulated progress). */
export function AutoRefresh({ active, ms = 5000 }: { active: boolean; ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), ms);
    return () => clearInterval(t);
  }, [active, ms, router]);
  return null;
}
