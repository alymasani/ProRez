/**
 * Authenticated download of one private document version (Milestone 4A.6).
 * The version must belong to the signed-in owner; anything else is a 404
 * (no information about other accounts' documents leaks).
 */
import { getViewer } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { readVersion } from "@/lib/documents/service";
import { storeFromEnv } from "@/lib/documents/store";
import { resolveDataSource } from "@/lib/repositories/source";

export async function GET(_req: Request, ctx: RouteContext<"/documents/[versionId]/download">) {
  const { versionId } = await ctx.params;
  if (resolveDataSource(process.env) !== "database" || !/^[0-9a-f-]{36}$/.test(versionId)) return new Response("Not found", { status: 404 });
  const viewer = await getViewer();
  if (!viewer) return new Response("Sign in required", { status: 401 });
  if (viewer.role !== "owner") return new Response("Not found", { status: 404 });
  const file = await readVersion(getPrisma(), storeFromEnv(), { userId: viewer.userId, versionId }).catch(() => null);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(file.bytes), {
    headers: {
      "content-type": file.mimeType,
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
