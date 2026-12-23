"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelHub, PANEL_HUB_HEIGHT } from "@/components/PanelHub";
import { CONSOLE_NAVIGATE_EVENT } from "@/components/CommandPalette";
import { LogoutButton } from "@/components/LogoutButton";
import { agentAccentColor } from "@/lib/agent-colors";
import { Composer, type Outgoing } from "@/components/chat/Composer";
import { RightSidePanel } from "@/components/chat/RightSidePanel";
import { SessionList } from "@/components/chat/SessionList";
import { Transcript, type LiveExtra, type PendingSend } from "@/components/chat/Transcript";
import { withBase } from "@/lib/base-path";
import { detectClientGatewayMode, type GatewayMode } from "@/lib/gateway-mode";
import {
  bindPendingToSession,
  canRetryPending,
  mergeHistoryCards,
  patchCardExtra,
  reconcileLandedPending,
  sealUnboundPending,
  SESSION_SWITCHED_ERROR,
  shouldAbortSessionRetry,
  upsertCardExtra,
  visiblePending,
} from "@/lib/chat-state";
import { visiblePartial } from "@/lib/visible-text";
import type { ActiveErrandStatus, ChatCard, SessionSummary, SessionView, TurnItem } from "@/lib/session-types";

/**
 * Talking to an agent, and reading its sessions.
 *
 * The left column lists the agent's sessions. The one its gateway is running is the live one: it is read from the
 * transcript (every tool call, its result, thinking, pictures) and kept current by the gateway's event stream, which
 * also carries what is not in the transcript (streamed text, tools while they run, notices, files sent).
 * Telegram and this window are two doors into that one conversation. Any other session opens read-only.
 */

interface Agent { id: string; name: string; live: boolean }
interface LiveSession { id: string | null; model: { provider: string; id: string; name?: string }; thinkingLevel?: string }
interface Provider { id: string; title: string; models: { id: string; name?: string }[] }
type Link = "connecting" | "live" | "retrying" | "down" | "off";

const PAGE = 60;
let keySeq = 0;
const nextKey = () => `x${Date.now()}-${keySeq++}`;
// Opened as http://<NAS IP>, not a secure context: crypto.randomUUID() does not exist there, getRandomValues() does.
function newClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function readParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}

export interface ChatClientProps {
  initialEmbed?: boolean;
  initialAgent?: string | null;
  initialSession?: string | null;
  gatewayMode?: GatewayMode;
}

