import type { ChatCard, SentFile, TurnItem } from "./session-types";

export interface PendingSendState {
  clientId: string;
  agentId?: string;
  sessionId?: string | null;
  state: "sending" | "failed";
  at: string;
}

/** Something that only happened live (notices, progress, sent files, or structured interactive cards). */
export type LiveExtra =
  | { key: string; at: string; kind: "notice"; text: string; ref?: string }
  | { key: string; at: string; kind: "file"; text: string; file: SentFile }
  | { key: string; at: string; kind: "card"; text: string; cardId: string; card: ChatCard };

const STALE_SESSION = "__stale__";
export const SESSION_SWITCHED_ERROR = "会话已切换，未继续重发";

export function shouldAbortSessionRetry(
  targetSessionId: string | null | undefined,
  activeSessionId: string | null | undefined,
): boolean {
  return Boolean(targetSessionId && activeSessionId && targetSessionId !== activeSessionId);
}

/**
 * When a gateway's live session id first arrives (or updates on `hello`),
 * attach any pre-hello pending sends for that agent to it once.
 */
export function bindPendingToSession<T extends PendingSendState>(
  list: readonly T[],
  agentId: string,
  sessionId: string | null | undefined,
): T[] {
  if (!sessionId) return list as T[];
  let changed = false;
  const next = list.map((item) => {
    if (item.agentId === agentId && item.sessionId == null) {
      changed = true;
      return { ...item, sessionId };
    }
    return item;
  });
  return changed ? next : (list as T[]);
}

/** Seal any still-unbound pending sends when switching to a brand-new session. */
export function sealUnboundPending<T extends PendingSendState>(list: readonly T[], agentId: string): T[] {
  let changed = false;
  const next = list.map((item) => {
    if (item.agentId === agentId && item.sessionId == null) {
      changed = true;
      return { ...item, sessionId: STALE_SESSION };
    }
    return item;
  });
  return changed ? next : (list as T[]);
}

/** Pending messages belonging to the currently open agent and session. */
export function visiblePending<T extends PendingSendState>(
  list: readonly T[],
  agentId: string | null,
  openSessionId: string | null,
  liveSessionId: string | null,
): T[] {
  if (!agentId) return [];
  return list.filter((item) => {
    if (item.agentId !== agentId) return false;
    if (item.sessionId) return Boolean(openSessionId) && item.sessionId === openSessionId;
    return openSessionId === liveSessionId && !liveSessionId;
  });
}

/** Whether retrying a failed send targets its original agent and still-live session. */
export function canRetryPending(
  item: Pick<PendingSendState, "agentId" | "sessionId">,
  currentAgentId: string | null,
  isLiveView: boolean,
  liveSessionId: string | null,
): boolean {
  if (!currentAgentId || !isLiveView || item.agentId !== currentAgentId) return false;
  if (!item.sessionId) return !liveSessionId;
  return item.sessionId === liveSessionId;
}

/** Drop `sending` entries once a matching user turn lands in the same session transcript. */
export function reconcileLandedPending<T extends PendingSendState>(
  list: readonly T[],
  agentId: string,
  viewSessionId: string,
  userTurnTimes: readonly string[],
): T[] {
  const waiting = list
    .filter((send) => send.agentId === agentId && send.state === "sending" && (!send.sessionId || send.sessionId === viewSessionId))
    .sort((a, b) => a.at.localeCompare(b.at));
  const landed = new Set<string>();
  let from = 0;
  for (const send of waiting) {
    const since = new Date(Date.parse(send.at) - 2000).toISOString();
    const index = userTurnTimes.findIndex((at, i) => i >= from && at >= since);
    if (index < 0) break;
    landed.add(send.clientId);
    from = index + 1;
  }
  return landed.size ? list.filter((send) => !landed.has(send.clientId)) : (list as T[]);
}

function mergeCards(current: ChatCard, incoming: ChatCard): ChatCard {
  const curAt = current.updatedAt || current.createdAt || "";
  const incAt = incoming.updatedAt || incoming.createdAt || "";
  return incAt >= curAt
    ? ({ ...current, ...incoming } as ChatCard)
    : ({ ...incoming, ...current } as ChatCard);
}

