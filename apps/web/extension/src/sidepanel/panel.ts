/**
 * Side panel: review surface only. Renders state from the service worker; every action is an explicit owner click.
 * Page-derived text is always inserted with textContent (never innerHTML).
 */
import type { PlanItem, SessionDocument } from "../../../lib/autofill/protocol";
import type { PanelRequest, PanelState } from "../messages";

declare const __PROREZ_BACKEND__: string;
const app = document.getElementById("app")!;
document.getElementById("backend")!.textContent = __PROREZ_BACKEND__.replace(/^https?:\/\//, "");

type Child = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "checked" || k === "disabled" || k === "value") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(typeof c === "string" ? document.createTextNode(c) : c);
  return el;
}

let state: PanelState | null = null;
let busy = false;
const selected = new Set<string>();
const replace = new Set<string>();
const drafts = new Map<string, { answer: string; scope: "global" | "employer" | "job" }>();

async function send(req: PanelRequest) {
  busy = true; render();
  try { state = (await chrome.runtime.sendMessage(req)) as PanelState; }
  finally { busy = false; }
  if (req.type === "scan" || req.type === "start") { selected.clear(); replace.clear(); for (const i of state?.plan?.items ?? []) if (i.kind === "fill") selected.add(i.fieldId); }
  render();
}

chrome.runtime.onMessage.addListener((m: { type?: string }, sender) => {
  if (sender.id === chrome.runtime.id && m?.type === "state_changed" && !busy) void chrome.runtime.sendMessage({ type: "state" }).then((s: PanelState) => { state = s; render(); });
});

const badge = (text: string, tone: "ok" | "warn" | "bad" | "" = "") => h("span", { class: `badge ${tone}` }, text);
const RESULT_TONE: Record<string, "ok" | "warn" | "bad"> = { filled_verified: "ok", already_correct: "ok", option_missing: "warn", readback_mismatch: "bad", not_found: "bad", skipped_existing: "warn", unsupported: "warn", error: "bad" };
const ATTACH_TONE: Record<string, "ok" | "warn" | "bad"> = { selected: "ok", accepted: "ok", upload_pending: "warn", uncertain: "warn", manual_required: "warn", skipped_existing: "warn", rejected: "bad", integrity_failed: "bad" };

function fieldLabel(id: string) { return state?.fields.find((f) => f.id === id)?.label || "(unlabelled field)"; }

function pairing() {
  const input = h("input", { type: "text", placeholder: "XXXXX-XXXXX", "aria-label": "Pairing code", maxlength: "11" }) as HTMLInputElement;
  return h("section", { class: "card" },
    h("h2", {}, "Pair with ProRez"),
    h("p", { class: "small" }, "In ProRez, open Settings → Browser extension and create a pairing code. Codes work once and expire after 10 minutes."),
    h("div", { class: "row" }, input, h("button", { disabled: busy, onclick: () => input.value.trim() && send({ type: "pair", code: input.value.trim() }) }, "Pair")),
  );
}

function packages() {
  const s = state!;
  const tab = s.tab;
  const card = h("section", { class: "card" }, h("h2", {}, "Application"));
  if (!tab?.supported) { card.append(h("p", { class: "small" }, "Open the employer's application page (Greenhouse, Lever or Ashby) for a job with an approved ProRez package.")); return card; }
  card.append(h("p", { class: "small muted" }, tab.url ?? ""));
  if (!s.packages) card.append(h("button", { disabled: busy, onclick: () => send({ type: "match" }) }, "Find the approved package for this job"));
  else if (!s.packages.length) card.append(h("p", { class: "small" }, "No approved package matches this exact posting. Approve the application package in ProRez first (the job must be the same posting, not just the same company)."));
  else for (const p of s.packages) card.append(h("div", { class: "field" }, h("div", { class: "q" }, `${p.company} — ${p.title}`), h("div", { class: "prov" }, `Approved package, revision ${p.revision}`), h("div", { class: "actions" }, h("button", { disabled: busy, onclick: () => send({ type: "start", packageId: p.packageId }) }, "Start assistance"))));
  return card;
}

