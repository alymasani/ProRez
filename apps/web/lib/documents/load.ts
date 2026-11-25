/** Page loader for /documents (owner-scoped). */
import { requireOwner } from "../auth/session";
import { getPrisma } from "../db/client";
import { resolveDataSource } from "../repositories/source";
import { listDocuments, type DocumentView } from "./service";

interface Associations {
  jobs: { id: string; title: string; company: string }[];
  applications: { id: string; job: { title: string; company: string } }[];
}

export async function loadDocuments(): Promise<{ documents: DocumentView[]; available: boolean; associations: Associations }> {
  if (resolveDataSource(process.env) !== "database") return { documents: [], available: false, associations: { jobs: [], applications: [] } };
  const { connection } = await import("next/server");
  await connection();
  const viewer = await requireOwner();
  const prisma = getPrisma();
  const [documents, jobs, applications] = await Promise.all([
    listDocuments(prisma, viewer.userId),
    prisma.jobPosting.findMany({ where: { isDemo: false }, orderBy: { firstDiscoveredAt: "desc" }, take: 120,
      select: { id: true, title: true, company: true } }),
    prisma.application.findMany({ where: { isDemo: false }, orderBy: { updatedAt: "desc" }, take: 120,
      select: { id: true, job: { select: { title: true, company: true } } } }),
  ]);
  return { documents, available: true, associations: { jobs, applications } };
}
