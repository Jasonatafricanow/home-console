const AGENT_PALETTE: Record<string, string> = {
  primary: "#2563EB",
  assistant: "#7C3AED",
  work: "#0D9488",
};

const FALLBACK_COLORS = ["#2563EB", "#7C3AED", "#0D9488", "#D97706", "#DB2777"];

/** Deterministic identity dot color per agent; UI stays monochrome except statuses & agent badges. */
export function agentAccentColor(agentId: string): string {
  const key = agentId.trim().toLowerCase();
  if (!key) return FALLBACK_COLORS[0];
  if (AGENT_PALETTE[key]) return AGENT_PALETTE[key];
  for (const [known, color] of Object.entries(AGENT_PALETTE)) {
    if (key.includes(known)) return color;
  }
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}
