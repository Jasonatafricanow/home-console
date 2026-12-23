"use client";

import type { ChatCard } from "@/lib/session-types";
import { ApprovalCard } from "./ApprovalCard";
import { ErrandCard } from "./ErrandCard";
import { SecretAskCard } from "./SecretAskCard";
import { TakeoverCard } from "./TakeoverCard";
import { WorkBenchConfirmCard } from "./WorkBenchConfirmCard";

export function ChatCardItem({
  card,
  agentId,
  agentName,
  embed,
  onAction,
  onSecretFulfilled,
  onOpenSidePanel,
}: {
  card: ChatCard;
  agentId?: string;
  agentName?: string;
  embed?: boolean;
  onAction?: (cardId: string, action: string) => Promise<{ ok: boolean; error?: string }>;
  onSecretFulfilled?: (cardId: string, patch: { status: string; tail?: string; saved?: boolean; label?: string }) => void;
  onOpenSidePanel?: () => void;
}) {
  if (card.kind === "errand") return <ErrandCard card={card} onAction={onAction} />;
  if (card.kind === "approval") return <ApprovalCard card={card} agentId={agentId} agentName={agentName} onAction={onAction} />;
  if (card.kind === "secret_ask") return <SecretAskCard card={card} agentId={agentId} agentName={agentName} embed={embed} onAction={onAction} onFulfilled={onSecretFulfilled} />;
  if (card.kind === "workbench_confirm") return <WorkBenchConfirmCard card={card} onAction={onAction} />;
  return <TakeoverCard card={card} onAction={onAction} onOpenSidePanel={onOpenSidePanel} />;
}
