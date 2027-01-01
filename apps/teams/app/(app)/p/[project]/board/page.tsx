/** 보드 `/p/<project>/board` — 테이블 · 칸반 · 필터 · 검색 (DESIGN.md §1 보드 · §비주얼 디렉션 §3 밀도).
 *
 *  읽기의 기본 순서는 **손대지 않은 큐 순서**(birth 오름차순)다. 그래서 열린 티켓의 집합·순서가
 *  그 프로젝트의 `workers/<w>.sh list`와 같게 보인다 — 다르면 GUI가 큐를 거짓으로 그린다.
 *  **테이블만 그리기 직전에 생성일 내림차순으로 뒤집는다**(§테이블 기본 순서 · 요구 `1208e64a`):
 *  200행짜리 표를 여는 사람이 찾는 것은 디스패치 차례가 아니라 방금 무슨 일이 있었나다.
 *  그 CLI 패리티는 칸반 `대기` 레인과 `생성일 ↑` 한 번 클릭이 이어받는다.
 *
 *  필터·검색·정렬은 전부 **서버에서** 걸고, 상태는 URL이 담는다(클라이언트 상태 라이브러리 없음).
 *  덕분에 정렬 헤더·필터 해제·뷰 전환은 그냥 `<Link>`고, 클라이언트 코드는 board-ui.tsx의
 *  입력·폴링뿐이다. 두 뷰는 **같은 `rows`**를 그린다 — 읽기·필터 코어를 다시 쓰지 않는다.
 *
 *  칸반 카드의 **상태**는 드래그로 안 갈린다: 그 전이의 주체는 엔진과 티켓 수행 세션이다
 *  (DESIGN.md §결정 기록). `open` 카드를 에픽 사이드바·스윔레인 띠에 끌어다 놓는 것은
 *  갈린다(§에픽 결정 8) — 옮기는 축이 상태가 아니라 `epic:` frontmatter 한 줄이다.
 *
 *  **이 화면에는 로딩 스켈레톤이 없다. 다시 만들지 않는다**(`c2888886` 실측 · `404f08c7` 결정).
 *  보드는 5초 폴링으로 큐를 따라가는 화면인데(§아키텍처 상태 갱신 · §0-2 배너가 이 폴링에 기댄다)
 *  **서스펜스 경계가 `router.refresh()`의 커밋을 먹는다** — 서버는 새 데이터를 주고 브라우저는
 *  그걸 받는데 DOM이 안 바뀐다. 헤드리스 CDP 실측(밖에서 만든 티켓이 화면에 뜨기까지):
 *
 *    라우트 `(board)/loading.tsx`   15초 안에 미반영 · 답변 후 배지 +15.04s
 *    페이지 안 `<Suspense>`          3회 중 2회 15초 안에 미반영 (나머지 +4.20s)
 *    경계 없음(지금)                 +4.17s · +4.21s · +4.42s · 답변 후 배지 +0.51s
 *
 *  경계를 페이지 안 `<Suspense>`로 옮기면 나을 것 같지만 **안 낫는다** — 위 가운데 줄이 그
 *  실측이다(3회 중 2회 실패. 되는 회차는 첫 로드가 느려 fallback이 실제로 떴던 회차다).
 *  스켈레톤은 첫 로드 한 번의 편의고 큐를 안 따라가는 보드는 이 제품이 아니다. 첫 도착은
 *  fs 한 번 읽기라 짧다(실측 +0.03~0.39s) — 상세 화면(§2)이 스켈레톤 없이 도는 것과 같은 이유다. */
import { stat } from "node:fs/promises";
import { headers } from "next/headers";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Archive, ArrowDown, ArrowUp, ChevronsUpDown, TriangleAlert, X } from "lucide-react";
import {
  BoardDoneLane,
  BoardFilter,
  BoardLaneMotion,
  BoardPolling,
  BoardRelations,
  BoardRows,
  BoardSearch,
  EpicDrag,
  FixTicketFilesButton,
  SessionRow,
} from "@/components/board-ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EmptyState } from "@/components/empty-state";
import { EpicSidebar } from "@/components/epic-sidebar";
import { BoardCard } from "@/components/board-card";
import { PersonaBadge, SquadBadge } from "@/components/persona-badge";
import { PriorityMeter } from "@/components/priority-meter";
import { TitleRefs } from "@/components/queue-ref";
import { DepBadge, StatusBadge, daysSince, kindLabel, statusLabel } from "@/components/status-badge";
import { AnswerDialog, NewTicketDialog, RequestDialog } from "@/components/ticket-ui";
import { WipWorker, WorkerChips } from "@/components/worker-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { boardRevision } from "@/lib/board-revision";
import {
  NO_EPIC,
  epicTitle,
  epicsFromTickets,
  listEpics,
  resolveMarkdownRefs,
  sortEpicsForSidebar,
} from "@/lib/epics";
import { t, type Locale } from "@/lib/i18n";
import { t as tr } from "@/lib/i18n";
import { guestFromHeaders } from "@/lib/guest";
import { sessionRows } from "@/lib/home-session";
import { mayHaveRefs } from "@/lib/markdown-refs";
import {
  HIDE_DONE_STATUSES,
  SORT_KEYS,
  TABLE_DEFAULT_SORT,
  archivesOf,
  assigneeOf,
  awaitingOf,
  bodyWithoutQuestions,
  continuedOf,
  defaultAnswerOf,
  epicOf,
  filterTickets,
  inDefaultList,
  isAutopilotFailed,
  isAwaiting,
  isPolling,
  lastQuestionOptions,
  listTickets,
  ticketAnomalies,
  openFixTicket,
  TICKET_FILES_FIX_MARKER,
  depBadges,
  planOf,
  planProgress,
  type PlanProgress,
  pollingReasonOf,
  pollingRemainingMs,
  relationEdges,
  resolveDep,
  sortTableRows,
  sortTickets,
  statusOf,
  threadOf,
  type SortKey,
  type Ticket,
  replyTo,
} from "@/lib/queue";
import { buildVault } from "@/lib/markdown-wikilinks";
import { listTree } from "@/lib/protocols";
import {
  backoffOf,
  getProject,
  listPersonas,
  readLanguage,
  resolveConfig,
  squadNames,
  squadsDir,
  type BackoffCandidate,
} from "@/lib/projects";
import { personaChoices as choosePersonas } from "@/lib/apm";
import { findStream, lastActivity, sessionIdOf, type StreamEvent } from "@/lib/transcript";
import { doneLimit, epicLimit, formatRemaining, rowLimit } from "@/lib/urls";

// 큐는 GUI 밖에서(cron·세션이) 바뀐다. 프리렌더하면 빌드 시점 내용이 굳는다.
export const dynamic = "force-dynamic";

/** 칸반 레인 **3개**. 순서는 큐를 흐르는 순서다(queue.ts `RANK`와 같다).
 *  라벨은 `<StatusBadge>`에서 가져온다(같은 말을 써야 한다).
 *
 *  `blocked`가 없는 이유(§1 보드 · 사람 요청 `bd2062cb`): 막힌 티켓과 안 막힌 티켓은 큐 안의
 *  같은 칸에 있다 — 둘 다 열려 있고 둘 다 아직 디스패치되지 않았고, 막힘은 `deps`가 풀리면
 *  아무도 손대지 않아도 사라진다. 레인은 티켓이 **지나가는 단계**를 그리는 것이고 `deps 대기`는
 *  단계가 아니라 그 단계 안의 사정이다. 갈리는 것은 카드의 주황색 deps 태그뿐이다.
 *
 *  `assigned`가 없는 이유(§1 보드 · 사람 요청 `b69e26ce`): 정상 흐름에 없는 상태를 흐름을 그리는
 *  뷰에 레인으로 세우면 비어 있는 게 정상인 컬럼이 화면 폭을 상시 먹고 "여기도 티켓이 지나간다"고
 *  알려 준다. 그 티켓이 있는 곳은 셸의 알림 배너다(§0-2). **테이블·필터에서는 빼지 않는다** —
 *  빼면 GUI가 CLI `list`보다 덜 보인다. */
const STATUSES = ["open", "wip", "done"] as const;

/** 상태 필터 선택지 = 엔진 5상태 + 파생 `답변 대기`(§1 보드 · §요구사항 레이어 결정 5).
 *  **레인 3개와 개수가 다르고 그게 정상이다** — 필터는 엔진의 상태를 고르는 것이고(CLI `list`
 *  패리티) 레인은 흐름의 단계를 그린다. `deps 대기`·`답변 대기`는 `대기` 레인에 앉고
 *  `assigned`는 필터에만 남는다. */
const STATUS_OPTIONS = ["open", "blocked", "awaiting", "assigned", "wip", "done", "retrying"] as const;

/** 뷰 전환은 `<Link>` 2개다 — `tabs`를 설치하지 않은 이유가 이것이다(DESIGN.md §5). */
const VIEWS = [
  { value: "table", labelKey: "boardPage.view.table" },
  { value: "kanban", labelKey: "boardPage.view.kanban" },
  { value: "sessions", labelKey: "boardPage.view.sessions" },
] as const;

// 라벨은 키만 든다 — 모듈 로드 시점에는 로케일을 모른다(§0-16, `f3a8794e`). `t()`는
// 아래 `Board()` 안, locale이 실제로 있는 자리에서 부른다.
const COLUMNS: { key: SortKey; labelKey: string }[] = [
  { key: "status", labelKey: "boardPage.column.status" },
  { key: "hash", labelKey: "boardPage.column.hash" },
  { key: "title", labelKey: "boardPage.column.title" },
  { key: "kind", labelKey: "boardPage.column.kind" },
  { key: "persona", labelKey: "boardPage.column.persona" },
  { key: "deps", labelKey: "boardPage.column.deps" },
  { key: "created", labelKey: "boardPage.column.created" },
  { key: "owner", labelKey: "boardPage.column.owner" },
];

/** CLI `list`와 같은 표기(`%Y-%m-%d %H:%M`). 서버에서 만든다 — 로컬 도구라 서버와 브라우저가
 *  같은 타임존이고, 클라이언트에서 포맷하면 하이드레이션만 시끄러워진다. */
