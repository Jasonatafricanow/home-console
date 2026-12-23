export interface SlashCommand {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly takesArgs?: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "/compact", label: "压缩上下文", description: "整理并压缩当前会话历史（可附带保留要求）", takesArgs: true },
  { name: "/new", label: "新会话", description: "清空当前上下文并开始新会话" },
  { name: "/stop", label: "停止回复", description: "中止正在进行的生成" },
  { name: "/status", label: "查看状态", description: "显示在线状态、当前模型、思考等级与上下文用量" },
  { name: "/model", label: "切换模型", description: "聚焦顶部模型选择器" },
  { name: "/clear", label: "清空草稿", description: "清空输入框草稿与临时提示消息" },
] as const;

/**
 * Returns matching slash commands when the user is typing a leading `/` command token
 * (single line, before any space). Returns an empty array otherwise.
 */
export function matchSlashCommands(draft: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  if (!draft.startsWith("/") || /[\s\r\n]/.test(draft)) return [];
  const lower = draft.toLowerCase();
  const keyword = lower.slice(1);
  if (!keyword) return [...commands];
  return commands.filter(
    (cmd) =>
      cmd.name.toLowerCase().startsWith(lower)
      || cmd.name.toLowerCase().includes(keyword)
      || cmd.label.toLowerCase().includes(keyword)
      || cmd.description.toLowerCase().includes(keyword),
  );
}

/**
 * Parses a submitted message if it starts with a known slash command (e.g. `/compact 保留结论`).
 * Returns null for normal messages or unknown `/...` strings so they pass through to the model.
 */
export function parseSlashCommand(
  text: string,
  commands: readonly SlashCommand[] = SLASH_COMMANDS,
): { command: SlashCommand; args: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^(\/[a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const token = match[1].toLowerCase();
  const found = commands.find((cmd) => cmd.name.toLowerCase() === token);
  if (!found) return null;
  return { command: found, args: (match[2] ?? "").trim() };
}
