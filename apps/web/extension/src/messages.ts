/**
 * Internal extension messages. Trust model:
 *  - side panel → service worker: accepted only from this extension's own pages (no sender.tab).
 *  - service worker → content script: chrome.tabs.sendMessage to the bound tab and frame only; the content script
 *    accepts only messages whose sender is this extension without a tab (i.e. the service worker).
 *  - content script → service worker: replies only. The service worker ignores every message that comes from a tab, so
 *    a compromised or hostile page cannot drive the extension.
 * Values cross contexts as JSON (verified in the POC: Uint8Array/ArrayBuffer/Blob do not survive), so binary
 * documents travel as bounded base64 chunks with a SHA-256 check at the receiving end.
 */
import type { AttachResult, ContaminationFinding, DocumentKind, FieldDescriptor, FieldResult, FillPlan, FillValue, FormStructure, SessionInfo } from "../../lib/autofill/protocol";

export type PanelRequest =
  | { type: "state" }
  | { type: "pair"; code: string }
  | { type: "unpair" }
  | { type: "match" }
  | { type: "start"; packageId: string }
  | { type: "scan" }
  | { type: "fill"; fieldIds: string[]; replace: string[] }
  | { type: "attach"; fieldId: string; document: DocumentKind; replace: boolean }
  | { type: "save_answer"; fieldId: string; answer: string | boolean; scope: "global" | "employer" | "job" }
  | { type: "m21_poll_now" }
  | { type: "stop" };

export interface PanelState {
  paired: boolean;
  backend: string;
  tab: { id: number; url: string | null; supported: boolean } | null;
  packages: { packageId: string; title: string; company: string; revision: number }[] | null;
  session: SessionInfo | null;
  sessionStatus: "none" | "active" | "suspended" | "ended";
  sessionMessage: string | null;
  fields: FieldDescriptor[];
  structure: FormStructure | null;
  plan: FillPlan | null;
  results: Record<string, FieldResult>;
  attachments: Record<string, AttachResult>;
  contamination: ContaminationFinding[];
  blockedSubmits: number;
  busy: string | null;
  error: string | null;
  notice: string | null;
}

export type ContentRequest =
  | { type: "scan"; nonce: string }
  | { type: "fill"; nonce: string; items: { fieldId: string; value: FillValue; replace: boolean }[] }
  | { type: "chunk"; nonce: string; transferId: string; index: number; data: string }
  | { type: "attach"; nonce: string; transferId: string; count: number; sha256: string; size: number; fieldId: string; name: string; mime: string; document: DocumentKind; replace: boolean }
  | { type: "m21_submit"; nonce: string; provider: "greenhouse" | "ashby"; expectedOrigin: string }
  | { type: "teardown" };

export type ContentReply =
  | { ok: true; fields: FieldDescriptor[]; provider: string | null; embeddedFrames?: number; structure?: FormStructure }
  | { ok: true; results: FieldResult[]; contamination: ContaminationFinding[]; blockedSubmits: number }
  | { ok: true; attach: AttachResult; blockedSubmits: number }
  | { ok: true; m21Outcome: "submitted" | "not_submitted" | "outcome_unknown" | "human_intervention_required"; reason: string; receiptRef?: string | null }
  | { ok: true }
  | { ok: false; error: string };