function when(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 히트 하나 → `.wip` 카드 바닥에 붙은 스트립. 클래스 두 줄은 §비주얼 §36 §값 표를 그대로
 *  옮긴 것이다(사람 요구 `b646dd4a` — 면 · 모션 · 크기).
 *
 *  **새 컴포넌트를 만들지 않는다**(§36 §인벤토리 — 새 커스텀 0 · 새 색 토큰 0 · 새 npm 0):
 *  한 카드에 한 번 쓰는 JSX라 이 함수가 만든 노드를 `<Card>`의 마지막 자식으로 놓는다.
 *
 *  **그릇이 둘인 이유는 `box-sizing: border-box`다** — `h-3.5`와 `pt-2 border-t`를 같은
 *  요소에 주면 글자가 상자 밖으로 밀린다. 바깥이 면을, 안이 글자를 든다.
 *
 *  `aria-hidden`은 **바깥**에 붙는다 — 선까지 통째로 숨는다. 5초마다 갈리는 글이라 붙이면
 *  스크린리더가 카드마다 계속 알려 준다. `aria-live`도 `role="status"`도 안 붙는다(§18이 같은
 *  이유로 거절했다). 정본은 §2-3이고 카드 전체가 이미 거기로 가는 링크라 이 줄에는 링크도
 *  툴팁도 안 붙인다(§1-1 §푸는 규칙).
 *
 *  **면은 전폭 규칙선이고 칠하지 않는다**(§36 §고른 값 ①). `-mx-4`가 카드 `px-4`를 상쇄해
 *  선이 카드 양 끝에 닿고(`티켓 속성`과 갈리는 것이 색도 크기도 아니라 이 사실이다),
 *  `px-4`가 글자를 제자리로 되돌리고, `-mb-2`가 카드 아래 16px 중 8px을 먹는다 —
 *  보이는 리듬이 8 / 선 / 8 / 줄 / 8이고 넷 다 카드가 이미 쓰는 값이라 새 간격 값이 0이다.
 *  칠하면 대비가 갈린다: 라이트에서 불투명하게 쓸 수 있는 값이 `--surface`(4.53) 하나뿐이고
 *  반투명은 카드 호버가 밑에서 비쳐 4.44로 미달이다. 선은 밑면을 한 칸도 안 건드린다.
 *
 *  **모션은 `wip-shimmer` 하나**(`globals.css` — 켜는 것과 끄는 것이 거기 한 블록에 있다).
 *  `prefers-reduced-motion` 처방을 이 파일에 흩어 놓지 않는 것이 계약이다(§36 §고른 값 ② ·
 *  §검증 — 그 grep이 이 파일에서 0이어야 한다). 셋 중 둘만 붙으면 화면은 멀쩡해 보이는데
 *  계약만 깨진다.
 *
 *  `h-3.5`가 있는 이유(§36 §실측 §줄 상자): Geist Mono의 인라인 박스가 strut보다 높아서
 *  mono가 섞인 줄만 줄 상자가 11px에서 15px이 된다(12px 시절엔 17px이었다 — 갈리는 수가
 *  두 크기 모두 1px이다). 빼면 줄이 `tool_use`↔`text`로 갈릴 때마다(p50 8.6초) **카드가
 *  1px씩 흔들린다.** 짝 토큰(`--text-2xs--line-height`)으로도 안 잡힌다 — 줄 상자는 인라인
 *  박스들의 합집합이라 strut을 못 이긴다.
 *
 *  갈리는 축은 **서체 하나**다: `label`은 도구명이라 항상 mono, `summary`는 §9 판정
 *  (`summaryMono`)을 그대로 받아 쓴다. 알파는 1.0이다 — 호버(`card-tint`)에서 대비가 4.53까지
 *  내려가므로 `/70`·`/80`을 얹으면 4.5:1이 깨진다(§36 §실측 §대비). `text-muted-foreground`가
 *  사라진 것은 `wip-shimmer`가 **그 토큰을** 그라디언트 양 끝과 `reduce` 정본으로 직접 들기
 *  때문이다(값이 갈린 것이 아니다). `흐릿하게`는 이제 `text-2xs`(11px)가 낸다.
 *
 *  구분자 ` · `는 **둘 다 있을 때만** 넣는다. assistant `text`는 `label`·`summary`가 둘 다
 *  비므로(실측 히트의 13.9%) §2-1과 같은 처방으로 `body`의 첫 줄을 만든다 — 리더도 §2-1도
 *  안 고치고 **소비자가 정하는 판정 한 줄**이다(§36). */
function wipLine(e: StreamEvent | null, progress: PlanProgress | null) {
  if (!e) return null;
  const summary = e.label ? e.summary : e.body.split("\n")[0];
  if (!e.label && !summary.trim()) return null; // 세울 글자가 없으면 줄도 없다(§1-1 §없을 때)
  return (
    <div aria-hidden className="relative -mx-4 -mb-2 border-t px-4 pt-2">
      {progress && (
        <div
          className="absolute -top-px left-0 h-px bar-shimmer"
          style={{ width: `${(progress.done / progress.total) * 100}%` }}
        />
      )}
      <div className="h-3.5 truncate text-2xs wip-shimmer">
        {e.label && <span className="font-mono">{e.label}</span>}
        {e.label && summary ? " · " : null}
        {summary && <span className={e.summaryMono ? "font-mono" : undefined}>{summary}</span>}
      </div>
    </div>
  );
}

/** 완료 카드 하단의 아카이브 한 줄(§5-3 §표시 규약 ③) — 그릇·간격은 위 `wipLine`과 **같은 값**이다
 *  (§비주얼 §36 ①. 사람이 그 스트립을 이름으로 지목했다 — 새 유틸 0 · 새 토큰 0 · 새 간격 값 0).
 *
 *  갈리는 셋만 적는다. **`wip-shimmer`는 안 붙인다**: 그 빛이 가리키는 것은 *지금 갱신되고 있다*인데
 *  이 줄의 글자는 폴링으로 안 갈린다(§5-3 §개정 ② 첫 행 — 두 줄이 건드리는 속성이 아예 다르다).
 *  **줄에 `aria-hidden` 없음**: `.wip` 줄이 그걸 다는 이유는 5초마다 갈리는 글이라서고, 이 줄은
 *  안 갈리는 **링크**라 숨기면 포커스만 잡히는 보이지 않는 링크가 된다. **`relative z-10`**:
 *  카드 전체가 이미 `after:inset-0` 링크라 deps 배지·`AnswerDialog`와 같은 층에 올려야 눌린다 —
 *  보드에서 아카이브 티켓으로 가는 유일한 길이다.
 *
 *  **표식 하나가 §18의 밝기로 숨쉰다**(§비주얼 §42 — 사람 요구 `2f9fce51`이 '아카이브' 인지와
 *  '진행중' 인지 둘을 요구했다). 아이콘이 앞의 것을, 모션이 뒤의 것을 알려 준다. 붙는 곳은 **표식
 *  자신**이고 글자·링크·스트립에는 안 붙는다 — `opacity`는 자식 전부를 먹어서 부모에 붙이면
 *  글자가 알파 0.3까지 같이 내려간다(§18 §함정). 12px은 14px 줄 상자에 위아래 1px씩 남는 값이라
 *  카드 높이가 안 는다(`size-3.5`는 여유가 0이다). `globals.css`는 0줄 갈린다 — §18 재사용이다.
 *
 *  문구는 셋뿐이고 **상태 배지를 안 쓴다**: 카드의 배지는 *이 카드의 상태*를 말하는 자리라
 *  같은 실루엣이 다른 티켓의 상태를 말하면 사람이 완료 카드를 `진행중`으로 읽는다. 해시도 안
 *  그린다 — 카드에 이미 대상 해시가 있어서 둘째 해시가 뜨면 어느 것이 이 카드인지 흔들린다.
 *
 *  **줄 오른쪽 끝의 워커 칩**(§5-3 §표시 규약 §개정 2 · §42 §개정, 요구 `75ccff40`): 주어는
 *  이 카드가 아니라 **아카이브 티켓 자신**이다(`WipWorker`가 `a.fm.owner`를 읽는다 — 대상은
 *  `.done`이라 물고 있는 워커가 없다). 줄이 `flex`가 되고 `justify-between`이 칩을 오른쪽 끝으로
 *  민다 — `ml-auto`를 칩에 안 붙이는 이유는 §19 칩 클래스 문자열이 여덟 자리에서 같아야 해서다.
 *  `min-w-0`이 링크에 는 것은 긴 워커 이름이 칩을 줄 밖으로 안 밀도록 문구 쪽이 양보하게 하는
 *  값이고, `truncate`가 줄에서 문구 `<span>`으로 내려간 것도 같은 이유다(안 그러면 칩 위아래
 *  1px이 그 `overflow-hidden`에 잘린다). 칩이 없는 두 상태(대기·답변 대기)에서는 `WipWorker`가
 *  `null`을 돌려줘 항목이 하나뿐이라 `justify-between`이 무동작이다 — 화면이 한 픽셀도 안 갈린다. */
function archiveLine(a: Ticket | undefined, href: (t: Ticket) => string, locale: Locale) {
  if (!a) return null;
  return (
    <div className="-mx-4 -mb-2 border-t px-4 pt-2">
      <div className="flex h-3.5 items-center justify-between gap-2 text-2xs">
        <Link href={href(a)} className="relative z-10 inline-flex min-w-0 items-center gap-1">
          <Archive
            aria-hidden
            className="size-3 shrink-0 animate-wip-pulse motion-reduce:animate-none"
          />
          <span className="truncate">
            {isAwaiting(a)
              ? t(locale, "boardPage.archive.awaitingAnswer")
              : a.state === "wip"
                ? t(locale, "boardPage.archive.inProgress")
                : t(locale, "boardPage.archive.pending")}
          </span>
        </Link>
        <WipWorker t={a} locale={locale} />
      </div>
    </div>
  );
}

/** 폴링 대기 카드 배지(DESIGN.md §폴링 대기 결정 9) — `isAwaiting`과 같은 자리(카드 우상단)의
 *  또 다른 오버레이다. 요구의 "언제까지(시간 또는 조건)" 중 **시간**이 여기다 — 조건(스크립트
 *  본문)은 카드에 안 적고 상세로 미룬다(결정 9 "조건을 카드에 요약해 적지 않는다"). 상한을
 *  지났으면 `대기중`이 아니라 `상한 지남` 하나로 갈린다(라벨 자체가 바뀐다, 접미사가 아니다). */
function PollingBadge({ ticket, now, locale }: { ticket: Ticket; now: Date; locale: Locale }) {
  const remainingMs = pollingRemainingMs(ticket, now);
  if (remainingMs !== null && remainingMs < 0) {
    return <StatusBadge status="pollingOverdue" locale={locale} />;
  }
  const suffix =
    remainingMs !== null ? ` · ${formatRemaining(remainingMs, locale)} ${t(locale, "common.suffix.remaining")}` : "";
  return <StatusBadge status="polling" suffix={suffix} locale={locale} />;
}

/** 재시도 대기 카드 배지(§답변 대기는 사람이 답을 쓰는 자리 하나다 결정 2, P395-3) — `PollingBadge`와
 *  같은 자리·같은 모양이다. 남은 시간은 `readBackoff`가 이미 재 둔 `until`(epoch초)과 지금을
 *  빼는 것뿐 — 다시 안 잰다. */
function RetryingBadge({ mark, now, locale }: { mark: BackoffCandidate; now: Date; locale: Locale }) {
  const remainingMs = Math.max(0, mark.until * 1000 - now.getTime());
  const suffix = ` · ${formatRemaining(remainingMs, locale)} ${t(locale, "common.suffix.remaining")}`;
  return <StatusBadge status="retrying" suffix={suffix} locale={locale} />;
}

export default async function Board({
  params,
  searchParams,
}: {
  params: Promise<{ project: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { project: id } = await params;
  const project = await getProject(id);
  if (!project) notFound(); // 레이아웃이 이미 404를 세우지만 페이지도 같이 돈다

  // 연결 안 됨은 셸이 사유 블록으로 받는다(§4-1). 여기서 던지면 그 사유가 덮인다.
  if (!(await stat(project.root).catch(() => null))) return null;

  const raw = await searchParams;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) for (const x of [v ?? []].flat()) sp.append(k, x);

  const config = await resolveConfig(project);
  // §폴링 대기 §계산 시점 — 카드의 "남은 시간"이 이 렌더 전체에서 같은 시각을 쓴다
  // (상세 페이지의 `now`와 같은 자리, §1-4 §계산 시점 관용구).
  const now = new Date();
  const tickets = await listTickets(project.root, config, now);
  const anomalies = await ticketAnomalies(project.root, config);
  const fixTicket = anomalies.length > 0 ? openFixTicket(tickets, TICKET_FILES_FIX_MARKER) : null;
  // 위키링크 vault(§비주얼 §10 §위키링크) — 답변 다이얼로그·요구 접수·발행 다이얼로그가 그대로 받는다.
  const ontologyTree = await listTree(config.ontology);
  const vault = buildVault(ontologyTree, (rel) => `/p/${id}/ontology?file=${encodeURIComponent(rel)}`);
  // 우선순위 미터의 sr-only 문구(§비주얼 §49) + 에픽 스윔레인·표 컬럼의 새 문구뿐(§0-16) —
  // 화면 나머지는 아직 미이행이다.
  const locale = await readLanguage();

  // 상태만 **기본값이 있다**(§1 보드 · 사람 요청 `38108932`): `status`가 URL에 하나도 없을 때
  // 상태 6개가 전부 들어간다 — 완료는 기본으로 보인다. 방금 끝난 티켓까지 지우지 않으려고
  // 되돌린 값이고, 분량은 칸반 `완료` 레인의 자르기(`DONE_LANE_LIMIT`)가 받는다.
  // 하나라도 실려 있으면 실린 값이 전부다 — `?status=done`은 완료만이고 기본값이 섞이지 않는다.
  // `filterTickets`는 이 값을 그대로 받는다(판정은 무수정이다).
  const query = {
    kind: sp.getAll("kind"),
    persona: sp.getAll("persona"),
    status: sp.has("status") ? sp.getAll("status") : [...STATUS_OPTIONS],
    q: sp.get("q") ?? "",
    // 단일값이다(§에픽 결정 5) — `null`은 파라미터 없음(필터 없음), `""`은 `?epic=`
    // (`epic:` 없는 티켓의 값과 같다). `filterTickets`가 그대로 받는다(판정은 무수정이다).
    epic: sp.get("epic"),
  };
  const sortParam = sp.get("sort");
  const sortKey = SORT_KEYS.find((k) => k === sortParam) ?? null; // 모르는 값은 큐 순서로 떨어진다
  const desc = sp.get("dir") === "desc";
  // 재시도 대기(P395-3) — ⑨와 같은 함수로 한 번만 훑는다(§성능 예산, 새 판정 0). 카드·행·필터가
  // 전부 이 맵 하나를 쓴다.
  const backoffByHash = new Map((await backoffOf(tickets, now)).map((b) => [b.hash, b]));
  const rows = sortTickets(
    filterTickets(tickets, query, new Set(backoffByHash.keys())),
    sortKey,
    desc,
  );
  // 테이블만 기본 순서가 다르다 — 생성일 내림차순(§1 보드 §테이블 기본 순서). 뒤집는 자리가
  // 여기(테이블 렌더 직전)인 이유: 아래 칸반·건수·관계선은 전부 `rows`(큐 순서)를 그대로 쓴다.
  // 파라미터가 실려 있으면 `rows`와 같은 순서다(같은 키·같은 방향이라 결과가 같다).
  const tableRows = sortTableRows(rows, sortKey, desc);
  // 표뷰가 **실제로 그리는** 행 수(§성능 예산 §초과분 ②). 자르는 자리가 정렬 **뒤**인 것이
  // 계약이다 — 위 `sortTickets`·`sortTableRows`를 거친 목록의 앞 n행이라 표가 큐를 거짓으로
  // 그리지 않는다. 건수 줄(`total`)도 관계선도 이 값을 안 본다. 칸반은 무관하다(레인 자르기는
  // 종전 그대로다). 값의 유도는 `lib/urls.ts`의 `rowLimit` 하나다 — 바디가 그 수에 30을 더해
  // 다음 URL을 만든다.
  const shownRows = rowLimit(sp.get("rows"));
  // 건수의 분모는 **기본 목록에 드는 수**다(`kind: answer` 제외 후, §1 보드). `tickets.length`를
  // 쓰면 필터를 안 걸었는데도 `12 / 14건`으로 보여 답변 파일이 필터처럼 읽힌다.
  // `tickets`(전체)는 deps 해석·선택지 목록이 계속 쓴다 — 거기서 답변을 빼면 요구사항의 답변 dep이
  // `큐에 없는 해시`(영구 대기)로 거짓 표시된다.
  const total = tickets.filter((t) => inDefaultList(t, query.kind, query.persona)).length;
  // 레인 3개 밖으로 떨어지는 행 = `할당됨`. 분모가 아니라 **표시 건수(`rows`)** 기준이다 —
  // 각주는 "지금 화면의 건수와 레인 합계가 왜 다른가"를 설명하는 것이고, 필터가 걸리면
  // 레인도 같이 좁아진다. `rows.length - 레인합계`와 같은 값이다(`statusOf`는 5상태 중 하나).
  const undispatched = rows.filter((t) => statusOf(t) === "assigned").length;
  // 실효 상태 집합에 `done`이 없으면 완료가 화면에서 빠진다 — 그 사실을 건수 옆 한 줄이 알려 준다.
  // 기본 화면에는 URL 파라미터가 없어서 `applied` 배지도 `필터 초기화`도 없다: 이 줄이 완료로 가는
  // 유일한 길이다. 세는 방법은 **다른 필터(kind·persona·검색)를 그대로 두고 상태만 완료로** 바꾼
  // 같은 `filterTickets`다 — 판정을 여기서 다시 쓰면 건수와 목록이 갈린다.
  const hiddenDone = query.status.includes("done")
    ? 0
    : filterTickets(tickets, { ...query, status: ["done"] }).length;

  // 선택지를 하드코딩하지 않는다 — kind는 프로젝트마다 다르고, persona는 그 큐의 페르소나다.
  // persona 목록은 **페르소나 화면과 같은 `listPersonas`**로 만든다. 여기서 `readdir`을 다시
  // 하면 이름 규칙(`NAME_RE`) 밖 디렉터리가 선택지에 들어오고, 그건 `queue.ts`가 `''`로 만드는
  // 값이라 고르면 언제나 0건이다. 프로필 없이 티켓만 참조하는 이름은 `listPersonas`가 넣는다.
  const kinds = [...new Set(tickets.map((t) => t.kind).filter(Boolean))].sort();
  const profiles = await listPersonas(config.personas, tickets);
  const personas = profiles.map((p) => p.name);
  // 색은 레지스트리에 있고 **티켓 목록과 같은 서버 렌더에 실린다**(§비주얼 §12 로딩) — 점 자리
  // 스켈레톤이 없는 이유다. `?? {}`가 여기 한 번뿐인 이유: 아래로 넘길 때마다 붙이면 한 자리를
  // 빼먹은 화면이 점을 통째로 잃는다(색 없음이 아니라 배지가 안 그려진다).
  const colors = project.personaColors ?? {};

  // 에픽 사이드바(§에픽 결정 5 · §비주얼 §52 ①②) — 건수는 **전체 `tickets`** 기준이다(kind·
  // persona 필터가 걸려도 안 줄어든다). `total`이 `kind`-`persona`만 반영하고 `status`는 안 보는
  // 것과 같은 이유: 사이드바는 구조적 분류지 그때그때의 필터 결과가 아니다.
  const epics = await listEpics(project.root, tickets);
  // 사이드바 정렬·자르기(§에픽 결정 22) — `전체` 줄·워커 칩·스윔레인은 안 거친다: `NO_EPIC`은
  // 사이드바에 안 뜨는 값이라(결정 18) 자르기 전에 뺀다, 안 그러면 자른 20자리 중 하나를 먹는다.
  const sidebarEpics = sortEpicsForSidebar(epics.filter((e) => e.epic !== NO_EPIC));
  // 창을 뚫는다(§자를 수 없는 것 셋) — 지금 걸린 `?epic=` 값이 첫 페이지 밖이면 그 줄까지 그린다
  // (홈 대화 목록의 `visibleChatRows`와 같은 규칙).
  const activeSidebarIdx = query.epic === null ? -1 : sidebarEpics.findIndex((e) => e.epic === query.epic);
  const epicsShown = Math.min(sidebarEpics.length, Math.max(epicLimit(sp.get("epics")), activeSidebarIdx + 1));
  const sidebarEpicsWindow = sidebarEpics.slice(0, epicsShown);
  // 제목을 그리는 줄만큼만 읽는다(§딸려 오는 것) — 49번이 아니라 창 크기(20)번.
  const titles = Object.fromEntries(
    await Promise.all(
      sidebarEpicsWindow.map(async (e) => [e.epic, await epicTitle(project.root, e.epic)] as const),
    ),
  );

  // 산문 속 해시-P번호 표식(§9) — 답변 다이얼로그의 스레드·본문뿐이다(그 다이얼로그가 유일하게
  // `<Markdown>`을 그리는 자리). `AnswerDialog`는 `isAwaiting(t)`인 카드에만 뜨므로 그 티켓들의
  // 글만 훑는다 — 보드 전체 티켓 본문을 훑지 않는다(§성능 예산).
  const answerRefs = await (async () => {
    const awaitingTickets = tickets.filter(isAwaiting);
    if (!awaitingTickets.length) return undefined;
    const texts = awaitingTickets.flatMap((t) => {
      const th = threadOf(tickets, t, config, { foldQuotes: true });
      return [
        bodyWithoutQuestions(t.body),
        ...th.map((item) => item.text),
        ...th.flatMap((item) => item.quotes?.map((q) => q.text) ?? []),
      ];
    });
    return resolveMarkdownRefs(project.root, id, texts, tickets, epics);
  })();

  // 티켓 제목이 글자로 뜨는 자리(§9 뒤쪽 절반) — 칸반 카드 제목 · 표뷰 제목 셀. 훑는 것은
  // **지금 화면에 실제로 그릴 `rows`의 제목뿐**이다(§9 §화면이 해석해서 내려준다) — 큐 전체
  // 제목을 훑지 않는다(§성능 예산).
  const titleRefs = mayHaveRefs(rows.map((t) => t.title).join("\n"))
    ? await resolveMarkdownRefs(
        project.root,
        id,
        rows.map((t) => t.title),
        tickets,
        epics,
      )
    : { tickets: {}, epics: {} };

  // 발행 다이얼로그의 선택지 둘. **보드가 이미 읽은 것을 넘긴다** — `readdir`도 큐 스캔도 다시
  // 하지 않는다(§3).
  //  - persona는 위 필터 목록과 **다르다**: `body !== null`(= PROFILE.md가 있다)만 남긴다.
  //    프로필 없이 티켓만 참조하는 이름(엔진의 WARN)은 새 티켓의 선택지가 아니다.
  //  - deps가 가리키는 이름은 frontmatter의 `ticket:`이 아니라 상태 접미사를 뗀 파일명(`stem`)이다.
  //    큐 순서를 뒤집는다 — 방금 만든 티켓에 엮는 경우가 대부분이고, 뒤집으면 그게 목록 맨 위다.
  const personaChoices = await choosePersonas(project.root, config.personas, profiles, tickets);
  // 스쿼드 그룹(§5-5 §할당 입구 둘) — 페르소나와 같은 이유로 여기서 한 번만 읽는다.
  const squadChoices = await squadNames(squadsDir(project));
  const depOptions = tickets
    .map((t) => ({ hash: t.stem, title: t.title, met: t.state === "done", duedate: t.fm.duedate ?? "" }))
    .reverse();

  // 링크는 **stem**이다 — 엔진이 찾는 이름이고, 상태가 바뀌어도(접미사) URL이 안 변한다(§식별자).
  const href = (t: Ticket) => `/p/${id}/tickets/${encodeURIComponent(t.stem)}`;
  // 서버가 그리는 링크는 전부 이걸 지난다(정렬 헤더 · 필터 해제 · 전체 보기 · 완료만 · 뷰 전환).
  // **`rows`·`done`을 지운다** — 그 링크들이 데려가는 곳은 다른 목록이라 처음 몫부터가 맞다
  // (§1 §되감기 · §완료 항). 클라이언트 쪽 같은 규칙은 `board-ui.tsx`의 `useUrlNav`에 있다.
  const qs = (next: URLSearchParams) => {
    next.delete("rows");
    next.delete("done");
    return next.toString() ? `?${next}` : `/p/${id}/board`;
  };

  // 표 컬럼 9개 — 8개는 위 `COLUMNS`의 키를 여기서 채우고, 9번째(에픽)만 이 자리에서 짓는다
  // (§에픽 결정 7 §표뷰, §0-16 `f3a8794e`).
  const columns = [
    ...COLUMNS.map(({ key, labelKey }) => ({ key, label: t(locale, labelKey) })),
    { key: "epic" as const, label: t(locale, "board.column.epic") },
  ];

  /** 헤더 클릭 3단계: 오름차순 → 내림차순 → 기본 복귀. 정렬을 끌 방법이 없으면 기본 순서를
   *  다시 못 본다. 돌아가는 곳은 파라미터가 없는 화면이고 그 테이블은 생성일 내림차순이다
   *  (§테이블 기본 순서). `생성일`은 마지막 두 칸이 같은 순서를 그리지만(파라미터 유무만
   *  다르다) **특례를 만들지 않는다** — 규칙이 9컬럼에 하나여야 한다. */
  const sortHref = (key: SortKey) => {
    const next = new URLSearchParams(sp);
    if (sortKey === key && desc) {
      next.delete("sort");
      next.delete("dir");
    } else if (sortKey === key) {
      next.set("dir", "desc");
    } else {
      next.set("sort", key);
      next.delete("dir");
    }
    return qs(next);
  };

  /** 필터값 하나만 뺀 URL — 0건 화면의 `[kind: work ×]` 배지가 쓴다. */
  const withoutHref = (param: string, value: string) => {
    const next = new URLSearchParams(sp);
    const kept = next.getAll(param).filter((v) => v !== value);
    next.delete(param);
    for (const v of kept) next.append(param, v);
    return qs(next);
  };

  /** `완료 N건 숨김` 링크의 목적지 = 상태 6값이 실린 URL. 프리셋 `전체 보기`와 같은 화면이고
   *  다른 파라미터(검색·정렬·뷰)는 그대로 남는다. */
  const allStatusHref = (() => {
    const next = new URLSearchParams(sp);
    next.delete("status");
    for (const s of STATUS_OPTIONS) next.append("status", s);
    return qs(next);
  })();

  const applied = [
    ...query.kind.map((v) => ({
      param: "kind",
      value: v,
      text: `${t(locale, "boardPage.column.kind")}: ${kindLabel(v, locale)}`,
    })),
    ...query.persona.map((v) => ({
      param: "persona",
      value: v,
      text: `${t(locale, "boardPage.column.persona")}: ${v}`,
    })),
    // 여기만 `query`가 아니라 **URL 그대로**다 — 배지는 "사람이 건 필터"의 목록이고 기본값은
    // 사람이 건 게 아니다. 기본 화면에 배지 5개와 `필터 초기화`가 뜨면 안 된다(§1 보드).
    ...sp.getAll("status").map((v) => {
      const known = STATUS_OPTIONS.find((s) => s === v);
      return {
        param: "status",
        value: v,
        text: `${t(locale, "boardPage.column.status")}: ${known ? statusLabel(known, locale) : v}`,
      };
    }),
    // 에픽도 같은 필터 그릇이라 0건 화면에서 같은 방식으로 풀린다(§에픽 결정 5).
    ...(query.epic !== null
      ? [
          {
            param: "epic",
            value: query.epic,
            text: `${t(locale, "board.epic.label")}: ${
              query.epic === ""
                ? t(locale, "board.epic.none")
                : `${titles[query.epic] ?? t(locale, "board.epic.noTitle")} (${query.epic})`
            }`,
          },
        ]
      : []),
  ];

  /** 뷰 전환 링크 — `sp`를 통째로 복사하므로 필터·검색·정렬이 두 뷰에서 그대로 유지된다.
   *  기본값인 kanban은 파라미터를 **지운다**: 같은 화면을 가리키는 URL이 두 개가 되면 공유 링크가
   *  갈린다(`?view=kanban`으로 들어와도 물론 칸반이다 — 모르는 값도 칸반으로 떨어진다). */
  // §P648 결정 9: 손님에게는 홈이 닫혀 있어 `세션` 버튼이 없고 `?view=sessions`는 칸반이다
  const guest = guestFromHeaders(await headers());
  const viewParam = sp.get("view");
  const view = viewParam === "table" ? "table" : viewParam === "sessions" && !guest ? "sessions" : "kanban";
  const views = guest ? VIEWS.filter((v) => v.value !== "sessions") : VIEWS;
  /** §P648 결정 2 - 7. 기록 확인(`findStream`)은 지금 그리는 줄에만 돈다 */
  const sessions = view === "sessions" ? sessionRows(rows) : [];
  const noSessionsYet = view === "sessions" && sessionRows(tickets).length === 0;
  const shownSessions = await Promise.all(
    sessions.slice(0, shownRows).map(async (r) => ({
      ...r,
      recorded: !!(await findStream(r.id, { hash: r.ticket.stem, root: project.root })),
    })),
  );
  /** 호버 관계선의 간선(§1 보드 · §비주얼 §17) — **칸반에서만** 만든다(테이블은 무수정이다).
   *  fs 읽기가 늘지 않는다: 위에서 이미 읽은 `tickets`를 `depBadges`와 같은 조회로 훑는다.
   *  범위가 `rows`인 이유 — 필터·검색에 걸린 티켓은 카드가 없어 그릴 수 없다. `완료` 레인
   *  20건 자르기와 레인 세로 스크롤은 여기서 못 보므로 클라이언트가 DOM·rect로 마저 거른다. */
  const relations =
    view === "kanban" ? relationEdges(tickets, config, new Set(rows.map((t) => t.stem))) : null;
  /** `.wip` 카드가 **방금 한 일** 한 줄(§1-1 · 모양은 §비주얼 §36) — 카드와 **같은 프레임**에
   *  서버에서 계산한다. 새 클라이언트 컴포넌트 0 · 새 Server Action 0 · 새 폴링 루프 0 ·
   *  새 라우트 0이고, 갱신은 종전 5초 폴링(`BoardPolling`)의 서버 렌더가 그냥 낸다.
   *
   *  읽는 범위가 두 겹으로 좁다. **칸반에서만** 돌고(`?view=table`은 트랜스크립트 읽기 0회 —
   *  위 `relations`와 같은 분기다), 그 안에서도 **지금 그려지는 `진행중` 레인 카드**뿐이다:
   *  `rows`는 필터·검색을 이미 통과한 목록이고 진행중 레인은 자르기가 없어서(`DONE_LANE_LIMIT`은
   *  완료 몫이다) 이 필터가 곧 화면의 카드 집합이다. 실측 비용은 5건에 약 9ms다(§1-1 §비용).
   *
   *  실패는 전부 `null`이고 그 카드에는 **줄이 없다** — `session_id` 없음 · 글롭 매치 ≠ 1(codex
   *  큐는 트랜스크립트가 아예 없다) · 히트 0 · 읽기 실패가 사람에게 같은 뜻이다(§1-1 §없을 때). */
  const wipLines =
    view === "kanban"
      ? new Map(
          await Promise.all(
            rows
              .filter((t) => statusOf(t) === "wip")
              .map(async (t) => {
                const sid = sessionIdOf(t.fm);
                const s = sid ? await findStream(sid, { hash: t.stem, root: project.root }) : null;
                const progress = planProgress(planOf(t.body));
                return [
                  t.path,
                  wipLine(s ? await lastActivity(s.file, s.fmt, locale) : null, progress),
                ] as const;
              }),
          ),
        )
      : null;
  /** 대상 path → 그 카드에 설 아카이브 티켓(§5-3 §표시 규약 ③). **fs 0건** — 위에서 이미 읽은
   *  `tickets`를 한 번 훑을 뿐이라 새 라우트·Server Action·폴링이 0이고 §성능 예산이 무수정이다.
   *
   *  거르는 둘이 계약이다. **아카이브가 `.done`이면 줄이 없다**(끝난 아카이브는 기본 상태라
   *  말할 값이 0이다 — 안 그러면 완료 레인 20장이 전부 같은 문장을 인다). **대상이 `.done`일
   *  때만** 뜬다: 발행부터 rename까지 몇 초 대상이 `.wip`인 창이 있는데 그때는 `.wip` 줄이
   *  이긴다(같은 슬롯이라 겹치지 않는다). 대상이 둘 이상이면 `birth`가 가장 큰 하나만 — 줄이
   *  둘이 되면 카드 높이가 갈린다. */
  const archives = new Map<string, Ticket>();
  for (const a of tickets) {
    const key = archivesOf(a);
    if (!key || a.state === "done") continue;
    const target = resolveDep(tickets, key, config);
    if (!target || target.state !== "done") continue;
    const prev = archives.get(target.path);
    if (!prev || a.birth > prev.birth) archives.set(target.path, a);
  }
  const viewHref = (v: (typeof VIEWS)[number]["value"]) => {
    const next = new URLSearchParams(sp);
    if (v !== "kanban") next.set("view", v);
    else next.delete("view");
    return qs(next);
  };

  /** 에픽 사이드바 줄의 목적지 — **이미 있는 필터 그릇**에 `epic`을 얹는다(§에픽 결정 5).
   *  다른 파라미터(검색·정렬·뷰)는 `sp` 그대로 남는다. `qs()`가 `rows`-`done`을 지운다 —
   *  에픽이 바뀌면 다른 목록이라 처음 몫부터가 맞다(위 `sortHref`·`viewHref`와 같은 이유). */
  const epicHref = (value: string) => {
    const next = new URLSearchParams(sp);
    next.set("epic", value);
    return qs(next);
  };
  const epicMemoryHref = (epic: string) => `/p/${id}/epics/${encodeURIComponent(epic)}`;

  /** `전체`(§에픽 결정 12) — `epicHref`와 갈리는 점은 `epic`을 **빼는** 것이다(`set("", ...)`이면
   *  `(에픽 없음)`과 같은 값이 된다). 나머지 필터는 `sp` 그대로 남는다. */
  const allEpicHref = (() => {
    const next = new URLSearchParams(sp);
    next.delete("epic");
    return qs(next);
  })();

  /** 에픽 사이드바 접힘(§에픽 결정 13 · §비주얼 §52 ⑦) — 없거나 모르는 값이면 펼침
   *  (`?lane=epic`이 쓰는 그 규약). 토글 링크는 **목록을 안 바꾸므로** `qs()`를 안 쓴다 —
   *  `rows`·`done`을 지우면 접고 펼 때마다 표·칸반이 처음 몫으로 되감긴다. */
  const sidebarOff = sp.get("sidebar") === "off";
  const sidebarToggleHref = (() => {
    const next = new URLSearchParams(sp);
    if (sidebarOff) next.delete("sidebar");
    else next.set("sidebar", "off");
    return next.toString() ? `?${next}` : `/p/${id}/board`;
  })();

  /** 필터 0건 — 두 뷰가 **같은 문구·같은 해제 배지**를 쓴다. 빈 큐와 문구가 다른 이유는 §6이다
   *  (원인이 다르면 다음 행동도 다르다). */
  const noMatch = (
    <div className="flex flex-col items-center gap-3">
      <p className="text-sm text-muted-foreground">
        {query.q
          ? `"${query.q}"${t(locale, "boardPage.noMatch.querySuffix")}`
          : t(locale, "boardPage.noMatch.generic")}
      </p>
      {applied.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {applied.map((a) => (
            <Badge
              key={`${a.param}:${a.value}`}
              variant="secondary"
              render={<Link href={withoutHref(a.param, a.value)} />}
            >
              {a.text}
              <X aria-hidden className="size-3.5" />
            </Badge>
          ))}
        </div>
      )}
      {/* 필터만 지운다 — 뷰는 남긴다. 초기화가 칸반으로 되돌리면 테이블에서 필터를 지울 수 없다 */}
      <Button
        variant="outline"
        size="sm"
        nativeButton={false}
        render={<Link href={view === "kanban" ? `/p/${id}/board` : `/p/${id}/board?view=${view}`} />}
      >
        {t(locale, "boardPage.filter.reset")}
      </Button>
    </div>
  );

  // 완료 레인 자르기(§1 §완료 항) — 스윔레인에서는 **에픽마다** 다시 건다(§에픽 결정 7):
  // 자르는 값(`?done=`)은 하나를 공유하고, 자르는 동작만 그룹마다 따로 돈다(안 그러면 첫 띠가
  // 20건을 다 먹고 아래 띠가 빈다).
  const doneN = doneLimit(sp.get("done"));
  const laneCards = (group: Ticket[], s: (typeof STATUSES)[number]) => {
    if (s !== "done") return { cards: group, trimmed: 0 };
    const cards = [...group].sort((a, b) => b.birth - a.birth).slice(0, doneN);
    return { cards, trimmed: group.length - cards.length };
  };

  // renderCard·표뷰 둘 다 루프 변수 이름이 `t: Ticket`이라 그 안에서는 import한 `t()`가
  // 가려진다 — 미리 여기서 구해 둔다(§0-16, `f3a8794e`).
  const emptyTitle = t(locale, "boardPage.title.empty");

  /** 칸반 카드 하나 — 기본 3레인·스윔레인 둘 다 같은 카드를 그린다(§에픽 결정 1: 카드 내용은
   *  무수정 — 에픽은 띠 머리·사이드바가 이미 말하므로 카드에 배지를 더 안 단다). */
  const renderCard = (t: Ticket) => {
    const reply = replyTo(tickets, t, config);
    return (
    // 카드 틀은 `components/board-card.tsx`(P631-2)다. 값 계산은 여기 남고 노드로 넘어간다.
    // 카드 전체가 상세로 가는 링크다(테이블 행과 같은 규칙 - 행 액션 버튼이 없어서 안전하다).
    // 칸반 카드는 레인이 상태를 말하므로 배지를 달지 않는다 - 예외가 `답변 대기`다(§1 보드 요구사항 항).
    // `deps 대기`는 배지를 얹지 않는다 - deps 줄의 주황색 <DepBadge>가 그 표시다(사람 요청 `bd2062cb`).
    // 에픽으로 끄는 소스는 `open` 카드뿐이고 `wip` 카드는 레인 드래그의 소스다(스윔레인에서는 못 든다).
    // 명시적 `false`가 필요하다 - 카드 안 해시가 `<a>`라 안 두면 브라우저 기본 링크 드래그가 남는다.
    <BoardCard
      key={t.path}
      stem={t.stem}
      hash={t.hash}
      href={href(t)}
      title={t.title}
      titleNode={
        // `layered`가 표식 앵커에만 `relative z-10`을 준다(§9 - 카드 전체 링크 위로 표식만 올린다)
        t.title ? <TitleRefs title={t.title} refs={titleRefs} locale={locale} layered /> : emptyTitle
      }
      priority={t.priority}
      locale={locale}
      draggable={t.state === "open" || (t.state === "wip" && !laneMode)}
      autopilotFailed={isAutopilotFailed(t)}
      reply={reply ? { hash: reply.hash, title: reply.title, href: href(reply) } : null}
      statusBadge={
        isAwaiting(t) ? (
          <StatusBadge
            status={isAutopilotFailed(t) ? "autopilotFailed" : "awaiting"}
            days={daysSince(t.mtime)}
            locale={locale}
          />
        ) : isPolling(t) ? (
          <PollingBadge ticket={t} now={now} locale={locale} />
        ) : (
          backoffByHash.has(t.hash) && (
            <RetryingBadge mark={backoffByHash.get(t.hash)!} now={now} locale={locale} />
          )
        )
      }
      // 조건(스크립트 본문)이 아니라 세션이 `## 결과` 첫 줄에 적은 사유다(§폴링 대기 개정 2)
      pollingReason={isPolling(t) ? pollingReasonOf(t.body) : null}
      kindText={reply ? tr(locale, "kind.label.reply") : t.kind ? kindLabel(t.kind, locale) : "—"}
      assignee={(() => {
        const assignee = assigneeOf(t);
        if (!assignee.name) return "—";
        // §5-5 §할당 입구 둘 §보드 표시 - persona:가 빈 스쿼드 티켓은 squad: 값으로 떨어진다
        return assignee.squad ? (
          <SquadBadge name={assignee.name} />
        ) : (
          <PersonaBadge name={assignee.name} color={colors[assignee.name]} state={t.state} />
        );
      })()}
      worker={<WipWorker t={t} locale={locale} />}
      deps={
        t.deps.length > 0 &&
        depBadges(tickets, t, config).map((d) => (
          <DepBadge key={d.hash} hash={d.hash} kind={d.kind} href={d.hit ? href(d.hit) : undefined} locale={locale} />
        ))
      }
      // 답변은 여기서 바로 단다(§1 요구사항 항, 사람 요청 `14c88df4`) - 상세와 같은 스레드 - 폼 - 액션이다
      answer={
        isAwaiting(t) && (
          <AnswerDialog
            project={id}
            hash={t.stem}
            title={t.title}
            answerFile={`${awaitingOf(t)}${config.done}.md`}
            thread={threadOf(tickets, t, config, { foldQuotes: true })}
            options={lastQuestionOptions(threadOf(tickets, t, config))}
            defaultAnswer={defaultAnswerOf(t)}
            body={bodyWithoutQuestions(t.body)}
            vault={vault}
            refs={answerRefs}
          />
        )
      }
      // 카드의 마지막 자식 - `.wip`에는 이 세션이 방금 한 일 한 줄(§1-1 - §비주얼 §36), 완료 카드에는
      // 아카이브 한 줄이 같은 슬롯에 뜬다(§5-3 §표시 규약 ③ - 두 Map의 조건이 배타다)
      footer={wipLines?.get(t.path) ?? archiveLine(archives.get(t.path), href, locale)}
    />
    );
  };

  // `?lane=epic`(§에픽 결정 7) — 모르는 값·없으면 지금 모양 그대로다. 순서·존재는 `rows`
  // (이미 필터를 지난 목록)에서 나온다 — `?epic=`과 직교하는 것도 그래서 저절로다: 그 필터가
  // `rows`를 이미 한 에픽으로 좁혔다면 여기 남는 것도 하나뿐이다(따로 처리할 것이 없다).
  const laneMode = sp.get("lane") === "epic";
  const epicLanes = laneMode
    ? await Promise.all(
        epicsFromTickets(rows).map(async ({ epic, workers }) => ({
          epic,
          workers,
          title: epic === NO_EPIC ? null : await epicTitle(project.root, epic),
        })),
      )
    : [];

  return (
    // 보드만 자기 높이를 뷰포트에 맞춘다(§1 · §비주얼 §4). 셸 → `main` → 여기 → 스트립 → 레인이
    // 한 사슬이고 **한 칸이라도 `min-h-0`이 빠지면** 그 칸이 내용만큼 늘어나 문서가 도로 길어진다.
    // 위에서 고정되는 것(h1 · 툴바)은 그대로 두고 마지막 칸(레인 · 테이블 바디)만 flex-1이다.
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <BoardPolling project={id} rev={boardRevision(project.root)} />

      <div className="flex items-center justify-between gap-4">
        {/* 보드 > <제목> (P번호)(§에픽 결정 21) — 표기는 에픽 화면 머리(`epics/[[...epic]]/page.tsx`
            142-147행)를 그대로 물려받는다. `보드`는 리터럴이 아니라 링크도 아니다 */}
        <h1 className="flex items-baseline gap-2 text-lg font-semibold">
          <span>{t(locale, "shell.nav.board")}</span>
          {query.epic !== null && (
            <>
              <span className="font-normal text-muted-foreground">{">"}</span>
              <span>
                {query.epic === ""
                  ? t(locale, "board.epic.none")
                  : (titles[query.epic] ?? t(locale, "board.epic.noTitle"))}
              </span>
              {query.epic !== "" && (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  ({query.epic})
                </span>
              )}
            </>
          )}
        </h1>
        {/* 발행도 접수도 라우트가 아니라 **이 화면의 다이얼로그**다(§3) — 눌러도 URL이 안 바뀌므로
            필터·검색·뷰·스크롤이 그대로 남고 취소가 곧 닫기다. 내비를 5개로 늘리지 않는다.
            `요구 접수`가 primary·오른쪽이다(사람 요청 `08e23555`) */}
        <div className="flex items-center gap-2">
          <NewTicketDialog
            project={id}
            personas={personaChoices}
            squads={squadChoices}
            colors={colors}
            deps={depOptions}
            personaDir={config.personas}
            variant="outline"
            hotkey
            vault={vault}
          />
          <RequestDialog project={id} vault={vault} />
        </div>
      </div>

      {total === 0 ? (
        // 빈 큐 — 필터 0건과 다른 문구다(§6). 원인이 다르므로 다음 행동도 다르다.
        <EmptyState
          text={t(locale, view === "sessions" ? "boardPage.sessions.empty" : "boardPage.empty.noTickets")}
          // 버튼은 여전히 1개고(§6) 우상단과 **같은 다이얼로그**를 연다. 변종만 기본값이다 —
          // 큐가 비었다는 신호에 대한 다음 행동은 발행이다(§3).
          action={
            <NewTicketDialog
              project={id}
              personas={personaChoices}
              squads={squadChoices}
              colors={colors}
              deps={depOptions}
              personaDir={config.personas}
              hotkey
              vault={vault}
            />
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <BoardSearch />
            <BoardFilter
              param="kind"
              label={t(locale, "boardPage.column.kind")}
              options={kinds.map((k) => ({ value: k, label: kindLabel(k, locale) }))}
            />
            <BoardFilter
              param="persona"
              label={t(locale, "boardPage.column.persona")}
              options={personas.map((p) => ({ value: p, label: p, color: colors[p] }))}
              dot
            />
            <BoardFilter
              param="status"
              label={t(locale, "boardPage.column.status")}
              options={STATUS_OPTIONS.map((s) => ({ value: s, label: statusLabel(s, locale) }))}
              // 기본이 6개 전부이므로 1클릭으로 접을 값어치가 있는 쪽은 `완료 숨기기`다
              // (슬롯은 1개 그대로다). `defaults`는 팝오버 체크·트리거 라벨이 **실효값**을
              // 그리게 한다: 파라미터가 없어도 6개가 전부 체크된다.
              defaults={[...STATUS_OPTIONS]}
              preset={{ label: t(locale, "boardPage.filter.hideDone"), values: HIDE_DONE_STATUSES }}
            />
            <div className="ml-auto flex items-center gap-2">
              {views.map((v) => (
                <Button
                  key={v.value}
                  size="sm"
                  variant={view === v.value ? "secondary" : "ghost"}
                  nativeButton={false}
                  aria-current={view === v.value ? "page" : undefined}
                  render={<Link href={viewHref(v.value)} />}
                >
                  {t(locale, v.labelKey)}
                </Button>
              ))}
              {/* `shrink-0`은 idle 워커 풀이 이 줄을 떠난 뒤에도 남는다(풀은 이제 셸 하단 바다 —
                  §1-2 §자리 개정). 이 큐의 실제 문구에서는 **있으나 없으나 같고**(390·768·1440에서
                  건수 157.4 × 16 · 1줄 · 넘침 0으로 동일), 갈리는 것은 최장 문구(건수 + 완료 숨김
                  + 칸반 각주)뿐이다: 없으면 390에서 **두 줄이 되어 툴바가 108 → 112px**로 자라고
                  그만큼 레인이 짧아진다(§1 §보드는 세로로 화면에 맞는다의 고정 요소 넷 중 하나다).
                  붙여 두면 한 줄로 남는다 — 그 폭에서 문서는 이미 가로로 흐르고 있다(레인 138px) */}
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {view === "sessions"
                  ? `${t(locale, "boardPage.sessions.countLabel")} ${sessions.length}${t(locale, "boardPage.sessions.unit")}`
                  : rows.length === total
                  ? `${t(locale, "boardPage.count.label")} ${total}${t(locale, "boardPage.unit.count")}`
                  : `${t(locale, "boardPage.count.label")} ${rows.length} / ${total}${t(locale, "boardPage.unit.count")}`}
                {/* 완료가 빠졌다는 사실은 여기서만 알려 준다 — 두 뷰 공통이고 0건 화면에서도 뜬다
                    (큐가 완료뿐이면 이 링크가 유일한 출구다). 상태 6값 URL로 간 화면에서는
                    실효 집합에 `done`이 있으므로 이 줄이 사라진다 */}
                {hiddenDone > 0 && (
                  <>
                    {" · "}
                    <Link
                      href={allStatusHref}
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      {`${t(locale, "boardPage.count.hiddenPrefix")} ${hiddenDone}${t(locale, "boardPage.unit.count")} ${t(locale, "boardPage.count.hiddenSuffix")}`}
                    </Link>
                  </>
                )}
                {/* 레인 3개에 `할당됨`이 없어서 칸반에서는 레인 합계 < 표시 건수가 된다.
                    어긋난 숫자를 설명 없이 두지 않는다(§1 보드) — 그 티켓으로 가는 링크는
                    배너가 갖고 있다(§0-2). 0건이면 어긋나지 않으므로 각주도 없다 */}
                {view === "kanban" && undispatched > 0 && (
                  <span className="ml-1">{`(${t(locale, "boardPage.undispatched.prefix")} ${undispatched}${t(locale, "boardPage.undispatched.suffix")})`}</span>
                )}
              </span>
            </div>
          </div>

          {/* 드롭 실패 한 줄(§비주얼 §52 ⑤ (5)) — 툴바 아래·2단 행 위, 폭 전체 하나. 위 줄이
              이미 보드 전체에 대한 사실(티켓 N/M건)을 드는 자리라 같은 높이에 뜬다. 쉼에는
              아무것도 안 그린다 — `EpicDrag`가 실패했을 때만 `<Alert>`를 낸다. */}
          <EpicDrag project={id} />

          {/* 티켓 파일 이상(P474-2) — 0건이면 안 그린다. 제목 줄 오른쪽 버튼이 정리 티켓 한 장을 발행한다(§P479) */}
          {anomalies.length > 0 && (
            <Alert>
              <TriangleAlert aria-hidden className="text-status-stale" />
              <AlertTitle className="flex items-center justify-between gap-2 overflow-visible">
                <span>
                  {locale === "en"
                    ? `${t(locale, "boardAnomaly.title")}: ${anomalies.length}`
                    : `${t(locale, "boardAnomaly.title")} ${anomalies.length}${t(locale, "boardAnomaly.unit")}`}
                </span>
                {fixTicket ? (
                  <Link href={`/p/${id}/tickets/${fixTicket.stem}`} className="text-xs font-normal underline underline-offset-2">
                    {t(locale, "boardAnomaly.fixTicket")} {fixTicket.stem} {statusLabel(statusOf(fixTicket), locale)}
                  </Link>
                ) : (
                  <FixTicketFilesButton projectId={id} />
                )}
              </AlertTitle>
              <AlertDescription className="grid gap-1">
                {anomalies.map((a) => (
                  <span key={`${a.file}:${a.reason}`}>
                    <span className="font-mono">{a.file}</span> - {t(locale, `boardAnomaly.${a.reason}`)}
                  </span>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {/* 왼쪽 에픽 사이드바 + 오른쪽 뷰(칸반 또는 표) — 툴바 **아래**에서만 갈린다
              (§비주얼 §52 ① — `h1`·툴바는 위에서 이미 폭 전체다). `gap-6`은 레인 사이
              `gap-4`보다 한 눈금 커서 넷째 열로 안 읽힌다. */}
          <div className="flex min-h-0 flex-1 gap-6">
            <EpicSidebar
              projectId={id}
              epics={sidebarEpicsWindow}
              allEpics={epics}
              more={epicsShown < sidebarEpics.length}
              titles={titles}
              active={query.epic}
              hrefFor={epicHref}
              allHref={allEpicHref}
              allActive={query.epic === null}
              memoryHrefFor={epicMemoryHref}
              collapsed={sidebarOff}
              toggleHref={sidebarToggleHref}
              locale={locale}
            />
            {view === "kanban" ? (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
                {/* 필터 0건이라도 **컬럼은 남긴다** — 컬럼이 사라지면 필터를 지운 건지 데이터가
                    없는 건지 구분이 안 된다(테이블 헤더를 남기는 것과 같은 이유, §6) */}
                {rows.length === 0 && (
                  <div className="rounded-md border border-dashed px-6 py-6">{noMatch}</div>
                )}
                {laneMode ? (
                  // 스윔레인(§에픽 결정 7 · §비주얼 §52 ③) — 열은 그대로 3개, 에픽마다 가로 띠로
                  // 갈린다. 기본 레인과 달리 세로 스크롤은 스트립 전체에서 **하나**다 — 열 머리가
                  // 그 스크롤러 **밖**으로 올라가 늘 보인다(§52 ③ §열 머리). 호버 관계선·레인 이동
                  // 모션은 여기서 안 그린다 — 둘 다 `[data-lane]`의 **자기 스크롤**을 전제로 보이는
                  // 판정을 재는데(`laneVisible`) 여기는 그 전제가 깨진다. 스윔레인은 기본 꺼짐이고
                  // (§에픽 결정 7) 이 둘은 진행 표시용 오버레이라 없어도 카드·deps·상태는 그대로다.
                  <div className="relative -mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-x-auto px-1 pb-2">
                    <div className="flex gap-4">
                      {STATUSES.map((s) => (
                        <div key={s} className="flex flex-1 min-w-72 items-center justify-between gap-2">
                          <StatusBadge status={s} locale={locale} />
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {
                              rows.filter((t) => (statusOf(t) === "blocked" ? "open" : statusOf(t)) === s)
                                .length
                            }
                            {t(locale, "boardPage.unit.count")}
                          </span>
                        </div>
                      ))}
                    </div>
                    {/* `-m-1 p-1`은 <Card>의 `ring-1`이 이 세로 스크롤러 끝에서 안 잘리게 하는
                        여백이다(위 가로 스트립의 `-mx-1 px-1`과 같은 이유) */}
                    <div className="-m-1 min-h-0 flex-1 space-y-6 overflow-y-auto p-1">
                      {epicLanes.map(({ epic, title, workers }) => {
                        // 라벨은 사이드바 항목과 **같은 값**으로 조립한다(§에픽 결정 7 · §1 - 한
                        // 사실을 두 모양으로 그리지 않는다). `(에픽 없음)`은 P번호가 없는 값이라
                        // 제목 조회도 표식도 없다(그 항목은 갈 디렉터리가 없다) — `board.epic.none`.
                        const label =
                          epic === NO_EPIC ? t(locale, "board.epic.none") : (title ?? t(locale, "board.epic.noTitle"));
                        const laneRows = rows.filter((r) => (epicOf(r) || NO_EPIC) === epic);
                        return (
                          // 드롭이 받는 상자는 띠 전체다(머리 + 열 셋) — 카드 위에 놓아도 이
                          // 블록이 받는다(§비주얼 §52 ⑤ (3), 과녁을 넓게). 링도 같은 상자에 얹는다
                          // (사이드바처럼 별도 `data-epic-ring`이 없으면 `EpicDrag`가 이 상자
                          // 자신을 쓴다). `(에픽 없음)`도 값이 빈 문자열인 채로 후보다(§결정 8).
                          <div key={epic} data-epic-drop={epic === NO_EPIC ? "" : epic}>
                            {/* P번호 등급(§에픽 결정 11 · §비주얼 §52 ③) — 라벨과 다른 요소,
                                한 등급 아래. 순서 [라벨] [P번호] [빠짐 표식] [n건] [워커 칩].
                                `flex-nowrap`(§52 ⑥-2) — 자르지 않고 라벨이 먼저 양보하는 자리다 */}
                            <div className="sticky top-0 z-10 flex flex-nowrap items-baseline gap-2 bg-background pb-2 text-sm font-medium">
                              <span className="min-w-0 truncate">{label}</span>
                              {epic !== NO_EPIC && (
                                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                                  ({epic})
                                </span>
                              )}
                              {epic !== NO_EPIC && !title && (
                                <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-stale" />
                              )}
                              {/* 드래그 중 "놓으면 이 에픽으로" 문장이 이 슬롯에 대신 든다(§52 ⑤ (3)) */}
                              <span data-epic-line className="shrink-0 text-xs font-normal text-muted-foreground">
                                {laneRows.length}
                                {t(locale, "boardPage.unit.count")}
                              </span>
                              <WorkerChips names={workers} locale={locale} />
                            </div>
                            <div className="flex gap-4">
                              {STATUSES.map((s) => {
                                const group = laneRows.filter(
                                  (r) => (statusOf(r) === "blocked" ? "open" : statusOf(r)) === s,
                                );
                                const { cards, trimmed } = laneCards(group, s);
                                const cardEls = cards.map(renderCard);
                                return (
                                  <div
                                    key={s}
                                    data-lane
                                    className="flex flex-1 min-w-72 flex-col gap-2 rounded-lg border bg-surface p-2"
                                  >
                                    {group.length === 0 ? (
                                      <p className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                                        {t(locale, "boardPage.count.zero")}
                                      </p>
                                    ) : s === "done" ? (
                                      <BoardDoneLane more={trimmed > 0}>{cardEls}</BoardDoneLane>
                                    ) : (
                                      cardEls
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  /* 레인은 이 스트립의 가로를 균등하게 나눠 갖는다(`flex-1`) — 남는 폭이 없다(§1 보드).
                     `min-w-72`(288)가 하한이라 스트립이 896px보다 좁아지면 거기서 멈추고 그때만
                     가로 스크롤로 넘긴다(§4 사이드바를 안 쓰는 이유).
                     `-mx-1 px-1`은 스크롤 컨테이너의 클리핑 여백이다: <Card>의 테두리는 `ring-1`(=
                     border box **밖에** 그리는 box-shadow)이라 카드가 컨테이너 끝에 딱 붙으면
                     양끝 카드의 왼/오른쪽 테두리가 잘려 카드가 열려 보인다. 음수 마진으로 되돌려
                     컬럼은 페이지 거터(main px-6)에 그대로 정렬시킨다.
                     세로는 여기서 멈춘다 — 스트립이 남은 높이를 전부 먹고(`min-h-0 flex-1`)
                     세로 스크롤은 레인 안에서 일어난다(§1). 두 축이 공존한다: 여기가 가로다.
                     `relative`는 호버 관계선의 좌표 원점이다(§비주얼 §17) — 오버레이가 이 스크롤
                     컨테이너의 `absolute` 자식이라 콘텐츠와 함께 스크롤한다(가로 추종이 공짜다). */
                  <div className="relative -mx-1 flex min-h-0 flex-1 gap-4 overflow-x-auto px-1 pb-2">
                    {STATUSES.map((s) => {
                      // 컬럼 배정은 테이블 상태 컬럼과 **같은 판정**이다(queue.ts statusOf 하나뿐) —
                      // 렌더 직전에 `blocked → 대기`만 한 번 접는다. 레인 배정은 표현이지 상태가
                      // 아니므로 이 접기는 여기 있고 `queue.ts`에 `laneOf`를 만들지 않는다(§1 보드).
                      const group = rows.filter(
                        (t) => (statusOf(t) === "blocked" ? "open" : statusOf(t)) === s,
                      );
                      // `완료` 레인은 **최근 것부터**다. `rows`의 순서를 믿지 않고 `birth`로 다시
                      // 정렬한다 — `?sort=`는 칸반에도 살아 있어서 정렬을 걸면 "최근 20건"이
                      // "제목순 20건"이 된다(URL 정렬은 이 레인에 끼어들지 않는다).
                      // 자르는 것은 카드뿐이다: 아래 머리 건수는 `group.length`(자르기 전) 그대로다.
                      // 어느 화면에서든(기본 보드 · `?status=done` 포함) `doneLimit(?done=)`장만
                      // 그린다 — `trimDone` 갈래는 없다(§1 §완료 항, 요구 `79cad792`).
                      const { cards, trimmed } = laneCards(group, s);
                      const cardEls = cards.map(renderCard);
                      return (
                        // 레인 높이는 스트립이 준다(flex 기본 stretch) — 머리는 그 위에 고정으로 남고
                        // 카드 스택만 스크롤한다. 머리를 스크롤러 안에 넣고 sticky를 걸지 않는 이유는
                        // §1에 있다: 건수는 레인 전체에 대한 진술이라 흔들릴 이유가 없다.
                        // `bg-surface rounded-lg border p-2`는 표면 층이다(§비주얼 §33) — 레인 셋이
                        // 같은 종류의 반복이라 셋 다 면을 든다. 가르는 것은 면 대 페이지(1.04)가 아니라
                        // **면 사이의 거터**다. `ring-1`이 아니라 `border`인 이유: 이 컬럼은
                        // `overflow-x-auto` 스트립 안이고 ring은 border box 밖이라 양끝에서 잘린다.
                        // 패딩이 상자 안이라 `flex-1 min-w-72` 폭 배분·레인 피치(304)는 안 바뀌고,
                        // 카드만 18px(테두리 2 + 패딩 16) 좁아진다. 그 8px을 여기서 내는 이유는
                        // 카드에 가로 여백이 없어서다(홈 패널은 줄이 이미 내므로 안 준다).
                        // `data-lane-state`는 <이 레인이 무슨 레인인가>를 적는 표식이지 <과녁이다>가
                        // 아니다(§비주얼 §70 ②) — 소스 카드의 `closest()`가 이 값으로 자기 출신
                        // 레인을 읽는다. 스윔레인에서는 안 붙인다(레인 과녁이 0이므로).
                        <div key={s} data-lane-state={s} className="flex min-w-72 flex-1 flex-col gap-2 rounded-lg border bg-surface p-2">
                          <div className="flex items-center justify-between gap-2">
                            <StatusBadge status={s} locale={locale} />
                            {/* 드래그 중 "놓으면 지금 시작합니다"/"놓으면 할당을 풉니다"가 이
                                슬롯에 대신 든다(§비주얼 §70 ②③, `EpicDrag`의 `[data-lane-line]` 갈래) */}
                            <span data-lane-line className="text-xs tabular-nums text-muted-foreground">
                              {group.length}
                              {t(locale, "boardPage.unit.count")}
                            </span>
                          </div>
                          {/* `-m-1 p-1`은 위 스트립의 `-mx-1 px-1`과 **같은 이유**다 — 세로 overflow가
                              새 클리핑 상자를 만들어 <Card>의 `ring-1`(border box 밖 box-shadow)이
                              네 변에서 잘린다. 음수 마진이 그 여백을 되돌려 간격은 종전 그대로다 */}
                          {/* `data-lane`은 관계선의 **보이는 판정**이 재는 상자다(§1) — 카드가
                              이 스크롤러의 보이는 상자와 안 겹치면 그 획을 안 그린다 */}
                          <div data-lane className="-m-1 min-h-0 flex-1 space-y-2 overflow-y-auto p-1">
                            {group.length === 0 && rows.length > 0 ? (
                              // <EmptyState>는 화면 하나의 빈 상태용이다(py-10 + 1차 액션 버튼). 레인
                              // 3개에 그걸 깔면 같은 버튼이 3개 생긴다 — 여기선 건수 0만 알려 준다.
                              // 전체 0건일 땐 위 블록이 이미 말했으므로 이 자리표시자는 안 그린다(§6).
                              <p className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                                {t(locale, "boardPage.count.zero")}
                              </p>
                            ) : s === "done" ? (
                              // 완료 레인만 무한스크롤이다(§1 §완료 항, 요구 `79cad792`) — 감시행이
                              // 보이면 `?done=`을 20 올려 나머지를 이어 그린다. 잘린 나머지로 가는
                              // 옛 출구 링크는 죽었다: 스크롤이 그 자리에서 같은 일(신호 + 이동)을 한다.
                              <BoardDoneLane more={trimmed > 0}>{cardEls}</BoardDoneLane>
                            ) : (
                              cardEls
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {/* 레인 뒤에 온다 — 카드 위(§17 z 층)에 뜨고 자기 크기를 갖지 않는다.
                        호버·포커스 위임과 좌표 측정은 전부 여기 안이다(§1 상태는 URL에 없다) */}
                    {relations && <BoardRelations relations={relations} />}
                    {/* 두 번째 `absolute` 자식 — 폴링으로 레인이 갈린 카드의 고스트가 나는 층
                        (§비주얼 §20). 관계선과 같은 스트립·같은 좌표계·같은 z를 쓴다 */}
                    <BoardLaneMotion />
                  </div>
                )}
              </div>
            ) : view === "sessions" ? (
              <div className="min-h-0 min-w-0 flex-1 [&>[data-slot=table-container]]:h-full [&>[data-slot=table-container]]:overflow-y-auto">
                {noSessionsYet ? (
                  <div className="rounded-md border border-dashed px-6 py-6 text-center text-sm text-muted-foreground">
                    {t(locale, "boardPage.sessions.empty")}
                  </div>
                ) : (
                <Table>
                  <TableHeader className="sticky top-0 z-20">
                    <TableRow className="h-9 hover:bg-transparent">
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.status")}
                      </TableHead>
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.title")}
                      </TableHead>
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.hash")}
                      </TableHead>
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.persona")}
                      </TableHead>
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.worker")}
                      </TableHead>
                      <TableHead className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]">
                        {t(locale, "boardPage.column.lastActivity")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sessions.length === 0 ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={6} className="px-3 py-6 whitespace-normal">
                          {noMatch}
                        </TableCell>
                      </TableRow>
                    ) : (
                      <BoardRows more={sessions.length > shownRows}>
                        {shownSessions.map(({ id: sessionId, ticket: t, more, recorded }) => {
                          const assignee = assigneeOf(t);
                          return (
                            <SessionRow key={sessionId} project={id} sessionId={sessionId} recorded={recorded}>
                              <TableCell className="px-3 py-0">
                                <StatusBadge status={t.state === "wip" ? "wip" : "done"} locale={locale} />
                              </TableCell>
                              <TableCell className="px-3 py-0">
                                <span className="flex items-center gap-2">
                                  <span className="block max-w-[44ch] truncate text-sm" title={t.title}>
                                    {t.title ? (
                                      <TitleRefs title={t.title} refs={titleRefs} locale={locale} layered />
                                    ) : (
                                      emptyTitle
                                    )}
                                  </span>
                                  {!recorded && (
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                      {tr(locale, "boardPage.sessions.noRecord")}
                                    </span>
                                  )}
                                </span>
                              </TableCell>
                              <TableCell className="px-3 py-0">
                                <Link href={href(t)} className="rounded-sm font-mono text-xs text-muted-foreground">
                                  {t.hash}
                                </Link>
                                {more > 0 && (
                                  <span className="ml-1 text-xs tabular-nums text-muted-foreground">+{more}</span>
                                )}
                              </TableCell>
                              <TableCell className="px-3 py-0 text-sm">
                                {!assignee.name ? (
                                  "—"
                                ) : assignee.squad ? (
                                  <SquadBadge name={assignee.name} />
                                ) : (
                                  <PersonaBadge name={assignee.name} color={colors[assignee.name]} state={t.state} />
                                )}
                              </TableCell>
                              <TableCell className="px-3 py-0">
                                <span
                                  className="block max-w-[24ch] truncate font-mono text-xs text-muted-foreground"
                                  title={t.fm.owner ?? ""}
                                >
                                  <WipWorker t={t} full locale={locale} />
                                </span>
                              </TableCell>
                              <TableCell className="px-3 py-0 text-xs tabular-nums text-muted-foreground">
                                {when(t.mtime)}
                              </TableCell>
                            </SessionRow>
                          );
                        })}
                      </BoardRows>
                    )}
                  </TableBody>
                </Table>
                )}
              </div>
            ) : (
              /* 바디가 스크롤러고 헤더 행은 그 안에서 고정이다(§1) — 뷰를 토글해도 페이지 높이가
                 안 변한다. 세로 스크롤을 **shadcn Table의 컨테이너**(이미 `overflow-x-auto`인 그
                 div)에 걸어야 한다: `sticky`의 기준은 가장 가까운 스크롤 상자라, 바깥에 새
                 스크롤러를 두면 헤더가 그 스크롤을 못 따라간다(컨테이너가 그 사이에 낀다).
                 컨테이너는 className을 안 받으므로(shadcn CLI 산출물 — 손대지 않는다) 부모에서
                 자식 선택자로 준다. */
              <div className="min-h-0 min-w-0 flex-1 [&>[data-slot=table-container]]:h-full [&>[data-slot=table-container]]:overflow-y-auto">
                <Table>
                  {/* 헤더 행은 스크롤러 안에서 고정이다(§1). `thead`에 걸고 셀에도 배경을 준다 —
                      `thead`만으로는 collapse된 표에서 셀 배경이 없어 행이 비쳐 보인다 */}
                  <TableHeader className="sticky top-0 z-20">
                    <TableRow className="h-9 hover:bg-transparent">
                      {columns.map(({ key, label }) => {
                        // 파라미터가 없으면 화면이 `생성일` 내림차순으로 떠 있다 — 그 자리에서
                        // 헤더도 활성 + `ArrowDown`이다(§1 보드. 아니면 헤더가 거짓말을 한다).
                        // 클릭 3단계는 이 표시와 무관하게 `sortHref`가 실제 `sortKey`로 정한다 —
                        // `생성일`에 특례가 없다.
                        const active = key === (sortKey ?? TABLE_DEFAULT_SORT);
                        const Icon = !active
                          ? ChevronsUpDown
                          : desc || !sortKey
                            ? ArrowDown
                            : ArrowUp;
                        return (
                          // 배경은 셀이 든다(위 `thead` 주석). 행의 `border-b`는 collapse된 표에서
                          // 고정된 헤더를 안 따라오므로 밑줄을 `inset` 그림자로 셀에 직접 그린다
                          // (색은 같은 `--border` 토큰).
                          <TableHead
                            key={key}
                            className="h-9 bg-background px-3 text-xs font-medium shadow-[inset_0_-1px_0_var(--border)]"
                          >
                            <Link
                              href={sortHref(key)}
                              aria-label={`${label} ${t(locale, "boardPage.sort.ariaSuffix")}`}
                              className={`inline-flex items-center gap-1 rounded-sm ${
                                active ? "text-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {label}
                              <Icon aria-hidden className="size-3.5 opacity-60" />
                            </Link>
                          </TableHead>
                        );
                      })}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tableRows.length === 0 ? (
                      // 필터 0건 — 헤더는 남긴다(컬럼이 사라지면 필터를 지운 건지 데이터가 없는 건지
                      // 구분이 안 된다). 문구·액션이 빈 큐와 다른 이유도 같다(§6).
                      <TableRow className="hover:bg-transparent">
                        {/* 검색어가 길면 그 한 줄이 표를 넓힌다 — `colSpan` 셀은 `whitespace-normal`(§6). */}
                        <TableCell colSpan={columns.length} className="px-3 py-6 whitespace-normal">
                          {noMatch}
                        </TableCell>
                      </TableRow>
                    ) : (
                      // 행은 여기서 **앞 `shownRows`개만** 그린다 — 바닥에 닿으면 `BoardRows`가
                      // `?rows=`를 30 올려 다음 몫을 받아 온다(§1 보드 §테이블 바디는 30행씩 ·
                      // §성능 예산 §초과분 ②). 건수 줄은 이 값과 무관하다.
                      <BoardRows more={tableRows.length > shownRows}>
                        {tableRows.slice(0, shownRows).map((t) => {
                          // 이어받기(§P294 §미완으로 끝나는 세션 결정 3) — 같은 `resolveDep`,
                          // 큐에 없는 stem이면 `contTarget`이 `null`이라 배지에 링크가 안 붙는다.
                          const cont = continuedOf(t);
                          const contTarget = cont ? resolveDep(tickets, cont, config) : null;
                          return (
                          // 행 전체가 상세로 가는 링크다 — 해시 셀의 링크를 행 크기로 늘린다(§7 대비:
                          // 여기는 행 액션 버튼이 없어서 행 링크가 안전하다). deps 배지는 그 위에 뜬다.
                          <TableRow key={t.path} className="relative h-9 focus-within:bg-muted/50">
                            <TableCell className="px-3 py-0">
                              {isAwaiting(t) ? (
                                <StatusBadge
                                  status={isAutopilotFailed(t) ? "autopilotFailed" : "awaiting"}
                                  days={daysSince(t.mtime)}
                                  locale={locale}
                                />
                              ) : backoffByHash.has(t.hash) ? (
                                <RetryingBadge mark={backoffByHash.get(t.hash)!} now={now} locale={locale} />
                              ) : (
                                // 이어받기 링크는 늘어난 행 링크 위에 뜨게 둔다(위 deps 배지와 같은 이유)
                                <span className="relative z-10">
                                  <StatusBadge
                                    status={statusOf(t)}
                                    continued={!!cont}
                                    href={contTarget ? href(contTarget) : undefined}
                                    locale={locale}
                                  />
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 py-0">
                              {/* §비주얼 §49 — 미터는 해시 셀 **안**, 링크 **앞**이라 새 열이 안 는다.
                                  장식이라 `<Link>` 밖에 둔다(행 전체가 이미 링크다) */}
                              <span className="inline-flex items-center gap-1">
                                <PriorityMeter priority={t.priority} locale={locale} />
                                {/* §비주얼 §31 ② 갈래 A — ①과 같다. 밑줄 없음 */}
                                <Link
                                  href={href(t)}
                                  className="rounded-sm font-mono text-xs text-muted-foreground after:absolute after:inset-0"
                                >
                                  {t.hash}
                                </Link>
                              </span>
                            </TableCell>
                            {/* title은 자르고 전문은 `title` 속성으로 본다(§6). tooltip은 클라이언트
                                컴포넌트라 행마다 하나씩 두면 테이블이 통째로 클라이언트가 된다 */}
                            <TableCell className="px-3 py-0">
                              {/* 폭 상한은 1440에서 컬럼 8개가 다 들어가도록 잡은 값이다(§4 사이드바를
                                  쓰지 않는 이유). deps가 4개 넘게 달린 행은 가로 스크롤로 넘긴다 */}
                              <span className="block max-w-[34ch] truncate text-sm" title={t.title}>
                                {t.title ? (
                                  <TitleRefs title={t.title} refs={titleRefs} locale={locale} layered />
                                ) : (
                                  emptyTitle
                                )}
                              </span>
                            </TableCell>
                            <TableCell className="px-3 py-0 text-sm">
                              {replyTo(tickets, t, config)
                                ? tr(locale, "kind.label.reply")
                                : t.kind
                                  ? kindLabel(t.kind, locale)
                                  : "—"}
                            </TableCell>
                            {/* 배지가 셀의 `text-sm`을 대체한다(§비주얼 §12) — 셀에 남은 `text-sm`은
                                배지가 없는 `—`(담당 없음) 한 글자용이다. Badge는 제 `text-xs`를 갖는다 */}
                            <TableCell className="px-3 py-0 text-sm">
                              {(() => {
                                const assignee = assigneeOf(t);
                                if (!assignee.name) return "—";
                                // §5-5 §보드 표시 — persona:가 빈 스쿼드 티켓은 squad: 값으로 떨어진다.
                                // 색 점은 안 그린다.
                                return assignee.squad ? (
                                  <SquadBadge name={assignee.name} />
                                ) : (
                                  <PersonaBadge
                                    name={assignee.name}
                                    color={colors[assignee.name]}
                                    state={t.state}
                                  />
                                );
                              })()}
                            </TableCell>
                            <TableCell className="px-3 py-0">
                              {t.deps.length === 0 ? (
                                <span className="text-sm text-muted-foreground">—</span>
                              ) : (
                                // 배지는 늘어난 행 링크 위에 뜨게 둔다 — 안 그러면 deps 클릭이 행에 먹힌다
                                <span className="relative z-10 flex items-center gap-1">
                                  {depBadges(tickets, t, config).map((d) => (
                                    <DepBadge
                                      key={d.hash}
                                      hash={d.hash}
                                      kind={d.kind}
                                      href={d.hit ? href(d.hit) : undefined}
                                      locale={locale}
                                    />
                                  ))}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 py-0 text-xs tabular-nums text-muted-foreground">
                              {when(t.birth)}
                            </TableCell>
                            <TableCell className="px-3 py-0">
                              {/* 값·컬럼 무수정 — 전문이 그대로 남고 그 안의 워커 이름만 마크로 뜬다
                                  (§비주얼 §19 ②). 폭 제약·`title` 툴팁도 종전 그대로다 */}
                              <span
                                className="block max-w-[24ch] truncate font-mono text-xs text-muted-foreground"
                                title={t.fm.owner ?? ""}
                              >
                                <WipWorker t={t} full locale={locale} />
                              </span>
                            </TableCell>
                            {/* 스윔레인 대신 표를 잡는 컬럼(§에픽 결정 7 §표뷰) — 값 그대로,
                                친절한 제목 조회는 안 한다(행마다 fs 읽기가 늘어난다) */}
                            <TableCell className="px-3 py-0 text-sm text-muted-foreground">
                              {epicOf(t) || "—"}
                            </TableCell>
                          </TableRow>
                          );
                        })}
                      </BoardRows>
                    )}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
