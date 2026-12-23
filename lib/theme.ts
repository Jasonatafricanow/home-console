export type ThemeMode = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "homehub-theme";
export const THEME_CHANGE_EVENT = "homehub-theme-change";

export const THEME_LABELS: Record<ThemeMode, string> = {
  system: "跟随系统",
  light: "暖纸浅色",
  dark: "暖墨深色",
};

export function parseThemeMode(raw: string | null | undefined): ThemeMode | null {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "light" || clean === "dark" || clean === "system") return clean;
  return null;
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
  if (current === "system") return "light";
  if (current === "light") return "dark";
  return "system";
}

export function resolveEffectiveTheme(
  queryTheme: string | null | undefined,
  storedTheme: string | null | undefined,
): { mode: ThemeMode; dataTheme: "light" | "dark" | null; forcedByQuery: boolean } {
  const forced = parseThemeMode(queryTheme);
  if (forced === "light" || forced === "dark") {
    return { mode: forced, dataTheme: forced, forcedByQuery: true };
  }
  const saved = parseThemeMode(storedTheme) ?? "system";
  return {
    mode: saved,
    dataTheme: saved === "system" ? null : saved,
    forcedByQuery: false,
  };
}

export function readStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const query = new URLSearchParams(window.location.search).get("theme");
    const resolved = resolveEffectiveTheme(query, window.localStorage.getItem(THEME_STORAGE_KEY));
    return resolved.mode;
  } catch {
    return "system";
  }
}

export function applyThemeMode(mode: ThemeMode, persist = true): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.setAttribute("data-theme", mode);
    root.style.colorScheme = mode;
  } else {
    root.removeAttribute("data-theme");
    root.style.colorScheme = "light dark";
  }
  if (persist && typeof window !== "undefined") {
    try {
      if (mode === "system") window.localStorage.removeItem(THEME_STORAGE_KEY);
      else window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // ignore storage failures in private mode
    }
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: mode }));
  }
}

/**
 * Blocking inline script run in <head> before paint to prevent theme flash.
 * Honors `?theme=light|dark` (WebView embed sync) first without clobbering manual localStorage preference.
 */
export function themeInitScript(): string {
  return `(function(){try{var p=new URLSearchParams(location.search).get("theme");var q=p==="light"||p==="dark"?p:"";var s=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});var m=q||(s==="light"||s==="dark"?s:"");var r=document.documentElement;if(m){r.setAttribute("data-theme",m);r.style.colorScheme=m;}else{r.removeAttribute("data-theme");}}catch(e){}})();`;
}
