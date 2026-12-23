import { NextResponse } from "next/server";
import { mihomo } from "@/lib/network-console";
import {
  DraftError, applyDraft, configFile, listBackups, maskYaml, prepareDraft, readBackup, readCurrent, sha256, unmaskYaml,
} from "@/lib/mihomo-config";
import { fetchSubscription, mergeNodes, parseNodes } from "@/lib/mihomo-import";

export const dynamic = "force-dynamic";
const noStore = { headers: { "Cache-Control": "no-store" } };

// GET - config.yaml masked (secrets as <hidden:…>), its hash and the backups.
export async function GET() {
  if (!configFile()) return NextResponse.json({ error: "未配置 mihomo 配置文件路径" }, { status: 404, ...noStore });
  try {
    const text = readCurrent();
    return NextResponse.json({ text: maskYaml(text).text, hash: sha256(text), backups: listBackups() }, noStore);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500, ...noStore });
  }
}

// POST { action: "prepare", text }              a hand-edited config (masked placeholders allowed)
//      { action: "prepareRestore", backup }     go back to a backup
//      { action: "prepareImport", input?, url?, group }  nodes or a subscription, merged into group
//      { action: "apply", id, acknowledge? }    apply a prepared draft: mihomo first, then the file
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  if (!configFile()) return NextResponse.json({ error: "未配置 mihomo 配置文件路径" }, { status: 404 });
  try {
    switch (body.action) {
      case "prepare": {
        const current = readCurrent();
        const text = unmaskYaml(String(body.text ?? ""), maskYaml(current).secrets);
        return NextResponse.json(prepareDraft(text, "手动修改"));
      }
      case "prepareRestore": {
        const name = String(body.backup ?? "");
        return NextResponse.json(prepareDraft(readBackup(name), `恢复 ${name}`));
      }
      case "prepareImport": {
        const input = body.url ? await fetchSubscription(String(body.url)) : String(body.input ?? "");
        const parsed = parseNodes(input);
        if (!parsed.nodes.length) return NextResponse.json({ error: parsed.errors.join("；") || "没有解析出节点" }, { status: 400 });
        const merged = mergeNodes(readCurrent(), parsed.nodes, String(body.group ?? ""));
        const prepared = merged.added.length ? prepareDraft(merged.text, `导入 ${merged.added.length} 个节点`) : null;
        return NextResponse.json({
          ...(prepared ?? { id: null, label: "没有新节点", errors: [], warnings: [], diff: [], unchanged: true }),
          added: merged.added, skipped: merged.skipped, notes: [...merged.notes, ...parsed.errors],
        });
      }
      case "apply": {
        const result = await applyDraft(String(body.id ?? ""), body.acknowledge === true, { call: mihomo });
        return NextResponse.json(result, { status: result.ok ? 200 : 502 });
      }
      default:
        return NextResponse.json({ error: "未知操作" }, { status: 400 });
    }
  } catch (error) {
    const status = error instanceof DraftError ? error.status : 400;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}
