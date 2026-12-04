"use client";

import { useState, type MouseEvent, type ReactNode } from "react";

/**
 * Workspace tabs switched in the browser: every panel is rendered once by the
 * server, so changing tabs makes no request. The URL keeps ?tab= (via
 * history.replaceState) so reloads and links land on the same tab; links
 * still work as plain navigation without JavaScript.
 */
export function WorkspaceTabs({
  tabs,
  initial,
  hrefs,
  panels,
}: {
  tabs: readonly (readonly [string, string])[];
  initial: string;
  hrefs: Record<string, string>;
  panels: Record<string, ReactNode>;
}) {
  const [tab, setTab] = useState(initial);
  const go = (t: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setTab(t);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", t);
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <>
      <nav
        aria-label="Workspace sections"
        className="flex flex-wrap items-center gap-1 border-b border-border/80"
      >
        {tabs.map(([t, label]) => {
          const active = t === tab;
          return (
            <a
              key={t}
              href={hrefs[t]}
              onClick={go(t)}
              aria-current={active ? "page" : undefined}
              className={`relative -mb-px rounded-t-md px-3.5 py-2.5 text-[13.5px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                active
                  ? "font-semibold text-foreground after:absolute after:right-2 after:bottom-0 after:left-2 after:h-[2px] after:rounded-full after:bg-primary"
                  : "font-medium text-muted-foreground hover:bg-surface-subtle/60 hover:text-foreground"
              }`}
            >
              {label}
            </a>
          );
        })}
      </nav>
      {tabs.map(([t]) => (
        <div key={t} data-panel={t} hidden={t !== tab} className="min-w-0">
          {panels[t]}
        </div>
      ))}
    </>
  );
}
