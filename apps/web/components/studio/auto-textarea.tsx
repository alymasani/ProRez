"use client";

import { useCallback, useEffect, useRef, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Resizable textarea that automatically grows to fit all of its text (on mount,
 * on input, and when a collapsed parent accordion opens), while preserving the
 * user's vertical drag-resize handle.
 */
export function AutoTextarea({ className, onInput, defaultValue, value, ...props }: ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastWidth = useRef<number>(0);

  const fit = useCallback(() => {
    const el = ref.current;
    if (!el || el.clientWidth === 0) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight + 2, 44)}px`;
  }, []);

  useEffect(() => {
    fit();
  }, [fit, defaultValue, value]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      // Only refit when width changes (e.g. collapsed accordion opened or panel resized),
      // so dragging the vertical resize handle manually is not overwritten.
      if (w > 0 && w !== lastWidth.current) {
        lastWidth.current = w;
        fit();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  return (
    <Textarea
      ref={ref}
      rows={1}
      defaultValue={defaultValue}
      value={value}
      onInput={(e) => {
        fit();
        onInput?.(e);
      }}
      className={cn("min-h-0 resize-y", className)}
      {...props}
    />
  );
}
