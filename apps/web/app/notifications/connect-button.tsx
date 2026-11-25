"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { connectTelegramAction } from "./actions";

export function ConnectTelegram({ connected }: { connected: boolean }) {
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  return <div className="space-y-2">
    <Button variant="outline" size="sm" disabled={pending} onClick={() => start(async () => {
      const result = await connectTelegramAction();
      setLink(result.ok ? result.value.url : "");
      setError(result.ok ? "" : result.message);
    })}>{connected ? "Create a new connection link" : "Connect Telegram"}</Button>
    {link ? <p className="text-sm" role="status">
      <a className="underline" href={link} target="_blank" rel="noopener noreferrer">Open Telegram and press Start</a>. The link expires in 15 minutes.
    </p> : null}
    {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
  </div>;
}