function docCard(docs: SessionDocument[], items: PlanItem[]) {
  const card = h("section", { class: "card" }, h("h2", {}, "Approved documents"));
  card.append(h("p", { class: "small muted" }, "Attaching uploads the file to the employer's site immediately. Only the approved version is used; its SHA-256 is checked before attaching."));
  for (const kind of ["resume", "cover_letter"] as const) {
    const pdf = docs.find((d) => d.kind === kind && d.format === "pdf");
    const docx = docs.find((d) => d.kind === kind && d.format === "docx");
    if (!pdf && !docx) continue;
    const target = items.find((i) => i.kind === "document" && i.intent === kind);
    const res = target ? state!.attachments[target.fieldId] : undefined;
    const name = kind === "resume" ? "Résumé" : "Cover letter";
    const replaceBox = h("input", { type: "checkbox", "aria-label": "Replace the file already selected" }) as HTMLInputElement;
    card.append(h("div", { class: "field" },
      h("div", { class: "q" }, `${name} v${(pdf ?? docx)!.artifactVersion}`, res ? badge(res.status.replace(/_/g, " "), ATTACH_TONE[res.status]) : null),
      h("div", { class: "prov" }, `${(pdf ?? docx)!.filename} · sha256 ${(pdf ?? docx)!.sha256.slice(0, 12)}…`),
      res?.detail ? h("div", { class: "small" }, res.detail) : null,
      h("div", { class: "actions" },
        target && pdf ? h("button", { disabled: busy || state!.sessionStatus !== "active", onclick: () => send({ type: "attach", fieldId: target.fieldId, document: kind, replace: replaceBox.checked }) }, `Attach ${name.toLowerCase()} PDF`) : h("span", { class: "small muted" }, target ? "" : "No upload field found for it on this page."),
        pdf ? h("a", { href: `${__PROREZ_BACKEND__}/documents/${pdf.versionId}/download`, target: "_blank", rel: "noreferrer" }, "Download PDF") : null,
        docx ? h("a", { href: `${__PROREZ_BACKEND__}/documents/${docx.versionId}/download`, target: "_blank", rel: "noreferrer" }, "DOCX") : null,
      ),
      target?.reason && /already selected/.test(target.reason) ? h("label", { class: "small" }, replaceBox, " Replace the file already selected") : null,
    ));
  }
  return card;
}

function fieldRow(i: PlanItem) {
  const res = state!.results[i.fieldId];
  const head = h("div", { class: "q" }, fieldLabel(i.fieldId), res ? badge(res.status.replace(/_/g, " "), RESULT_TONE[res.status]) : null);
  const row = h("div", { class: "field" });
  if (i.kind === "fill") {
    const box = h("input", { type: "checkbox", checked: selected.has(i.fieldId), "aria-label": "Fill this field", onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) selected.add(i.fieldId); else selected.delete(i.fieldId); } });
    row.append(h("div", { class: "row" }, box, head), h("div", { class: "v" }, i.display ?? ""), h("div", { class: "prov" }, i.provenance?.label ?? ""));
  } else if (i.kind === "existing") {
    const d = state!.fields.find((f) => f.id === i.fieldId);
    const box = h("input", { type: "checkbox", checked: replace.has(i.fieldId), "aria-label": "Replace the current value", onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) replace.add(i.fieldId); else replace.delete(i.fieldId); } });
    row.append(head, h("div", { class: "small" }, `Now: ${d?.currentValue ?? ""}`), h("div", { class: "small" }, `ProRez: ${i.display ?? ""}`), h("label", { class: "small row" }, box, "Replace with the ProRez value"), h("div", { class: "prov" }, i.provenance?.label ?? ""));
  } else if (i.kind === "sensitive") {
    row.append(head, h("div", { class: "small" }, i.reason), ...(i.suggestion ? [h("div", { class: "note info small" }, i.suggestion)] : []));
  } else if (i.kind === "abstain" && i.learnable) {
    const d = state!.fields.find((f) => f.id === i.fieldId);
    const draft = drafts.get(i.fieldId) ?? { answer: "", scope: "job" as const };
    const input = d?.options.length
      ? h("select", { "aria-label": "Your answer", onchange: (e: Event) => { draft.answer = (e.target as HTMLSelectElement).value; drafts.set(i.fieldId, draft); } }, h("option", { value: "" }, "Choose…"), ...d.options.filter((o) => o.label.trim()).map((o) => h("option", { value: o.label }, o.label)))
      : h("input", { type: "text", "aria-label": "Your answer", value: draft.answer, oninput: (e: Event) => { draft.answer = (e.target as HTMLInputElement).value; drafts.set(i.fieldId, draft); } });
    const scope = h("select", { "aria-label": "Save for", onchange: (e: Event) => { draft.scope = (e.target as HTMLSelectElement).value as typeof draft.scope; drafts.set(i.fieldId, draft); } },
      h("option", { value: "job" }, "this job"), h("option", { value: "employer" }, "this employer"), h("option", { value: "global" }, "all applications"));
    (scope as HTMLSelectElement).value = draft.scope;
    row.append(head, h("div", { class: "small muted" }, i.reason), h("div", { class: "row" }, input, scope, h("button", { class: "secondary", disabled: busy, onclick: () => { const v = drafts.get(i.fieldId); if (v?.answer) void send({ type: "save_answer", fieldId: i.fieldId, answer: v.answer, scope: v.scope }); } }, "Save answer")),
      h("div", { class: "prov" }, "Saved answers are confirmed by you and reused only for the same question in the same scope. Fill it on the page yourself too."));
  } else {
    row.append(head, h("div", { class: "small muted" }, i.reason));
  }
  return row;
}

