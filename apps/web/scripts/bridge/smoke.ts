/**
 * Controlled Bridge smoke test against a running ProRez, behaving like the extension over HTTP. It never approves,
 * submits or autofills. Default: pair, fit on a synthetic posting and history (0 writes besides the pairing, 0 model
 * calls). `--package <jobId>` starts a package and spends model calls, so it must be asked for.
 *
 *   BRIDGE_CODE=<code from /settings/extension> npx tsx scripts/bridge/smoke.ts --extension <bridge extension id>
 *     [--url http://127.0.0.1:3000] [--package <jobId>] [--revoke-check]
 */
const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const base = flag("--url") ?? "http://127.0.0.1:3000";
const extension = flag("--extension") ?? "";

async function post(path: string, body: unknown, headers: Record<string, string>) {
  const r = await fetch(`${base}/api/extension/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown) => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(detail).slice(0, 200)}`); };

async function main() {
  if (!/^[a-p]{32}$/.test(extension)) throw new Error("Pass --extension <32-letter Bridge extension id>.");
  const code = process.env.BRIDGE_CODE;
  if (!code) throw new Error("Set BRIDGE_CODE to a one-time pairing code from /settings/extension.");
  const origin = { origin: `chrome-extension://${extension}` };

  const paired = await post("pair", { code, label: "Bridge smoke test" }, origin);
  check("pair", paired.status === 200 && typeof paired.body.token === "string", { status: paired.status, code: paired.body.code });
  if (typeof paired.body.token !== "string") return;
  const auth = { ...origin, authorization: `Bearer ${paired.body.token}` };

  const autofill = await post("sessions", {}, auth);
  check("Bridge token refused by autofill routes", autofill.status === 401 || autofill.status === 403 || autofill.status === 404, { status: autofill.status });

  const fit = await post("bridge/fit", { posting: { title: "Software Developer Intern", description: "Required: Python, PostgreSQL, Kubernetes. Preferred: React.", jobType: "internship" } }, auth);
  const result = fit.body.fit as { modelCalls?: number; category?: string; score?: number } | undefined;
  check("fit without model calls", fit.status === 200 && result?.modelCalls === 0, { status: fit.status, category: result?.category, score: result?.score });

  const history = await post("bridge/history", { limit: 5 }, auth);
  check("history", history.status === 200 && Array.isArray(history.body.items), { status: history.status, items: (history.body.items as unknown[] | undefined)?.length });

  const jobId = flag("--package");
  if (jobId) {
    const started = await post("bridge/package", { jobId }, auth);
    check("package start", started.status === 200, started.body);
    const again = await post("bridge/package", { jobId }, auth);
    check("repeat returns the same package", again.body.outcome === "existing", { outcome: again.body.outcome });
  }
  if (args.includes("--revoke-check")) console.log("Revoke the device in /settings/extension, then run history again with the same token.");
  console.log(failed ? `${failed} check(s) failed.` : "All checks passed. Revoke the 'Bridge smoke test' device in /settings/extension when done.");
  process.exitCode = failed ? 1 : 0;
}

void main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