export function ChatClient({
  initialEmbed = false,
  initialAgent = null,
  initialSession = null,
  gatewayMode,
}: ChatClientProps) {
  const effectiveGatewayMode = gatewayMode ?? detectClientGatewayMode();
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.gateway = effectiveGatewayMode;
    }
  }, [effectiveGatewayMode]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState<string | null>(initialAgent);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [viewing, setViewing] = useState<string | null>(initialSession); // null: the live session
  const [view, setView] = useState<SessionView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [live, setLive] = useState<LiveSession | null>(null);
  const [running, setRunning] = useState(false);
  const [queued, setQueued] = useState(0);
  const [partial, setPartial] = useState("");
  const [liveTools, setLiveTools] = useState<string[]>([]);
  const [extras, setExtras] = useState<LiveExtra[]>([]);
  const [pending, setPending] = useState<PendingSend[]>([]);
  const [link, setLink] = useState<Link>("connecting");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [levels, setLevels] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);
  const [browserHint, setBrowserHint] = useState(false);
  const [quote, setQuote] = useState<string | null>(null);
  const [activeErrand, setActiveErrand] = useState<ActiveErrandStatus | null>(null);
  const [desktopViewer, setDesktopViewer] = useState<string>("");
  const [embed, setEmbed] = useState(initialEmbed);

  useEffect(() => {
    const paramEmbed = readParam("embed");
    if (paramEmbed !== null) setEmbed(paramEmbed === "1");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (confirmNew) setConfirmNew(false);
      else if (sideOpen) setSideOpen(false);
      else if (rightOpen) setRightOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmNew, sideOpen, rightOpen]);

  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<{ kind?: string; agent?: string; session?: string | null }>).detail;
      if (detail?.kind !== "chat") return;
      if (detail.agent) setAgentId(detail.agent);
      if ("session" in detail) setViewing(detail.session ?? null);
      setSideOpen(false);
    };
    window.addEventListener(CONSOLE_NAVIGATE_EVENT, onNav);
    return () => window.removeEventListener(CONSOLE_NAVIGATE_EVENT, onNav);
  }, []);

  const agent = agents.find((a) => a.id === agentId) ?? null;
  const sessionId = viewing ?? live?.id ?? null;
  const isLive = viewing === null || viewing === live?.id;

  const lastId = useRef(0);
  const sourceRef = useRef<EventSource | null>(null);
  const lastEventAt = useRef(Date.now());
  const retryDelay = useRef(1000);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const modelSelectRef = useRef<HTMLSelectElement>(null);
  const stick = useRef(true);
  const viewRef = useRef<SessionView | null>(null);
  viewRef.current = view;
  const activeTargetRef = useRef<{ agentId: string | null; sessionId: string | null }>({ agentId: null, sessionId: null });
  activeTargetRef.current = { agentId, sessionId };
  const loadViewRef = useRef<(mode?: "tail" | "earlier") => Promise<void>>(async () => {});
  const loadSessionsRef = useRef<() => Promise<void>>(async () => {});
  const refreshSoonRef = useRef<(reschedule?: boolean) => void>(() => {});
  const onEventRef = useRef<(event: Record<string, unknown> & { type: string; id?: number }) => void>(() => {});
  const connectRef = useRef<() => void>(() => {});
  const liveByAgentRef = useRef<Record<string, string | null>>({});
  const inFlightRef = useRef<Map<string, { agentId: string; sessionId: string | null; controller: AbortController }>>(new Map());

  const abortAgentRetries = useCallback((targetAgentId: string, nextSessionId: string | null | undefined, abortAllForAgent = false) => {
    for (const [id, entry] of inFlightRef.current) {
      if (entry.agentId !== targetAgentId) continue;
      if (abortAllForAgent || shouldAbortSessionRetry(entry.sessionId, nextSessionId)) {
        entry.controller.abort();
        inFlightRef.current.delete(id);
      }
    }
  }, []);

  // Agents, and the one from the address or the last visit.
  useEffect(() => {
    fetch("/api/agents", { cache: "no-store" }).then(async (res) => {
      if (res.status === 401) { window.location.href = withBase("/login?next=/chat"); return; }
      const list = (await res.json()).agents as Agent[];
      setAgents(list);
      const wanted = readParam("agent") ?? initialAgent ?? localStorage.getItem("console-agent");
      setAgentId(list.find((a) => a.id === wanted)?.id ?? list[0]?.id ?? null);
      setViewing(readParam("session") ?? initialSession);
    }).catch((error) => setLinkError(String(error)));
  }, [initialAgent, initialSession]);

  useEffect(() => {
    if (!agentId) return;
    localStorage.setItem("console-agent", agentId);
    const url = new URL(window.location.href);
    url.searchParams.set("agent", agentId);
    if (viewing) url.searchParams.set("session", viewing); else url.searchParams.delete("session");
    window.history.replaceState(null, "", url);
  }, [agentId, viewing]);

  const loadSessions = useCallback(async () => {
    if (!agentId) return;
    const reqAgent = agentId;
    const res = await fetch(`/api/sessions?agent=${encodeURIComponent(agentId)}${query ? `&q=${encodeURIComponent(query)}` : ""}`, { cache: "no-store" });
    if (res.ok && activeTargetRef.current.agentId === reqAgent) {
      setSessions((await res.json()).sessions);
      setSessionsLoaded(true);
    }
  }, [agentId, query]);
  loadSessionsRef.current = loadSessions;
  useEffect(() => {
    setSessionsLoaded(false);
    const timer = setTimeout(() => void loadSessions(), query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadSessions, query]);

  // The open session's transcript: the last page, or one more page before what is shown.
  const loadView = useCallback(async (mode: "tail" | "earlier" = "tail") => {
    if (!agentId || !sessionId) return;
    const reqAgent = agentId;
    const reqSession = sessionId;
    const current = viewRef.current;
    const earlier = mode === "earlier" && current && current.summary.id === sessionId;
    const params = earlier ? `before=${current.from}&limit=${PAGE}` : `limit=${Math.max(PAGE, current && current.summary.id === sessionId ? current.total - current.from : 0)}`;
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?agent=${encodeURIComponent(agentId)}&${params}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (activeTargetRef.current.agentId !== reqAgent || activeTargetRef.current.sessionId !== reqSession) return;
    if (!res.ok) { setViewError(data.error ?? `HTTP ${res.status}`); return; }
    setViewError(null);
    if (earlier) {
      const list = listRef.current;
      const before = list ? list.scrollHeight - list.scrollTop : 0;
      setView({ ...data, items: [...data.items, ...current.items] });
      requestAnimationFrame(() => { if (list) list.scrollTop = list.scrollHeight - before; });
    } else setView(data);
  }, [agentId, sessionId]);
  loadViewRef.current = loadView;

  useEffect(() => {
    setView(null);
    setViewError(null);
    stick.current = true;
    setShowScrollBottom(false);
    void loadView("tail");
  }, [agentId, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live answers land in the transcript a moment after the event: read it again, at most every 400 ms.
  const refreshSoon = useCallback((reschedule = false) => {
    if (refreshTimer.current) {
      if (!reschedule) return;
      clearTimeout(refreshTimer.current);
    }
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      void loadViewRef.current("tail");
      void loadSessionsRef.current();
    }, 400);
  }, []);
  refreshSoonRef.current = refreshSoon;

  // A sent message is shown until the transcript holds it.
  useEffect(() => {
    if (!agentId || !pending.some((p) => p.agentId === agentId)) return;
    const targetSessionId = view?.summary.id ?? live?.id ?? "";
    if (!targetSessionId) return;
    const said = view
      ? view.items.filter((i): i is Extract<TurnItem, { kind: "user" }> => i.kind === "user" && !i.system).map((i) => i.at).sort()
      : [];
    if (said.length === 0) return;
    setPending((prev) => reconcileLandedPending(prev, agentId, targetSessionId, said));
  }, [view, agentId, live?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const onEvent = useCallback((event: Record<string, unknown> & { type: string; id?: number }) => {
    lastEventAt.current = Date.now();
    if (typeof event.id === "number" && event.type !== "hello") lastId.current = event.id;
    const at = typeof event.at === "string" ? event.at : new Date().toISOString();
    switch (event.type) {
      case "hello": {
        const nextSession = event.session as LiveSession;
        const prevSessionId = agentId ? liveByAgentRef.current[agentId] : null;
        if (nextSession?.id && prevSessionId && nextSession.id !== prevSessionId) {
          setExtras([]);
        }
        setLive(nextSession);
        if (agentId) {
          liveByAgentRef.current[agentId] = nextSession?.id ?? null;
          if (nextSession?.id) {
            for (const entry of inFlightRef.current.values()) {
              if (entry.agentId === agentId && entry.sessionId == null) entry.sessionId = nextSession.id;
            }
            abortAgentRetries(agentId, nextSession.id);
            setPending((prev) => bindPendingToSession(prev, agentId, nextSession.id));
          }
        }
        setRunning(Boolean(event.running));
        setQueued(Number(event.queued ?? 0));
        setPartial(typeof event.partial === "string" ? event.partial : "");
        if (Array.isArray(event.cards)) {
          setExtras((prev) => mergeHistoryCards(prev, event.cards as ChatCard[], nextKey));
        }
        if ("errand" in event) setActiveErrand((event.errand as ActiveErrandStatus | null) ?? null);
        if (typeof event.desktopViewer === "string") setDesktopViewer(event.desktopViewer);
        break;
      }
      case "reset":
        setCompacting(false);
        refreshSoon(true);
        if (agentId) {
          const reqAgent = agentId;
          fetch(`/api/chat/history?agent=${encodeURIComponent(reqAgent)}&limit=1`, { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (!data || activeTargetRef.current.agentId !== reqAgent) return;
              if (Array.isArray(data.cards)) setExtras((prev) => mergeHistoryCards(prev, data.cards as ChatCard[], nextKey));
              if ("errand" in data) setActiveErrand((data.errand as ActiveErrandStatus | null) ?? null);
              if (typeof data.desktopViewer === "string") setDesktopViewer(data.desktopViewer);
            })
            .catch(() => {});
        }
        break;
      case "session": {
        const nextSession = event.session as LiveSession;
        const prevSessionId = agentId ? liveByAgentRef.current[agentId] : null;
        if (nextSession?.id && prevSessionId && nextSession.id !== prevSessionId) {
          setExtras([]);
          setActiveErrand(null);
        }
        setLive(nextSession);
        if (agentId) {
          liveByAgentRef.current[agentId] = nextSession?.id ?? null;
          if (nextSession?.id) abortAgentRetries(agentId, nextSession.id);
        }
        break;
      }
      case "status":
        setRunning(Boolean(event.running));
        setQueued(Number(event.queued ?? 0));
        if (!event.running) { setLiveTools([]); setPartial(""); setCompacting(false); refreshSoon(true); }
        break;
      case "user":
        refreshSoon(false);
        break;
      case "delta":
        setPartial((prev) => prev + String(event.text ?? ""));
        break;
      case "tool":
        if (/^agent_(browser|desktop|computer)$/.test(String(event.name ?? ""))) setBrowserHint(true);
        if (event.phase === "start") setLiveTools((prev) => [...prev, String(event.name)]);
        else refreshSoon(false);
        break;
      case "assistant":
        setPartial("");
        setLiveTools([]);
        refreshSoon(false);
        break;
      case "notice": {
        const noticeText = String(event.text ?? "");
        if (/正在压缩/.test(noticeText)) setCompacting(true);
        setExtras((prev) => [...prev, { key: nextKey(), at, kind: "notice", text: noticeText }]);
        break;
      }
      case "progress": {
        const key = `progress-${event.ref}`;
        setExtras((prev) => {
          const item: LiveExtra = { key, at: prev.find((x) => x.key === key)?.at ?? at, kind: "notice", text: String(event.text ?? ""), ref: String(event.ref) };
          return prev.some((x) => x.key === key) ? prev.map((x) => (x.key === key ? item : x)) : [...prev, item];
        });
        break;
      }
      case "file":
        setExtras((prev) => [...prev, { key: nextKey(), at, kind: "file", text: "",
          file: { kind: event.kind as "photo" | "document" | "voice", path: String(event.path), name: String(event.name ?? ""), caption: event.caption ? String(event.caption) : undefined } }]);
        break;
      case "card": {
        const card = event.card as ChatCard | undefined;
        if (!card?.cardId) break;
        setExtras((prev) => upsertCardExtra(prev, card, nextKey));
        if (card.kind === "errand") {
          const terminal = ["done", "failed", "cancelled", "stalled", "limit", "error"].includes(card.status);
          setActiveErrand(terminal ? null : {
            id: card.errandId, task: card.task, status: card.status, minutes: 0,
            steps: card.usage?.tools, calls: card.usage?.calls, cost: card.usage?.cost,
            maxUsd: card.usage?.maxUsd, maxSteps: card.usage?.maxSteps,
            usage: card.costLine ?? "",
          });
        }
        break;
      }
      case "card_update": {
        const cardId = String(event.cardId ?? "");
        const patch = (event.patch ?? {}) as Record<string, unknown>;
        if (!cardId) break;
        setExtras((prev) => patchCardExtra(prev, cardId, patch));
        if (cardId.startsWith("errand:")) {
          const status = typeof patch.status === "string" ? patch.status : undefined;
          const terminal = status ? ["done", "failed", "cancelled", "stalled", "limit", "error"].includes(status) : false;
          if (terminal) {
            setActiveErrand(null);
          } else {
            const u = patch.usage as { tools?: number; calls?: number; cost?: number; maxUsd?: number; maxSteps?: number } | undefined;
            setActiveErrand((prev) => prev ? {
              ...prev,
              ...(status ? { status } : {}),
              ...(u ? { steps: u.tools, calls: u.calls, cost: u.cost, maxUsd: u.maxUsd, maxSteps: u.maxSteps } : {}),
              ...(typeof patch.costLine === "string" ? { usage: patch.costLine } : {}),
            } : prev);
          }
        }
        break;
      }
    }
  }, [agentId, abortAgentRetries, refreshSoon]);
  onEventRef.current = onEvent;

  const connect = useCallback(() => {
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    sourceRef.current?.close();
    if (!agentId) return;
    const reqAgent = agentId;
    const source = new EventSource(withBase(`/api/chat/events?agent=${encodeURIComponent(agentId)}&since=${lastId.current}`));
    sourceRef.current = source;
    lastEventAt.current = Date.now();
    source.onopen = () => { setLink("live"); setLinkError(null); retryDelay.current = 1000; };
    source.onmessage = (message) => { try { onEventRef.current(JSON.parse(message.data)); } catch { /* not JSON */ } };
    source.addEventListener("ping", () => { lastEventAt.current = Date.now(); });
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        setLink("down");
        retryTimer.current = setTimeout(() => connectRef.current(), retryDelay.current);
        retryDelay.current = Math.min(retryDelay.current * 2, 15000);
        fetch(`/api/chat/history?agent=${encodeURIComponent(reqAgent)}&limit=1`, { cache: "no-store" })
          .then(async (res) => {
            if (res.status === 401) { window.location.href = withBase("/login?next=/chat"); return; }
            const data = await res.json();
            if (activeTargetRef.current.agentId === reqAgent) setLinkError(data.error ?? null);
          })
          .catch(() => { if (activeTargetRef.current.agentId === reqAgent) setLinkError("控制台连不上"); });
      } else setLink("retrying");
    };
  }, [agentId]);
  connectRef.current = connect;

  useEffect(() => {
    if (!agent) return;
    lastId.current = 0;
    setExtras([]);
    setActiveErrand(null);
    setCompacting(false);
    setConfirmNew(false);
    setDesktopViewer("");
    setBrowserHint(false);
    setPartial("");
    setLiveTools([]);
    if (!agent.live) { setLink("off"); setLive(null); sourceRef.current?.close(); return; }
    connectRef.current();
    const watchdog = setInterval(() => {
      if (sourceRef.current?.readyState === EventSource.OPEN && Date.now() - lastEventAt.current > 40000) { setLink("retrying"); connectRef.current(); }
    }, 5000);
    const wake = () => {
      if (document.visibilityState === "visible" && (!sourceRef.current || sourceRef.current.readyState === EventSource.CLOSED
        || Date.now() - lastEventAt.current > 20000)) { connectRef.current(); refreshSoonRef.current(true); }
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      sourceRef.current?.close();
      if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
      if (refreshTimer.current) { clearTimeout(refreshTimer.current); refreshTimer.current = null; }
    };
  }, [agent?.id, agent?.live]); // eslint-disable-line react-hooks/exhaustive-deps

  // The models the gateway loaded (first agent uses /api/manage/models; other live agents ask their gateway directly).
  useEffect(() => {
    if (!agent?.live) { setProviders([]); setLevels({}); return; }
    const url = agents[0]?.id === agent.id ? "/api/manage/models" : `/api/chat/models?agent=${encodeURIComponent(agent.id)}`;
    fetch(url, { cache: "no-store" }).then((res) => res.json()).then((data) => {
      setProviders(data.gateway?.providers ?? []);
      setLevels(data.gateway?.thinkingLevels ?? {});
    }).catch(() => {});
  }, [agent?.id, agent?.live, agents, live?.model.id]);

  // Follow new output while the reader is at the bottom; leave them alone when they scrolled up.
  useEffect(() => {
    const list = listRef.current;
    if (list && stick.current) list.scrollTop = list.scrollHeight;
  }, [view, partial, liveTools, extras, pending]);
  // Pictures load after the text and push it up: stay at the bottom while they do.
  useEffect(() => {
    const list = listRef.current;
    const inner = list?.firstElementChild;
    if (!list || !inner) return;
    const observer = new ResizeObserver(() => { if (stick.current) list.scrollTop = list.scrollHeight; });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  const post = useCallback(async (outgoing: Outgoing & { clientId: string; targetAgentId: string; targetSessionId: string | null }) => {
    const controller = new AbortController();
    inFlightRef.current.set(outgoing.clientId, {
      agentId: outgoing.targetAgentId,
      sessionId: outgoing.targetSessionId,
      controller,
    });
    const body = JSON.stringify({
      text: outgoing.text,
      clientId: outgoing.clientId,
      ...(outgoing.targetSessionId ? { sessionId: outgoing.targetSessionId } : {}),
      images: outgoing.images.map(({ data, mimeType }) => ({ data, mimeType })),
      files: outgoing.files.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
      voice: outgoing.voice,
    });
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const entry = inFlightRef.current.get(outgoing.clientId);
        const activeSid = liveByAgentRef.current[outgoing.targetAgentId];
        if (controller.signal.aborted || shouldAbortSessionRetry(entry?.sessionId ?? outgoing.targetSessionId, activeSid)) {
          throw new Error(SESSION_SWITCHED_ERROR);
        }
        let res: Response | null = null;
        try {
          res = await fetch(`/api/chat/send?agent=${encodeURIComponent(outgoing.targetAgentId)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            signal: controller.signal,
          });
        } catch {
          if (controller.signal.aborted) throw new Error(SESSION_SWITCHED_ERROR);
        }
        if (controller.signal.aborted) throw new Error(SESSION_SWITCHED_ERROR);
        if (res?.ok) return;
        if (res && res.status < 500) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
        const delay = Math.min(1000 * 2 ** attempt, 10000);
        await new Promise<void>((resolve, reject) => {
          if (controller.signal.aborted) { reject(new Error(SESSION_SWITCHED_ERROR)); return; }
          const onAbort = () => { clearTimeout(timer); reject(new Error(SESSION_SWITCHED_ERROR)); };
          const timer = setTimeout(() => {
            controller.signal.removeEventListener("abort", onAbort);
            resolve();
          }, delay);
          controller.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      throw new Error("发送失败");
    } finally {
      if (inFlightRef.current.get(outgoing.clientId)?.controller === controller) {
        inFlightRef.current.delete(outgoing.clientId);
      }
    }
  }, []);

  const sendOutgoing = useCallback((outgoing: Outgoing, clientId = newClientId(), targetAgentId = agentId, targetSessionId = sessionId) => {
    if (!targetAgentId) return;
    setPending((prev) => [...prev.filter((p) => p.clientId !== clientId),
      { clientId, agentId: targetAgentId, sessionId: targetSessionId, text: outgoing.text, images: outgoing.images.map((i) => i.preview), state: "sending", at: new Date().toISOString(),
        note: [...outgoing.files.map((f) => `📎 ${f.name}`), ...(outgoing.voice ? [`🎤 语音 ${Math.round(outgoing.voice.duration)} 秒`] : [])].join(" · ") || undefined,
        outgoing }]);
    stick.current = true;
    post({ ...outgoing, clientId, targetAgentId, targetSessionId }).catch((err) => {
      const error = err instanceof Error && err.message !== "发送失败" ? err.message : undefined;
      setPending((prev) => prev.map((p) => (p.clientId === clientId ? { ...p, state: "failed", error } : p)));
    });
  }, [agentId, sessionId, post]);

  const action = useCallback(async (name: string, body: object = {}) => {
    if (!agentId) return;
    setBusy(name);
    if (name === "new") abortAgentRetries(agentId, null, true);
    try {
      const res = await fetch(`/api/chat/${name}?agent=${encodeURIComponent(agentId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (name === "new") {
        const nextSession = data.session as LiveSession;
        liveByAgentRef.current[agentId] = nextSession?.id ?? null;
        if (nextSession?.id) abortAgentRetries(agentId, nextSession.id);
        setPending((prev) => sealUnboundPending(prev, agentId));
        setLive(nextSession);
        setViewing(null);
        setExtras([]);
        setActiveErrand(null);
        void loadSessions();
      }
    } catch (error) {
      setExtras((prev) => [...prev, { key: nextKey(), at: new Date().toISOString(), kind: "notice", text: `操作失败：${error instanceof Error ? error.message : String(error)}` }]);
    } finally {
      setBusy(null);
    }
  }, [agentId, abortAgentRetries, loadSessions]);

  const compactSession = useCallback(async (instructions?: string) => {
    if (!agentId || compacting) return;
    setCompacting(true);
    setBusy("compact");
    try {
      const res = await fetch(withBase(`/api/chat/compact?agent=${encodeURIComponent(agentId)}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(instructions ? { instructions } : {}),
          ...(sessionId ? { sessionId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; summary?: string };
      if (!res.ok || data.ok === false) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setExtras((prev) => [...prev, { key: nextKey(), at: new Date().toISOString(), kind: "notice", text: "上下文压缩完成，已刷新会话记录。" }]);
      await Promise.all([loadViewRef.current("tail"), loadSessionsRef.current()]);
    } catch (error) {
      setExtras((prev) => [...prev, { key: nextKey(), at: new Date().toISOString(), kind: "notice", text: `压缩失败：${error instanceof Error ? error.message : String(error)}` }]);
    } finally {
      setCompacting(false);
      setBusy(null);
    }
  }, [agentId, sessionId, compacting]);

  const scrollToBottom = useCallback(() => {
    stick.current = true;
    setShowScrollBottom(false);
    const el = listRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const handleSlashCommand = useCallback((cmdName: string, args: string) => {
    const now = new Date().toISOString();
    switch (cmdName) {
      case "/compact":
        void compactSession(args || undefined);
        return;
      case "/new":
        setConfirmNew(true);
        return;
      case "/stop":
        void action("stop");
        return;
      case "/model":
        if (modelSelectRef.current) {
          modelSelectRef.current.focus();
        } else {
          setExtras((prev) => [...prev, { key: nextKey(), at: now, kind: "notice", text: live ? `当前模型：${live.model.provider}/${live.model.id}` : "当前暂无可用模型列表" }]);
        }
        return;
      case "/status": {
        const parts = [
          `身份：${agent?.name ?? agentId ?? "—"}`,
          `连接：${{ live: "在线", down: "断开", connecting: "连接中", retrying: "重连中", off: "只读" }[link]}`,
          live ? `模型：${live.model.provider}/${live.model.id}` : null,
          live?.thinkingLevel ? `思考：${levels[live.thinkingLevel] ?? live.thinkingLevel}` : null,
          view?.contextTokens != null ? `上下文：${tok(view.contextTokens)}` : null,
          queued > 0 ? `排队：${queued} 条` : null,
        ].filter(Boolean);
        setExtras((prev) => [...prev, { key: nextKey(), at: now, kind: "notice", text: parts.join(" · ") }]);
        return;
      }
      case "/clear":
        setExtras((prev) => prev.filter((item) => item.kind !== "notice"));
        return;
    }
  }, [compactSession, action, agent?.name, agentId, link, live, levels, view?.contextTokens, queued]);

  const onCardAction = useCallback(async (cardId: string, cardAction: string): Promise<{ ok: boolean; error?: string }> => {
    if (!agentId) return { ok: false, error: "未选定身份" };
    try {
      const res = await fetch(`/api/chat/card-action?agent=${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId, action: cardAction }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; status?: string; resolvedBy?: string };
      if (!res.ok || data.ok === false) {
        if (res.status === 409 && data.status) {
          setExtras((prev) => patchCardExtra(prev, cardId, { status: data.status }));
        }
        return { ok: false, error: data.error ?? `HTTP ${res.status}` };
      }
      const nextStatus = data.status ?? (
        cardAction === "approve" ? "approved"
          : cardAction === "confirm" ? "confirmed"
          : cardAction === "deny" ? "denied"
          : cardAction === "enter" ? "active"
          : cardAction === "decline" ? "declined"
          : cardAction === "exit" ? "exited"
          : cardAction === "stop" || cardAction === "cancel" ? "cancelled"
          : cardAction === "skip" ? "skipped"
          : cardAction === "done" ? "done" : undefined
      );
      if (nextStatus) {
        setExtras((prev) => patchCardExtra(prev, cardId, { status: nextStatus, resolvedBy: "web", resolvedAt: new Date().toISOString() }));
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }, [agentId]);

  const onSecretFulfilled = useCallback((cardId: string, patch: { status: string; tail?: string; saved?: boolean; label?: string }) => {
    setExtras((prev) => patchCardExtra(prev, cardId, { ...patch, resolvedAt: new Date().toISOString() }));
  }, []);

  const ctx = useMemo(() => ({
    agent: agentId ?? "",
    agentName: agent?.name ?? "Primary Agent",
    sessionId: sessionId ?? "",
    embed,
    onQuote: (text: string) => setQuote(text),
    onCardAction: isLive ? onCardAction : undefined,
    onSecretFulfilled: isLive ? onSecretFulfilled : undefined,
    onOpenSidePanel: isLive ? () => setRightOpen(true) : undefined,
  }), [agentId, agent?.name, sessionId, embed, isLive, onCardAction, onSecretFulfilled]);

  const modelValue = live ? `${live.model.provider}\n${live.model.id}` : "";
  const hasModel = providers.some((p) => p.models.some((m) => `${p.id}\n${m.id}` === modelValue));
  const dot = link === "live" ? "bg-[var(--pb-ok)]" : link === "down" ? "bg-[var(--pb-bad)]" : link === "off" ? "bg-[var(--pb-line)]" : "animate-pulse bg-[var(--pb-warn)]";
  const linkLabel = { live: "在线", down: "断开，重连中", connecting: "连接中", retrying: "重连中", off: "只读" }[link];
  const name = agent?.name ?? "";

  const topOffset = embed ? "0px" : PANEL_HUB_HEIGHT;
  const currentPending = visiblePending(pending, agentId, sessionId, live?.id ?? null);
  const hasTranscriptContent = Boolean(view) || (isLive && (extras.length > 0 || currentPending.length > 0));
  const noSessions = sessionsLoaded && sessions.length === 0 && !query;

  return (
    <>
      {!embed && <PanelHub active="chat" gatewayMode={effectiveGatewayMode} />}
      <div className="flex text-[var(--pb-ink)]" style={{ height: embed ? "100dvh" : `calc(100dvh - ${PANEL_HUB_HEIGHT})` }}>
        <aside className={`${sideOpen ? "fixed inset-y-0 left-0 z-30 flex" : "hidden"} w-72 shrink-0 flex-col border-r border-[var(--pb-line)] bg-[var(--pb-panel)] md:static md:flex`}
          style={sideOpen ? { top: topOffset } : undefined}>
          <SessionList agents={agents} agentId={agentId} onAgent={(id) => { setAgentId(id); setViewing(null); setQuery(""); }}
            sessions={sessions} liveId={live?.id ?? null} openId={sessionId} query={query} onQuery={setQuery}
            onOpen={(id) => { setViewing(id === live?.id ? null : id); setSideOpen(false); }}
            onDeleted={(id) => { if (id === viewing) setViewing(null); void loadSessions(); }} />
        </aside>
        {sideOpen && <button type="button" aria-label="关闭会话列表" className="fixed inset-0 z-20 bg-black/30 md:hidden" style={{ top: topOffset }} onClick={() => setSideOpen(false)} />}

        <main className="flex min-w-0 flex-1 flex-col bg-[var(--pb-bg)]">
          <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-[var(--pb-line)] px-2 py-1 sm:flex-nowrap sm:gap-2 sm:px-3 sm:py-0">
            <button
              type="button"
              aria-label="会话列表"
              className="inline-flex h-10 w-10 min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg text-lg hover:bg-[var(--pb-hover)] md:hidden"
              onClick={() => setSideOpen(true)}
            >
              ☰
            </button>
            <h1 className="flex shrink-0 items-center gap-1.5 font-semibold">
              {agentId && (
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: agentAccentColor(agentId) }}
                  aria-hidden="true"
                />
              )}
              {name}
            </h1>
            <span className="flex shrink-0 items-center gap-1 text-xs text-[var(--pb-muted)]" title={linkError ?? undefined}>
              <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />{linkLabel}
            </span>
            {view?.contextTokens != null && <span className="hidden shrink-0 text-xs text-[var(--pb-muted)] sm:inline" title="最后一次回答时的上下文大小">上下文 {tok(view.contextTokens)}</span>}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 sm:flex-nowrap">
              {isLive && providers.length > 0 && (
                <select ref={modelSelectRef} aria-label="模型" value={hasModel ? modelValue : ""} disabled={busy !== null}
                  onChange={(e) => { const [provider, id] = e.target.value.split("\n"); void action("model", { provider, id }); }}
                  className="min-w-0 max-w-[8.5rem] truncate rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-1 py-1 text-xs sm:max-w-[14rem]">
                  {!hasModel && <option value="">{live?.model.id ?? "模型"}</option>}
                  {providers.map((p) => (
                    <optgroup key={p.id} label={p.title}>
                      {p.models.map((m) => <option key={m.id} value={`${p.id}\n${m.id}`}>{m.name || m.id}</option>)}
                    </optgroup>
                  ))}
                </select>
              )}
              {isLive && Object.keys(levels).length > 0 && (
                <select aria-label="思考等级" value={live?.thinkingLevel ?? ""} disabled={busy !== null}
                  onChange={(e) => void action("thinking", { level: e.target.value })}
                  className="min-w-0 max-w-[5.25rem] shrink-0 rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-1 py-1 text-xs sm:max-w-none">
                  {Object.entries(levels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              )}
              {isLive && agent?.live && (
                <button
                  type="button"
                  disabled={busy !== null || compacting}
                  onClick={() => void compactSession()}
                  title="压缩当前会话上下文"
                  className="shrink-0 rounded border border-[var(--pb-line)] px-2 py-1 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
                >
                  {compacting ? "压缩中…" : "压缩"}
                </button>
              )}
              {agent?.live && (
                <button type="button" disabled={busy !== null} onClick={() => setConfirmNew(true)}
                  className="shrink-0 rounded border border-[var(--pb-line)] px-2 py-1 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40">新会话</button>
              )}
              {isLive && agent?.live && (
                <button
                  type="button"
                  onClick={() => setRightOpen((v) => !v)}
                  aria-expanded={rightOpen}
                  title="打开或收起实时浏览器与直接输入面板"
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-xs ${
                    rightOpen
                      ? "border-[var(--pb-ink)] bg-[var(--pb-ink)] text-[var(--pb-panel)]"
                      : activeErrand || browserHint || desktopViewer
                        ? "border-[var(--pb-ink)] text-[var(--pb-ink)] hover:bg-[var(--pb-hover)]"
                        : "border-[var(--pb-line)] text-[var(--pb-muted)] hover:bg-[var(--pb-hover)]"
                  }`}
                >
                  {(activeErrand || browserHint) && (
                    <span className={`h-1.5 w-1.5 rounded-full ${activeErrand ? "animate-pulse bg-[var(--pb-ok)]" : "bg-[var(--pb-warn)]"}`} />
                  )}
                  <span className="hidden sm:inline">{activeErrand ? "差事 · 实时" : browserHint ? "浏览器" : "实时"}</span>
                  <span className="sm:hidden">画面</span>
                </button>
              )}
              {!embed && <LogoutButton variant="header" gatewayMode={effectiveGatewayMode} />}
            </div>
          </header>
          {compacting && (
            <div role="status" aria-live="polite" className="shrink-0 border-b border-[var(--pb-line)] bg-[var(--pb-panel)] px-3 py-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--pb-ink)]">正在压缩会话上下文，整理历史摘要…</span>
                <span className="text-[var(--pb-muted)]">请稍候</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--pb-hover)]">
                <div className="h-full w-2/3 animate-pulse rounded-full bg-[var(--pb-accent)]" />
              </div>
            </div>
          )}
          {linkError && link === "down" && <p className="shrink-0 bg-[color-mix(in_srgb,var(--pb-bad)_10%,transparent)] px-3 py-1 text-xs text-[var(--pb-bad)]">{linkError}</p>}

          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
              onScroll={(e) => {
                const el = e.currentTarget;
                const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
                stick.current = dist < 80;
                setShowScrollBottom(dist > 160);
              }}>
              <div className="mx-auto flex max-w-3xl flex-col gap-3">
              {view && view.from > 0 && (
                <button type="button" onClick={() => void loadView("earlier")} className="self-center text-xs text-[var(--pb-accent)] underline">
                  再往前看（还有 {view.from} 条）
                </button>
              )}
              {!sessionId && agent && !agent.live && (
                <p className="self-center text-sm text-[var(--pb-muted)]">
                  {noSessions ? "暂无历史会话记录。" : "从左边选一个会话。"}
                </p>
              )}
              {!sessionId && agent?.live && link === "live" && !hasTranscriptContent && !viewError && noSessions && (
                <p className="self-center text-sm text-[var(--pb-muted)]">暂无会话，直接在下方发消息开始对话。</p>
              )}
              {viewError && <p className="self-center text-sm text-[var(--pb-bad)]">读不出会话：{viewError}</p>}
              {sessionId && !view && !viewError && !hasTranscriptContent && <p className="self-center text-sm text-[var(--pb-muted)]">加载中…</p>}
              {hasTranscriptContent && (
                <Transcript items={view?.items ?? []} extras={isLive ? extras : []}
                  pending={currentPending} ctx={ctx}
                  canRetry={(send) => canRetryPending(send, agentId, isLive, live?.id ?? null)}
                  onRetry={(send) => {
                    if (canRetryPending(send, agentId, isLive, live?.id ?? null)) {
                      sendOutgoing(send.outgoing, send.clientId, send.agentId, send.sessionId ?? sessionId);
                    }
                  }} />
              )}
              {isLive && (partial || liveTools.length > 0) && (
                <div className={visiblePartial(partial)
                  ? "max-w-[94%] self-start rounded-2xl rounded-bl-sm bg-[var(--pb-panel)] px-3 py-2"
                  : "max-w-[94%] self-start px-1 py-0.5"}>
                  {liveTools.length > 0 && (
                    <div className="mb-1 flex flex-wrap gap-1">
                      {liveTools.length > 6 && (
                        <span className="text-[11px] text-[var(--pb-muted)]">+{liveTools.length - 6} 步更早操作</span>
                      )}
                      {liveTools.slice(-6).map((tool, i) => (
                        <span key={i} className="animate-pulse rounded bg-[var(--pb-hover)] px-1.5 font-mono text-[11px] text-[var(--pb-muted)]">{tool}</span>
                      ))}
                    </div>
                  )}
                  {visiblePartial(partial) && <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{visiblePartial(partial)}</p>}
                </div>
              )}
              {isLive && running && !partial && liveTools.length === 0 && <p className="self-start text-sm text-[var(--pb-muted)]">{name}在想…</p>}
              </div>
            </div>
            {showScrollBottom && (
              <button
                type="button"
                onClick={scrollToBottom}
                aria-label="回到最新"
                className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-[var(--pb-line)] bg-[var(--pb-panel)] px-3.5 py-1.5 text-xs font-medium text-[var(--pb-ink)] shadow-md hover:bg-[var(--pb-hover)]"
              >
                ↓ 回到最新
              </button>
            )}
          </div>

          {isLive && agent?.live ? (
            <Composer key={agentId} draftKey={`console-draft-${agentId}`} placeholder={`和${name}说…`} running={running} queued={queued}
              quote={quote} onQuoteUsed={() => setQuote(null)}
              onSend={(outgoing) => sendOutgoing(outgoing)} onStop={() => void action("stop")} stopping={busy === "stop"}
              onCommand={handleSlashCommand} />
          ) : (
            <footer className="shrink-0 border-t border-[var(--pb-line)] px-3 py-2 text-center text-sm text-[var(--pb-muted)]">
              {agent?.live ? <>这是旧会话，只能看。<button type="button" className="text-[var(--pb-accent)] underline" onClick={() => setViewing(null)}>回到当前会话</button></>
                : `${name}还没接入局域网通道，只能看记录。`}
            </footer>
          )}
        </main>
        {isLive && agent?.live && (
          <RightSidePanel
            open={rightOpen}
            onClose={() => setRightOpen(false)}
            agentId={agentId}
            agentName={agent?.name}
            desktopViewer={desktopViewer}
            errand={activeErrand}
            onBrowserOpenChange={setBrowserHint}
            embed={embed}
          />
        )}
      </div>
      {confirmNew && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setConfirmNew(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="确认开启新会话"
            className="w-full max-w-sm rounded-xl border border-[var(--pb-line)] bg-[var(--pb-panel)] p-4 text-[var(--pb-ink)] shadow-lg"
          >
            <h2 className="text-sm font-semibold">开启新会话？</h2>
            <p className="mt-1.5 text-xs text-[var(--pb-muted)]">
              将清空当前对话上下文并开始新会话（旧记录仍保存在左侧会话列表中）。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmNew(false)}
                className="min-h-9 rounded border border-[var(--pb-line)] px-3 text-xs hover:bg-[var(--pb-hover)] disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  setConfirmNew(false);
                  void action("new");
                }}
                className="min-h-9 rounded bg-[var(--pb-accent)] px-3 text-xs font-medium text-[var(--pb-accent-ink)] disabled:opacity-40"
              >
                确认新会话
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
