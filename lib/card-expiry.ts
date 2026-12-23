/** Helpers for interactive card expiry countdowns (ApprovalCard, WorkBenchConfirmCard). */

export function parseExpiresAt(expiresAt?: string): number | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) ? ms : null;
}

export function isExpiredAt(expiresAt: string | undefined, nowMs = Date.now()): boolean {
  const target = parseExpiresAt(expiresAt);
  return target !== null && nowMs >= target;
}

export function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return "已过期";
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `剩 ${hours} 小时 ${remMins} 分`;
  }
  if (mins > 0) return `剩 ${mins} 分 ${String(secs).padStart(2, "0")} 秒`;
  return `剩 ${secs} 秒`;
}
