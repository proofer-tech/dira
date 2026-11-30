/** 워커 공유 연결 요청 대기 - Electron main이 시스템 알림용으로 묻는 창구다(P585-7, `/api/mcp-pending`과 같은 성격).
 *  판정은 `lib/share.ts`의 `listPendingCards` 하나다. 글자(ko-en)는 main이 언어를 모르므로 여기서 완성한다.
 *  `project`는 알림을 눌렀을 때 워커 화면을 열 첫 등록 프로젝트다(없으면 빈 문자열). */
import { t } from "@/lib/i18n";
import { readLanguage, readProjects } from "@/lib/projects";
import { listPendingCards } from "@/lib/share";

export const dynamic = "force-dynamic";

export async function GET() {
  const locale = await readLanguage();
  const project = (await readProjects(locale))[0]?.id ?? "";
  return Response.json(
    listPendingCards().map((c) => ({
      id: c.conn_id,
      project,
      title: `${t(locale, "notify.share.title")} - ${c.host_name}`,
      body: t(locale, "share.card.warning"),
    })),
  );
}
