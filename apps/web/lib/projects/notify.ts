/**
 * Project Builder → Telegram, through the existing durable outbox (dedupe keys
 * make every event at-most-once). Messages carry status and links only; no
 * Telegram action can approve, execute or publish (those need a ProRez session).
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { appLink } from "../telegram/commands";
import { enqueueNotification, type NotificationType } from "../telegram/outbox";

export type ProjectEvent =
  | "proposals_ready" | "blueprint_awaiting_approval" | "build_started" | "milestone_completed" | "tests_failed"
  | "repairs_exhausted" | "build_failed" | "ready_for_review" | "publication_awaiting_approval" | "published";

const TYPE: Record<ProjectEvent, NotificationType> = {
  proposals_ready: "project_proposed",
  blueprint_awaiting_approval: "project_awaiting_approval",
  build_started: "project_implementation_started",
  milestone_completed: "project_milestone_completed",
  tests_failed: "project_tests_failed",
  repairs_exhausted: "project_manual_review_required",
  build_failed: "project_manual_review_required",
  ready_for_review: "project_tests_passed",
  publication_awaiting_approval: "project_publication_approval_required",
  published: "project_published",
};

/** Queues one Telegram message per (build, event, discriminator). Returns false if already queued. */
export async function notifyProject(db: PrismaClient | Prisma.TransactionClient, input: { userId: string; buildId: string; title: string; event: ProjectEvent; detail: string; discriminator?: string; url?: string | null }) {
  const link = appLink(`/projects/builder/${input.buildId}`);
  const text = [`ProRez Project Builder: ${input.title}`, input.detail, input.url ?? "", link ? `Review: ${link}` : "Review it in ProRez → Projects → AI Project Builder."].filter(Boolean).join("\n");
  return enqueueNotification(db, {
    userId: input.userId, type: TYPE[input.event], text,
    dedupeKey: `project:${input.buildId}:${input.event}${input.discriminator ? `:${input.discriminator}` : ""}`,
  });
}
