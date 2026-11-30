/** 환경변수 이름 `/p/<project>/env` - 손님(`보기`)에게 열리는 읽기 화면 (DESIGN.md P585).
 *
 *  **이름만 그린다.** 브리지 응답에서 `name`만 꺼내므로 값-리비전-동기화 상태는 응답 어디에도 실리지 않는다. */
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { callEnvBridge } from "@/lib/project-env";
import { getProject, readLanguage } from "@/lib/projects";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function EnvNames({ params }: { params: Promise<{ project: string }> }) {
  const { project: id } = await params;
  const project = await getProject(id);
  if (!project) notFound();
  const locale = await readLanguage();
  const r = await callEnvBridge(project.root, { op: "list" });
  const names = r.ok ? (r.data as { name: string }[]).map((i) => i.name).sort() : null;
  return (
    <main className="mx-auto w-full max-w-2xl p-6">
      <h1 className="mb-1 text-lg font-semibold">{t(locale, "envNames.title")}</h1>
      <p className="mb-4 text-sm text-muted-foreground">{t(locale, "envNames.hint")}</p>
      {names === null ? (
        <EmptyState text={t(locale, "envNames.unavailable")} />
      ) : names.length === 0 ? (
        <EmptyState text={t(locale, "envNames.empty")} />
      ) : (
        <ul className="divide-y rounded-md border font-mono text-sm">
          {names.map((n) => <li key={n} className="px-3 py-2">{n}</li>)}
        </ul>
      )}
    </main>
  );
}
