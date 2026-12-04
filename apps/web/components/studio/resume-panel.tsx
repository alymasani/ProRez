import type { ReactNode } from "react";
import type { Workspace } from "@/lib/studio/load";
import { ExportSection, RailSection } from "./export-section";
import { ResumeStudio } from "./resume-studio";

export { ExportSection, RailSection };

/** Two-pane workbench used by the Cover Letter tab (preview left, controls right). */
export function Workbench({ rail, page }: { rail: ReactNode; page: ReactNode }) {
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,27rem)]">
      <div className="order-1 min-w-0 lg:sticky lg:top-4 lg:order-1">{page}</div>
      <div className="order-2 min-w-0 lg:order-2">{rail}</div>
    </div>
  );
}

export function ResumePanel({ ws, base }: { ws: Workspace; base: string }) {
  return <ResumeStudio ws={ws} base={base} />;
}
