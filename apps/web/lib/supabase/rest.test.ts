import { expect, it, vi } from "vitest";
import { createSupabaseClient } from "./rest";
import { createSupabaseStore } from "../documents/store";
import { validateUpload } from "../documents/validate";

it("validates an access token server-side and keeps private Storage auth distinct", async () => {
  const remote = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: "account-id", email: "owner@example.test", email_confirmed_at: "2026-11-20T12:00:00Z" }))
    .mockResolvedValueOnce(Response.json({ Key: "record" }));
  const client = createSupabaseClient({ url: "https://instance.supabase.co", publishableKey: "public", secretKey: "sb_secret_server" }, remote);
  expect(await client.getUser("access-token")).toEqual({ id: "account-id", email: "owner@example.test", confirmed: true });
  await client.putObject("private", "owner/doc.txt", new Uint8Array([1]), "text/plain");
  const [, second] = remote.mock.calls;
  expect(second[0]).toBe("https://instance.supabase.co/storage/v1/object/private/owner/doc.txt");
  expect(second[1]?.headers).toMatchObject({ apikey: "sb_secret_server", "x-upsert": "false" });
  expect(second[1]?.headers).not.toHaveProperty("authorization");
});

it("rejects a file renamed to PDF and removes paths from legitimate uploads", () => {
  const encoder = new TextEncoder();
  expect(validateUpload({ filename: "fake.pdf", declaredType: "", bytes: encoder.encode("executable") }).ok).toBe(false);
  expect(validateUpload({ filename: "../resume.pdf", declaredType: "", bytes: encoder.encode("%PDF-1.5") })).toMatchObject({ ok: true, filename: "resume.pdf" });
});

it("refuses to store documents in a public bucket", async () => {
  const remote = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ public: true }));
  const store = createSupabaseStore({
    SUPABASE_URL: "https://instance.supabase.co", SUPABASE_PUBLISHABLE_KEY: "public", SUPABASE_SECRET_KEY: "sb_secret_server",
  }, remote);
  await expect(store.put(
    "00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002/v1-516f9aa4e732.pdf",
    new Uint8Array([1]), "application/pdf",
  )).rejects.toThrow("private Storage bucket");
  expect(remote).toHaveBeenCalledTimes(1);
});
