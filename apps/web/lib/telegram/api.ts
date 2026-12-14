import { z } from "zod";

export class TelegramError extends Error {
  constructor(readonly status: number, readonly retryAfterMs?: number, readonly description?: string) {
    super(status ? `Telegram request failed (HTTP ${status}).` : "Telegram is unreachable.");
  }
}

const telegramId = z.number().int().max(Number.MAX_SAFE_INTEGER);
const updateSchema = z.object({
  update_id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  /** Inline-keyboard button press (job alert actions). */
  callback_query: z.object({
    id: z.string().max(128),
    from: z.object({ id: telegramId.positive(), is_bot: z.boolean().optional() }),
    message: z.object({ message_id: telegramId.nonnegative(), chat: z.object({ id: telegramId, type: z.string() }) }).optional(),
    data: z.string().max(64).optional(),
  }).optional(),
  message: z.object({
    text: z.string().optional(),
    chat: z.object({ id: z.number().int().max(Number.MAX_SAFE_INTEGER), type: z.string() }),
    from: z.object({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), username: z.string().optional(), is_bot: z.boolean().optional() }).optional(),
  }).optional(),
});
export type TelegramUpdate = z.infer<typeof updateSchema>;

/** An edit that can never succeed: the message was deleted, is too old to edit, or the chat is gone. */
export function isMessageGone(e: unknown): boolean {
  return e instanceof TelegramError && e.status === 400 && !!e.description && /message to edit not found|message can't be edited|message_id_invalid|chat not found|message not found/i.test(e.description);
}

export function telegramLinkConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  if (env.PROREZ_TELEGRAM_ENABLED !== "true") return null;
  try {
    const path = new URL(env.DATABASE_URL ?? "").pathname;
    if (/_(test|e2e|restore)$/.test(path)) return null;
  } catch { return null; }
  const username = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
  if (!username || !/^[A-Za-z0-9_]{5,32}$/.test(username)) throw new Error("Telegram requires a bot username.");
  if (env.PROREZ_TELEGRAM_MODE && env.PROREZ_TELEGRAM_MODE !== "polling") throw new Error("Telegram currently uses polling mode.");
  return { username };
}

export function telegramConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const linking = telegramLinkConfig(env);
  if (!linking) return null;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("The Telegram worker requires a bot token.");
  return { ...linking, token };
}

export function createTelegramApi(token: string, fetchImpl: typeof fetch = fetch) {
  async function call(method: "getUpdates" | "sendMessage" | "answerCallbackQuery" | "getMe" | "editMessageText" | "sendDocument", body: Record<string, unknown> | FormData, timeout: number, signal?: AbortSignal) {
    let response: Response;
    try {
      const deadline = AbortSignal.timeout(timeout);
      const multipart = body instanceof FormData;
      response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", redirect: "error", ...(multipart ? {} : { headers: { "content-type": "application/json" } }),
        body: multipart ? body : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      throw new TelegramError(0);
    }
    const parsed = await response.json().catch(() => ({})) as { ok?: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } };
    if (!response.ok || parsed.ok !== true) {
      const retry = parsed.parameters?.retry_after;
      const retryMs = typeof retry === "number" && Number.isFinite(retry) && retry > 0 ? Math.min(retry, 604_800) * 1000 : undefined;
      throw new TelegramError(parsed.error_code ?? (response.ok ? 502 : response.status), retryMs, typeof parsed.description === "string" ? parsed.description.slice(0, 200) : undefined);
    }
    return parsed.result;
  }
  return {
    async updates(offset: number, signal?: AbortSignal): Promise<TelegramUpdate[]> {
      const raw = await call("getUpdates", { offset, timeout: 22, limit: 25, allowed_updates: ["message", "callback_query"] }, 30_000, signal);
      return z.array(updateSchema).parse(raw);
    },
    /** `silent` sends without a phone notification (Telegram `disable_notification`). */
    async send(chatId: bigint, text: string, signal?: AbortSignal, replyMarkup?: InlineKeyboard, opts: { silent?: boolean } = {}): Promise<bigint> {
      const raw = await call("sendMessage", {
        chat_id: chatId.toString(), text: text.slice(0, 3900), link_preview_options: { is_disabled: true },
        ...(opts.silent ? { disable_notification: true } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }, 15_000, signal);
      return BigInt(z.object({ message_id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).parse(raw).message_id);
    },
    /** Acknowledges a button press (stops the client spinner); `text` shows as a short toast. */
    async answerCallback(callbackQueryId: string, text: string, signal?: AbortSignal): Promise<void> {
      await call("answerCallbackQuery", { callback_query_id: callbackQueryId, text: text.slice(0, 190) }, 10_000, signal);
    },
    /** M19: updates a progress message in place (same chat, same message). Unchanged text is not an error. */
    async edit(chatId: bigint, messageId: bigint, text: string, signal?: AbortSignal, replyMarkup?: InlineKeyboard): Promise<void> {
      try {
        await call("editMessageText", {
          chat_id: chatId.toString(), message_id: Number(messageId), text: text.slice(0, 3900), link_preview_options: { is_disabled: true },
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }, 15_000, signal);
      } catch (e) {
        // 400 "message is not modified" means the text already matches.
        if (e instanceof TelegramError && e.status === 400 && e.description && /not modified/i.test(e.description)) return;
        throw e;
      }
    },
    /** M19: sends a file (private chat only; the caller has re-checked ownership). */
    async sendDocument(chatId: bigint, file: { filename: string; bytes: Uint8Array; mime: string }, caption: string, signal?: AbortSignal, opts: { silent?: boolean } = {}): Promise<bigint> {
      const form = new FormData();
      form.set("chat_id", chatId.toString());
      if (opts.silent) form.set("disable_notification", "true");
      form.set("caption", caption.slice(0, 1000));
      form.set("document", new Blob([file.bytes as BlobPart], { type: file.mime }), file.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120));
      const raw = await call("sendDocument", form, 60_000, signal);
      return BigInt(z.object({ message_id: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).parse(raw).message_id);
    },
    async getMe(signal?: AbortSignal): Promise<{ username: string | null }> {
      const raw = await call("getMe", {}, 10_000, signal);
      return { username: z.object({ username: z.string().optional() }).parse(raw).username ?? null };
    },
  };
}
export type TelegramApi = ReturnType<typeof createTelegramApi>;

export type InlineButton = { text: string; url: string } | { text: string; callback_data: string };
export interface InlineKeyboard { inline_keyboard: InlineButton[][] }
