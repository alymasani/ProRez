import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { AnswerBankList } from "@/components/autofill/answer-bank-list";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { listAnswers } from "@/lib/autofill/answer-bank";
import { autofillEnabled } from "@/lib/autofill/service";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Answer Bank" };

export default function AnswersPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Answer Bank" description="Your confirmed answers to application questions. ProRez Autofill reuses an answer only for the same question in the same scope and context (country, now vs future). Sensitive answers are never filled automatically." />
      <Suspense fallback={<FormSkeleton label="Loading answers…" />}>
        <Answers />
      </Suspense>
    </div>
  );
}

async function Answers() {
  await connection();
  if (!autofillEnabled()) return <p className="text-sm">ProRez Autofill is turned off on this server. To turn it on, set <code>PROREZ_EXTENSION_IDS</code> to the extension&apos;s ID (see docs/m20/M20_OWNER_ACTIONS.md).</p>;
  if (resolveDataSource(process.env) !== "database") return <p className="text-sm">The Answer Bank needs ProRez running against its database.</p>;
  const { userId } = await requireOwner();
  const db = getPrisma();
  const rows = await listAnswers(db, userId);
  const jobs = await db.jobPosting.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.jobId).filter((x): x is string => !!x))] } }, select: { id: true, company: true, title: true } });
  const job = (id: string | null) => jobs.find((j) => j.id === id);
  return <AnswerBankList entries={rows.map((r) => ({
    id: r.id, question: r.questionOriginal, status: r.status, scope: r.scope, sensitivity: r.sensitivity, answerType: r.answerType,
    answer: r.answer == null ? null : String((r.answer as { value: unknown }).value), options: ((r.provenance as { options?: string[] }).options ?? []).filter(Boolean),
    context: [r.jurisdiction, r.temporal, r.polarity === "negated" ? "negated" : null].filter(Boolean).join(" · "),
    where: r.scope === "job" ? `${job(r.jobId)?.company ?? "?"} — ${job(r.jobId)?.title ?? ""}` : r.scope === "employer" ? r.employerKey ?? "" : "all applications",
    confirmedAt: r.confirmedAt?.toISOString() ?? null, expiresAt: r.expiresAt?.toISOString() ?? null, version: r.version,
  }))} />;
}
