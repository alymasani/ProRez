/**
 * Telegram message recorder (test and audit instrument, 2026-12-13). Wraps a TelegramApi at the transport boundary
 * and records WHAT kind of request was made, in order, without any message text, chat id, file content or token.
 * Used by the offline message-count audit (tests/db/m19-quick-apply.db.test.ts); never contacts Telegram itself.
 */
import type { TelegramApi } from "./api";

export type RecordedOp = "sendMessage" | "editMessageText" | "sendDocument" | "answerCallbackQuery";
/** What the owner sees: a new chat message (may notify the phone), an in-place edit (never notifies), a document
 *  message (new, may notify), or a transient toast on a tapped button (no chat message). */
export type Visible = "new_message" | "edit" | "document" | "toast";

export interface RecordedCall { seq: number; at: number; workflow: string; op: RecordedOp; visible: Visible; ok: boolean; duplicateOf: number | null;
  /** A new message or document sent without `disable_notification`: may ring the phone. */
  notifying: boolean }

const VISIBLE: Record<RecordedOp, Visible> = { sendMessage: "new_message", editMessageText: "edit", sendDocument: "document", answerCallbackQuery: "toast" };

export interface MessageRecorder {
  api: TelegramApi;
  calls: RecordedCall[];
  /** Label later calls with a workflow / step name. */
  mark(workflow: string): void;
  /** Counts by visible kind, optionally for one workflow label. */
  counts(workflow?: string): Record<Visible, number> & { apiRequests: number; failed: number; duplicates: number; notifying: number };
  reset(): void;
}

/**
 * `inner` performs (or fakes) the call. A duplicate is the same op with the same structural key (message id for
 * edits, a hash of the text for sends) as an earlier successful call; the key is kept only as a number.
 */
export function recordTelegram(inner: TelegramApi, now: () => number = Date.now): MessageRecorder {
  const calls: RecordedCall[] = [];
  const seen = new Map<string, number>();
  let workflow = "unlabelled";
  let seq = 0;
  const key = (op: RecordedOp, s: string) => `${op}:${fingerprint(s)}`;
  async function track<T>(op: RecordedOp, k: string, run: () => Promise<T>, silent = false): Promise<T> {
    const entry: RecordedCall = { seq: ++seq, at: now(), workflow, op, visible: VISIBLE[op], ok: false, duplicateOf: seen.get(k) ?? null, notifying: (op === "sendMessage" || op === "sendDocument") && !silent };
    calls.push(entry);
    const out = await run();
    entry.ok = true;
    if (!seen.has(k)) seen.set(k, entry.seq);
    return out;
  }
  const api: TelegramApi = {
    updates: (...a) => inner.updates(...a),
    getMe: (...a) => inner.getMe(...a),
    send: (chatId, text, signal, keyboard, opts) => track("sendMessage", key("sendMessage", text), () => inner.send(chatId, text, signal, keyboard, opts), !!opts?.silent),
    edit: (chatId, messageId, text, signal, keyboard) => track("editMessageText", key("editMessageText", `${messageId}|${text}`), () => inner.edit(chatId, messageId, text, signal, keyboard)),
    sendDocument: (chatId, doc, caption, signal, opts) => track("sendDocument", key("sendDocument", `${doc.filename}|${doc.bytes.length}`), () => inner.sendDocument(chatId, doc, caption, signal, opts), !!opts?.silent),
    answerCallback: (id, text, signal) => track("answerCallbackQuery", `cb:${seq}`, () => inner.answerCallback(id, text, signal)),
  };
  return {
    api, calls,
    mark(w) { workflow = w; },
    counts(w) {
      const xs = w ? calls.filter((c) => c.workflow === w) : calls;
      const by = (v: Visible) => xs.filter((c) => c.visible === v && c.ok).length;
      return { new_message: by("new_message"), edit: by("edit"), document: by("document"), toast: by("toast"), apiRequests: xs.length, failed: xs.filter((c) => !c.ok).length, duplicates: xs.filter((c) => c.duplicateOf !== null && c.ok).length, notifying: xs.filter((c) => c.notifying && c.ok).length };
    },
    reset() { calls.length = 0; seen.clear(); seq = 0; },
  };
}

/** Non-reversible numeric fingerprint (FNV-1a) so no text is retained. */
function fingerprint(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}
