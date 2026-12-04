"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { NavLinks } from "@/components/layout/nav";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "prorez-sidebar-collapsed";
const CHANGE_EVENT = "prorez-sidebar-change";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function DesktopSidebar({ children }: { children?: ReactNode }) {
  const collapsed = useSyncExternalStore(subscribe, readCollapsed, () => false);

  const toggle = () => {
    const next = !collapsed;
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage errors in restricted environments.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-dvh shrink-0 flex-col gap-5 border-r border-sidebar-border bg-sidebar py-4 transition-[width] duration-200 motion-reduce:transition-none lg:flex",
        collapsed ? "w-16 px-2" : "w-60 px-3",
      )}
    >
      {collapsed ? (
        <div className="flex flex-col items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggle}
            aria-label="Expand sidebar"
            aria-expanded={false}
            title="Expand sidebar"
          >
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-1 px-1">
          <Brand />
          <div className="flex items-center gap-0.5">
            <ThemeToggle />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={toggle}
              aria-label="Minimize sidebar"
              aria-expanded={true}
              title="Minimize sidebar"
            >
              <PanelLeftClose className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        <NavLinks collapsed={collapsed} />
      </div>

      {collapsed ? (
        <div className="flex justify-center">
          <ThemeToggle />
        </div>
      ) : (
        children
      )}
    </aside>
  );
}
