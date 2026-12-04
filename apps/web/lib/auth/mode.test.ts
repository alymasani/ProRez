import { describe, expect, it } from "vitest";
import { cookieSecure } from "./mode";

describe("session cookie Secure flag", () => {
  const env = { PROREZ_COOKIE_SECURE: "true" };
  it("is never set on plain-http loopback (Safari drops Secure cookies there)", () => {
    for (const host of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000"]) expect(cookieSecure(env, host, "http")).toBe(false);
  });
  it("is always set over https and when configured for other hosts", () => {
    expect(cookieSecure({}, "127.0.0.1:3000", "https")).toBe(true);
    expect(cookieSecure(env, "prorez.example.com", "http")).toBe(true);
    expect(cookieSecure({ NODE_ENV: "production" }, "prorez.example.com", "http")).toBe(true);
    expect(cookieSecure({}, "prorez.example.com", "http")).toBe(false);
  });
});
