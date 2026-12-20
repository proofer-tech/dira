/**
 * 보드 칸반 카드의 틀(P631-2). 보드 화면과 홈 대화 드로어의 `보드` 탭이 같이 쓴다.
 * 이 파일엔 `"use client"`가 없다 - import가 전부 클라이언트에서도 도는 것이라 서버 - 클라이언트 양쪽 트리에
 * 놓을 수 있다. 서버에서만 알 수 있는 값(deps 해석, 워커 줄, 답변 폼)은 호출 쪽이 노드로 만들어 넘긴다.
 * ponytail: 틀만 공용이다. 값을 계산하는 코드는 아직 보드 화면에 있다(드로어가 같은 값을 만들 때 옮긴다).
 */
import type { ReactNode } from "react";
import { Reply } from "lucide-react";
import Link from "@/components/link";
import { PriorityMeter } from "@/components/priority-meter";
import { Card } from "@/components/ui/card";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type BoardCardProps = {
  stem: string;
  hash: string;
  href: string;
  title: string; // `title` 속성(전문)
  titleNode: ReactNode; // 2줄 클램프 안에 그릴 제목(참조 링크가 섞일 수 있다)
  priority: Parameters<typeof PriorityMeter>[0]["priority"];
  locale: Locale;
  draggable: boolean;
  autopilotFailed: boolean;
  reply?: { hash: string; title: string; href: string } | null;
  statusBadge?: ReactNode; // 해시 줄 오른쪽(답변 대기 - 폴링 - 재시도 배지)
  pollingReason?: string | null; // 배지 아래 한 줄
  kindText: string;
  assignee: ReactNode;
  worker?: ReactNode;
  deps?: ReactNode; // `deps` 줄 안의 배지들. 없으면 줄이 없다
  answer?: ReactNode;
  footer?: ReactNode; // 카드의 마지막 자식(진행 줄 - 아카이브 줄 - 드로어의 `언급` 줄)
};

export function BoardCard(p: BoardCardProps) {
  return (
    // 카드 전체가 상세로 가는 링크다 - 해시 앵커의 `after:absolute after:inset-0`가 늘어난다
    <Card
      data-stem={p.stem}
      draggable={p.draggable}
      className={cn("card-tint relative gap-2 px-4", p.autopilotFailed && "border-destructive")}
    >
      {p.reply && (
        <Link
          href={p.reply.href}
          title={p.reply.title}
          className="relative z-10 flex items-center gap-1 text-xs text-muted-foreground hover:underline"
        >
          <Reply className="size-3.5 shrink-0" aria-hidden />
          <span className="font-mono">{p.reply.hash}</span>
          <span className="truncate">{p.reply.title}</span>
        </Link>
      )}
      <div className="flex items-start justify-between gap-2">
        <span className="inline-flex items-center gap-1">
          <PriorityMeter priority={p.priority} locale={p.locale} />
          <Link
            href={p.href}
            className="rounded-sm font-mono text-xs text-muted-foreground after:absolute after:inset-0"
          >
            {p.hash}
          </Link>
        </span>
        {p.statusBadge}
      </div>
      {p.pollingReason && <span className="truncate text-xs text-muted-foreground">{p.pollingReason}</span>}
      <span className="line-clamp-2 text-sm" title={p.title}>
        {p.titleNode}
      </span>
      <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        {p.kindText} ·{p.assignee}
        {p.worker}
      </span>
      {p.deps && (
        <span className="relative z-10 flex flex-wrap items-center gap-1">
          <span className="text-xs text-muted-foreground">deps</span>
          {p.deps}
        </span>
      )}
      {p.answer}
      {p.footer}
    </Card>
  );
}
