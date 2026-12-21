import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { FieldMappingList, type MappingRow, type UnresolvedRow } from "@/components/autofill/field-mapping-list";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { listMappings } from "@/lib/autofill/semantic/knowledge";
import { CANONICAL_FIELDS } from "@/lib/autofill/semantic/canonical";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "Field mappings" };

export default function MappingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Field mappings"
        description="What ProRez learned that application questions mean (never your answers). AI suggestions become confirmed only when you approve an application whose review showed that exact question and answer; your corrections always win."
      />
      <Suspense fallback={<FormSkeleton label="Loading mappings…" />}>
        <Mappings />
      </Suspense>
    </div>
  );
}

async function Mappings() {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <p className="text-sm">Field mappings need ProRez running against its database.</p>;
  const { userId } = await requireOwner();
  const db = getPrisma();
  const rows = await listMappings(db, userId);
  if (rows === null) {
    return <p className="text-sm">The field mapping table is not migrated on this database yet (migration <code>20270130000000_autofill_field_mappings</code>). Resolver v2 keeps working without it.</p>;
  }
  // Unresolved questions are the Answer Bank's pending entries (one narrow query, newest first).
  const pending = await db.answerBankEntry.findMany({ where: { userId, status: "pending" }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, questionOriginal: true, createdAt: true } });
  const mappings: MappingRow[] = rows.map((r) => ({
    id: r.id, question: r.questionNormalized, controlClass: r.controlClass, canonicalId: r.canonicalId, status: r.status, source: r.source,
    confidence: r.confidence, scope: r.scope, hits: r.hits, fillVerifiedCount: r.fillVerifiedCount, contradictions: r.contradictions,
    approvals: Array.isArray(r.approvals) ? r.approvals.length : 0, statusReason: r.statusReason, expiresAt: r.expiresAt?.toISOString() ?? null,
    version: r.version, updatedAt: r.updatedAt.toISOString(),
    qualifiers: (() => { const q = (r.qualifiers ?? {}) as { jurisdiction?: string | null; temporal?: string | null; polarity?: string }; return [q.jurisdiction, q.temporal, q.polarity === "negated" ? "negated" : null].filter(Boolean).join(" · "); })(),
  }));
  const unresolved: UnresolvedRow[] = pending.map((p) => ({ id: p.id, question: p.questionOriginal, createdAt: p.createdAt.toISOString() }));
  return (
    <>
      <FieldMappingList mappings={mappings} unresolved={unresolved} canonical={CANONICAL_FIELDS.map((c) => ({ id: c.id, description: c.description }))} />
      <p className="text-xs text-muted-foreground">Answer unresolved questions in your <Link className="underline" href="/settings/answers">Answer Bank</Link>; reusable facts live in your <Link className="underline" href="/settings/profile">Application Profile</Link>.</p>
    </>
  );
}