/** Insert a structured card or update an existing card with the same cardId in place. */
export function upsertCardExtra(
  extras: readonly LiveExtra[],
  card: ChatCard,
  makeKey: () => string = () => `card:${card.cardId}`,
): LiveExtra[] {
  if (!card?.cardId) return extras as LiveExtra[];
  const idx = extras.findIndex((e) => e.kind === "card" && e.cardId === card.cardId);
  if (idx >= 0) {
    const prev = extras[idx] as Extract<LiveExtra, { kind: "card" }>;
    const next = [...extras];
    next[idx] = { ...prev, card: mergeCards(prev.card, card) };
    return next;
  }
  return [
    ...extras,
    {
      key: makeKey(),
      at: card.createdAt || new Date().toISOString(),
      kind: "card",
      text: "",
      cardId: card.cardId,
      card,
    },
  ];
}

/** Apply a `card_update` patch to an existing card in place by cardId. */
export function patchCardExtra(
  extras: readonly LiveExtra[],
  cardId: string,
  patch: Record<string, unknown>,
): LiveExtra[] {
  if (!cardId || !patch) return extras as LiveExtra[];
  const idx = extras.findIndex((e) => e.kind === "card" && e.cardId === cardId);
  if (idx < 0) return extras as LiveExtra[];
  const prev = extras[idx] as Extract<LiveExtra, { kind: "card" }>;
  const updated = { ...prev.card, ...patch } as ChatCard;
  const next = [...extras];
  next[idx] = { ...prev, card: updated };
  return next;
}

/** Merge cards restored from `hello` / `/chat/history` into live extras without duplicating cardIds. */
export function mergeHistoryCards(
  extras: readonly LiveExtra[],
  cards: readonly ChatCard[] | undefined,
  makeKey?: () => string,
): LiveExtra[] {
  if (!Array.isArray(cards) || cards.length === 0) return extras as LiveExtra[];
  let next = extras as LiveExtra[];
  for (const card of cards) {
    next = upsertCardExtra(next, card, makeKey);
  }
  return next;
}

/** Merge transcript items (including sidecar items) with live extras, deduplicating cards by cardId. */
export function mergeTurnItemsWithExtras(items: readonly TurnItem[], extras: readonly LiveExtra[]): TurnItem[] {
  const kept = items.filter((item) => item.id.startsWith("lan:"));
  const keptUntil = kept.reduce((max, item) => (item.at > max ? item.at : max), "");
  const merged = [...items];
  for (const extra of extras) {
    if (extra.kind === "card") {
      const existingIdx = merged.findIndex((item) => item.kind === "card" && item.card.cardId === extra.cardId);
      if (existingIdx >= 0) {
        const existing = merged[existingIdx] as Extract<TurnItem, { kind: "card" }>;
        merged[existingIdx] = { ...existing, card: mergeCards(existing.card, extra.card) };
        continue;
      }
      const cardItem: TurnItem = { kind: "card", id: extra.key, at: extra.at, card: extra.card };
      let at = merged.length;
      while (at > 0 && merged[at - 1].at > extra.at) at -= 1;
      merged.splice(at, 0, cardItem);
      continue;
    }
    if (extra.kind === "notice" && extra.ref) {
      const index = merged.findLastIndex((item) => item.kind === "notice" && item.ref === extra.ref);
      if (index >= 0) {
        merged[index] = { ...(merged[index] as Extract<TurnItem, { kind: "notice" }>), text: extra.text };
        continue;
      }
    }
    if (extra.at <= keptUntil) continue;
    const item: TurnItem = extra.kind === "file"
      ? { kind: "file", id: extra.key, at: extra.at, file: extra.file }
      : { kind: "notice", id: extra.key, at: extra.at, text: extra.text, ref: extra.ref };
    let at = merged.length;
    while (at > 0 && merged[at - 1].at > extra.at) at -= 1;
    merged.splice(at, 0, item);
  }
  return merged;
}
