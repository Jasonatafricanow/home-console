export type ToastTone = "info" | "ok" | "warn" | "bad";

export interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
}

export const TOAST_EVENT = "homehub-toast";

let nextToastId = 1;

export function showToast(text: string, tone: ToastTone = "info"): void {
  const clean = text.trim();
  if (!clean || typeof window === "undefined") return;
  const detail: ToastItem = {
    id: nextToastId++,
    text: clean,
    tone,
  };
  window.dispatchEvent(new CustomEvent<ToastItem>(TOAST_EVENT, { detail }));
}
