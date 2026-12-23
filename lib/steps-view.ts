import type { StepPart } from "@/lib/session-types";

export const LIVE_WINDOW = 6;

export interface StepsSummary {
  live: boolean;
  toolsCount: number;
  failedCount: number;
  hasThought: boolean;
  totalMs: number;
  hasDuration: boolean;
  summaryText: string;
}

export function formatStepSecs(ms?: number): string {
  if (ms == null) return "";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function unwrapToolCall(part: Extract<StepPart, { kind: "tool" }>): { name: string; args: unknown } {
  const args = part.args as { name?: unknown; arguments?: unknown } | null;
  if (part.name === "mcp_call" && args && typeof args.name === "string") {
    return { name: args.name, args: args.arguments ?? {} };
  }
  return { name: part.name, args: part.args };
}

export function summarizeSteps(parts: StepPart[]): StepsSummary {
  const tools = parts.filter((p): p is Extract<StepPart, { kind: "tool" }> => p.kind === "tool");
  const hasThought = parts.some((p) => p.kind === "thinking");
  const failedCount = tools.filter((t) => t.result?.isError).length;
  const live = tools.some((t) => !t.result);
  let totalMs = 0;
  let hasDuration = false;
  for (const tool of tools) {
    if (tool.result?.durationMs != null) {
      totalMs += tool.result.durationMs;
      hasDuration = true;
    }
  }
  const bits: string[] = [];
  if (tools.length > 0) {
    bits.push(live ? `执行中 · ${tools.length} 个工具` : `完成 · ${tools.length} 个工具`);
  } else if (hasThought) {
    bits.push(live ? "思考中" : "思考完成");
  }
  if (!live && hasDuration) bits.push(formatStepSecs(totalMs));
  if (failedCount > 0) bits.push(`${failedCount} 个出错`);
  return {
    live,
    toolsCount: tools.length,
    failedCount,
    hasThought,
    totalMs,
    hasDuration,
    summaryText: bits.join(" · ") || "执行完成",
  };
}

export function sliceLiveSteps(
  parts: StepPart[],
  { live, showAll = false, windowSize = LIVE_WINDOW }: { live: boolean; showAll?: boolean; windowSize?: number },
): { visible: StepPart[]; hiddenCount: number } {
  if (!live || showAll || parts.length <= windowSize) {
    return { visible: parts, hiddenCount: 0 };
  }
  return {
    visible: parts.slice(-windowSize),
    hiddenCount: parts.length - windowSize,
  };
}
