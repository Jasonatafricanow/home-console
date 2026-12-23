/**
 * What the person sees of a message, as the gateway sends it to Telegram.
 *
 * An answer carries hidden blocks for the gateway: <memory> and <state> (memory-flow.mjs) and <mr_ir>
 * (mind-runtime.mjs). A closed block goes wherever it sits; an unclosed one only when its tag starts a line,
 * so a mention of "<memory>" in prose does not swallow the rest. Same rules as the gateway's stripMemoryBlocks.
 *
 * Messages the system puts in the user's place ("[系统：…]", errand reports) end with instructions for the
 * model ("这条已经直接发给用户了，你不用复述…"); the person only needs what happened.
 */

const HIDDEN_CLOSED = /<(memory|state|mr_ir)>[\s\S]*?<\/\1>/gi;
const HIDDEN_UNCLOSED = /(^|\n)[ \t]*<(memory|state|mr_ir)>[\s\S]*$/i;

export function visibleAnswer(text: string): string {
  let rest = String(text ?? "").replace(HIDDEN_CLOSED, "");
  const open = rest.match(HIDDEN_UNCLOSED);
  if (open && open.index !== undefined) rest = rest.slice(0, open.index + open[1].length);
  return rest.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** While an answer streams, a block may be open with no closing tag yet: hide from any opening tag on. */
export function visiblePartial(text: string): string {
  const rest = String(text ?? "").replace(HIDDEN_CLOSED, "");
  const open = rest.search(/<(memory|state|mr_ir)>/i);
  return (open >= 0 ? rest.slice(0, open) : rest).trimEnd();
}

const SYSTEM_PREFIX = /^\[系统：/;
// Lines addressed to the model, not to the person.
const FOR_THE_MODEL = [
  /^这条已经直接发给用户了/,
  /^用你自己的话/,
  /^用户回答或处理完后/,
];

/** A message the system wrote in the user's place, or null for one the person wrote. */
export function systemMessage(text: string): string | null {
  if (!SYSTEM_PREFIX.test(text)) return null;
  const body = text.replace(SYSTEM_PREFIX, "").replace(/\]\s*$/, "");
  return body.split("\n").filter((line) => !FOR_THE_MODEL.some((re) => re.test(line.trim()))).join("\n").trim();
}
