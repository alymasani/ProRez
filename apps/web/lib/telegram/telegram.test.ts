import { expect, it, vi } from "vitest";
import { createTelegramApi, telegramConfig, telegramLinkConfig } from "./api";
import { afterQuietHours, localClock } from "./time";

it("allows account linking from a web server that has only the bot username", () => {
  const env = { PROREZ_TELEGRAM_ENABLED: "true", TELEGRAM_BOT_USERNAME: "@prorez_bot", DATABASE_URL: "postgresql://localhost/prorez_dev" };
  expect(telegramLinkConfig(env)).toEqual({ username: "prorez_bot" });
  expect(() => telegramConfig(env)).toThrow("The Telegram worker requires a bot token.");
});

it("honors Telegram rate limits and avoids putting tokens in errors", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: false, error_code: 429, description: "do not log", parameters: { retry_after: 12 } }, { status: 429 }));
  const api = createTelegramApi("secret-test-token", request);
  await expect(api.send(BigInt(5), "Test")).rejects.toMatchObject({ status: 429, retryAfterMs: 12000, message: "Telegram request failed (HTTP 429)." });
  expect(request).toHaveBeenCalledWith("https://api.telegram.org/botsecret-test-token/sendMessage", expect.objectContaining({ redirect: "error" }));
  expect(telegramConfig({ PROREZ_TELEGRAM_ENABLED: "true", DATABASE_URL: "postgresql://localhost/prorez_test" })).toBeNull();
});

it("applies overnight quiet hours through the Edmonton DST transition", () => {
  const prefs = { timeZone: "America/Edmonton", quietStart: 22 * 60, quietEnd: 8 * 60 };
  const now = new Date("2026-03-08T06:00:00Z");
  expect(afterQuietHours(now, prefs).toISOString()).toBe("2026-03-08T14:00:00.000Z");
  expect(localClock(now, prefs.timeZone)).toMatchObject({ date: "2026-03-07", week: "2026-03-02" });
});