function sessionView() {
  const s = state!;
  const sess = s.session!;
  const out: Node[] = [];
  out.push(h("section", { class: "card" },
    h("h2", {}, "Approved package"),
    h("h3", {}, sess.job.company), h("div", {}, sess.job.title),
    h("div", { class: "prov" }, `Revision ${sess.packageRevision} · ${sess.binding.provider} posting ${sess.binding.postingId} · session until ${new Date(sess.expiresAt).toLocaleTimeString()}`),
  ));
  if (s.sessionStatus !== "active") out.push(h("div", { class: "note bad" }, s.sessionMessage ?? "This session is no longer active."));
  for (const w of sess.warnings) out.push(h("div", { class: "note warn small" }, w));
  if (s.blockedSubmits) out.push(h("div", { class: "note warn small" }, `The page tried to submit the form ${s.blockedSubmits} time(s) while ProRez was filling; ProRez cancelled it. Nothing was submitted.`));
  if (s.contamination.length) out.push(h("div", { class: "note warn small" }, `${s.contamination.length} field(s) changed without ProRez (browser autofill or the page itself): ${s.contamination.map((c) => fieldLabel(c.fieldId)).join(", ")}. Check them.`));
  const items = s.plan?.items ?? [];
  if (s.structure) {
    const st = s.structure;
    const skipped = Object.entries(st.excluded).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ");
    out.push(h("section", { class: "card" }, h("h2", {}, "This form"),
      h("div", { class: "small" }, `${st.fields} fields read: ${st.required} required, ${st.optional} optional${st.fileInputs ? `, ${st.fileInputs} upload` : ""}.`),
      skipped ? h("div", { class: "small muted" }, `Not read (never filled): ${skipped}.`) : null,
      st.unsupported.length ? h("div", { class: "small muted" }, `Left for you by design: ${st.unsupported.length} (${[...new Set(st.unsupported.map((u) => u.control.replace(/_/g, " ")))].join(", ")}).`) : null,
      st.multiStep.likely ? h("div", { class: "note warn small" }, "More steps likely after this page. ProRez never clicks Next or Submit: rescan on each step.") : null,
      st.frames.embedded ? h("div", { class: "note warn small" }, `${st.frames.embedded} embedded frame(s) (${st.frames.sources.join(", ")}) are not read or filled.`) : null,
    ));
  }
  if (sess.documents.length) out.push(docCard(sess.documents, items));
  if (sess.letterText) out.push(h("section", { class: "card" }, h("h2", {}, "Cover letter text"), h("p", { class: "small muted" }, "For forms that ask you to paste the letter."), h("button", { class: "secondary", onclick: async (e: Event) => { await navigator.clipboard.writeText(sess.letterText!); (e.target as HTMLButtonElement).textContent = "Copied"; } }, "Copy approved letter text")));
  else out.push(h("div", { class: "note warn small" }, "No exported approved files: export the approved documents in ProRez, or attach them yourself."));
  const group = (title: string, kinds: PlanItem["kind"][], hint?: string) => {
    const list = items.filter((i) => kinds.includes(i.kind));
    if (!list.length) return;
    out.push(h("section", { class: "card" }, h("h2", {}, `${title} (${list.length})`), hint ? h("p", { class: "small muted" }, hint) : null, ...list.map(fieldRow)));
  };
  group("Ready to fill", ["fill"], "Verified values from your profile, the approved résumé, or answers you confirmed.");
  group("Already filled on the page", ["existing"], "Different from ProRez. Kept unless you tick Replace.");
  group("You answer these", ["sensitive"], "Legal, immigration, self-identification, consent and signature questions are never filled by ProRez.");
  group("Needs your answer", ["abstain"]);
  group("Manual", ["manual"]);
  out.push(h("div", { class: "actions" },
    h("button", { disabled: busy || s.sessionStatus !== "active" || !items.length, onclick: () => send({ type: "fill", fieldIds: [...selected], replace: [...replace] }) }, "Fill selected fields"),
    h("button", { class: "secondary", disabled: busy || s.sessionStatus === "ended", onclick: () => send({ type: "scan" }) }, "Rescan"),
    h("button", { class: "danger", disabled: busy, onclick: () => send({ type: "stop" }) }, "Stop assistance"),
  ));
  return out;
}

function render() {
  app.replaceChildren();
  if (!state) { app.append(h("p", { class: "muted" }, "Loading…")); return; }
  if (busy) app.append(h("div", { class: "note info small" }, "Working…"));
  if (state.error) app.append(h("div", { class: "note bad small", role: "alert" }, state.error));
  if (state.notice) app.append(h("div", { class: "note ok small" }, state.notice));
  if (!state.paired) { app.append(pairing()); return; }
  if (state.session) app.append(...sessionView());
  else app.append(packages());
}

void send({ type: "state" });
