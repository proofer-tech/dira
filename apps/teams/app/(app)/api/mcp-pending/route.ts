/** MCP 연결 요청 대기 - Electron main이 시스템 알림용으로 묻는 창구다(P584-5, `/api/awaiting`과 같은 성격).
 *  판정은 `lib/tunnel.ts`의 `listPending` 하나다. 알림 글자는 main이 언어를 모르므로 여기서 완성해 준다(ko-en). */
import { t } from "@/lib/i18n";
import { readLanguage } from "@/lib/projects";
import { listPending } from "@/lib/tunnel";

export async function GET() {
  const locale = await readLanguage();
  return Response.json(
    listPending().map((c) => ({ id: c.id, title: `${t(locale, c.kind === "guest" ? "notify.guest.title" : "notify.mcp.title")} - ${c.clientName} (${c.confirm})` })),
  );
}
