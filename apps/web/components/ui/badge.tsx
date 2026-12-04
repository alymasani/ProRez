import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11.5px] font-medium leading-4 [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-border/70 bg-surface-subtle text-secondary-foreground",
        outline: "border-border bg-card text-foreground",
        // Semantic tones (see lib/labels.ts `Tone`).
        neutral: "border-border/70 bg-surface-subtle text-secondary-foreground",
        info: "border-sky-600/20 bg-sky-600/[0.08] text-sky-800 dark:border-sky-400/25 dark:bg-sky-400/12 dark:text-sky-300",
        progress:
          "border-indigo-600/20 bg-indigo-600/[0.08] text-indigo-800 dark:border-indigo-400/25 dark:bg-indigo-400/12 dark:text-indigo-300",
        success:
          "border-emerald-600/20 bg-emerald-600/[0.08] text-emerald-800 dark:border-emerald-400/25 dark:bg-emerald-400/12 dark:text-emerald-300",
        warning:
          "border-amber-600/25 bg-amber-600/[0.08] text-amber-900 dark:border-amber-400/25 dark:bg-amber-400/12 dark:text-amber-300",
        danger:
          "border-rose-600/20 bg-rose-600/[0.08] text-rose-800 dark:border-rose-400/25 dark:bg-rose-400/12 dark:text-rose-300",
        muted: "border-border bg-transparent text-muted-foreground",
        demo: "border-amber-600/30 bg-amber-500/[0.06] px-1.5 text-[10px] font-semibold tracking-[0.06em] text-amber-900 uppercase dark:border-amber-400/30 dark:text-amber-300",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface BadgeProps extends React.ComponentProps<"span">, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}
