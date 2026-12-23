/** Shapes of a transcript as the browser gets it (lib/sessions.ts builds them). */

export interface SessionSummary {
  id: string;
  path: string;
  started: string;
  modified: string;
  /** First thing the user said, cut short. */
  title: string;
  messages: number;
  bytes: number;
  parentSession?: string;
}

/** One part of an assistant step. */
export type StepPart =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; callId: string; name: string; args: unknown; result?: ToolResult };

export interface ToolResult {
  text: string;
  images: number;
  isError: boolean;
  durationMs?: number;
  /** Entry id of the result, for fetching its images. */
  entryId: string;
}

export interface ErrandReportEntry {
  kind: string;
  text: string;
  at: string;
}

export interface ErrandUsage {
  calls: number;
  tools: number;
  input: number;
  cacheRead: number;
  output: number;
  cost: number;
  maxUsd?: number;
  maxSteps?: number;
}

export interface ErrandCardData {
  cardId: string;
  kind: "errand";
  errandId: string;
  task: string;
  model?: string;
  status: string;
  summary?: string;
  detail?: string;
  reports?: ErrandReportEntry[];
  usage?: ErrandUsage;
  costLine?: string;
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
}

export interface ReceiptItem {
  name: string;
  amount: string;
}

export interface ReceiptData {
  button: string;
  items: ReceiptItem[];
  moreCount: number;
  amount: string | null;
  total: string | null;
}

export interface ApprovalCardData {
  cardId: string;
  kind: "approval";
  approvalId: string;
  approvalKind: "card" | "pay";
  status: string;
  host: string;
  tail?: string;
  label?: string;
  owner?: string;
  receipt?: ReceiptData | null;
  disclaimer?: string;
  screenshotPath?: string | null;
  resolvedBy?: string;
  resolvedAt?: string;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SecretAskCardData {
  cardId: string;
  kind: "secret_ask";
  requestId: string;
  secretKind: "card" | "login";
  label: string;
  reason: string;
  host?: string;
  owner?: string;
  expires_at: string;
  can_save: boolean;
  status: string;
  tail?: string;
  saved?: boolean;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TakeoverViewerUrl {
  label: string;
  url: string;
}

export interface TakeoverCardData {
  cardId: string;
  kind: "computer_takeover";
  takeoverId: string;
  tool: string;
  status: string;
  reason?: string;
  viewerUrls?: TakeoverViewerUrl[];
  screenshotPath?: string | null;
  resolvedBy?: string;
  resolvedAt?: string;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkBenchConfirmCardData {
  cardId: string;
  kind: "workbench_confirm";
  confirmId: string;
  action: "dispatch" | "complete" | "merge_tasks" | "kill" | "high_risk_change" | string;
  actionLabel: string;
  summary: string;
  targetLabel?: string | null;
  executorLabel?: string | null;
  executorId?: string | null;
  executorOnline?: boolean | null;
  reason?: string | null;
  warning?: string | null;
  taskId?: string | null;
  status: string;
  resolvedBy?: string;
  resolvedAt?: string;
  resultText?: string | null;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type ChatCard =
  | ErrandCardData
  | ApprovalCardData
  | SecretAskCardData
  | TakeoverCardData
  | WorkBenchConfirmCardData;

export interface ActiveErrandStatus {
  id: string;
  task: string;
  status: string;
  minutes: number;
  elapsedSec?: number;
  steps?: number;
  calls?: number;
  cost?: number;
  maxUsd?: number;
  maxSteps?: number;
  last?: { kind: string; text: string } | null;
  usage: string;
}

export type TurnItem =
  /** `system`: written by the gateway in the user's place (an errand report), not by the person. */
  | { kind: "user"; id: string; at: string; text: string; images: number; system?: boolean }
  | { kind: "assistant"; id: string; at: string; parts: StepPart[]; model?: string; error?: string;
      usage?: { input: number; output: number; cacheRead: number; cost: number }; durationMs?: number }
  | { kind: "notice"; id: string; at: string; text: string; ref?: string }
  /** A file a reply sent through the console's channel (kept beside the transcript by the gateway). */
  | { kind: "file"; id: string; at: string; file: SentFile }
  /** Structured interactive card emitted by the gateway and kept beside the transcript. */
  | { kind: "card"; id: string; at: string; card: ChatCard };

export interface SentFile { kind: "photo" | "document" | "voice"; path: string; name: string; caption?: string }

export interface SessionView {
  summary: SessionSummary;
  items: TurnItem[];
  /** Index of the first item returned (items before it exist when > 0). */
  from: number;
  total: number;
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  /** Context size of the last answer (input + cache read). */
  contextTokens?: number;
}

