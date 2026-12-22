/** Shared response helpers for the Bridge routes (same conventions as the M20 extension API). */
import { json } from "../autofill/http";
import type { BridgeFail } from "./service";

export const bridgeFailure = (f: BridgeFail) => {
  const body: Record<string, unknown> = { ...f };
  delete body.status;
  return json(body, f.status);
};
