"use client";

/** 홈 대화 뷰 (DESIGN.md §7 · §비주얼 §24) — 묻고 · 답이 그려지고 · 대화를 갈아 끼운다.
 *
 *  **새 그릇을 하나도 안 짓는다**(§24). 말풍선 스레드는 §13(`MessageScroller*` · `Message` ·
 *  `Bubble variant="outline"`), 입력 form은 §21 그대로(`input-group` · `⌘↵` · `aria-disabled`),
 *  진행 표식은 §18 ④의 클래스 목록, 실패는 §6 3요소, 대화 목록은 **좌측 패널의 `button` 목록**
 *  이다(`div` 둘 + `button` — `01e5293b`이 팝오버를 걷었다). 이 파일이 정하는 것은
 *  **무엇을 어디에 쓰느냐**뿐이고 새 컴포넌트 · 새 토큰은 0이다.
 *
 *  **대화가 여럿이다**(§7 — 요구 `c5d22429`). 목록도 `current`도 서버 파일에 있고
 *  (`home-sessions.json`), 화면은 **폴링 응답 하나**로 그 둘과 스레드를 같이 받는다.
 *  라우트는 안 는다 — 대화 선택이 URL이 아니라 그 파일이다. 그래서 `새 대화`는 지우는 버튼이
 *  아니라 **여는 버튼**이고 `alert-dialog` 확인이 없다: 옛 대화가 한 클릭 거리에 남는다.
 *
 *  **`<SessionStream>`을 가져오지 않는다**(§7 · §24). 저건 티켓 `stem`에 묶여 있고 참견·이어받기
 *  폼을 달고 있다 — 끌어오면 그 안에 티켓 없는 경로가 하나 더 생긴다. 재사용하는 것은 화면이
 *  아니라 **읽기 코어**(`lib/transcript.ts`)이고, 그건 `lib/home-session.ts`의 `pollHome`이 부른다.
 *
 *  **접힌 줄(§9 · §2-6 ②)은 렌더러 한 벌을 그대로 부른다**(§7 §스레드가 트랜스크립트 전부를
 *  그린다, 티켓 `08345f02`). `toTurns`가 도구·생각·`tool_result`·서브 줄을 전부 `role: "line"`
 *  으로 낸 뒤(그 판정은 `lib/home-session.ts`가 든다 — 이 파일은 종을 고르지 않는다), 아래
 *  `grouped`가 말풍선 사이 연속 `line`을 한 묶음으로 접고 `session-stream.tsx`의 `<Bundle>`이
 *  그 묶음을 그린다 — 그 파일이 export하는 유일한 이유가 이 재사용이다. 두 화면이 같은
 *  사건을 다른 모양으로 그리면 어느 쪽이 정본인지 화면이 말을 못 하므로, 컴포넌트 통째(폼까지
 *  딸린 `<SessionStream>`)를 가져오는 대신 **줄 렌더러만** 좁혀서 가져온다.
 *
 *  **사람 질문 말풍선만 낙관적으로 그린다**(§7 §천장이 없다 ③ — 요구 `8db4d0f6`). 보내는
 *  순간 그 문장을 스레드 끝에 세운다(`echo`) — 전송이 안 된 것처럼 보이는 문제였다. `askHome`이
 *  실패를 돌려주면 그 말풍선을 걷고 글이 입력칸으로 돌아온다(§21 실패 규칙 무수정). 정본은
 *  여전히 트랜스크립트다 — 첫 폴링이 그 질문 줄을 데려오면 `echo`를 내려 **같은 질문이 두 벌
 *  안 뜬다.** **답에는 여전히 낙관적 에코가 없다** — 도는 동안 보이는 글자는 `partial`(자식의
 *  stdout)이라 지어낼 것이 없다.
 *
 *  **역할이 그릇으로 갈린다 — 사람은 §13 말풍선(`align="end"`), 답은 전폭 산문**(§24 개정).
 *  오른쪽에 뜨는 것이 언제나 이 앱을 쓰는 사람이라는 §13의 판정은 그대로고, 갈린 것은 상대 쪽
 *  그릇뿐이다: 답이 이 화면의 1차 콘텐츠라 `max-w-[80%]`가 읽을 것을 20% 좁힌다.
 *  보이는 라벨 둘(`질문`·`답`)이 사라지므로 **`sr-only`가 협상 대상이 아니다** — 남는 구분이
 *  정렬과 테두리뿐이면 화면을 못 보는 사람에게는 구분이 0이다(§0 "색만으로 의미 전달 금지").
 *
 *  **답 아래 24px 띠는 언제나 하나이고 안이 상태로 갈린다**(§24 개정 ② `51546e85`): 도는 중이면
 *  진행 표식(§18 ④) + `중지`, 끝났으면 `복사` + `다시 답하기`, 중지된 답이면 그 앞에 `중지됨`
 *  한 마디가 더 뜬다. 상태마다 띠를 따로 세우지 않는 이유는 **답이 끝나는 순간 높이가 안
 *  튀어야** 해서다 — 자동 스크롤이 바닥을 물고 있는 화면에서 24px 점프가 가장 나쁘다(§13). */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import Link from "@/components/link";
// `Check`은 **패널에서 빠졌다**(§비주얼 §34 ③). import는 남는다 — 같은 파일의 `복사` 버튼이
// 눌린 뒤 1.2초 동안 그 글리프를 든다(§24 §띠). §34가 *lucide `Check`이 빠진다*고 적은 것은
// 좌측 패널 얘기다.
import {
  ArrowDown,
  Bell,
  CalendarClock,
  Check,
  CircleHelp,
  Copy,
  File,
  FolderTree,
  GitBranch,
  Globe,
  MessageSquare,
  Play,
  Plus,
  Send,
  SquareTerminal,
  Terminal,
  Ticket,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  askHome,
  browserPoolTickets,
  browserPoolSlotsLight,
  clearHome,
  closeTab as closeTabAction,
  saveHomeLayout,
  closeTerminalTab,
  interjectHome,
  openBrowserTabAction,
  openTerminal,
  runCommandInTerminal,
  runCodeInTerminal,
  pollHomeAnswer,
  readPaneConversation,
  pollTabs,
  refreshRefs,
  restartTerminal,
  scmCheckouts,
  scmCommit,
  scmPull,
  scmPush,
  scmRemoteBranches,
  scmSetUpstream,
  scmStage,
  scmStageAll,
  scmStatus,
  scmUnstage,
  stopHome,
  switchHome,
  terminalStatuses,
  type BrowserPoolRow,
  type ScmResult,
} from "@/app/(app)/p/[project]/home/actions";
import {
  createCommandAction,
  deleteCommandAction,
  draftCommandAction,
  lastCommandRunAction,
  resumeCommandAction,
  listCommandsAction,
  updateCommandAction,
} from "@/app/(app)/p/[project]/home/command-actions";
import { listEnvAction } from "@/app/actions";
import type { CommandEntry, CommandSpec, Trigger } from "@/lib/commands";
import { moveItem } from "@/lib/command-flow";
import type { CardState } from "@/lib/home-session";
import {
  AttachmentButton,
  AttachmentChips,
  AttachmentProblems,
  useAttachments,
} from "@/components/attachment-field";
import { AttachmentPreview } from "@/components/attachment-preview";
import { BrowserMirror, browserOwnerLabel, openLink, type LinkTabEventDetail } from "@/components/browser-panel";
import { CopyCommand } from "@/components/copy-command";
import { EmptyState } from "@/components/empty-state";
import { ExplorerPane, ExplorerTree, useExplorerOpen } from "@/components/explorer-ui";
import { FindBar } from "@/components/find-bar";
import { TerminalFindBar, TerminalPanel } from "@/components/terminal-panel";
import { useKeymap } from "@/components/keymap-provider";
import { useLocale, useT } from "@/components/language-provider";
import { backgroundActivityLabel, type Locale } from "@/lib/i18n";
import { Markdown } from "@/components/markdown";
import { SelfHealAlert, useSelfHealRetry } from "@/components/self-heal";
import { getHeld } from "@/components/self-heal-store";
import { chordStep, fabIconKey, fabPlan, fabSlot, newConversationLocked as isNewConversationLocked, type CreateAction } from "@/lib/home-fab";
import { splitAttachments } from "@/lib/attachment-format";
import type { RefIndex } from "@/lib/markdown-refs";
import type { PtyStatus } from "@/lib/pty";
import { ConversationDrawer } from "@/components/conversation-drawer";
import { Bundle, StreamTimerProvider } from "@/components/session-stream";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  Activity,
  Answer,
  AnswerReason,
  Home,
  HomeChunk,
  ScheduleView,
  Tab,
  Turn,
  WorkerSession,
} from "@/lib/home-session";
import {
  activateTab,
  canSplit,
  fitHeights,
  type Measured,
  equalize,
  findPane,
  focusPane,
  minPaneSize,
  paneOfTab,
  reconcileLayout,
  resizeBoundary,
  splitPane,
  dropTab,
  moveTab,
  type Dir,
  type Layout,
  type Pane,
  type PaneNode,
} from "@/lib/pane-layout";
import { FAB_COMBO, formatCombo, matchCombo, SURFACE_COMBOS } from "@/lib/keymap";
import type { Checkout, GitStatus, StatusFile } from "@/lib/source-control";
import {
  activeTabKey,
  mostRecentTab,
  surfaceForTab,
  surfaceFromQuery,
  tabForSurface,
  tabsOnSide,
  tabsToCloseOthers,
  writeStoredActiveTab,
  type Surface,
} from "@/lib/tabs";
import { LINK_SLOT_HASH, LINK_TAB_EVENT } from "@/lib/cdp-relay";
import { useTrackedRouter } from "@/lib/route-pending";
import {
  chatRows,
  chatTabTitle,
  dateTimeLabel,
  groupProgress,
  isOnceWhen,
  isValidWhen,
  nextScheduleDue,
  scheduleRows,
  visibleChatRows,
  dedupeQueued,
} from "@/lib/urls";
import { cn } from "@/lib/utils";

/** 화면이 답할 수 있다고 약속하는 범위가 곧 온보딩 예시 넷이다(§24 — 요구 원문의 예시 +
 *  §7이 스냅샷에 넣기로 한 것). 늘리려면 스냅샷이 먼저 늘어야 한다.
 *
 *  **여기 있는 것은 뒤의 둘뿐이다.** 앞의 둘은 워커 이름을 담아서 이 큐에 실제로 등록된
 *  워커에서 나와야 하고(§24 §앞의 둘은 이 큐에 실제로 등록된 워커 이름), 그 문장은 서버가
 *  만들어 `examples` prop으로 온다 — 워커 0개인 큐에서는 빈 배열이라 예시가 2개다. */
const EXAMPLE_KEYS = ["home.example.ticketsWhy", "home.example.summarizeProtocols"];

/** `새 대화`의 잠금 — **이제 이것 하나다**(§24 §~~잠금 두 자리~~ → 잠금 한 자리. 요구
 *  `4e9e54c5`가 ①을 걷었다: 답이 도는 동안 패널 줄도 이 버튼도 안 잠긴다. 옛 문구
 *  `답이 끝나거나 중지한 뒤에 열 수 있습니다`가 쓰이던 자리가 셋 다 사라져 상수째 걷었다 —
 *  ②는 그 문자열을 안 쓴다. 손잡이 줄 왼쪽의 `<WorkerNote>`가 그 자리다).
 *
 *  지금 대화의 턴이 0건이면 버튼이 **사라지지 않고 자리를 지킨다**(패널에서는 사라짐이 목록을
 *  12px 끌어올린다). **조건이 하나 늘었다**(`1a925a73`) — `턴 0건` **그리고 그 대화에 도는 것이
 *  없다**: 첫 질문 직후는 턴이 아직 0건인데(낙관적 에코가 없다) 그 대화엔 방금 보낸 질문이 있다.
 *  종전에는 걷힌 ①이 이겨서 그 창을 가려 줬고, 그것만 걷으면 화면이 거짓말을 한다. */
const NO_TURNS_KEY = "home.newConversationLocked";

/** `home-session.ts`의 `HOME_PERSONA`와 같은 값 — 그 상수를 이 파일로 못 가져온다(그 모듈은
 *  `node:fs`가 섞인 서버 파일이라 클라이언트 번들이 안 된다 — `Panel` 타입 주석과 같은 근거).
 *  대화·스케줄이 저장한 `persona`가 없을 때 화면이 보여줄 기본값이 이 문자열이다(§7-4 결정 1). */
const DEFAULT_PERSONA = "archive-manager";

/** 좌측 패널이 그리는 것 전부 — **`home-sessions.json`의 형식(`Home`) + 큐에서 파생된 워커 세션**
 *  (§7 좌측 패널). 파일 쪽 타입에 워커 목록을 얹지 않는 이유는 저장하지 않기 때문이다: 저건
 *  우리가 쓰는 파일의 모양이고 이 목록은 매 응답 큐에서 다시 파생된다. `current` 한 칸이
 *  둘을 통틀어 가리키고, 그래서 **체크가 패널 전체에 하나다**(§24).
 *
 *  **`Home`의 `schedules`는 원본이 아니라 `ScheduleView[]`다**(§비주얼 §62) — 화면용 값
 *  (`at`·`overdue`)을 서버가 이미 얹어 보낸다(`nextScheduleDue`가 `node:fs`가 섞인 파일에 있어
 *  클라이언트가 직접 못 잰다). */
type Panel = Pick<Home, "conversations" | "current" | "tabs"> & {
  workers: WorkerSession[];
  schedules: ScheduleView[];
};

/** `activeTabKey`·`writeStoredActiveTab`은 `lib/tabs.ts`가 정본이다 — 티켓 상세의
 *  `홈 탭에서 열기`(`session-stream.tsx`)도 같은 키를 써야 하기 때문이다(§11-11 결정 4). */
function readStoredActiveTab(project: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(activeTabKey(project));
  } catch {
    return null;
  }
}

/** 마운트 시 창의 활성 탭 초기값 — 저장된 값이 지금 탭 목록에 실재할 때만 채택한다(§11-10
 *  결정 1 §첫 인상을 지키던 근거는 활성 탭이 대신 받는다). 다른 창이 그 사이 탭을 닫았으면
 *  실재하지 않으므로 `null`로 물러난다 — 처음 여는 창과 같은 값이다. */
function initialActiveTab(project: string, tabs: Tab[]): string | null {
  const stored = readStoredActiveTab(project);
  return stored !== null && tabs.some((t) => t.id === stored) ? stored : null;
}

/** 좌측 2단의 위 단 — 표면 여섯(§11 결정 1 · §11-11 결정 5 · §비주얼 §72 ①). `browser`는
 *  §11-11(P417-3)이 늘렸다. `Surface` 자체는 `lib/tabs.ts`가 정본이다(§11-9 결정 2 —
 *  `tabForSurface`와 같은 값을 쓴다). */
const SURFACES: { id: Surface; labelKey: string; icon: typeof MessageSquare }[] = [
  { id: "session", labelKey: "home.surface.agent", icon: MessageSquare },
  { id: "schedules", labelKey: "home.schedulesLabel", icon: CalendarClock },
  { id: "terminal", labelKey: "home.surface.terminal", icon: SquareTerminal },
  { id: "scm", labelKey: "home.surface.scm", icon: GitBranch },
  { id: "explorer", labelKey: "home.surface.explorer", icon: FolderTree },
  { id: "browser", labelKey: "home.surface.browser", icon: Globe },
];

/** 탐색기 표면의 훑을 자리 — **활성 탭의 `<pre>`** (P405-1, §7 §훑을 자리는 지금 우측 몸통에
 *  떠 있는 것이다). `find-bar.tsx`의 `MAIN` getter와 같은 관용구다: ref로 안 꿰는 이유가 같다 —
 *  탭을 여닫을 때마다 활성 편집기가 바뀌는데 그때마다 이 ref를 다시 잇는 배선을 늘리는 대신
 *  **바가 열리는 순간**(= 읽는 순간) `document.querySelector`로 지금 것을 집는다. 표식은
 *  `explorer-ui.tsx`의 `data-explorer-active`이고, 파일을 한 개도 안 열었으면 `null`이라
 *  그대로 `0/0`이다(위 소절 온보딩과 같은 처리). */
const EXPLORER_MAIN: RefObject<HTMLElement | null> = {
  get current() {
    return document.querySelector<HTMLElement>("[data-explorer-active] pre");
  },
};
/** 탐색기 표면에서 바를 닫을 때 돌아갈 포커스 — **활성 탭의 `textarea`**(§7 표 §닫을 때
 *  포커스가 가는 곳). 나머지 표면은 프롬프트 칸(`input`)이다. */
const EXPLORER_RESTORE: RefObject<HTMLElement | null> = {
  get current() {
    return document.querySelector<HTMLElement>("[data-explorer-active] textarea");
  },
};

/** 폴링 주기 둘(§7 §답은 흐른다 · §폴링은 서버가 잊어도 안 끊긴다). 자세한 근거는 아래
 *  `useEffect` 머리 주석. **천장은 없다**(§7 §천장이 없다 — 요구 `8db4d0f6`이 서버의
 *  `TIMEOUT_MS`와 여기 있던 `CEILING_MS`를 둘 다 걷었다). 끝의 근거는 결과 객체 · 프로세스의
 *  죽음 · `중지` 셋뿐이다. */
const FAST_MS = 500;
const SLOW_MS = 2_000;

/** §비주얼 §24 실패 5종. **`reason` 코드로 갈린다** — `output` 문장을 되짚으면 문구를 한 자
 *  고치는 날 화면이 조용히 뭉친다(§21 `FAIL` 표와 같은 규약). `other`는 §24에 항이 없는
 *  나머지고 제목 한 줄 + 원문이다. `cmd`가 있는 것은 ① 하나뿐이다. */
const FAIL_KEYS: Record<AnswerReason, { title: string; next?: string; cmd?: string }> = {
  spawn: {
    title: "home.fail.spawn.title",
    next: "home.fail.spawn.next",
    cmd: "which claude",
  },
  auth: {
    title: "home.fail.auth.title",
    next: "home.fail.auth.next",
  },
  timeout: {
    // 이름은 낡았다 — 값의 뜻이 §7 §천장이 없다(`8db4d0f6`)로 죽음 기반이 됐다(`lib/home-session.ts`의
    // `AnswerReason` 주석 참조). `output`은 `exit <코드>`/`signal <신호>` + stderr 꼬리다.
    title: "home.fail.timeout.title",
    next: "home.fail.timeout.next",
  },
  busy: {
    title: "home.fail.busy.title",
    next: "home.fail.busy.next",
  },
  "no-transcript": {
    title: "home.fail.noTranscript.title",
    next: "home.fail.noTranscript.next",
  },
  other: { title: "home.fail.other.title" },
};

export function HomeUI({
  project,
  projectName,
  initial,
  examples,
  personas,
}: {
  project: string;
  /** 소스 컨트롤 표면 루트 줄의 이름(§비주얼 §72 ⑤) — 루트는 **프로젝트 이름**, 워크트리는
   *  워커 이름이다. `project`(URL 조각)와 다른 값이라 따로 받는다. */
  projectName: string;
  /** 온보딩 예시 **앞의 둘**(§24) — 서버가 `listWorkers`로 만든 문장이고, 워커 0개면 빈 배열이다.
   *  `initial`(폴링 응답)에 안 얹혀 있는 것이 요점이다: 이 값은 페이지를 연 시점에 굳는다. */
  examples: string[];
  initial: HomeChunk;
  /** 홈이 고를 수 있는 페르소나 이름 전부(§7-4 결정 1) — `PROFILE.md`를 든 이름만이다.
   *  `examples`와 같은 이유로 서버 렌더 한 번이 굳힌다(폴링에 안 실린다 — 목록이 바뀌는 것은
   *  사람이 `personas/` 화면에서 파일을 고칠 때뿐이라 새로고침이면 충분하다). */
  personas: string[];
}) {
  const t = useT();
  const locale = useLocale();
  const router = useTrackedRouter();
  const [turns, setTurns] = useState<Turn[]>(initial.turns);
  // **새로고침해도 따라간다**: 서버가 "지금 도는 질문이 있다"를 알고 있어서(§7 실행층의 맵)
  // 이 값이 참으로 시작하면 폴링 효과가 그대로 다시 붙는다.
  const [running, setRunning] = useState(initial.running);
  // **이 프로젝트에서 도는 대화 전부**(§7 §대화마다 따로 돈다 — `runningSessions`). `running`과
  // 다른 값이다: 저건 **보고 있는** 대화 하나고 이건 목록의 어느 줄이 도는가다. 화면에서 둘을
  // 한다 — 패널 줄의 표식(§24 §도는 대화의 표식)과 **폴링을 계속하는 근거**.
  const [runningIds, setRunningIds] = useState<string[]>(initial.runningSessions);
  const [starting, setStarting] = useState(false); // `askHome` 왕복 한 번. 도는 것과 다른 값이다
  const [fail, setFail] = useState<Answer | null>(initial.failed);
  const [text, setText] = useState("");
  // **지금 하는 일 하나**(§7 §천장이 없다 §안심 장치 · §비주얼 §24 §활동 3종). 출처는 `partial`과
  // 같다(자식의 stdout) — running이 아니면 서버가 언제나 `null`을 준다(같은 근거: 끝나면 볼
  // 활동이 없다). 값이 없는 동안(`null`)의 기본 문구는 §24가 "답하는 중"으로 정했다.
  const [activity, setActivity] = useState<Activity | null>(initial.activity);
  // 백그라운드 대기 문구의 분 단위 갱신(§P569 결정 3) - 그 활동일 때만 1분 틱이 돈다
  const [bgNow, setBgNow] = useState(() => Date.now());
  const bgSince = activity?.kind === "background" ? activity.since : null;
  useEffect(() => {
    if (bgSince === null) return; // ponytail: 첫 틱(60초) 전에는 분 조각이 빠진다 - 방금 시작했으니 맞다
    const id = setInterval(() => setBgNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, [bgSince]);
  // **보낸 질문의 낙관적 말풍선**(§7 §천장이 없다 ③). 정본은 트랜스크립트다 — 첫 폴링이 그 줄을
  // 데려오면(`turns`가 늘어나면) 내린다. 실패하면 즉시 내리고 글이 입력칸으로 돌아온다.
  // **씨앗이 `initial.pendingInterject`인 이유**(§7-7 결정 4) - 아직 정본에 안 뜬 참견은 이
  // 컴포넌트가 새로 마운트되는 그 자리(프로젝트를 옮겼다 오거나 새로고침)에서 서버가 붙들고
  // 있던 값을 그대로 받는다. 그 뒤로 내리는 판정은 위 주석 그대로 안 갈린다 - `turns`가 늘면
  // 아래 poll 효과가 `null`로 내린다.
  const [echo, setEcho] = useState<string | null>(initial.pendingInterject);
  // **그 echo가 참견에서 왔는가**(§비주얼 §기다리는 창). 보통 질문의 echo는 running이 아직
  // 거짓인 동안 뜨고(§24 그쪽엔 답 띠가 바로 붙는다), 참견의 echo는 running이 이미 참인 동안
  // 뜬다 — 그래서 이 값이 없으면 기다리는 줄이 첫 질문에도 켜진다.
  const [echoIsInterject, setEchoIsInterject] = useState(initial.pendingInterject !== null);
  // **도는 동안 받은 글**(§7 §답은 흐른다). 출처가 `turns`와 다르다 — 이건 자식의 stdout이고
  // 저건 트랜스크립트다. 끝나는 순간 서버가 빈 문자열을 주고 같은 응답의 `turns`가 그 답을
  // 진짜 줄로 데려온다. **한 답이 두 벌로 안 그려지는 자리가 그 교대다** — 여기서 다시 안 막는다.
  const [partial, setPartial] = useState(initial.partial);
  // 산문 속 해시-P번호 표식의 값(§9 §클라이언트가 폴링하는 자리) — 폴링 응답이 새 turns·
  // partial에서 훑어 낸 값을 여기 누적한다. 대화가 갈리면(`reset`·`apply`) 옛 대화 값을 버리고
  // 갈아 끼운다 — 다른 대화의 표식이 섞여 남지 않는다.
  const [liveRefs, setLiveRefs] = useState<RefIndex>(initial.refs);
  // `중지`를 눌렀다. **낙관적으로 라벨을 안 바꾼다**(§24) — 그 버튼 하나가 `aria-disabled`가
  // 될 뿐이고, 띠가 액션 줄로 바뀌는 것은 서버가 끝을 알린 뒤다.
  const [stopping, setStopping] = useState(false);
  // **대화 목록 + 지금 보는 줄**(§7 §대화가 여럿이다 · §24). 서버가 폴링마다 같이 준다 —
  // 첫 질문이 제목을 파일에 쓰므로(`beginTurn`) 답이 도는 동안 트리거의 `새 대화`가 그 질문의
  // 첫 줄로 갈린다. **`session` ref와 다른 값이 아니다**: 저건 폴링이 offset을 어느 파일의
  // 것으로 볼지 정하는 부기고 이건 화면이 그리는 이름이다. 둘이 갈리는 순간은 하나 —
  // 전환을 누르고 서버 응답이 오기 전, **트리거만 낙관적으로** 바뀐 그 한 프레임이다(§24 로딩 항).
  const [home, setHome] = useState<Panel>({
    conversations: initial.conversations,
    workers: initial.workers,
    schedules: initial.schedules,
    current: initial.sessionId,
    tabs: initial.tabs,
  });
  // **회차 0건인 스케줄을 보는 동안만 뜬다**(§비주얼 §62 (6)) — 그 줄은 `session_id`가 비어
  // 있어 `current`가 될 수 없다(서버의 `switchConversation`이 빈 값을 안 받는다). 그래서 선택을
  // 로컬로만 기억한다. 값이 있으면 대화 컬럼이 스레드 대신 그 스케줄의 빈 상태를 그린다.
  const [pendingSchedule, setPendingSchedule] = useState<ScheduleView | null>(null);
  // **활성 탭 — 창의 값이다**(§11-10 결정 2). `home-sessions.json`에서 빠졌고 `sessionStorage`가
  // 대신 창마다 따로 들면서 새로고침에는 남는다. 다른 창의 조작(탭을 열고 닫는 것)은 `home.tabs`
  // 목록에는 실려 오지만 이 값은 안 따라간다 — 아래 탭 이월 이펙트가 유일하게 이 값을 서버
  // 응답(정확히는 `home.tabs`의 변화)을 보고 고치는 자리다.
  //
  // **초기값은 항상 `null`이다** — 서버는 `sessionStorage`를 못 읽어 항상 활성 탭 없음으로
  // 그린다(§11-10 결정 1). 여기서 `initialActiveTab`을 바로 불러 마운트 렌더에 반영하면
  // 클라이언트의 첫 렌더(hydration이 서버 HTML과 맞춰 보는 그 렌더)가 서버와 갈려 hydration이
  // 깨진다 — 저장된 탭은 아래 탭 이월 이펙트가 **마운트 뒤**(커밋 이후) 갈아 끼운다.
  const [activeTab, setActiveTabRaw] = useState<string | null>(null);
  const setActiveTab = (tabId: string | null) => {
    setActiveTabRaw(tabId);
    writeStoredActiveTab(project, tabId);
  };
  // 탭 이월 이펙트가 첫 판과 그 뒤 판을 가르는 값(아래 이펙트 머리 주석) — 마운트 첫 실행만
  // `true`가 아니고, 그 뒤로는 이 이펙트가 실행될 때마다 곧장 `true`로 굳는다.
  const landedOnceRef = useRef(false);
  // **표면 고르기**(§11-10 결정 1) — `home-sessions.json`에도 URL에도 안 산다. **새로고침한
  // 뒤에는 활성 탭에서 계산한다**(`surfaceForTab`, `lib/tabs.ts`) — 활성 탭이 없으면(창을 처음
  // 여는 순간) `세션`이고 그게 종전과 같은 첫 인상이다. **우측 탭 줄은 이 값과 무관하게
  // 그대로다**(§11 결정 1 §우측 탭은 표면을 가로지른다) — 탭을 눌러 그 탭의 종류가 지금 표면과
  // 다르면 아래 통합 탭 줄의 `onSelect`가 이 값도 같이 맞춰 준다(그래야 고른 탭의 내용이
  // 바로 보인다).
  //
  // 초기값은 `activeTab`과 같은 이유로 `"session"` 고정이다 — 서버의 첫 렌더와 같은 값이라야
  // hydration이 안 깨진다.
  const [surface, setSurface] = useState<Surface>("session");
  // **우측 칸 배치**(§P600) - 정본은 `home-sessions.json`이고 화면은 마운트 때 읽은 값을 들고 바꿀 때마다
  // 저장한다. 탭을 열고 닫는 경로는 배치를 안 건드리고, 아래 `layout`이 매 렌더 `home.tabs`에 맞춰 준다
  // (서버 `writeHome`과 같은 `reconcileLayout`이다).
  const [layoutRaw, setLayoutRaw] = useState<Layout | undefined>(initial.layout);
  const layout = useMemo(() => reconcileLayout(layoutRaw, home.tabs.map((tb) => tb.id)), [layoutRaw, home.tabs]);
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  });
  // 결정 2 - 창이 놓인 모니터 값. 창 `resize`마다 다시 읽는다.
  const [screenSize, setScreenSize] = useState({ width: 1512, height: 982 });
  useEffect(() => {
    const read = () => setScreenSize({ width: window.screen.availWidth, height: window.screen.availHeight });
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  const commitLayout = (next: Layout, save = true) => {
    setLayoutRaw(next);
    if (save) void saveHomeLayout(project, next);
  };
  // P602 결정 1 - 그려진 탭 줄과 글 없는 대화 입력칸을 재서 최소 높이에 넣는다. 입력칸이 화면에 없으면 마지막 값을 쓴다.
  // 결정 4 - 배치를 읽을 때와 창 크기 - 실측값이 바뀔 때, 최소 높이를 못 지키는 상하 가지의 비율을 고쳐 저장한다.
  const treeBox = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);
  const measuredRef = useRef<Measured | null>(null);
  useEffect(() => {
    const box = treeBox.current;
    if (!box) return;
    const run = () => {
      const tab = box.querySelector<HTMLElement>("[data-pane-tabs]")?.offsetHeight ?? 0;
      const form = Array.from(box.querySelectorAll<HTMLElement>("[data-pane-form]")).find(
        (f) => !f.querySelector("textarea")?.value,
      );
      const input = form?.offsetHeight ?? 0;
      let m = measuredRef.current;
      if (tab > 0 && input > 0 && (m?.tab !== tab || m?.input !== input)) {
        m = { tab, input };
        measuredRef.current = m;
        setMeasured(m);
      }
      const fixed = fitHeights(layoutRef.current, box.clientHeight, minPaneSize(screenSize, m).height);
      if (fixed !== layoutRef.current) commitLayout(fixed);
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(box);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commitLayout은 setState와 저장 호출뿐이다
  }, [layout, screenSize]);
  // 활성 탭(창의 값)이 정본이고 배치는 그 뒤를 따른다 - 그 탭의 칸이 초점이 되고 그 칸의 활성 탭이 된다(결정 6).
  // 좌측 패널에서 연 탭은 `reconcileLayout`이 초점 칸 끝에 붙여 놓았으므로 여기서 그 칸의 활성 탭이 된다.
  useEffect(() => {
    if (!activeTab) return;
    const p = paneOfTab(layout, activeTab);
    if (!p || (p.active === activeTab && layout.focus === p.id)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 위 가드가 한 번 맞추면 멈춘다
    commitLayout(activateTab(layout, activeTab));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commitLayout은 매 렌더 새로 만들어지지만 setState와 액션 호출뿐이다
  }, [activeTab, layout]);
  // **터미널 탭마다 끊김 확인 여부**(§11-1 §개정 — 살아 있는 pty는 `끊김`이 아니다). 서버
  // 파일에 없는 값이지만 정본은 서버의 `alive`다 — 이 값은 그 판정이 한 번 죽었다고 확인해 준
  // id만 담는 캐시다. 마운트 직후(새로고침 - 표면을 다시 연 것 - 라우트 이탈/복귀 전부)는
  // 빈 집합이라 **전부 살아 있다고 가정**하고 곧장 이어 붙인다 — 표면을 나가도 비우지 않는다
  // (예전에는 그 반대였다: 빈 집합 = 전부 끊김이라 표면 이탈마다 다시 비웠다). 좌측 목록(연
  // 줄)과 우측 칸(`끊긴 터미널입니다` - `다시 열기`)이 같은 값을 봐야 해서 `HomeUI` 자신이 든다.
  const [terminalDisconnected, setTerminalDisconnected] = useState<Set<string>>(new Set());
  // **브라우저 풀 슬롯 목록 — `HomeUI` 하나가 든다**(§11-13 결정 3). 좌측 패널 줄 · 미러 머리
  // 줄 · 우측 탭 줄 셋이 이름과 점을 그리려면 같은 값을 봐야 어긋나지 않는다. 폴링은 아래
  // 이펙트 하나뿐이다 — 세 자리가 각자 부르면 같은 왕복이 셋으로 는다.
  const [browserRows, setBrowserRows] = useState<BrowserPoolRow[]>([]);
  // **`새 브라우저`가 연 뒤 주소표시줄에 포커스를 보내라는 신호 하나다**(§11-17 결정 1). 값
  // 자체는 뜻이 없고 바뀌는 사건만 `BrowserMirror`의 이펙트가 본다 — 매 클릭마다 증가시켜
  // 같은 탭(`c0ffee00`)으로 두 번 눌러도 이펙트가 다시 돈다.
  const [browserFocusToken, setBrowserFocusToken] = useState(0);
  // `새 스케줄` 다이얼로그 열림 - 좌측 머리 행 버튼과 우측 아래 FAB가 같이 쓴다(§P526).
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // `커맨드` 표면(§P535) - 목록은 `.dira/commands`를 읽은 것이고 고른 줄이 우측 몸통이 된다.
  const [commands, setCommands] = useState<CommandEntry[]>([]);
  const [selectedCommand, setSelectedCommand] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null)
  // `새 터미널`의 `작업 디렉터리` 고르기 값 - 좌측 패널이 아니라 여기가 든다(§P526 결정 3).
  const [termCheckouts, setTermCheckouts] = useState<Checkout[]>([]);
  const [termCwd, setTermCwd] = useState("");
  const [termBusy, setTermBusy] = useState(false);
  const [termError, setTermError] = useState<string | null>(null);
  // 폴링이 들고 다니는 두 값. 렌더에 안 쓰므로 상태가 아니다(바뀔 때마다 그릴 것이 없다).
  const session = useRef(initial.sessionId);
  const offset = useRef(initial.offset);
  // **`참견하기`가 붙드는 글**(§7-7 결정 6). 누른 순간의 `echo`를 여기 옮겨 두는 이유는
  // `stopAsk`가 서버의 `pendingInterject`를 지우기 때문이다 — 화면이 먼저 붙든 사본을 아래
  // poll 효과가 `stopped`를 보는 그 왕복에서 새 질문으로 잇는다(`run`). 렌더에 안 쓰므로
  // 상태가 아니다.
  const interjectResume = useRef<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // **`⌘F`가 훑을 자리 하나**(§7 §무엇을 훑나 · §비주얼 §30) — 스레드 뷰포트다. 좌측 패널 ·
  // 입력칸 · 셸 헤더가 이 밖이라 *무엇을 안 훑나*가 이 ref 하나로 참이 된다. 대화 0건(온보딩)
  // 이면 스크롤러 자체가 안 떠서 `null`이고, 그래서 그 화면의 결과가 `0/0`이다(§30 ⑥).
  const thread = useRef<HTMLDivElement>(null);
  // **탐색기 표면일 때는 훑을 자리가 활성 탭의 `<pre>`다**(P405-1, §7 §훑을 자리는 지금 우측
  // 몸통에 떠 있는 것이다). `MAIN`(`find-bar.tsx`)과 같은 getter 관용구 — 탭이 갈릴 때마다
  // ref를 다시 꿰지 않고 **바가 열리는 순간** `document.querySelector`로 지금 활성 탭을 찾는다.
  // 표식은 `explorer-ui.tsx`의 `data-explorer-active`이고 파일을 한 개도 안 열었으면 `null`이라
  // 그대로 `0/0`이다.
  // 첨부(§8) — 나가는 곳이 `claude`의 argv다. 조립은 서버의 `withAttachments` 하나이고
  // (§8 §표기는 하나다) 파일은 홈 세션 cwd 아래라 `Read`가 그대로 연다(§7 도구 셋).
  const att = useAttachments(project);
  // 보내는 키와 손잡이의 `<kbd>`가 **같은 값 하나**에서 나온다(§0-6: 표기를 하드코딩하지 않는다).
  // §24가 이 폼을 §21의 **세 번째 모드**로 고정했으므로 액션도 그 하나를 같이 쓴다 —
  // 키설정에 9번째 줄을 만들지 않는다(§0-6의 액션 8개는 그 화면의 계약이다).
  const sendCombo = useKeymap().bindings["interject.send"];

  /** 질문 하나를 띄운다. **입력칸과 `다시 답하기`가 같은 경로다**(§24 — 후자가 하는 일이
   *  "옛 질문을 입력칸에 넣고 보내는 것"과 같다). 갈리는 것은 칸을 비우느냐뿐이라 그쪽은 밖에 둔다.
   *  아래 폴링 효과가 §7 §천장이 없다 ③에서 이 함수를 참조하므로 그 효과보다 앞에 둔다. */
  const run = async (question: string, paths: string[] = []) => {
    setStarting(true);
    setFail(null);
    setStopping(false); // 앞 답을 중지한 뒤라도 이번 답의 `중지`는 눌린 적이 없다
    setPartial("");
    setActivity(null);
    // **보내는 순간 사람 말풍선을 만든다**(§7 §천장이 없다 ③) — 정본은 여전히 트랜스크립트다,
    // 첫 폴링이 그 줄을 데려오면 위 poll 효과가 이 값을 내린다.
    setEcho(question);
    setEchoIsInterject(false);
    // `다시 답하기`는 첨부 없이 부른다(§24 — 그 버튼이 다시 보내는 것은 **옛 질문 한 줄**이고,
    // 그 글에 첨부 경로가 필요했으면 이미 그 안에 적혀 있다).
    const r = await askHome(project, question, paths, locale, surface);
    setStarting(false);
    if (r) {
      setFail(r);
      setEcho(null); // 실패 — 말풍선을 걷는다. 글은 아래 `send()`가 입력칸으로 돌려준다
    } else setRunning(true); // 폴링 효과가 붙는다
    input.current?.focus();
    return r;
  };

  // **답이 도는 동안만 돈다**(§7 — 홈은 5초 폴링을 하지 않는다. 큐를 따라가는 화면이 아니다).
  // 끝나는 근거는 **`running`이 아니라 `done`**이다(§7 §폴링은 서버가 잊어도 안 끊긴다 —
  // 요구 `116b3c37`). 판정은 서버 한 줄에 있고(`pollDone`) 여기는 그 값을 읽을 뿐이다:
  // 실행층이 끝을 넘긴 폴링(`answered`)이면 끊고, `running: false`인데 그것도 새 줄도 없으면
  // 그건 끝이 아니라 **맵이 휘발한 것**이라(dev recompile) 안 끊고 트랜스크립트를 더 본다.
  // 종전에는 그 한 번에 끊어서 화면이 질문만 든 채 얼었고, 새로고침만이 살렸다.
  // **그 뒤 `answered`가 첫째 증거가 된 것이 QA `0a284011`이다** — 답 줄을 도는 중의 폴링이
  // 먼저 집어 가므로 마지막 응답의 `turns`는 비어 있고, 그것만 보던 판정은 종전 천장(5분)까지
  // 안 끊겼다(실측 295~300초 잠금 — 그 천장은 `8db4d0f6`이 걷었다. §7 §천장이 없다).
  //
  // **주기가 둘이다.** 도는 동안은 500ms(§7 §답은 흐른다 — SSE를 만들지 않는 대가로 정한 수.
  // 델타 하나가 평균 250ms 늦게 붙고 실측 델타 간격이 480ms라 안 보인다). 서버가 잊은 뒤에는
  // **2초**다(§2-1과 같은 수) — 흐르는 글은 이미 맵과 함께 사라졌고 여기서 기다리는 것은
  // 완성된 답 한 덩어리라 500ms를 유지할 이유가 없다.
  //
  // **천장이 없다**(§7 §천장이 없다 — 요구 `8db4d0f6`). 끊는 근거는 `pollDone`(= `answered`
  // 이거나 `!running && turns.length > 0`) 하나뿐이다 — 시계로 포기하지 않는다. 사람이 포기하고
  // 싶으면 `중지`를 누른다.
  //
  // **앞 왕복이 끝난 뒤에 다음을 예약한다 — `setInterval`이 아니다**(`bcfcdda4`). 저건 왕복
  // 시간을 안 보고 500ms마다 쏘므로, 왕복이 그보다 길어지는 순간 두 `poll`이 동시에 살아
  // **같은 `offset.current`를 읽는다.** 서버는 죄 없이 같은 바이트 구간을 두 벌 주고 둘 다
  // 이어붙어 같은 질문·같은 답이 스레드에 두세 벌 뜬다(key가 같아 React가 경고까지 찍는다).
  // 파일은 멀쩡하고 새로고침이면 사라지는 **화면만의 고장**이라 더 조용했다. 실측으로 400ms
  // 지연을 주입해 왕복 중앙값을 535ms로 올리면 100% 났다(QA `2ad9906c`).
  //
  // **도는 것이 이 프로젝트에 하나라도 있으면 돈다**(요구 `4e9e54c5`). 종전 조건은 `running`
  // 하나였고 그건 **보고 있는** 대화의 것이라, 옮겨 간 대화에서 폴링이 끊겨 패널의 표식이
  // 죽었다. 끊는 자리도 같이 갈린다 — 보던 대화가 끝나도(`done`) 남이 돌면 안 끊는다.
  // **`running`이 deps에 남아 있는 것이 값이다**: 새 질문이 시작되는 순간 사슬이 통째로
  // 다시 걸려서, 그 전에 떠 있던 왕복(등록 전의 서버를 본 것)이 `stop`에 걸려 죽는다 —
  // 안 그러면 그 응답의 `running: false`가 방금 시작한 답을 화면에서 지운다.
  // **불리언 하나로 좁혀서 deps에 넣는다** — 목록 자체를 넣으면 폴링이 새 배열을 줄 때마다
  // 사슬이 다시 걸려 500ms 주기가 매번 처음부터 뜬다(같은 값이 든 다른 배열이다).
  const anyRunning = runningIds.length > 0;
  // **지금 보는 것이 워커 세션인가**(§7 좌측 패널 — `current`가 대화 목록 밖을 가리킬 수 있다).
  // 폴링 효과보다 앞으로 옮긴 이유는 그 효과의 deps·gate가 이 값(`readOnly`)을 본다 — 아래
  // §도는 워커 세션은 스레드에서도 돈다.
  const worker = home.workers.find((w) => w.id === home.current);
  // **도는 세션에는 말을 걸 수 없다**(§24 §잠금 두 자리 ② — 근거는 자리가 아니라 파일이다:
  // 홈이 `--resume`으로 붙으면 한 트랜스크립트에 두 프로세스가 쓴다). 잠기는 것은 `보내기`
  // 하나이고 **입력칸은 아니다** — 쓰던 글이 다른 세션으로 갈아탄 뒤에도 남는 것이 값이다.
  const readOnly = worker?.running === true;
  useEffect(() => {
    // **`readOnly`가 세 번째 문이다**(§7 §도는 워커 세션은 스레드에서도 돈다 — 요구 `161a881e`).
    // 남의 `.wip` 워커 세션은 `running`(우리 자식)도 `anyRunning`(우리가 띄운 것들)도 안 잡는다 —
    // 이 문이 없으면 그 세션을 골라도 폴링 효과가 아예 안 붙는다(첫 렌더가 그대로 굳는다).
    if (!running && !anyRunning && !readOnly) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // **이 왕복이 시작될 때 매달린 질문**(§21 실패 규칙 · 요구 `4ddfed03`). `echo` state는 이
    // 이펙트의 deps가 아니라 여기서 값을 한 번 떠 두는 것이 값이다 — 아래 `r.failed` 갈래가
    // §7 §천장이 없다 ③(죽음 기반 실패, 즉시 실패가 아니라 폴링으로만 온다)에서 이 값을 입력칸에
    // 돌려준다. 즉시 실패(`spawn`·`auth`)는 `run()`이 이미 처리해서 여기 안 온다.
    let pendingEcho = echo;
    const poll = async () => {
      // 왕복이 통째로 실패하면(catch) 서버가 삐끗한 것이다 — 느린 쪽으로 물러난다.
      let wait = SLOW_MS;
      // **띄우기 전에 스냅샷** — 서버의 `current`는 프로젝트당 하나라 왕복 중에 (이 탭의)
      // `apply()`나 (다른 탭의) 전환이 그 값을 옮기면 이 응답은 **내가 물은 대화의 것이 아니다**
      // (유령 진행 표식, QA `c5547ed8`). `pollHome`이 항상 서버의 지금 `current`를 돌려주므로
      // (넘긴 sessionId는 offset 리셋 판단에만 쓰인다) `r.sessionId`로 확인해야 한다 — ref
      // 비교는 이 탭 자신이 안 옮겼는데 서버 쪽 `current`만 옮은 경우(다른 탭)를 놓친다.
      const target = session.current;
      try {
        const r = await pollHomeAnswer(project, target, offset.current);
        if (stop) return;
        // 대화 0건에서 첫 질문을 보내면 `target`이 null이다(P481) - 서버가 만든 첫 세션을 이 응답이 처음
        // 알려 주므로 버리지 않고 받는다. 버리면 폴링이 영원히 재시도만 하고 패널도 답도 안 갱신된다.
        if (target !== null && r.sessionId !== target) {
          timer = setTimeout(poll, FAST_MS);
          return;
        }
        session.current = r.sessionId;
        offset.current = r.offset;
        setPartial(r.partial);
        setActivity(r.activity);
        setHome({
          conversations: r.conversations,
          workers: r.workers,
          schedules: r.schedules,
          current: r.sessionId,
          tabs: r.tabs,
        });
        setRunningIds(r.runningSessions);
        // `turns`와 같은 축이다 — `reset`이면 갈아 끼우고, 아니면 누적한다(키가 같으면 최신이 이긴다).
        setLiveRefs((prev) =>
          r.reset
            ? r.refs
            : {
                tickets: { ...prev.tickets, ...r.refs.tickets },
                epics: { ...prev.epics, ...r.refs.epics },
              },
        );
        // `reset` = 세션이 갈렸다(서버가 0부터 다시 읽었다). 이어붙이면 옛 대화가 두 벌이 된다.
        setTurns((prev) => {
          const next = r.reset ? r.turns : r.turns.length ? dedupeQueued([...prev, ...r.turns]) : prev;
          // **중지 표식을 서버 응답에서도 받는다.** 트랜스크립트의 `[Request interrupted by user]`가
          // `toTurns`에서 같은 칸을 채우지만(새로고침이 남는 근거), 그 줄이 이 폴링보다 늦게
          // 쓰이는 창이 있다 — 그때 화면이 `중지됨`을 통째로 놓친다. 두 근거가 같은 칸을 채운다.
          return r.stopped ? markStopped(next) : next;
        });
        // **낙관적 에코를 트랜스크립트 줄로 갈아 끼운다**(§7 §천장이 없다 ③) — 새 턴이 도착했다는
        // 것이 곧 그 질문(과 어쩌면 답까지)이 정본에 실렸다는 뜻이다. 갈아 끼우는 대상은 **이
        // 왕복 전에 보낸 질문뿐**이다: 잠금의 단위가 대화 하나라 같은 대화에 두 번째 질문이
        // 겹쳐 뜰 일이 없다(§24 실패 ④).
        // P561: 도구 줄만 와도 걷던 것을 **질문 줄이 왔을 때만** 걷는다(참견은 질문으로 선다).
        if (r.turns.some((x) => x.role === "question")) {
          setEcho(null);
          pendingEcho = null;
        }
        // **`참견하기`가 끊은 답을 여기서 잇는다**(§7-7 결정 6). `r.stopped`는 실행층이
        // `runs` 항목을 이미 지운(`dropRun`) 그 왕복에만 참이라, 뒤이어 부르는 `run`이 죽어가는
        // 자식과 안 부딪힌다(§계약 — `startAsk`가 `existing`을 못 찾아 새 항목을 연다).
        if (r.stopped && interjectResume.current !== null) {
          const resumeText = interjectResume.current;
          interjectResume.current = null;
          void run(resumeText);
        }
        if (r.failed) {
          setFail(r.failed);
          // §21 실패 규칙: 쓴 글은 입력칸에 남는다. 이 왕복 전에 그 질문이 트랜스크립트에
          // 이미 섰으면(위에서 `pendingEcho`를 걷었다) 되돌릴 것이 없다. 그 사이 사람이 다음
          // 질문을 쓰기 시작했으면 그쪽이 이긴다(`send()`의 즉시 실패 갈래와 같은 판정).
          const question = pendingEcho;
          if (question !== null) setText((now) => now || question);
        }
        if (r.done) {
          setRunning(false);
          // **보던 대화가 끝났다고 사슬을 안 끊는다** — 남이 돌면 패널의 표식이 이 왕복에
          // 매달려 있다(§24 §도는 대화의 표식). 도는 것이 0이 되는 그때가 끊는 자리다.
          if (r.runningSessions.length === 0) return;
        }
        wait = r.running ? FAST_MS : SLOW_MS;
      } catch {
        // 이 왕복 하나만 버린다 — `setInterval`이 한 틱 실패에 안 멈추던 것과 같은 자리다.
        // 여기서 멈추면 서버가 잠깐 삐끗한 대가로 도는 답이 화면에서 영구히 얼어붙는다.
      }
      if (stop) return;
      timer = setTimeout(poll, wait);
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // `echo`가 deps에 없는 것도 위 `anyRunning`과 같은 이유다 — 첫 턴 도착으로 `echo`가 `null`이
    // 되는 매 왕복마다 사슬을 다시 걸면 그 자리에서 폴링이 처음부터 뜬다. `pendingEcho`가 그 값을
    // 사슬 안에서 대신 든다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, running, anyRunning, readOnly]);

  // 이미 그려진 표식의 회차 갱신(DESIGN.md §아키텍처 §이른 갱신이 붙는 화면 §개정 4,
  // 요구 `de0b759d`) — 위 폴과 갈래가 다르다: 저 폴은 **답이 도는 동안만** 돈다(머리말 "홈은
  // 5초 폴링을 하지 않는다"), 표식은 트랜스크립트가 아니라 큐가 근거라 대화가 쉬는 동안에도
  // 따라가야 한다(`session-stream.tsx`의 같은 이름 효과와 로직도 서버 액션도 한 벌). 보드가
  // 이미 쓰는 `/api/revision`을 2초마다 묻고 갈린 회차에만 다시 받는다 — 안 갈리면 정수 비교
  // 하나로 끝난다.
  const knownRefs = useRef({ tickets: [] as string[], epics: [] as string[] });
  useEffect(() => {
    knownRefs.current = { tickets: Object.keys(liveRefs.tickets), epics: Object.keys(liveRefs.epics) };
  });
  useEffect(() => {
    let stop = false;
    let since: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const r: { rev: number } = await fetch(
          `/api/revision?project=${encodeURIComponent(project)}`,
        ).then((res) => res.json());
        if (stop) return;
        if (since === null) {
          since = r.rev; // 첫 회차는 기준선만 세운다 — 마운트 시점 값은 이미 최신이다
        } else if (r.rev !== since) {
          since = r.rev;
          const known = knownRefs.current;
          if (known.tickets.length || known.epics.length) {
            const target = session.current; // 왕복 중 대화가 갈리면 이 응답을 버린다
            const fresh = await refreshRefs(project, known);
            if (!stop && session.current === target) {
              setLiveRefs((prev) => ({
                tickets: { ...prev.tickets, ...fresh.tickets },
                epics: { ...prev.epics, ...fresh.epics },
              }));
            }
          }
        }
      } catch {
        // 이 왕복 하나만 버린다 — 위 폴들과 같은 자리.
      }
      if (!stop) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 2000);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [project]);

  // **유휴 프로젝트에서도 탭 목록이 창 사이로 퍼진다**(§11-10 결정 3, QA `d1970adc` 결함 2).
  // 위 `pollHome` 루프는 도는 대화가 있어야만 돈다(§7 머리말) — 도는 것이 하나도 없는 창에서는
  // 그 루프가 아예 안 붙어서 창 A가 연 탭이 창 B에 20초+ 지나도 안 떴다(재현 §3). 그 루프가
  // 이미 돌 때는 이 폴이 겹치지 않도록 같은 세 문(`running`·`anyRunning`·`readOnly`)의 **부정**을
  // 게이트로 쓴다 — 탭 갱신 경로가 둘로 겹쳐 도는 순간이 없다. 주기는 다른 두 유휴 폴
  // (`terminalStatuses`·`browserPoolTickets`)과 같은 5초 — 표 하나 세 폴이 나란한 값이라 새
  // 상수를 안 늘린다. `home.tabs`만 갈아 끼우고 `current`는 안 건드린다(위 `pollTabs` 주석) —
  // 탭 이월 이펙트(아래, `home.tabs` deps)가 나머지를 잇는다.
  useEffect(() => {
    if (running || anyRunning || readOnly) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void pollTabs(project).then(
        (tabs) => {
          if (stop) return;
          setHome((now) => ({ ...now, tabs }));
          timer = setTimeout(poll, 5000);
        },
        () => {
          if (!stop) timer = setTimeout(poll, 5000);
        },
      );
    };
    timer = setTimeout(poll, 5000);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [project, running, anyRunning, readOnly]);

  // 브라우저 풀 폴링(위 `browserRows`) — 게이트를 안 건다. 브라우저 풀은 대화가 도는 것과
  // 무관하게 갈리고, `BrowserLeftPanel`이 종전에 홀로 돌리던 폴이 이 하나로 옮겨 왔을 뿐이라
  // 주기도 그대로 5초다.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void browserPoolTickets(project).then(
        (rows) => {
          if (stop) return;
          setBrowserRows(rows);
          timer = setTimeout(poll, 5000);
        },
        () => {
          if (!stop) timer = setTimeout(poll, 5000);
        },
      );
    };
    poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [project]);

  // 핸드오프 표지만 2초로 갱신한다(d997846f) - 무거운 5초 폴이 티켓 큐를 훑느라 늦어도 알약이 10초 안에
  // 바뀐다. 이미 아는 행은 handoff와 busy만 덮고(이름과 표식은 무거운 폴 값 유지), 모르는 행은 더한다.
  useEffect(() => {
    let stop = false;
    const id = setInterval(() => {
      void browserPoolSlotsLight().then(
        (light) => {
          if (stop) return;
          setBrowserRows((prev) =>
            light.map((l) => {
              const old = prev.find((r) => r.hash === l.hash);
              return old ? { ...old, busy: l.busy, handoff: l.handoff } : l;
            }),
          );
        },
        () => {},
      );
    }, 2000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [project]);

  const empty = !text.trim();
  const busy = running || starting;
  // **입력칸의 네 번째 모드**(§비주얼 §24 §입력 form 표 — 요구 `9566dcda`). 출처는 이 대화의
  // `running` 하나다 — `anyRunning`(그 프로젝트, 위)은 다른 대화가 도는 것이라 이 자리가 아니다.
  // 워커 세션(`readOnly`)은 이 모드 밖이다(§24 — placeholder가 그대로다).
  const interjecting = running && !readOnly;
  // `worker`·`readOnly`는 위 폴링 효과 앞으로 옮겼다(그 효과의 gate·deps가 본다) — 이 한 값이
  // 화면에서 셋을 더 정한다: 패널의 체크가 어느 그룹에 뜨는지 · 손잡이 줄 왼쪽 문구 ·
  // `보내기`가 잠기는지. 큐에서 사라진 세션이면 서버가 이미 `sessionId: null`로 물러나므로
  // (`pollHome`) 여기서도 `undefined`고 화면은 **대화 0건과 같다**(온보딩) — 실패가 아니다.
  // **지금 보는 대화의 모델**(§7 §천장이 없다 ④ · §비주얼 §24 §세션 정보 한 줄) — 첫 성공한
  // 턴이 적고 그 뒤로는 안 바뀐다(`saveModel`). 아직 없으면 `undefined`고 `<SessionInfo>`가
  // 그 칸을 뺀다.
  const conv = home.conversations.find((c) => c.id === home.current);
  // 회차 페르소나(§7-4 결정 5) — 워커 세션을 보고 있으면 그 티켓의 fm `persona:`(빈 문자열이면
  // 그 칸 자체를 숨긴다), 아니면 종전대로 대화 단위 값이거나 기본값이다. `worker` 유무로 갈라
  // 대화 줄은 무수정이다.
  const turnPersona = worker ? worker.persona : (conv?.persona ?? DEFAULT_PERSONA);

  // **홈이 도는 페르소나**(§7-4 결정 1·2). 회차 0건인 스케줄을 보는 동안은 그 스케줄의 값을
  // 그대로 보여준다(그 줄의 페르소나는 만들 때 정해지고 여기서 못 바꾼다 — 스케줄 다이얼로그가
  // 그 선택 칸을 따로 든다). 그 밖에는 지금 보는 대화의 값이고, 둘 다 없으면 기본값이다.
  const personaChoice = pendingSchedule?.persona ?? conv?.persona ?? DEFAULT_PERSONA;
  // **잠기는 조건은 `새 대화`를 잠그는 조건과 같다** — 턴이 있거나(첫 질문 뒤로는 대화 단위로
  // 고정된다) 도는 중이면 다시 못 고른다. 회차 0건 스케줄을 보는 동안도 잠긴다: 그 값은 이
  // 셀렉트가 아니라 스케줄을 만들 때 정해진 것이다.
  const personaLocked = pendingSchedule !== null || turns.length > 0 || busy;

  /** 참견(§7 §도는 답에 말을 건다) — **자리는 스레드의 새 항목**(질문의 낙관 에코와 같은 자리,
   *  §화면이 두 번째 result를 그리는 법). `echo`를 그대로 재사용한다: 첫 턴이 `turns`로 실리는
   *  순간 이미 비므로(위 poll 효과) 참견을 보낼 때는 늘 비어 있는 칸에 다시 세우는 것과 같다 -
   *  그 답의 트랜스크립트 줄이 도착하면 같은 poll 효과가 다시 걷는다. */
  const interject = async (text: string, paths: string[] = []) => {
    setEcho(text);
    setEchoIsInterject(true);
    const ok = await interjectHome(project, text, paths, locale);
    if (!ok) setEcho(null);
    input.current?.focus();
    return ok;
  };

  const send = async () => {
    // **`busy`는 이제 거절이 아니다** — 도는 중이면 참견이다(§7 §갈리는 줄은 하나다 — 아래
    // `interject`로 간다). `readOnly`(남의 워커 세션)·`pendingSchedule`(회차 0건 스케줄)은
    // 무수정: 걸 자식도 세션도 없다.
    if (empty || readOnly || pendingSchedule) return;
    // 보낸 글을 칸에서 비운다 — **다음 질문을 미리 쓸 수 있다는 것이 §24가 입력칸을 안 잠근
    // 이유**다. 실패하면 그 글을 도로 넣는다(§21 실패 규칙: 쓴 글은 남는다). 그 사이에 사람이
    // 다음 질문을 쓰기 시작했으면 **그쪽이 이긴다** — 사람이 방금 친 글을 덮지 않는다.
    const sent = text;
    const paths = att.paths;
    setText("");
    // **칩은 성공에만 빈다** — 실패하면 쓴 글이 돌아오듯 붙인 파일도 그대로 있어야 다시
    // 보낼 수 있다(§21 실패 규칙). 올라간 파일은 어느 쪽이든 안 지운다(§8 수명). `run`은 실패
    // 객체를 돌려주고(truthy) `interject`는 실패를 `false`로 돌려준다 — 그래서 후자만 뒤집는다.
    const failed = busy ? !(await interject(sent, paths)) : Boolean(await run(sent, paths));
    if (failed) setText((now) => now || sent);
    else att.reset();
  };

  /** `중지`(§7 §도는 답을 멈춘다) — 서버가 자식 하나에 `SIGTERM`을 보낸다. **여기서 화면을
   *  안 바꾼다**: 받은 글도 `중지됨`도 다음 폴링이 데려온다(낙관적 에코 금지와 같은 축). */
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    await stopHome(project);
  };

  /** `참견하기`(§7-7 결정 6) — 이미 있는 두 부품의 합이다: `stop`(`SIGTERM`)으로 도는 턴을
   *  끊고, 붙들고 있던 참견 글을 같은 대화의 새 질문으로 곧장 잇는다. 여기서 곧장 `run`을 안
   *  부르는 것은 자식이 실제로 죽기 전이면 그 글이 죽어가는 stdin으로 조용히 삼켜지기
   *  때문이다 — 그래서 `echo`를 `interjectResume`에 옮겨 두고, 실행층이 `runs` 항목을 지운
   *  그 왕복(poll 효과의 `r.stopped`)에서 대신 잇는다. */
  const interjectNow = () => {
    if (!echo || !echoIsInterject || !running) return;
    interjectResume.current = echo;
    void stop();
  };

  /** **대화 하나를 통째로 갈아 끼운다.** `새 대화`와 전환이 여기서 같은 일이 된다 — 둘 다 서버가
   *  `current`를 바꾸고 그 대화의 트랜스크립트를 읽어 응답 하나로 돌려준다(§24 로딩 항:
   *  스켈레톤이 없는 이유가 이 한 왕복이다. 새 스레드가 도착한 시점에 통째로 바뀐다).
   *  폴링이 들고 다니던 두 값도 여기서 갈린다 — **갈아탄 대화의 파일은 다른 파일**이라 들고 있던
   *  바이트 수가 거기서는 아무 뜻이 없다.
   *
   *  **도는 대화로 돌아오면 흐르던 글이 그 자리에서 이어진다**(요구 `4e9e54c5`) — 누적분은
   *  세션에 매달려 서버에 있으므로(§7 — `runs`의 키가 세션이다) 이 한 왕복이 그것까지 데려온다.
   *  그래서 여기서 갈아 끼우는 것이 스레드만이 아니다: `running`·`partial`이 같이 갈리고,
   *  그 `running`이 폴링 효과를 이 대화에 다시 붙인다. `stopping`도 푼다 — 앞 대화에서 누른 것이다.
   *  **실패 Alert는 지우는 것이 아니라 갈아 끼운다**(`c.failed`): 내가 B를 보는 동안 A가 실패했으면
   *  그 결과 객체가 A를 여는 폴링까지 서버에 남아 있고(`ff3ceda5`), 여기서 버리면 그 실패가
   *  사람에게 **한 번도** 안 보인다. 옛 대화의 실패가 남지 않는 것은 종전과 같다(대개 `null`이다). */
  const apply = (c: HomeChunk) => {
    session.current = c.sessionId;
    offset.current = c.offset;
    setHome({
      conversations: c.conversations,
      workers: c.workers,
      schedules: c.schedules,
      current: c.sessionId,
      tabs: c.tabs,
    });
    setTurns(c.stopped ? markStopped(c.turns) : c.turns);
    setLiveRefs(c.refs); // 대화를 통째로 갈아 끼운다 — 옛 대화의 표식 값을 안 섞는다
    setRunning(c.running);
    setRunningIds(c.runningSessions);
    setPartial(c.partial);
    setActivity(c.activity);
    setStopping(false);
    setFail(c.failed);
    // 갈아탄 대화의 echo로 씨앗을 다시 심는다(§7-7 결정 4) - 앞 대화에서 보낸 에코를 여기로
    // 안 옮기는 것은 그대로다, `c.pendingInterject`는 **이 대화가 붙들고 있던** 값이다.
    setEcho(c.pendingInterject);
    setEchoIsInterject(c.pendingInterject !== null);
    setPendingSchedule(null); // 실제 세션으로 갈아탔다 — 회차 0건 스케줄 화면은 이 자리가 아니다
  };

  /** **홈이 이미 떠 있는 동안 링크를 열면 이 창이 직접 옮긴다**(§P449 결정 1) — `openLink`가 탭을
   *  등록한 뒤 쏘는 `LINK_TAB_EVENT`를 듣는다. `projectId`가 이 창의 것이 아니면 무시한다(다른
   *  프로젝트 탭에서 뜬 알림). **탭 목록을 먼저 반영하고**(`apply`) 그 다음에 활성 탭을 링크
   *  슬롯으로, 표면을 `browser`로 옮긴다 — 순서가 거꾸로면 아래 탭 이월 이펙트가 아직 옛
   *  `home.tabs`를 보고 목록에 없는 탭이라며 다른 탭으로 되돌린다(결정 1 §순서가 거꾸로면). */
  useEffect(() => {
    const onLinkTab = (e: Event) => {
      const detail = (e as CustomEvent<LinkTabEventDetail>).detail;
      if (detail.projectId !== project) return;
      apply(detail.chunk);
      setActiveTab(LINK_SLOT_HASH);
      setSurface("browser");
    };
    window.addEventListener(LINK_TAB_EVENT, onLinkTab);
    return () => window.removeEventListener(LINK_TAB_EVENT, onLinkTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply·setActiveTab·setSurface는 매 렌더 새로 만들어지지만 안의 setState 호출은 전부 React가 보장하는 안정된 함수라 재구독 없이도 최신 상태를 그대로 갈아 끼운다(위 탭 이월 이펙트와 같은 근거)
  }, [project]);

  /** **마운트 뒤에만 `sessionStorage`를 읽는다**(§11-10 결정 2) — `activeTab`·`surface`의
   *  초기값은 서버와 맞추느라 항상 `null`·`"session"`으로 굳어 있다(위 상태 선언 주석). 서버는
   *  `sessionStorage`를 못 읽어 항상 그 값으로 그리므로, 클라이언트도 hydration이 비교하는 첫
   *  렌더까지는 같은 값을 들고 있어야 한다 — 저장된 활성 탭은 `useLayoutEffect`로 커밋 직후(아직
   *  페인트 전)에 갈아 끼운다. 같은 마운트에 도는 아래 탭 이월 이펙트(일반
   *  `useEffect`)는 갱신 전인 `activeTab === null`을 보므로, 저장 탭은 그쪽에서도 직접 읽는다
   *  (`suppressHydrationWarning` 없이 처리). */
  useLayoutEffect(() => {
    // 옛 주소 `?surface=schedules`는 저장된 탭보다 먼저다(P535 결정 1). 표식은 `changeSurface`와 같이 옮긴다
    if (surfaceFromQuery(window.location.search) !== null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 마운트 한 판뿐이다(아래 저장 탭 복원과 같은 근거)
      setSurface("schedules");
      setActiveTabRaw(tabForSurface(home.tabs, "schedules", home.current, null));
      return;
    }
    const stored = initialActiveTab(project, home.tabs);
    if (stored === null) return;
    setActiveTabRaw(stored);
    setSurface(surfaceForTab(home.tabs.find((t) => t.id === stored) ?? null));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 마운트 한 번뿐이다(§11-10 결정 2)
  }, []);

  /** **탭 이월도 창이 계산한다**(§11-10 결정 3). `home.tabs`가 갈릴 때마다 돈다 — 이 창이 방금
   *  닫은 탭이든 다른 창이 닫아 폴링으로 넘어온 탭이든 같은 통로다: 지금 이 창의 활성 탭이 그
   *  목록에 없으면(닫혔다) `mostRecentTab`으로 옮기고 `surfaceForTab`으로 표면도 맞춘다. 옮겨
   *  간 탭이 `chat`이면 몸통도 그 대화로 잇는다(§11-10 결정 1 §첫 인상 — 표식이 붙은 탭의 내용은
   *  반드시 몸통에 떠 있어야 한다는 §11-9 계약을 여기서도 지킨다). 남은 탭이 없으면(전부 닫힘)
   *  `null`로 물러난다 — 표식이 빈 채로 안 남는 것은 "갈 곳이 있을 때"의 얘기고, 여기는 갈 곳이
   *  없는 경우라 처음 여는 창과 같은 값(`session`)이 된다.
   *
   *  **탭이 있으면서 표식이 빈 판은 성질이 둘로 갈린다**(P422-1) — 창을 방금 열어 저장된
   *  활성 탭이 없는 판과, 사람이 `changeSurface`로 빈 표면을 골라 `activeTab`을 스스로 `null`로
   *  내린 판이다. 후자를 이월이 덮으면 고른 빈 표면이 다음 폴링에서 곧바로 튕겨 나간다. 이
   *  이펙트의 **첫 실행**(마운트)만 전자로 본다 — `landedOnceRef`가 아직 안 섰을 때다. 그
   *  뒤로 다시 `activeTab === null`을 보면 그 사이 사람이 골랐다는 뜻이라 이월을 건너뛴다.
   *  // ponytail: 탭이 0개인 판을 거쳐 처음으로 탭이 생기는 순간도 이 판정으로는 "사람이
   *  // 골랐다"로 잡힌다(그 사이에 `landedOnceRef`가 이미 섰을 수 있다) — 실측으로 문제가
   *  // 되면 `home.tabs.length === 0` 가드에서는 `landedOnceRef`를 안 세우게 좁힌다. */
  useEffect(() => {
    const firstRun = !landedOnceRef.current;
    landedOnceRef.current = true;
    if (activeTab !== null && home.tabs.some((t) => t.id === activeTab)) return;
    if (activeTab === null && home.tabs.length === 0) return;
    if (activeTab === null && !firstRun) return;
    // 주소가 표면을 지정한 첫 실행은 위 레이아웃 이펙트가 이미 골랐다 - 덮지 않는다(P535 결정 1).
    if (firstRun && surfaceFromQuery(window.location.search) !== null) return;
    // 칸이 여럿이면 닫힌 탭의 이웃(초점 칸의 활성 탭)으로 간다 - 다른 칸으로 초점이 튀지 않는다.
    const focusActive = findPane(layout, layout.focus)?.active;
    // 첫 실행의 `activeTab`은 위 레이아웃 이펙트가 저장 탭을 복원하기 전 값(`null`)이다 - 저장 탭을 먼저 본다.
    const stored = firstRun ? initialActiveTab(project, home.tabs) : null;
    const landedId = stored ?? (focusActive && home.tabs.some((t) => t.id === focusActive) ? focusActive : mostRecentTab(home.tabs));
    const landed = home.tabs.find((t) => t.id === landedId) ?? null;
    setActiveTab(landedId);
    setSurface(surfaceForTab(landed));
    if (landed?.kind === "chat" && landed.id !== home.current) {
      void (async () => apply(await switchHome(project, landed.id)))();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeTab·home.current는 이 안에서 읽는 스냅샷이다(재실행 조건이 아니다)
  }, [home.tabs]);

  // **탐색기가 지금 연 파일 전부**(§11-2 결정 2, P366-6). 탭 자체(id · 순서)는 `home.tabs`에
  // 산다(§11 결정 1·2) — 이 훅은 그 탭들이 가리키는 relPath마다의 **내용**만 로컬로 캐싱한다
  // (위 `apply`를 그대로 넘겨 탭 붙이기·`unsaved` 갱신도 폴링 한 번으로 화면에 반영한다).
  // `apply`보다 뒤에 있어야 한다 — 초기화 순서상 위 `const apply`를 먼저 타야 한다. **활성 탭이
  // 창의 값이 된 뒤로**(§11-10 결정 2) `onFocusTab`이 파일을 열 때 그 표식도 로컬로 옮긴다.
  const explorer = useExplorerOpen(project, home.tabs, activeTab, apply, setActiveTab);

  /** 우측 탭 줄에서 X를 누른다(§11 결정 1 · §비주얼 §72 ②) — 종류를 안 가리는 **한 함수**다.
   *  **표식·표면의 이월은 여기서 안 한다**(§11-10 결정 3) — 서버는 탭 목록만 갈아 끼우고, 이
   *  창의 활성 탭이 방금 빠졌으면 위 탭 이월 이펙트가 `home.tabs` 변화를 보고 그 자리에서 옮긴다
   *  (다른 창이 닫은 경우와 같은 통로다). **터미널 탭만 pty를 죽이는 갈래가 따로다**
   *  (`closeTerminalTab`) — 나머지 둘(`chat`·`file`)은 `closeTabAction` 하나를 그대로 쓴다
   *  (§11 결정 1 §닫기, 파일 쪽은 두 벌로 안 적는다는 종전 `closeTerminalTab` 주석과 같은 결). */
  const closeTab = async (tab: Tab) => {
    setPendingSchedule(null);
    const c = tab.kind === "terminal" ? await closeTerminalTab(project, tab.id) : await closeTabAction(project, tab.id);
    apply(c);
    if (tab.kind === "file") explorer.dropFile(tab.id);
  };

  /** §P528 — 데스크톱 `File > Close`(`Cmd+W`)가 보낸 취소 가능 이벤트다. 활성 탭이 있으면 X와 같은
   *  `closeTab`으로 닫고 `preventDefault`로 처리했다고 알린다. 없으면 그대로 둬서 main이 창을 숨긴다. */
  useEffect(() => {
    const onCloseTab = (e: Event) => {
      const tab = home.tabs.find((t) => t.id === activeTab);
      if (!tab) return;
      e.preventDefault();
      void closeTab(tab);
    };
    window.addEventListener("dira:close-tab", onCloseTab);
    return () => window.removeEventListener("dira:close-tab", onCloseTab);
  });

  /** 탭 우클릭 메뉴의 `좌측 탭 모두 닫기`·`우측 탭 모두 닫기`(§11-7 결정 2). `tabsOnSide`가 이미
   *  우클릭한 탭 자신과 `unsaved` 파일 탭을 뺀 id 목록을 내므로, 그 목록을 **닫는 방법은 `closeTab`
   *  하나의 반복이다**(§11-7 결정 4 — 새 닫기 경로가 0개다). 순서대로 `await`하는 이유는 `apply`가
   *  매번 `home.tabs`를 통째로 갈아 끼워서다 — 병렬로 쏘면 뒤에 도착한 응답이 앞선 응답의 결과를
   *  덮어써 절반만 닫힌 목록이 화면에 남는다. */
  // 다단에서는 우클릭한 탭이 든 칸의 탭(`scope`)만 닫는다(§P600). 칸이 하나면 `paneTabs`가 전체다.
  const closeTabsOnSide = async (scope: Tab[], id: string, side: "left" | "right") => {
    for (const targetId of tabsOnSide(scope, id, side)) {
      const target = home.tabs.find((tb) => tb.id === targetId);
      if (target) await closeTab(target);
    }
  };

  /** `다른 탭 닫기`(§11-7 §개정) — 좌우 합집합을 같은 방법(`closeTab` 반복)으로 닫는다. */
  const closeOtherTabs = async (scope: Tab[], id: string) => {
    for (const targetId of tabsToCloseOthers(scope, id)) {
      const target = home.tabs.find((tb) => tb.id === targetId);
      if (target) await closeTab(target);
    }
  };

  /** 좌측 표면 줄에서 표면을 간다(§11-9 결정 1) — `selectTab`·`closeTab`이 이미 다는 반대
   *  방향(표면은 활성 탭을 따라간다, §11-7 결정 4 · §11-8 결정 1)의 짝이다. `tabForSurface`
   *  (`lib/tabs.ts`, §11-9 결정 2)가 이 표면에서 몸통에 뜰 탭을 고르고, 그 id가 지금 활성
   *  탭과 다를 때만 로컬로 표식을 옮긴다 — 갈 탭이 없으면(결정 3) `null`을 준다. **서버 왕복이
   *  0회다**(§11-10 결정 2 §표식을 옮기는 데 서버 왕복이 한 번도 안 든다) — `current`도
   *  안 건드리므로 스레드를 다시 읽을 이유가 없다. */
  useEffect(() => {
    if (surface !== "schedules") return;
    let stop = false;
    void listCommandsAction(project).then((r) => {
      if (!stop && r.ok) setCommands(r.commands);
    });
    return () => {
      stop = true;
    };
  }, [project, surface]);

  /** 저장 - 삭제 뒤 목록을 갈아 끼운다. 새로 생긴 줄이 있으면 그 줄을 몸통에 고르고, 고른 줄이 지워졌으면 비운다. */
  const onCommandsChange = (next: CommandEntry[]) => {
    const fresh = next.find((c) => !commands.some((o) => o.id === c.id));
    setCommands(next);
    setSelectedCommand((cur) => (fresh ? fresh.id : next.some((c) => c.id === cur) ? cur : null));
  };

  /** 커맨드 `실행`(§P535 결정 6) - 서버가 탭을 만들고 같은 명령을 친 뒤, 표면이 터미널로 바뀐다. */
  const runCommand = async (id: string) => {
    setCommandError(null);
    const r = await runCommandInTerminal(project, id, locale);
    if ("error" in r) {
      setCommandError(r.error);
      return;
    }
    apply(r);
    setTerminalDisconnected((now) => {
      if (!now.has(r.tabId)) return now;
      const next = new Set(now);
      next.delete(r.tabId);
      return next;
    });
    setSurface("terminal");
    setActiveTab(r.tabId);
  };

  /** 답의 명령 블록 `터미널에서 실행`(§P578) - 뒤처리는 `runCommand`와 같다. */
  const runCode = async (code: string) => {
    setCommandError(null);
    const r = await runCodeInTerminal(project, code, locale);
    if ("error" in r) {
      setCommandError(r.error);
      return;
    }
    apply(r);
    setTerminalDisconnected((now) => {
      if (!now.has(r.tabId)) return now;
      const next = new Set(now);
      next.delete(r.tabId);
      return next;
    });
    setSurface("terminal");
    setActiveTab(r.tabId);
  };

  const changeSurface = (s: Surface) => {
    setSurface(s);
    const target = tabForSurface(home.tabs, s, home.current, activeTab);
    if (target !== activeTab) setActiveTab(target);
  };

  /** `⌘1`~`⌘6`이 좌측 표면 여섯을 고른다(§11-19 결정 1). **`window`의 캡처 단계에서 받는다** —
   *  터미널에 포커스가 있어도 들어야 해서다(결정 2). 윈도우·리눅스의 `Ctrl+2` 등은 그대로 두면
   *  xterm이 먼저 잡아 pty로 제어 문자를 보낸다 — `preventDefault`+`stopPropagation`을 **캡처
   *  단계에서** 걸면 이벤트가 xterm의 자기 리스너(타깃에 붙어 나중에 받는다)까지 안 내려가서
   *  터미널 쪽 코드(`terminal-panel.tsx`)를 안 건드린다. `Ctrl+F`가 셸로 새지 않게 막는
   *  `isShellBoundCtrlF`(§7)와 같은 근거, 다른 자리다.
   *
   *  **글 쓰는 중에도 듣는다.** 화면을 안 떠나는 액션이라(표면만 바뀌고 홈에 남는다, `changeSurface`
   *  자체가 그 계약이다) `board.search`·`board.new`와 같은 부류다(§0-6 §언제 안 듣는가) — 그래서
   *  가드 없이 `matchCombo`만 본다(그 함수가 `isComposing`은 이미 거른다).
   *
   *  **이 파일 안에서만 듣는다** — 다른 화면(보드 등)은 `HomeUI`가 안 뜨므로 리스너 자체가 없다
   *  (결정 1 §듣는 자리는 홈 하나다). `SURFACE_COMBOS`(`lib/keymap.ts`)가 정본이고 `SURFACES`와
   *  인덱스로 짝짓는다 — 값 하나가 둘로 안 갈린다(`validateBinding`도 같은 상수를 본다). */
  const chordArmed = useRef(false);
  const [chordOn, setChordOn] = useState(false);
  const fabRun = useRef<(k: number) => void>(() => {});
  /** 주 액션이 없는 표면의 1번 실행(= FAB 클릭)이 `CreateFab`의 다이얼을 펼치게 하는 신호다. */
  const [fabOpenSignal, setFabOpenSignal] = useState(0);
  /** §P551 `⌘N` 코드. 아래 표면 전환 리스너보다 먼저 선언해 먼저 등록되고, 소비한 키는
   *  `stopImmediatePropagation`으로 그쪽에 안 간다(숫자가 `⌘1`-`⌘6`으로 새지 않는다). */
  useEffect(() => {
    const chord = (type: "down" | "up", e: KeyboardEvent) => {
      if (e.isComposing) return;
      const r = chordStep(chordArmed.current, {
        type,
        key: e.key,
        mod: e.metaKey || e.ctrlKey,
        repeat: e.repeat,
      });
      if (r.armed !== chordArmed.current) {
        chordArmed.current = r.armed;
        setChordOn(r.armed);
      }
      if (r.consume) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      if (r.run !== null) fabRun.current(r.run);
    };
    const onDown = (e: KeyboardEvent) => chord("down", e);
    const onUp = (e: KeyboardEvent) => chord("up", e);
    window.addEventListener("keydown", onDown, { capture: true });
    window.addEventListener("keyup", onUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", onDown, { capture: true });
      window.removeEventListener("keyup", onUp, { capture: true });
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = SURFACE_COMBOS.findIndex((combo) => matchCombo(e, combo));
      if (i === -1) return;
      e.preventDefault();
      e.stopPropagation();
      changeSurface(SURFACES[i].id);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  /** 우측 탭 줄에서 탭 하나를 고른다(§11 결정 1) — **표면을 가로지르는 그 한 줄**의 유일한
   *  전환 입구다. **`chat`만 서버 왕복이 남는다**(`switchHome`, 스레드까지 옮겨야 해서) — 나머지
   *  둘(`terminal`·`file`)은 이미 열려 있는 탭이라 로컬로 표식만 옮긴다(§11-10 결정 2). **표면도
   *  같이 맞춘다** — 탭을 눌러 고른 것이 화면에 안 보이면 탭 줄만 있고 내용이 없는 판이 된다. */
  const selectTab = async (tab: Tab) => {
    setActiveTab(tab.id);
    if (tab.kind === "chat") {
      setSurface("session");
      if (tab.id === home.current) return;
      setPendingSchedule(null);
      setHome((now) => ({ ...now, current: tab.id }));
      apply(await switchHome(project, tab.id));
      return;
    }
    setSurface(surfaceForTab(tab));
  };

  /** 좌측 `브라우저` 패널의 `새 브라우저`(§11-17 결정 1) — 링크 슬롯 `c0ffee00`이 이미 있으면
   *  셸을 새로 안 부르고 그 탭으로만 옮긴다(지금 보던 페이지를 `about:blank`로 덮지 않는다).
   *  없으면 `openLink`(§11-15 결정 1 · 4가 이미 정한 셸 · 상한 · 토스트)를 그대로 부른다. 둘
   *  다 끝에 포커스 신호를 한 번 올린다 — `BrowserMirror`가 그 값을 보고 주소표시줄로 포커스를
   *  옮긴다(결정 1 §연 뒤 주소표시줄 입력칸에 포커스가 간다). */
  const openNewBrowser = async () => {
    if (browserRows.some((r) => r.hash === LINK_SLOT_HASH)) {
      if (home.tabs.some((tb) => tb.id === LINK_SLOT_HASH)) {
        setActiveTab(LINK_SLOT_HASH);
      } else {
        apply(await openBrowserTabAction(project, LINK_SLOT_HASH));
        setActiveTab(LINK_SLOT_HASH);
      }
    } else {
      await openLink(project, "about:blank", locale, router.push);
    }
    setBrowserFocusToken((n) => n + 1);
  };

  useEffect(() => {
    let stop = false;
    void (async () => {
      const list = await scmCheckouts(project);
      if (stop) return;
      setTermCheckouts(list);
      setTermCwd((now) => now || (list.find((c) => c.isRoot)?.path ?? list[0]?.path ?? ""));
    })();
    return () => {
      stop = true;
    };
  }, [project]);

  const openNewTerminal = async () => {
    if (!termCwd || termBusy) return;
    setTermBusy(true);
    setTermError(null);
    const r = await openTerminal(project, termCwd);
    setTermBusy(false);
    if ("error" in r) {
      setTermError(r.error);
      return;
    }
    apply(r);
    setTerminalDisconnected((now) => {
      if (!now.has(r.tabId)) return now;
      const next = new Set(now);
      next.delete(r.tabId);
      return next;
    });
    setActiveTab(r.tabId);
  };

  /** `새 대화`의 잠금 - 서버 `newConversation`과 같은 자다(§P568). 좌측 머리 행 버튼(`SidePanel`의
   *  `noTurns`)도 이 값을 받는다. */
  const newConversationLocked = isNewConversationLocked(home.conversations, home.current, busy);

  /** FAB가 부르는 새로 만들기 - 좌측 머리 행 버튼과 같은 함수다(§P526 결정 3). 지금 표면이 아니면
   *  표면부터 옮긴다(결정 5). 잠긴 `새 대화`는 표면만 옮긴다. */
  const runCreate = async (a: CreateAction) => {
    if (a !== surface) changeSurface(a);
    if (a === "session") {
      if (!newConversationLocked) apply(await clearHome(project));
    } else if (a === "schedules") setScheduleOpen(true);
    else if (a === "terminal") await openNewTerminal();
    else await openNewBrowser();
  };

  /** §P551 순번 k를 실행한다. 클릭과 같은 길이다 - 1번은 FAB(주 액션이 없으면 다이얼 펼치기, 잠기면 무동작). */
  useEffect(() => {
    fabRun.current = (k) => {
      const slot = fabSlot(surface, k);
      if (!slot) return;
      if (slot.kind === "fab" && !slot.primary) {
        setFabOpenSignal((n) => n + 1);
        return;
      }
      const a = slot.kind === "dial" ? slot.action : slot.primary;
      if (a === "session" && newConversationLocked) return;
      if (a) void runCreate(a);
    };
  });

  /** 접힌 줄을 열고 닫는다(§비주얼 §24 ⑦ §자동 스크롤). `<Bundle>`이 요구하는 자리지만
   *  §13 스크롤러(`message-scroller.tsx`)는 그 `stuck` 판정을 Provider 안 `useRef`로 감춰서
   *  뗄 손잡이가 없다 — 그 절이 "배선은 developer의 값"이라 넘긴 자리다.
   *  // ponytail: 지금은 안 뗀다. 열어도 다음 조각이 도착하면 바닥으로 다시 밀린다(도는 답
   *  //           구간뿐이다 — 끝난 답 뒤로는 밀 것이 없다). 불편이 크면 message-scroller.tsx에
   *  //           `stuck`을 밖에서 끄는 손잡이 하나. */
  const onLineToggle = () => {};

  // 대화 0건 = 온보딩이다. `busy`가 참이면 스레드가 뜬다 — 그 안에 진행 표식(과 방금 보낸
  // 질문의 에코)이 있어야 한다.
  const onboarding = turns.length === 0 && !busy;

  // **접힌 줄을 §9 그대로 묶는다**(§7 §스레드가 트랜스크립트 전부를 그린다). `groupProgress`
  // (`lib/urls.ts`)는 티켓 상세(§2-3 ②)가 스트림 사건 · 스레드를 말풍선 경계로 묶는 그 함수다 —
  // 여기서는 `turns`가 이미 한 줄기라 두 번째 배열이 없다. `line`이 아닌 턴(질문 · 답)이
  // 경계이고 그 사이 연속 `line` 턴이 한 묶음이 된다(`n`이 1이어도 묶는다 — §9).
  const grouped = groupProgress(
    turns.map((t) => ({ event: t })),
    (t) => t.role !== "line",
  );
  // `questionFor`가 원래 `turns`의 위치로 훑으므로, 묶기로 잃은 인덱스를 참조로 되찾는다.
  const turnIndex = new Map(turns.map((t, i) => [t, i]));

  /** 칸 하나 = 자기 탭 줄 + 몸통(§P600 결정 1). 초점 칸만 좌측 패널의 표면(`surface`)을 따르고, 다른 칸은 자기 활성 탭의
   *  종류로 그린다(결정 6). 대화 몸통은 `home.current` 하나에 묶여 있어 초점 칸에서만 그린다(P600-3이 푼다). */
  const renderPane = (pane: Pane, size: { width: number; height: number }, isFirst: boolean) => {
    const isFocus = pane.id === layout.focus;
    const paneTabs = pane.tabs.flatMap((id) => home.tabs.filter((tb) => tb.id === id));
    const paneActive = isFocus ? activeTab : pane.active;
    const bodySurface: Surface = isFocus ? surface : surfaceForTab(paneTabs.find((tb) => tb.id === pane.active) ?? null);
    return (
      <>
          <TabBar
            tabs={paneTabs}
            activeTab={paneActive}
            conversations={home.conversations}
            workers={home.workers}
            schedules={home.schedules}
            browserRows={browserRows}
            onSelect={(id) => {
              const tab = home.tabs.find((tb) => tb.id === id);
              if (tab) void selectTab(tab);
            }}
            onClose={(id) => {
              const tab = home.tabs.find((tb) => tb.id === id);
              if (tab) void closeTab(tab);
            }}
            onCloseLeft={(id) => void closeTabsOnSide(paneTabs, id, "left")}
            onCloseRight={(id) => void closeTabsOnSide(paneTabs, id, "right")}
            onCloseOthers={(id) => void closeOtherTabs(paneTabs, id)}
            compact={!isFirst}
            canSplitRight={paneTabs.length > 1 && canSplit(size, "row", screenSize, measured)}
            canSplitDown={paneTabs.length > 1 && canSplit(size, "column", screenSize, measured)}
            onSplit={(dir, id) => splitTab(pane.id, id, dir)}
            onDragTab={setDragTab}
          />
          {/* `탐색기`(§11-2 결정 2, P366-6)와 `터미널`(§11-1)은 대화 컬럼과 자리를 바꿔 쓴다 —
              위 탭 줄은 그대로 두고 아래 몸통만 갈아 끼운다. */}
          {bodySurface === "explorer" ? (
            <ExplorerPane
              projectId={project}
              tabs={paneTabs.filter((tb) => tb.kind === "file")}
              activeTab={paneActive}
              filesById={explorer.filesById}
              onUnsavedChange={explorer.onUnsavedChange}
              onClose={(relPath) => {
                const tab = home.tabs.find((tb) => tb.id === relPath);
                if (tab) void closeTab(tab);
              }}
            />
          ) : bodySurface === "terminal" ? (
            <TerminalSurface
              project={project}
              tabs={paneTabs.filter((tb) => tb.kind === "terminal")}
              activeTab={paneActive}
              disconnected={terminalDisconnected}
              onReconnect={(id) =>
                setTerminalDisconnected((now) => {
                  if (!now.has(id)) return now;
                  const next = new Set(now);
                  next.delete(id);
                  return next;
                })
              }
              onDisconnect={(id) => setTerminalDisconnected((now) => new Set(now).add(id))}
              apply={apply}
            />
          ) : bodySurface === "schedules" ? (
            <CommandPane
              key={selectedCommand ?? ""}
              project={project}
              entry={commands.find((c) => c.id === selectedCommand) ?? null}
              runError={commandError}
              personas={personas}
              onRun={(id) => void runCommand(id)}
              onChange={onCommandsChange}
            />
          ) : bodySurface === "browser" ? (
            <BrowserSurface
              project={project}
              tabs={paneTabs.filter((tb) => tb.kind === "browser")}
              activeTab={paneActive}
              browserRows={browserRows}
              onReleaseTab={(tab) => void closeTab(tab)}
              focusAddressToken={browserFocusToken}
            />
          ) : isFocus ? (
            <ConversationDrawer project={project} sessionId={home.current} running={busy} hotkey>
          {/* 대화 컬럼 — 남은 폭·높이 전부다. **자식이 언제나 셋이고 순서가 안 바뀐다**(§24 · §7-4
              결정 4): [0건: 인사 | 그 외: 스레드] · [폼] · [0건: 예시 4개 | 그 외: null]. 페르소나
              선택 칸은 이 컬럼에서 빠져 폼 손잡이 줄로 내려갔다(§비주얼 §75). 조건이 거짓인 자리를
              배열에서 빼지 않는 이유는 폼이다 — 같은 인덱스에 남아야 React가 다시 마운트하지 않고,
              그래야 첫 질문을 보낸 순간 포커스와 IME 상태가 안 날아간다(§21).
              0건일 때 `justify-center` 한 클래스가 그 묶음을 세로 가운데로 올린다(§24 온보딩 항) —
              자리 이동은 이 클래스가 사라지는 것으로 끝난다. **`min-w-0`이 없으면** flex 자식
              기본값(`min-width:auto`)이라 답 안의 펜스·표 한 줄이 이 단을 밀어 패널을 찌그러뜨린다
              (세로에서 `min-h-0`이 하는 일을 가로에서 이 클래스가 한다).
              **`pl-8 pr-6 pb-6 pt-2`**(§비주얼 §78) — 종전 셸 `main`의 좌우-아래 패딩과 탭 줄의
              `mb-2`가 여기로 옮겨 왔다. 픽셀은 그대로다(x 288 - 오른쪽 변 1416 - 아래 872). */}
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col gap-2 pl-8 pr-6 pb-6 pt-2",
              onboarding && "justify-center",
            )}
          >
          {pendingSchedule ? (
            /* 회차 0건인 스케줄(§비주얼 §62 (6)) — 대화 0건과 **자리는 같고 그릇은 다르다**:
               `<EmptyState>`를 쓴다(§24의 셋째 예외 — "한 줄로는 무엇을 물어볼 수 있는지를 못
               알려준다"의 근거가 여기 없다. 말할 사실은 "아직 안 돌았고 언제 돈다" 한 줄이다).
               예시 넷은 셋째 자리에서 통째로 빠진다(아래) — 지금 안 쓸 수 있는 입력칸의 내용을
               권하지 않는다. */
            <EmptyState
              text={t("home.schedule.emptyTitle")}
              action={
                <span className="text-xs text-muted-foreground">
                  {pendingSchedule.at === null
                    ? t("home.schedule.noNextRunNote")
                    : pendingSchedule.overdue
                      ? t("home.schedule.overdueNote")
                      : `${dateTimeLabel(pendingSchedule.at)}${t("home.schedule.dueAtSuffix")} ${t("home.schedule.liveNote")}`}
                </span>
              }
            />
          ) : onboarding ? (
            /* 대화 0건 = 이 화면의 온보딩이다(§6 빈 상태 규칙의 셋째 예외 — 한 줄로는 이 에이전트에게
               무엇을 물어볼 수 있는지를 못 알려준다). 스레드 상자는 아예 안 그린다 — 빈 상자가 뜨는
               순간이 없다(§13). 폼은 이 묶음의 **가운데 줄**이다: 온보딩이 폼을 대신하지 않는다. */
            <div className="space-y-2">
              <h2 className="text-sm font-medium">{t("home.onboarding.title")}</h2>
              <p className="text-sm text-muted-foreground">{t("home.onboarding.body")}</p>
            </div>
          ) : (
            /* 스레드(§13 그대로). **높이가 확정이라 `flex-1`이다**(§24) — §13이 `max-h`를 고정한
               근거는 부모가 `Card`·`DialogContent`라 높이가 auto라는 것이었고, 여기 부모 사슬은
               뷰포트 → `main` → 페이지 → 대화 컬럼으로 끝까지 flex다. 종전 `max-h-[32rem]`은 §24
               개정이 취소했다(홈은 이제 상자가 아니라 화면이다 — §9의 512는 그 절에서 무수정).
               스크롤하는 요소는 여전히 Viewport 하나고, 화면에서 스크롤하는 것도 그것 하나다. */
            <MessageScrollerProvider autoScroll>
              <MessageScroller className="flex-1">
                <MessageScrollerViewport ref={thread} aria-label={t("home.conversationsLabel")} className="flex-1">
                  {/* `pb-4` — 마지막 답의 자리(§24 §마지막 답의 자리, 개정 `bfadd068`). 항목이
                      아니라 스크롤 컨텐츠 바닥에 건다: 도는 답도 언제나 마지막 항목이라 상태에
                      안 걸려야 답이 끝나는 순간 높이 점프가 0이다. */}
                  <StreamTimerProvider
                    value={{ events: turns.flatMap((t) => (t.event ? [t.event] : [])), live: busy || anyRunning }}
                  >
                  <MessageScrollerContent className="pb-4">
                    {grouped.map((g) => {
                      // 접힌 줄 묶음(§9 · §2-6 ②) — 렌더러는 `session-stream.tsx`의 `<Bundle>`
                      // 한 벌이다(§7이 화면 통째 재사용은 거절했지 줄 렌더러는 아니다). `n`이
                      // 1이어도 이 자리다 — 낱개 접힌 줄은 없다. `group/answer`가 안 필요하다 —
                      // 안에서 그 이름을 읽는 버튼이 없다(§24 §드러나는 조건은 답·질문뿐이다).
                      if (g.kind === "bundle") {
                        return (
                          <MessageScrollerItem key={g.events[0].key} messageId={g.events[0].key} data-turn-key={g.events[0].key}>
                            <Bundle events={g.events.map((e) => e.event!)} onToggle={onLineToggle} />
                          </MessageScrollerItem>
                        );
                      }
                      if (g.kind !== "event") return null; // "thread" — 이 화면엔 없는 종이다
                      const turn = g.event;
                      return (
                        // `group/answer`는 답·질문 항목 둘 다 받는다(§24 §드러나는 조건) — 질문
                        // 안에는 이 이름을 읽는 것이 없어 조건부 클래스를 만들 이유가 없다.
                        <MessageScrollerItem key={turn.key} messageId={turn.key} data-turn-key={turn.key} className="group/answer">
                          {turn.role === "notice" && turn.notice ? (
                            <NoticeLine notice={turn.notice} />
                          ) : turn.role === "question" ? (
                            /* 사람 질문 — §13 말풍선 그대로(`outline` · `align="end"`). 헤더는 말풍선
                               **밖 · 위**이고(§13) 라벨만 `sr-only`로 내려간다: 클래스 하나로 끝나서
                               새 요소가 아니다. 아바타는 없다(§24가 한 줄로 거절했다 — 페르소나 색과
                               나란히 뜨면 이 에이전트가 페르소나로 읽힌다). */
                            <Message align="end">
                              <MessageContent>
                                {/* `m-0`이 `sr-only`의 `margin:-1px`을 지운다(`462d90be`). 그 유틸은
                                    절대배치 1×1px 상자를 만드는데, 여기선 `align="end"` 탓에 그 상자가
                                    **오른쪽 끝에** 떠서 음수 margin만큼 1px 넘쳤다. 안 보이는 라벨
                                    하나가 스레드 전체에 가로 스크롤바를 만들었다(1440×900 실측) */}
                                <MessageHeader className="sr-only m-0">{t("home.questionLabel")}</MessageHeader>
                                <Bubble variant="secondary" align="end">
                                  <BubbleContent>
                                    {/* 이 자리에 오는 문자열은 **전부 입력칸에서 왔다** — 사람이
                                        친 줄바꿈을 그대로 그린다(§10 면제). 아래 에이전트 답의
                                        `Prose`는 안 켠다: 그건 감아서 쓰는 쪽의 글이다.
                                        첨부 안내 줄 대신 미리보기다(§8 §개정 · §비주얼 §27 §개정). */}
                                    {(() => {
                                      const { body, paths } = splitAttachments(turn.text);
                                      return (
                                        <>
                                          {body.trim() !== "" && (
                                            <Markdown text={body} breaks="all" refs={liveRefs} />
                                          )}
                                          <AttachmentPreview project={project} paths={paths} />
                                        </>
                                      );
                                    })()}
                                  </BubbleContent>
                                </Bubble>
                              </MessageContent>
                            </Message>
                          ) : (
                            /* 에이전트 답 — **전폭 산문 + 그 아래 띠 하나**(§24). `Bubble`도
                               `Message`도 안 쓴다: 저 한 벌이 주는 것은 좌우 배치 기계장치고 전폭에는
                               쓸 데가 없다. 띠가 이 항목 **안**에 있는 이유는 §24 그대로다 — 도는
                               답이 언제나 마지막이라 보이는 자리가 같고, 답이 끝날 때 높이가 안 튄다. */
                            <>
                              <Prose text={turn.text} refs={liveRefs} onRunCode={(c) => void runCode(c)} />
                              <Band>
                                {/* 회차 페르소나(§7-4 결정 4·5 · §비주얼 §75) — 대화는 값이 단위라
                                    회차마다 같은 이름이 반복되고 `persona` 없는 옛 대화는
                                    기본값이다. 워커 세션은 그 티켓의 fm `persona:`고 빈 문자열이면
                                    칸 자체를 숨긴다(`turnPersona`, 위 §회차 페르소나 주석). 새
                                    클래스 0개 — 띠가 이미 든 `text-xs text-muted-foreground`를
                                    상속한다. */}
                                {turnPersona && (
                                  <span>
                                    <span className="sr-only">{t("home.personaLabel")}</span>
                                    {turnPersona}
                                  </span>
                                )}
                                {/* 중지된 답 — **실패가 아니다**(§7). `<StatusBadge>`도 색도 없다:
                                    이건 큐의 상태가 아니라 답 하나가 끝난 방식이라 13번째 상태를
                                    만들지 않는다(§24). 자리는 진행 표식 문구가 앉던 그 자리다. */}
                                {turn.stopped && (
                                  <span className="text-xs text-muted-foreground">{t("home.stopped")}</span>
                                )}
                                <CopyAnswer text={turn.text} />
                                {/* **답을 갈아 끼우지 않는다**(§7) — 질문·답이 스레드 끝에 한 벌 더
                                    붙는다. 트랜스크립트가 정본이라 거기서 줄을 지울 수 없다.
                                    도는 중에 눌러도 여기서 막지 않는다: 서버가 §24 실패 ④로
                                    판정하고 그 Alert가 왜 안 갔는지를 알려 준다(화면의 잠금 셋에
                                    네 번째를 더하면 끝난 답 20개의 버튼이 같이 흐려진다).
                                    **`ghost`다**(§24 개정 ③ — `복사`와 같은 근거. 그 함수 주석). */}
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="opacity-0 group-hover/answer:opacity-100 group-focus-within/answer:opacity-100"
                                  onClick={() => void run(questionFor(turns, turnIndex.get(turn)!))}
                                >
                                  {t("home.answer.retry")}
                                </Button>
                              </Band>
                            </>
                          )}
                        </MessageScrollerItem>
                      );
                    })}
                    {/* 방금 보낸 질문의 낙관적 말풍선(§7 §천장이 없다 ③) — 사람 질문 항목과
                        **같은 그릇**이다. `turns`에 아직 없는 동안만 뜬다 — 첫 폴링이 그 줄을
                        데려오면 위 poll 효과가 `echo`를 내리고 `turns.map`의 진짜 항목이 같은
                        자리를 대신한다(같은 질문이 두 벌 안 뜬다). */}
                    {echo !== null && (
                      <MessageScrollerItem key="echo" messageId="echo">
                        <Message align="end">
                          <MessageContent>
                            <MessageHeader className="sr-only m-0">{t("home.questionLabel")}</MessageHeader>
                            <Bubble variant="secondary" align="end">
                              <BubbleContent>
                                {/* 첨부 안내 줄 대신 미리보기다(§8 §개정 · §비주얼 §27 §개정). */}
                                {(() => {
                                  const { body, paths } = splitAttachments(echo);
                                  return (
                                    <>
                                      {body.trim() !== "" && (
                                        <Markdown text={body} breaks="all" refs={liveRefs} />
                                      )}
                                      <AttachmentPreview project={project} paths={paths} />
                                    </>
                                  );
                                })()}
                              </BubbleContent>
                            </Bubble>
                            {/* §비주얼 §기다리는 창 — 참견 말풍선 10px 아래(`MessageContent`의
                                `gap-2.5`, 새 값이 아니다). 조건은 이 echo가 참견에서 왔고 그
                                대화가 아직 도는 중일 때만 — 답 항목이 뜨거나(echo가 내려간다)
                                `중지`로 죽으면(`running`이 거짓이 된다) 같이 걷힌다.
                                **`참견하기`(§7-7 결정 6)는 같은 줄의 오른쪽이다** — `justify-end`가
                                `align="end"` 그릇에서 이미 걸린다(`MessageFooter`). 크기는 `중지`와
                                같은 `xs`이되 `ghost`다(테두리로 잇댈 글자가 이 줄에 없다 — `CopyAnswer`와
                                같은 근거). */}
                            {echoIsInterject && running && (
                              <MessageFooter className="gap-2">
                                {t("home.waitingTurn")}
                                <Button variant="ghost" size="xs" onClick={interjectNow}>
                                  {t("home.interjectNow")}
                                </Button>
                              </MessageFooter>
                            )}
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    )}
                    {/* 도는 답 — **트랜스크립트에 아직 없는 한 항목**이다. 안은 끝난 답과 같은
                        모양이고(산문 + 띠) 띠 안만 진행 표식(§18 ④) + `중지`로 갈린다. 항목이
                        하나라 도착한 조각이 **같은 산문 블록**에 이어 붙는다 — 문단마다 항목을
                        쪼개면 스크롤 위치가 매 폴링마다 튄다(§24).

                        **`readOnly`도 이 자리를 연다**(§7 §도는 워커 세션은 스레드에서도 돈다 —
                        요구 `161a881e`). 남의 `.wip` 워커 세션을 보는 동안은 `busy`(우리 자식)가
                        영영 거짓이라 이 값이 없으면 그릇 자체가 안 뜬다 — 활동은 아래에서 잡히는데
                        보일 자리가 없는 모순이 생긴다. */}
                    {(busy || readOnly) && (
                      <MessageScrollerItem key="running" messageId="running">
                        {/* 첫 글자 전에는 산문을 **안 그린다**(§24 흐름 항). 빈 `partial`을 넘기면
                            §10이 `(내용 없음)`을 내는데, 여기만 *끝난 빈 것*이 아니라 *아직 안 온 것*
                            이라 그 문장이 거짓이다(실측 7.6초 동안 읽힌다). 로딩을 가리키는 것은
                            아래 띠고, §10도 끝난 답의 렌더도 그대로 둔다.
                            **겹침 판정은 여기서 다시 안 한다**(§7 §누적기를 비우는 자리 — 요구
                            `3dc948ac`). `pollHome`이 마지막 답 줄과 누적분이 같으면 이미 `partial`을
                            빈 문자열로 내린다(요구 `c5d287ac`) — 화면은 여전히 `partial !== ""`
                            하나만 본다. 워커 세션은 서버가 `partial`을 언제나 빈 문자열로 주므로
                            (`running`이 아니다) 이 산문 자체가 안 뜬다. */}
                        {partial !== "" && <Prose text={partial} refs={liveRefs} onRunCode={(c) => void runCode(c)} />}
                        <Band>
                          {/* 회차 페르소나 — 끝난 답과 같은 값·같은 이유(위 §회차 페르소나 주석). */}
                          {turnPersona && (
                            <span>
                              <span className="sr-only">{t("home.personaLabel")}</span>
                              {turnPersona}
                            </span>
                          )}
                          <span
                            aria-hidden
                            className="mx-1 size-2 shrink-0 animate-wip-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
                          />
                          {/* 활동 3종(§7 §천장이 없다 §안심 장치 · §비주얼 §24 §활동 3종) —
                              문구 칸 하나가 세 값 중 하나만 든다. 액션 한 줄은 도구명뿐이다
                              (요약 계산에 필요한 도구 인자가 `Activity`에 없다 — `lib/home-session.ts`
                              `## 블록` 참조: §9 판정의 "요약이 비면 도구명 하나다" 갈래 그대로다). */}
                          {activity?.kind === "thinking" ? (
                            t("home.activity.thinking")
                          ) : activity?.kind === "tool" ? (
                            <span
                              className="shrink-0 max-w-[7rem] truncate font-mono"
                              title={activity.tool}
                            >
                              {activity.tool}
                            </span>
                          ) : activity?.kind === "background" ? (
                            backgroundActivityLabel(locale, activity.since, bgNow)
                          ) : (
                            t("home.answering")
                          )}
                          {/* `ml-auto`가 없다 — 이 화면의 띠는 1440에서 ≈1392px이라 오른쪽 끝으로
                              밀면 버튼이 자기가 멈추는 글자에서 1200px 떨어져 홀로 뜬다
                              (§4-3 예외 2번 — 조작 대상 옆에 있는 것이 위치의 뜻이다).
                              **워커 세션에는 이 버튼이 없다**(§7 — 그 버튼이 부르는 `stopHome`은
                              홈 자기 자식을 죽인다. 남의 세션에 손대는 자리가 아니다). */}
                          {busy && (
                            <Button
                              variant="outline"
                              size="xs"
                              aria-disabled={stopping}
                              className="aria-disabled:opacity-50"
                              onClick={() => void stop()}
                            >
                              {t("home.stop")}
                            </Button>
                          )}
                        </Band>
                      </MessageScrollerItem>
                    )}
                  </MessageScrollerContent>
                  </StreamTimerProvider>
                </MessageScrollerViewport>
                {/* 아래가 가려졌을 때만 뜬다(`data-active`). 라벨을 `sr-only`로 숨기지 않는다(§13) */}
                <MessageScrollerButton>
                  <ArrowDown aria-hidden />
                  {t("home.scrollToLatest")}
                </MessageScrollerButton>
              </MessageScroller>
            </MessageScrollerProvider>
          )}

          {/* §21의 세 번째 모드다(§24) — 그릇 · 자람 · `⌘↵` · 포커스 · `aria-disabled` 판정은
              그 절 그대로고 갈리는 것은 이름 둘(`질문` · `이 프로젝트에 대해 묻기`)뿐이다.
              손잡이 줄 왼쪽은 **빈다**: `보냈습니다 · 아래 스트림에 뜹니다`는 여기서 틀린 말이고
              (도착을 가리키는 것은 말풍선이다) 상시 문구를 놓을 것도 없다(생기는 파일이 없다).
              **`shrink-0`** — 스레드가 아무리 길어도 이 자리를 잃지 않는다(§24 세로 배치). */}
          <form
            className="shrink-0 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <InputGroup>
              <InputGroupTextarea
                ref={input}
                aria-label={t(interjecting ? "home.interject" : "home.questionLabel")}
                placeholder={t(interjecting ? "home.interjectPlaceholder" : "home.askPlaceholder")}
                className="max-h-32"
                value={text}
                // **도는 동안에도 편집 가능한 채로 둔다**(§24): `disabled`면 `:has(:disabled)`가
                // 그릇을 통째로 흐려 placeholder가 §21이 금지한 1.85로 떨어지고, 답이 5분까지
                // 걸리는 화면에서 다음 질문을 미리 쓸 수 없게 된다. 못 보내는 실효는 `send()`의
                // 첫 줄이고, 서버가 한 번 더 판정한다(§24 실패 ④).
                onChange={(e) => setText(e.target.value)}
                onPaste={att.onPaste}
                // `Enter`가 보낸다(§7-1) — `⇧`·`⌥`·`⌃` 중 하나라도 눌리면 줄바꿈이 그대로
                // 들어간다. `⌘↵`(`Ctrl+Enter` 포함)는 `matchCombo`로 그대로 남는다. 둘 다
                // `isComposing`이면 안 보내 받침을 확정하는 `Enter`에 글이 날아가지 않는다.
                onKeyDown={(e) => {
                  if (matchCombo(e.nativeEvent, sendCombo)) {
                    e.preventDefault();
                    void send();
                    return;
                  }
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              {/* 칩 줄 — 손잡이 addon **위**다(§27 세로 순서). 폭이 1392라 10개가 2줄(62)이고
                  그 62는 여유가 아니라 **스레드**에서 나온다(§27 §24 항 — 스레드가 `flex-1`이다). */}
              <AttachmentChips att={att} />
              <InputGroupAddon align="block-end">
                {/* 손잡이가 줄의 맨 왼쪽이다(§27). 이 줄에는 보조 문구가 없어 셋뿐이다:
                    `첨부 → ml-auto ⌘↵ → 보내기`. 도는 동안에도 안 잠근다 — 입력칸과 같은
                    판단이다(§24: 다음 질문을 미리 쓸 수 있다). */}
                <AttachmentButton att={att} />
                {/* 페르소나(§7-4 결정 4 · §비주얼 §75) — 손잡이 줄의 둘째 자식, `첨부` 다음 ·
                    보조 문구 앞이다. 회차 0건일 때는 셀렉트, 잠기면(`personaLocked`) 셀렉트를
                    안 그리고 고른 이름을 글자로만 보여준다 — 흐린 셀렉트는 눌릴 것처럼 보인다는
                    이유로 답 `1.(a-2)`가 걷어냈다. `Label` 낱말은 화면에서 빠지고 `sr-only`
                    하나로 남는다(새 i18n 키 0개 — 기존 `home.personaLabel`을 그대로 쓴다). */}
                {personaLocked ? (
                  <span className="min-w-0 truncate whitespace-nowrap text-xs text-muted-foreground" title={personaChoice}>
                    <span className="sr-only">{t("home.personaLabel")}</span>
                    {personaChoice}
                  </span>
                ) : (
                  <>
                    <Label htmlFor="home-persona" className="sr-only">
                      {t("home.personaLabel")}
                    </Label>
                    <Select
                      value={personaChoice}
                      onValueChange={(v) => {
                        if (typeof v === "string" && v) void (async () => apply(await clearHome(project, v)))();
                      }}
                    >
                      <SelectTrigger id="home-persona" size="sm" className="min-w-0 text-xs" title={personaChoice}>
                        <SelectValue className="min-w-0"><span className="truncate">{personaChoice}</span></SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {personas.map((p) => (
                          <SelectItem key={p} value={p}>
                            {p}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                )}
                {/* 보조 문구 — `첨부` 다음 · `ml-auto` 앞이 2차 자리다(§27 손잡이 줄 순서).
                    **넷 다 배타적이라 한 자리를 다투지 않는다**(§비주얼 §24 §손잡이 줄 왼쪽
                    문구 · §62 §손잡이 줄 왼쪽 문구 — 다섯째 행): 회차 0건 스케줄 · 워커 세션 ·
                    대화(턴 1건 이상) · 대화(턴 0건 = 없다). */}
                {pendingSchedule ? (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {t("home.schedule.locked")}
                  </span>
                ) : worker ? (
                  <WorkerNote project={project} worker={worker} />
                ) : home.current && turns.length > 0 ? (
                  <SessionInfo sessionId={home.current} model={conv?.model} />
                ) : null}
                {/* `bg-muted`를 깔지 않는다 — `--muted-foreground`가 라이트 4.34로 AA 미달이다(§21).
                    `ml-auto`가 여기 걸려서 1차 버튼이 줄의 가장 오른쪽이다(§4-3). */}
                <kbd className="ml-auto shrink-0 whitespace-nowrap border px-1 font-mono text-xs text-muted-foreground">
                  {formatCombo(sendCombo)}
                </kbd>
                {/* **`disabled`가 아니라 `aria-disabled`다**(§21 실측 — `InputGroup`의 흐림이
                    `:has(:disabled)`라 버튼 하나만 잠가도 그릇이 통째로 흐려진다). */}
                <InputGroupButton
                  type="submit"
                  variant="default"
                  size="xs"
                  // **`running`은 이제 막지 않는다**(§7 §도는 답에 말을 건다 — 입력칸은 두 모드다).
                  // `readOnly`(워커 세션)·`pendingSchedule`은 무수정 — 걸 자식이 없다. 잠기는
                  // 셋째 문은 `starting`(자기 요청이 나가 있는 동안)이다 — §24 §입력 form 표.
                  aria-disabled={empty || readOnly || pendingSchedule !== null || starting}
                  className="shrink-0 whitespace-nowrap aria-disabled:opacity-50"
                >
                  <Send aria-hidden />
                  {starting ? t("home.sending") : t("home.send")}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>

            {/* 첨부 실패 사유(§27) — 그룹 **밖** · 폼 안 한 줄이다. 아래 `<Failure>`와 겹쳐 설 수
                있어서 Alert를 안 쓴다. */}
            <AttachmentProblems att={att} />

            {/* 실패는 사유를 삼키지 않는다(§6 3요소 — 제목 · mono 원문 · 다음 행동). 자리는 §21
                그대로 입력칸 아래 · 폼 안이다. ①만 `<CopyCommand>`를 단다: 사람이 실행해야 하는
                명령이 있는 사유가 그것뿐이고, 나머지는 다음 행동이 문장 하나다. */}
            {fail && <Failure fail={fail} />}
          </form>

          {/* 셋째 자리 — 0건이면 예시 4개(워커 0개인 큐에서만 2개), 아니면 `null`이다.
              **자리를 배열에서 빼지 않는다**(위). **회차 0건 스케줄은 0개다**(§비주얼 §62 (6)) —
              `pendingSchedule`이 뜨면 `onboarding`도 같이 참이 되지만(턴 0건 · 안 도는 중) 예시는
              이 자리에서 따로 걷는다. */}
          {onboarding && !pendingSchedule ? (
            <div className="flex flex-wrap gap-2">
              {[...examples, ...EXAMPLE_KEYS.map((k) => t(k))].map((q) => (
                // **제출하지 않는다**(§24): ① 한 질문이 프로세스 하나고 상한이 5분이다 — 클릭 한 번에
                // 5분짜리를 시작시키지 않는다. ② 예시는 문장을 고쳐 쓰라고 있다(이름은 이제 이 큐의
                // 진짜 워커지만 페이지를 연 뒤 그 워커가 지워지면 낡는다). 채워진 뒤 손잡이의
                // `보내기`가 곧 두 번째 클릭이다.
                <Button
                  key={q}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setText(q);
                    input.current?.focus();
                  }}
                >
                  {q}
                </Button>
              ))}
            </div>
          ) : null}
          </div>
            </ConversationDrawer>
          ) : (
            (() => {
              const sid = pane.active && paneTabs.some((tb) => tb.id === pane.active && tb.kind === "chat") ? pane.active : null;
              return (
                <PaneChat
                  project={project}
                  sessionId={sid}
                  draft={sid ? (paneDrafts[sid] ?? "") : ""}
                  onDraft={(v) => sid && setPaneDrafts((d) => ({ ...d, [sid]: v }))}
                  onPick={() => clickPane(pane, true)}
                />
              );
            })()
          )}
      </>
    );
  };

  // P601 결정 3 - 칸마다 쓰던 글. 초점 칸은 `text`(하나)를 쓰므로 초점이 옮겨 가는 순간 서로 맞바꾼다.
  const [paneDrafts, setPaneDrafts] = useState<Record<string, string>>({});
  const clickPane = (pane: Pane, fromInput = false) => {
    if (layout.focus === pane.id) return;
    const tab = home.tabs.find((tb) => tb.id === pane.active);
    if (tab?.kind === "chat" && tab.id !== home.current) {
      const back = home.current;
      setPaneDrafts((d) => {
        const { [tab.id]: _taken, ...rest } = d;
        return back && text ? { ...rest, [back]: text } : rest;
      });
      setText(paneDrafts[tab.id] ?? "");
    }
    if (fromInput) {
      setTimeout(() => {
        const el = input.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }, 0);
    }
    if (tab) void selectTab(tab);
    else commitLayout(focusPane(layout, pane.id));
  };

  const [dragTab, setDragTab] = useState<string | null>(null);
  // 결정 3b: 놓일 자리 판정과 적용. 가장자리는 새 칸, 가운데는 그 칸 탭 줄 끝이다.
  const dropOk = (pane: Pane, zone: DropZone, size: { width: number; height: number }) => {
    if (!dragTab) return false;
    const from = paneOfTab(layout, dragTab);
    if (!from) return false;
    if (zone === "center") return from.id !== pane.id;
    if (from.id === pane.id && pane.tabs.length < 2) return false;
    return canSplit(size, zone === "left" || zone === "right" ? "row" : "column", screenSize, measured);
  };
  const dropOn = (pane: Pane, zone: DropZone) => {
    const id = dragTab;
    setDragTab(null);
    if (!id) return;
    const next =
      zone === "center"
        ? moveTab(layout, id, pane.id)
        : dropTab(layout, pane.id, id, zone === "left" || zone === "right" ? "row" : "column", zone === "left" || zone === "top");
    if (next === layout) return;
    commitLayout(next);
    const tab = home.tabs.find((tb) => tb.id === id);
    if (tab) void selectTab(tab);
  };

  const splitTab = (paneId: string, tabId: string, dir: Dir) => {
    const next = splitPane(layout, paneId, tabId, dir);
    if (next === layout) return;
    commitLayout(next);
    const tab = home.tabs.find((tb) => tb.id === tabId);
    if (tab) void selectTab(tab);
  };

  return (
    // 폭 제한 없음 — §4 폼 규칙의 **셋째 예외**(§24 폭 항, 사람 요청 `bcf8299d`).
    // 여기서는 폼도 같이 넓어진다: 홈에는 폼·산문 밖의 자리가 없어서 앞의 두 예외처럼
    // "페이지만 풀고 폼은 `max-w-3xl`"을 얹으면 화면이 한 픽셀도 안 움직인다.
    //
    // **페이지가 뷰포트를 채운다**(§24 세로 배치 · §4 세로 스크롤 예외의 둘째 자리).
    // `main`이 이미 `flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto`라(§4 셸) 페이지가
    // 그 안에서 `flex-1`로 남은 높이를 받는다. **`min-h-0`이 빠지면** flex 자식 기본값
    // (`min-height:auto`)이 내용만큼 늘어나 `main`이 도로 스크롤하고 폼이 화면 밖으로 밀린다.
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 화면 제목은 낱말 하나다(§24 §화면 제목은 `sr-only`다 — 요구 `e8445560`). 32px 행과
          감싸던 `div`가 통째로 걷혔고 `홈`은 스크린리더에만 남는다. **`gap-6`도 같이 걷었다**:
          `sr-only`는 `position:absolute`라 flex 항목이 아니어서 페이지 루트의 항목이 2단 행
          하나가 되고 gap이 설 사이가 0개다 — 값이 이미 0이라 걷어도 화면이 안 움직이지만,
          남겨 두면 다음 세션이 뺄셈의 24를 찾다가 이 클래스를 근거로 32px 행을 되살린다.
          그래서 스레드가 32 + 24 = **56px을 되찾는다**(§24 §높이 — `창 − 236`). */}
      <h1 className="sr-only">{t("home.title")}</h1>

      {/* 2단 행(§24 세로 배치 표 · §좌측 패널) — 페이지 루트의 **유일한 flex 항목**이라
          `main`의 패딩 안 남은 높이를 통째로 받는다.
          `gap-0`(§비주얼 §78) — 두 단을 가르는 것은 패널의 `border-r` 하나다. 종전 `gap-8`이
          맡던 32는 우측 칸 몸통 안쪽 여백으로 옮겨 갔다.
          **이 행 자신이 `SidebarProvider`다**(§비주얼 §34 ①) — `Sidebar`가 `collapsible="none"`
          에서도 `useSidebar()`를 무조건 부르므로 Provider가 있어야 하는데, Provider가 내는 것도
          `flex` `div` 하나라 **새 요소가 0개다.** `layout.tsx`에 세우지 않는 이유는 2단이 없는
          다섯 화면에도 그 `div`가 얹혀서다(§34 §범위 — 그 화면들은 한 줄도 안 만진다).
          **`min-h-0`이 Provider 기본 `min-h-svh`를 덮는다**(`cn`이 `min-h-*`를 병합한다) —
          안 덮으면 아래 §높이의 `창 − 124`가 깨진다.
          **0건이어도 이 행은 그대로 뜬다.** 안 그리는 것은 `Sidebar` 쪽이고(아래 조건문),
          그릇을 조건부로 갈아 끼우면 첫 질문을 보내는 순간 대화 컬럼이 통째로 remount돼
          폼의 포커스·IME가 날아간다(아래 §자식이 언제나 셋과 같은 근거). */}
      <SidebarProvider className="min-h-0 flex-1 gap-0">
        {/* 좌측 패널 — 그룹이 둘이다(`대화` · `워커 세션`). 대화 0건에도 언제나 그린다(P481). */}
        <SidePanel
            project={project}
            projectName={projectName}
            home={home}
            personas={personas}
            surface={surface}
            onSurfaceChange={changeSurface}
            onOpenExplorerFile={explorer.onOpenFile}
            runningIds={runningIds}
            apply={apply}
            activeTab={activeTab}
            onFocusTab={setActiveTab}
            terminalDisconnected={terminalDisconnected}
            browserRows={browserRows}
            onNewBrowser={openNewBrowser}
            scheduleOpen={scheduleOpen}
            setScheduleOpen={setScheduleOpen}
            terminalNew={{
              checkouts: termCheckouts,
              cwd: termCwd,
              setCwd: setTermCwd,
              busy: termBusy,
              error: termError,
              open: openNewTerminal,
            }}
            // 세 그룹을 통틀어 지금 떠 있는 표식 하나(§비주얼 §62 (2) §선택 표식 — "표식은 세
            // 그룹을 통틀어 한 줄에만 든다"). 회차 0건 스케줄을 보는 동안은 `home.current`가
            // 못 갈리므로(위 `pendingSchedule` 주석) 그 스케줄의 `id`가 대신 뜬다.
            selected={pendingSchedule ? pendingSchedule.id : home.current}
            // `새 대화`의 잠금 하나(§P568 결정 2) - 위 `newConversationLocked`와 같은 값이다.
            noTurns={newConversationLocked}
            onNew={async () => apply(await clearHome(project))}
            onPick={async (id) => {
              setPendingSchedule(null); // 회차 0건 스케줄 화면에서 벗어난다
              setHome((now) => ({ ...now, current: id })); // 체크만 낙관적으로(§24 로딩 항)
              apply(await switchHome(project, id));
            }}
            commands={commands}
            selectedCommand={selectedCommand}
            onPickCommand={(id) => {
              setSelectedCommand(id);
              setCommandError(null);
            }}
            onCommandsChange={onCommandsChange}
          />

        {/* 우측 칸 — 탭 줄(§11 결정 1 · §비주얼 §72 ②) + 대화 컬럼. **탭 줄이 표면을 가로지른다**
            (§11 결정 1) — 왼쪽에서 표면을 갈아도(`세션` <-> `터미널` <-> `탐색기`) 이 줄은
            그대로다: `chat`·`terminal`·`file` 셋을 한 목록으로 그린다(체크아웃은 P366-8).
            `min-w-0`은 아래 대화 컬럼과 같은 이유 — flex 자식 기본값을 덮는다. */}
        <div ref={treeBox} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <PaneTree
            node={layout.root}
            focus={layout.focus}
            first={firstPaneId(layout.root)}
            min={minPaneSize(screenSize, measured)}
            render={renderPane}
            onPick={clickPane}
            onResize={(id, i, firstFrac, minFrac) => commitLayout(resizeBoundary(layoutRef.current, id, i, firstFrac, minFrac), false)}
            onResizeEnd={() => commitLayout(layoutRef.current)}
            onEqualize={(id) => commitLayout(equalize(layoutRef.current, id))}
            multi={layout.root.kind === "split"}
            dnd={{ active: dragTab !== null, ok: dropOk, drop: dropOn }}
          />
          <CreateFab
            surface={surface}
            cornerComposer={lastPaneId(layout.root) === layout.focus && surface === "session"}
            locked={newConversationLocked}
            composer={input}
            chord={chordOn}
            openSignal={fabOpenSignal}
            onCreate={(a) => void runCreate(a)}
          />
        </div>
      </SidebarProvider>

      {/* 찾기 바(§7 §대화 안에서 찾기 · §비주얼 §30) — **화면 컴포넌트의 마지막 자식**이다.
          포털을 안 쓴다: `fixed`가 뷰포트에 붙는 조건은 조상 사슬에 `transform`·`filter`·
          `contain`이 없는 것 하나이고 이 사슬에는 없다. 열림 상태도 `⌘F`도 바가 자기가 든다 —
          **홈에만 있는 컴포넌트라 §0-6 `board.search`의 홈 갈래가 저절로 맞는다**. */}
      {/* 훑을 자리 - 돌아갈 포커스는 표면 따라 갈린다(P405-1 · P405-2) — 탐색기는 활성 탭의
          `<pre>`, 나머지(대화 - 소스 컨트롤 - 스케줄)는 스레드 - 프롬프트 칸이다(§7 표).
          **터미널은 그릇만 같고 엔진이 통째로 갈려서**(§7 §터미널만 엔진이 갈린다 - DOM
          `Range`가 아니라 `@xterm/addon-search`) `FindBar`가 아니라 `TerminalFindBar`를
          대신 그린다 - 표면이 하나만 뜨는 자리라 렌더가 갈리는 것이 곧 `표면을 갈면 바가
          닫힌다`(둘이 동시에 안 뜨니 언마운트가 그 닫힘이다). */}
      {surface === "terminal" ? (
        <TerminalFindBar activeTab={activeTab} />
      ) : (
        <FindBar
          scope={surface === "explorer" ? EXPLORER_MAIN : thread}
          restore={surface === "explorer" ? EXPLORER_RESTORE : input}
        />
      )}
    </div>
  );
}

/** 에이전트 답의 산문 블록 — 도는 답과 끝난 답이 **같은 것을 쓴다**(§24: 답이 끝나는 순간
 *  그릇이 안 갈려야 높이가 안 튄다). `px-3`은 말풍선 안 글자의 `p-3`에 맞춘다 — 두 역할의
 *  글자가 같은 축에 뜬다. 자 단위 상한을 안 얹는다(요청 `bcf8299d`가 지운 값이 `max-w-3xl`
 *  = 읽는 산문 폭이었다).
 *  `// ponytail: 상한이 필요해지면 여기 `max-w-[70ch]` 한 클래스다.` */
function Prose({
  text,
  refs,
  onRunCode,
}: {
  text: string;
  refs?: RefIndex;
  onRunCode?: (code: string) => void;
}) {
  const t = useT();
  return (
    <div className="px-3">
      <span className="sr-only">{t("home.answerLabel")}</span>
      <Markdown text={text} refs={refs} onRunCode={onRunCode} />
    </div>
  );
}

/** 산문 아래 **24px 띠**(§비주얼 §24). 클래스는 §18 ④ 진행 표식의 것 그대로이고, 상태에 따라
 *  갈리는 것은 **안에 무엇이 서느냐**뿐이다. 왼쪽부터 채운다(`ml-auto` 없음).
 *
 *  **`mt-2`(8px)가 산문과 이 띠를 가른다**(§24 §산문 ↔ 띠 세로 간격 — `51546e85`가 값을 안 적어
 *  실물이 0px이었다). 아래가 항목 사이 `gap-4`(16)라 위가 그 절반이면 **띠가 위 산문에 속한다는
 *  것이 간격만으로 참**이 된다. 여백을 `<Markdown>`의 `[&>:last-child]:mb-0` 쪽으로 내지 않는
 *  이유는 주인이 달라서다 — 문단 margin으로 내면 띠가 없는 자리(사람 말풍선)까지 같이 움직인다.
 *  띠 **안**의 세로 여백 0은 무수정이다: 그 0이 답이 끝날 때 높이가 안 튀게 하는 수다.
 *  `mt-2`가 띠 자신의 클래스라 도는 답과 끝난 답이 **같이** 받는다.
 *
 *  **`-mb-4`가 아래 16px을 흐름 밖으로 낸다**(§24 §띠가 흐름 밖에 뜬다, 개정 `bfadd068`). 항목이
 *  예약하는 높이는 산문 + 16px(24 - 16)이고, 겹쳐 쓰는 것은 항목 사이 `gap-4` 16px 하나다 —
 *  `absolute`가 아니라 이 한 클래스라 `mt-2` 8px 규칙이 산술 유도값이 되지 않는다. */
/** §P523 결정 4-6 — 하니스가 보낸 봉투. 말풍선이 아니라 왼쪽 정렬 한 줄이다. */
function NoticeLine({ notice }: { notice: NonNullable<Turn["notice"]> }) {
  const t = useT();
  const get = (n: string) => notice.fields.find((f) => f.name === n)?.value;
  const isTask = notice.tag === "task-notification";
  const status = isTask ? get("status") : undefined;
  const body = get("summary") ?? (isTask ? undefined : (get("message") ?? notice.fields[0]?.value));
  const rest = notice.fields.filter((f) => (isTask ? f.name !== "status" : true) && f.name !== "summary" && !(!isTask && f.value === body));
  const badge = !status
    ? null
    : status === "completed"
      ? { text: t("home.noticeCompleted"), cls: "text-emerald-600" }
      : status === "failed" || status === "error"
        ? { text: t("home.noticeFailed"), cls: "" }
        : status === "killed" || status === "stopped"
          ? { text: t("home.noticeStopped"), cls: "text-muted-foreground" }
          : { text: status, cls: "text-muted-foreground" };
  const Icon = isTask ? Terminal : Bell;
  // 큰따옴표로 감싼 명령 부분만 font-mono
  const parts = (body ?? "").split(/("[^"]*")/);
  const expandable = rest.length > 0 || notice.fields.length === 0;
  const [open, setOpen] = useState(false);
  const head = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">{t("home.noticeLabel")}</span>
      {!isTask && <span className="shrink-0 font-mono">{notice.tag}</span>}
      {badge && (
        <Badge
          variant={status === "failed" || status === "error" ? "destructive" : "secondary"}
          className={badge.cls}
        >
          {badge.text}
        </Badge>
      )}
      {body !== undefined && (
        <span className={open ? "min-w-0 break-words" : "min-w-0 truncate"} title={body}>
          {parts.map((p, i) =>
            p.startsWith('"') && p.length > 1 ? (
              <span key={i} className="font-mono">
                {p}
              </span>
            ) : (
              p
            ),
          )}
        </span>
      )}
    </>
  );
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 cursor-pointer items-center gap-2 text-left hover:text-foreground"
        >
          {head}
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-2">{head}</div>
      )}
      {expandable && open && (
        <div className="pl-5">
          {notice.fields.length === 0 ? (
            <div className="whitespace-pre-wrap">{notice.raw}</div>
          ) : (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              {rest.map((f, i) => (
                <div key={i} className="contents">
                  <dt>{f.name}</dt>
                  <dd className="break-all font-mono">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

function Band({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-2 -mb-4 flex items-center gap-2 px-3 text-xs leading-6 text-muted-foreground">
      {children}
    </div>
  );
}

/** `복사` — **원문 마크다운**이다(§7). 렌더된 HTML이 아니다: 사람이 그것을 티켓·문서에 붙인다.
 *
 *  `<CopyCommand>`를 안 쓴다(§24) — 그 그릇은 `font-mono break-all` 블록 + 버튼이고 담는 것이
 *  터미널 한 줄이라, 답 전문을 넣으면 답이 화면에 두 번(두 번째는 mono로) 뜬다. 빌리는 것은
 *  그 파일의 **관용구**다: 아이콘만 `Check`로 1.5초 바뀌고 글자는 그대로 — 폭이 한 px도 안
 *  움직여서 옆의 `다시 답하기`가 안 밀린다(§4-3). 토스트도 안 띄운다(그건 서버 액션의 것이다).
 *
 *  **`ghost`다**(§24 개정 ③ — 종전 `outline`). `중지`가 `outline`인 근거는 *테두리가 구두점
 *  노릇을 한다*였는데 이 띠에는 잇댈 글자가 없다 — 무테 전폭 산문 아래에서 답 컬럼의 유일한
 *  사각형이 이 버튼 둘이었다. 걷히는 것은 `border` 1px과 `bg-background` 한 겹뿐이고 글자·
 *  아이콘·`h-6` 히트 영역은 그대로다(호버 전용과 갈리는 자리가 정확히 여기다).
 *
 *  **정지 상태는 `opacity-0`이다**(§24 §드러나는 조건, 개정 `bfadd068`). `display:none`이
 *  아니다 — `Tab`이 못 닿으면 키보드로 못 닿는다는 옛 규칙이 안 갚아진다. 드러나는 조건은
 *  `group-hover/answer` OR `group-focus-within/answer`(어느 쪽도 대체가 아니다). */
function CopyAnswer({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="xs"
      className="opacity-0 group-hover/answer:opacity-100 group-focus-within/answer:opacity-100"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {t("home.answer.copy")}
    </Button>
  );
}

/** `다시 답하기`가 다시 보낼 글 — **그 답 바로 위의 사람 질문**이다. 가짜 줄 셋은 `toTurns`가
 *  이미 걸렀으므로(§7 실측 ⑷) 뒤로 훑어 처음 만나는 `question`이 곧 그 답을 부른 질문이다.
 *  못 찾으면(우리가 안 만든 세션의 첫 줄이 답인 경우) 빈 문자열이고, `startAsk`가 거절한다.
 *  **접힌 줄(`role: "line"`)은 이 판정에 안 든다** — `=== "question"`이 정확히 그 값만 고르므로
 *  둘 사이에 도구·생각 줄이 몇 개 끼어도 그냥 지나친다(§7 §스레드가 트랜스크립트 전부를 그린다). */
function questionFor(turns: Turn[], i: number): string {
  for (let j = i - 1; j >= 0; j--) if (turns[j]?.role === "question") return turns[j].text;
  return "";
}

/** 서버가 `stopped`를 알린 순간의 **마지막 답**에 표식을 옮겨 적는다. 트랜스크립트 쪽 근거
 *  (`toTurns`)와 같은 칸을 채우고, 둘 중 먼저 오는 것이 이긴다.
 *  **접힌 줄은 `!== "answer"`에 걸려 그냥 건너뛴다** — 답 뒤에 도구 줄이 더 붙어도 표식은 여전히
 *  가장 가까운 진짜 답을 찾는다(§7). */
function markStopped(turns: Turn[]): Turn[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role !== "answer") continue;
    return turns.map((t, j) => (j === i ? { ...t, stopped: true as const } : t));
  }
  return turns;
}

/** 실패 한 장 (§비주얼 §24 실패 5종 · §6 3요소). */
function Failure({ fail }: { fail: Answer }) {
  const t = useT();
  const f = FAIL_KEYS[fail.reason ?? "other"];
  // §24 실패 표의 `원인 원문` 열. ③은 `exit <코드>`/`signal <신호>` + stderr 꼬리(`lib/home-session.ts`의
  // `judge`가 이미 그 모양으로 낸다)에 세션을 붙인다 — ④는 실행층이 이미 `session <id>` 한 줄로
  // 만들어 보내고, 나머지는 CLI 원문이다.
  const detail =
    fail.reason === "timeout" && fail.sessionId
      ? `${fail.output} · session ${fail.sessionId}`
      : fail.output;
  return (
    <Alert variant="destructive">
      <TriangleAlert aria-hidden />
      <AlertTitle>{t(f.title)}</AlertTitle>
      <AlertDescription>
        {/* `whitespace-pre-wrap` — ③의 stderr 꼬리는 여러 줄이다(§24 "같은 mono 블록 ·
            whitespace-pre-wrap"). 안 붙이면 그 개행이 공백으로 뭉친다. */}
        <span className="block font-mono text-xs break-all whitespace-pre-wrap">{detail}</span>
        {f.next && <span className="block text-xs">{t(f.next)}</span>}
        {f.cmd && <CopyCommand cmd={f.cmd} />}
      </AlertDescription>
    </Alert>
  );
}

/** 손잡이 줄 왼쪽 문구 — **워커 세션을 볼 때만 뜬다**(§비주얼 §24 §손잡이 줄 왼쪽 문구).
 *  §21이 이 칸을 `없다`로 둔 판정은 **대화에서 무수정**이고, 갈리는 것은 두 경우뿐이다:
 *
 *  | 보는 것 | 문구 |
 *  |---|---|
 *  | 도는 워커 세션 | `도는 세션에는 여기서 말을 걸 수 없습니다 · 참견은 <해시> 상세에서` |
 *  | 끝난 워커 세션 | `워커 권한 없이 이 세션에 이어 묻습니다 · <해시>` |
 *
 *  **끝난 세션에도 한 줄이 뜨는 이유는 권한이 눈에 안 보이기 때문이다**(§24): 화면이 `w4`의
 *  세션을 열어 두고 있으면 그 세션의 힘(워크트리 cwd에서 뭐든 고치는 쓰기)이 있다고 읽히는데,
 *  이어 묻는 것은 **홈 세션이고 그 힘은 홈의 것**이다(§7 답 1(b) — 실측으로 `--resume`이
 *  이어 묻는 쪽의 플래그를 쓴다). **이 줄은 도구를 안 센다**(§7 §화면 표기): 종전
 *  `읽기 도구 셋으로 …`는 요구 `20e4a6f4`가 쓰기를 열자 한 번에 거짓이 됐다 — 개수를 세는 문구는
 *  홈의 집합이 갈릴 때마다 죽고, 이 자리가 말할 사실은 *누구의 힘이냐* 하나다. 해시는 **링크다**(mono + 링크 — §5 `<Hash>`의
 *  관용구. 이 레포에는 그 컴포넌트가 없고 6개 화면이 같은 세 클래스를 인라인한다). 목적지는
 *  `stem`이고 글자는 `hash`다(§식별자). `min-w-0 truncate`는 §21 텍스트 잘림 그대로다. */
function WorkerNote({ project, worker }: { project: string; worker: WorkerSession }) {
  const t = useT();
  return (
    <span className="min-w-0 truncate text-xs text-muted-foreground">
      {worker.running ? t("home.workerNote.running") : t("home.workerNote.done")}
      <Link
        href={`/p/${project}/tickets/${encodeURIComponent(worker.stem)}`}
        className="rounded-sm font-mono underline"
      >
        {worker.hash}
      </Link>
      {worker.running && t("home.workerNote.runningSuffix")}
    </span>
  );
}

/** 세션 정보 한 줄(§비주얼 §24 §세션 정보 한 줄 — 요구 `8db4d0f6` ④). 손잡이 줄 왼쪽 슬롯의
 *  셋째 값 — 위 `<WorkerNote>`와 한 자리를 다투지 않는다(대화 · 워커 세션이 배타적이다).
 *  라벨 없이 가운뎃점으로 잇는다(`엔진:` · `모델:`을 안 쓴다 — §0-9). **모델을 모르면 그 칸이
 *  빠진다**(`claude · <세션 id>` 둘로) — `filter(Boolean)`이 그 판정이다. 세션 id는 안 자른다
 *  (식별자다) - 좁으면 말줄임으로 자르고 `title`이 전체를 보인다. */
function SessionInfo({ sessionId, model }: { sessionId: string; model?: string }) {
  const info = ["claude", model, sessionId].filter(Boolean).join(" · ");
  return (
    <span className="min-w-0 truncate whitespace-nowrap font-mono text-xs text-muted-foreground" title={info}>
      {info}
    </span>
  );
}

/** 패널 줄 한 벌의 클래스. **두 그룹이 이 문자열을 같이 쓰고 갈리는 것은 정렬 하나다**(§24
 *  한 줄의 모양 표 — `대화`는 `items-center`(1행), `워커 세션`은 `items-start`(2행)).
 *  나머지(폭 · 패딩 · hover · 잠금)가 두 줄에서 같아야 제목이 한 x에서 시작한다.
 *
 *  **거의 다 `SidebarMenuButton`이 든다**(§비주얼 §34 판정표) — `flex w-full items-center
 *  gap-2 rounded-md p-2 text-left text-sm` · `hover:bg-sidebar-accent`(= `--muted` 값,
 *  §34 ②) · `data-active:bg-sidebar-accent data-active:font-medium`. 여기 남는 둘은
 *  부품에 없는 것과 덮어야 하는 것뿐이다:
 *  - `cursor-pointer` — 부품이 안 준다.
 *  - `h-auto` — 부품 기본 `h-8`은 **접기용 고정 높이**다. 덮어야 2행 줄이 안 눌린다.
 *    이걸로 줄 높이가 `p-2`를 따라 32 → **36**(1행) · 50 → **54**(2행)가 된다(§34 §값 여덟). */
const ROW = "h-auto cursor-pointer";

/** 줄 오른쪽 끝의 글자 한 겹 — **`대화`의 시각과 도는 줄의 표식이 같은 그릇이다**(§24
 *  §도는 대화의 표식: 그릇 새 요소 0 · 클래스 무수정). 두 그룹이 이 문자열을 같이 써서
 *  표식의 x가 같다. 색도 아이콘도 0이고(`<StatusBadge status="wip">`는 이 패널에서 이미
 *  *티켓이 `.wip`*을 알려 준다) **모션도 0이다** — 도는 줄이 여럿 설 수 있어 움직임이 아무것도
 *  안 가리킨다. 활동 3종(생각 중 · 액션 한 줄 · 답하는 중)도 안 붙인다: 216px에 액션 한 줄이
 *  안 들어가고, 패널은 *어느 것이 도나*만 알려 준다(위 띠가 *지금 무슨 일을 하나*를 알려 준다).
 *
 *  **`group-hover:` → `group-hover/menu-button:`**(§34 §값 여덟). `SidebarMenuButton`의 첫
 *  클래스가 `peer/menu-button group/menu-button`이라 **이름 없는 `group-hover:`가 안 맞는다** —
 *  그대로 두면 §24가 짝지어 둔 보조 글자 승격(4.34 → 18.15)이 조용히 죽는다. 같은 요소에
 *  `group`을 하나 더 얹는 길도 있지만 스코프가 둘이 되어 다음 세션이 어느 쪽이 도는지 못 읽는다. */
const MARK =
  "shrink-0 text-xs text-muted-foreground tabular-nums group-hover/menu-button:text-foreground";

/** `스케줄` 줄의 아랫줄(§비주얼 §62 (2) — 워커 세션 아랫줄과 같은 승격 짝이되 `shrink-0`이
 *  없다: 이 줄은 시각 하나가 통째로 차지하는 **한 줄**이지, `MARK`처럼 제목 옆 오른쪽 끝에
 *  붙는 조각이 아니다. `font-mono`가 없는 이유도 그 절과 같다 — 이 값은 리터럴이 아니라 시각이다. */
const SCHEDULE_TIME = "text-xs text-muted-foreground tabular-nums group-hover/menu-button:text-foreground";

/** 우측 탭 줄(§11 결정 1 · §비주얼 §72 ②) — 그릇은 §66 ⑤(페르소나 상세의 `tabs` `variant="line"`)를
 *  그대로 인용한다. **표면을 가로지르는 한 줄이다**(§11 결정 1) — `chat`·`terminal`·`file` 셋을
 *  한 목록으로 그린다(체크아웃은 P366-8). `TabsContent`가 없다 — 어느 탭을 고르느냐에 따라
 *  무엇을 그릴지는 `HomeUI`가 `surface` + `activeTab`으로 따로 판정한다(왼쪽 패널 줄과 같은
 *  일을 하는 **또 하나의 전환 입구**일 뿐이다). 탭 0개(옛 `home-sessions.json` 또는 닫아서
 *  빈 목록)는 **아무것도 안 그린다** — 아래 칸이 이미 그 표면의 빈 상태를 그리고 있다. */
function TabBar({
  tabs,
  activeTab,
  conversations,
  workers,
  schedules,
  browserRows,
  onSelect,
  onClose,
  onCloseLeft,
  onCloseRight,
  onCloseOthers,
  compact,
  canSplitRight,
  canSplitDown,
  onSplit,
  onDragTab,
}: {
  onDragTab?: (id: string | null) => void;
  tabs: Tab[];
  activeTab: string | null;
  /** §P600 - 첫 칸이 아니면 왼쪽 거터(`pl-8`)를 줄인다. */
  compact?: boolean;
  /** §P600 결정 3 - 나눈 두 칸이 최소 크기를 지키고 탭이 둘 이상일 때만 참이다. */
  canSplitRight?: boolean;
  canSplitDown?: boolean;
  onSplit?: (dir: Dir, id: string) => void;
  conversations: Home["conversations"];
  workers: WorkerSession[];
  schedules: ScheduleView[];
  /** 브라우저 탭 옆 점의 출처(§11-13 결정 3 셋째 자리) — `browser` 탭이 아니면 안 읽는다. */
  browserRows: BrowserPoolRow[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onCloseLeft: (id: string) => void;
  onCloseRight: (id: string) => void;
  onCloseOthers: (id: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  // §P451 결정 1 — 활성 탭이 바뀔 때마다(마운트 포함) 그 탭을 탭 줄 안으로 들인다. `nearest`라서
  // 이미 보이는 탭이면 스크롤이 그대로다. 애니메이션 없음.
  const activeTabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);
  if (tabs.length === 0) return null;
  const TAB_ICON = { chat: MessageSquare, terminal: SquareTerminal, file: File, browser: Globe } as const;
  const titleOf = (tab: Tab) =>
    tab.kind === "chat"
      ? chatTabTitle(tab.id, conversations, workers, schedules, locale)
      : tab.kind === "terminal"
        ? (tab.title ?? tab.cwd ?? tab.id)
        : tab.id;
  return (
    // §72 ② §자리 표 §스크롤 그릇 — `pb-1.5`가 없으면 활성 표식(`after:h-0.5`)이 세로로 클리핑된다.
    // §비주얼 §78 — 벗을 위 여백이 0이라 `-mt-6 mb-2`가 걷혔다. `pl-8`이 종전 거터 32를 들어
    // 첫 탭의 왼쪽 변이 x 288 그대로다(패널 `border-r`과 헤더 `border-b`에 이어 붙는다).
    // 규칙선 아래 8은 몸통 셋의 `pt-2`로 옮겨 갔다.
    <div data-pane-tabs className={cn("overflow-x-auto border-b pb-1.5", compact ? "pl-2" : "pl-8")}>
      <Tabs value={activeTab} onValueChange={(v) => onSelect(String(v))}>
        <TabsList variant="line" className="w-fit">
          {tabs.map((tab) => {
            const title = titleOf(tab);
            const Icon = TAB_ICON[tab.kind];
            const isActive = tab.id === activeTab;
            // §11-13 결정 3 셋째 자리 — 브라우저 탭이 아니면 애초에 안 켜진다(조작 중이 아닌
            // 탭 종류는 `browserRows`에 물을 값이 없다).
            const busy = tab.kind === "browser" && browserRows.some((r) => r.hash === tab.id && r.busy);
            // 좌우 모두 닫기가 흐리게 뜨는 판정(§11-7 결정 2 §닫을 것이 0개인 항목) — 배열
            // 순서에서 우클릭한 탭이 맨 끝이면(또는 그쪽에 `unsaved` 탭 하나만 있으면) 0개다.
            const hasLeft = tabsOnSide(tabs, tab.id, "left").length > 0;
            const hasRight = tabsOnSide(tabs, tab.id, "right").length > 0;
            const hasOthers = tabsToCloseOthers(tabs, tab.id).length > 0;
            return (
              <ContextMenu key={tab.id}>
                <ContextMenuTrigger render={<div />}>
                  <TabsTrigger
                    value={tab.id}
                    nativeButton={false}
                    render={<div ref={isActive ? activeTabRef : undefined} />}
                    className="max-w-40 flex-none gap-1.5"
                    draggable
                    onDragStart={(e: React.DragEvent) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", tab.id);
                      onDragTab?.(tab.id);
                    }}
                    onDragEnd={() => onDragTab?.(null)}
                  >
                    <Icon aria-hidden className="size-3.5 shrink-0" />
                    {busy && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 animate-wip-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
                      />
                    )}
                    <Tooltip>
                      <TooltipTrigger render={<span className="min-w-0 truncate">{title}</span>} />
                      <TooltipContent>{title}</TooltipContent>
                    </Tooltip>
                    <button
                      type="button"
                      aria-label={`${t("home.tabs.close")} - ${title}`}
                      tabIndex={isActive ? 0 : -1}
                      className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-muted"
                      onClick={(e) => {
                        e.stopPropagation();
                        onClose(tab.id);
                      }}
                    >
                      <X aria-hidden className="size-3.5 text-muted-foreground" />
                    </button>
                  </TabsTrigger>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem disabled={!hasLeft} onClick={() => onCloseLeft(tab.id)}>
                    {t("home.tabs.closeLeft")}
                  </ContextMenuItem>
                  <ContextMenuItem onClick={() => onClose(tab.id)}>{t("home.tabs.close")}</ContextMenuItem>
                  <ContextMenuItem disabled={!hasRight} onClick={() => onCloseRight(tab.id)}>
                    {t("home.tabs.closeRight")}
                  </ContextMenuItem>
                  <ContextMenuItem disabled={!hasOthers} onClick={() => onCloseOthers(tab.id)}>
                    {t("home.tabs.closeOthers")}
                  </ContextMenuItem>
                  {onSplit && (
                    <>
                      <ContextMenuItem disabled={!canSplitRight} onClick={() => onSplit("row", tab.id)}>
                        {t("home.tabs.splitRight")}
                      </ContextMenuItem>
                      <ContextMenuItem disabled={!canSplitDown} onClick={() => onSplit("column", tab.id)}>
                        {t("home.tabs.splitDown")}
                      </ContextMenuItem>
                    </>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </TabsList>
      </Tabs>
    </div>
  );
}

/** 칸 트리를 그린다(§P600 결정 1, 4). 가지는 `row`면 좌우, `column`이면 상하로 자식을 비율대로 놓고 사이에 구분선을 둔다.
 *  구분선을 끌면 이웃 두 칸의 합을 지키며 옮기고(`resizeBoundary`가 최소 크기에서 멈춘다), 두 번 누르면 균등이다. */
type DropZone = "left" | "right" | "top" | "bottom" | "center";
type Dnd = {
  active: boolean;
  ok: (pane: Pane, zone: DropZone, size: { width: number; height: number }) => boolean;
  drop: (pane: Pane, zone: DropZone) => void;
};

function firstPaneId(n: PaneNode): string {
  return n.kind === "pane" ? n.id : firstPaneId(n.children[0]);
}

/** 우측 아래 모서리 칸 - 행이면 맨 오른쪽, 열이면 맨 아래가 마지막 자식이라 어느 쪽이든 끝으로 내려간다. */
function lastPaneId(n: PaneNode): string {
  return n.kind === "pane" ? n.id : lastPaneId(n.children[n.children.length - 1]);
}

function PaneTree({
  node,
  focus,
  first,
  min,
  render,
  onPick,
  onResize,
  onResizeEnd,
  onEqualize,
  multi,
  dnd,
}: {
  dnd: Dnd;
  multi: boolean;
  node: PaneNode;
  focus: string;
  first: string;
  min: { width: number; height: number };
  render: (pane: Pane, size: { width: number; height: number }, isFirst: boolean) => ReactNode;
  onPick: (pane: Pane) => void;
  onResize: (splitId: string, i: number, firstFrac: number, minFrac: number) => void;
  onResizeEnd: () => void;
  onEqualize: (splitId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ at: number; start: number; size: number } | null>(null);
  if (node.kind === "pane") {
    return (
      <PaneBox focused={multi && node.id === focus} onPick={() => onPick(node)} dnd={dnd} pane={node}>
        {(size) => render(node, size, node.id === first)}
      </PaneBox>
    );
  }
  const row = node.dir === "row";
  return (
    <div ref={box} className={cn("flex min-h-0 min-w-0 flex-1", row ? "flex-row" : "flex-col")}>
      {node.children.map((c, i) => (
        <div key={c.id} className={cn("flex min-h-0 min-w-0", !row && "flex-col")} style={{ flexGrow: node.ratios[i], flexBasis: 0 }}>
          {i > 0 && (
            <div
              role="separator"
              aria-orientation={row ? "vertical" : "horizontal"}
              className={cn(
                "z-10 shrink-0 touch-none bg-border hover:bg-primary/50",
                row ? "-ml-px w-1 cursor-col-resize" : "-mt-px h-1 cursor-row-resize",
              )}
              onPointerDown={(e) => {
                const el = box.current;
                if (!el) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  at: row ? e.clientX : e.clientY,
                  start: node.ratios[i - 1],
                  size: row ? el.clientWidth : el.clientHeight,
                };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d || d.size <= 0) return;
                const delta = (row ? e.clientX : e.clientY) - d.at;
                onResize(node.id, i - 1, d.start + delta / d.size, (row ? min.width : min.height) / d.size);
              }}
              onPointerUp={() => {
                if (!drag.current) return;
                drag.current = null;
                onResizeEnd();
              }}
              onDoubleClick={() => onEqualize(node.id)}
            />
          )}
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <PaneTree
              node={c}
              focus={focus}
              first={first}
              min={min}
              render={render}
              onPick={onPick}
              onResize={onResize}
              onResizeEnd={onResizeEnd}
              onEqualize={onEqualize}
              multi={multi}
              dnd={dnd}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 초점이 아닌 칸의 대화 몸통과 입력칸(§P600 결정 7, §P601). 자기 대화 id로 읽고, 보낸 글은 그 id로만 간다
 *  (`home.current`와 무관). 초안은 부모가 대화 id별로 들고(`draft`) 초점이 옮겨 가도 남는다. 도는 동안 2초마다 다시 읽는다.
 *  ponytail: 첨부 칩과 실패 표시는 칸이 초점이 되면(다시 마운트) 사라진다. 글만 지킨다. */
function PaneChat({
  project,
  sessionId,
  draft,
  onDraft,
  onPick,
}: {
  project: string;
  sessionId: string | null;
  draft: string;
  onDraft: (v: string) => void;
  onPick: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const att = useAttachments(project);
  const sendCombo = useKeymap().bindings["interject.send"];
  const [view, setView] = useState<{ id: string; turns: Turn[]; partial: string; running: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  const [fail, setFail] = useState<Answer | null>(null);
  const running = view?.id === sessionId && view.running;
  const load = useCallback(async () => {
    if (!sessionId) return;
    const r = await readPaneConversation(project, sessionId);
    setView({ id: sessionId, turns: r.turns, partial: r.partial, running: r.running });
    if (r.failed) setFail(r.failed);
  }, [project, sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const tick = async () => {
      if (live) await load();
    };
    void tick();
    if (!running) return () => void (live = false);
    const timer = setInterval(() => void tick(), 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [sessionId, running, load]);
  const mine = view?.id === sessionId ? view : null;
  const shown = mine?.turns.filter((x) => x.role === "question" || x.role === "answer") ?? [];
  const send = async () => {
    const q = draft.trim();
    if (!sessionId || !q || starting) return;
    const paths = att.paths;
    onDraft("");
    setStarting(true);
    setFail(null);
    // 도는 중이면 참견, 아니면 새 질문이다. 둘 다 이 칸의 대화 id로만 간다.
    const failed = running
      ? !(await interjectHome(project, q, paths, locale, sessionId))
      : await askHome(project, q, paths, locale, undefined, sessionId);
    setStarting(false);
    if (failed) {
      onDraft(q);
      if (typeof failed === "object") setFail(failed);
    } else att.reset();
    await load();
    // 서버가 막 시작한 답은 첫 읽기에서 아직 안 도는 것으로 보일 수 있다 - 한 번 더 읽어 폴링이 붙게 한다
    setTimeout(() => void load(), 600);
  };
  return (
    <ConversationDrawer project={project} sessionId={sessionId} running={running}>
      {!sessionId || !mine || (shown.length === 0 && !mine.partial) ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyState text={t("home.pane.chatFocus")} />
        </div>
      ) : (
        <div data-pane-chat={sessionId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-2 pt-2">
          {shown.map((x) =>
            x.role === "question" ? (
              <div key={x.key} data-turn-key={x.key} className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-lg bg-secondary px-3 py-2 text-sm">
                {splitAttachments(x.text).body}
              </div>
            ) : (
              <div key={x.key} data-turn-key={x.key}>
                <Prose text={x.text} />
              </div>
            ),
          )}
          {mine.partial ? <Prose text={mine.partial} /> : null}
        </div>
      )}
      {sessionId ? (
        <form
          data-pane-form={sessionId}
          className="shrink-0 space-y-2 px-6 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <InputGroup>
            <InputGroupTextarea
              aria-label={t(running ? "home.interject" : "home.questionLabel")}
              placeholder={t(running ? "home.interjectPlaceholder" : "home.askPlaceholder")}
              className="max-h-32"
              value={draft}
              onFocus={onPick}
              onChange={(e) => onDraft(e.target.value)}
              onPaste={att.onPaste}
              onKeyDown={(e) => {
                const plainEnter =
                  e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing;
                if (matchCombo(e.nativeEvent, sendCombo) || plainEnter) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <AttachmentChips att={att} />
            <InputGroupAddon align="block-end">
              <AttachmentButton att={att} />
              <kbd className="ml-auto shrink-0 whitespace-nowrap border px-1 font-mono text-xs text-muted-foreground">
                {formatCombo(sendCombo)}
              </kbd>
              {running ? (
                <InputGroupButton
                  type="button"
                  variant="outline"
                  size="xs"
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => void stopHome(project, sessionId)}
                >
                  {t("home.stop")}
                </InputGroupButton>
              ) : null}
              <InputGroupButton
                type="submit"
                variant="default"
                size="xs"
                aria-disabled={!draft.trim() || starting}
                className="shrink-0 whitespace-nowrap aria-disabled:opacity-50"
              >
                <Send aria-hidden />
                {starting ? t("home.sending") : t("home.send")}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <AttachmentProblems att={att} />
          {fail && <Failure fail={fail} />}
        </form>
      ) : null}
    </ConversationDrawer>
  );
}

/** 칸 하나의 그릇 - 크기를 재서(`canSplit` 판정용) 자식에게 넘기고, 누르면 초점이 된다. 칸이 둘 이상일 때만 초점 칸에 테두리가 선다. */
function PaneBox({
  focused,
  onPick,
  children,
  dnd,
  pane,
}: {
  dnd: Dnd;
  pane: Pane;
  focused: boolean;
  onPick: () => void;
  children: (size: { width: number; height: number }) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [zone, setZone] = useState<DropZone | null>(null);
  const zoneAt = (e: React.DragEvent): DropZone => {
    const r = ref.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const d = [
      [x, "left"],
      [1 - x, "right"],
      [y, "top"],
      [1 - y, "bottom"],
    ] as const;
    const near = d.reduce((a, b) => (b[0] < a[0] ? b : a));
    return near[0] < 0.25 ? near[1] : "center";
  };
  return (
    <div
      ref={ref}
      onDragOver={(e) => {
        if (!dnd.active) return;
        const z = zoneAt(e);
        if (dnd.ok(pane, z, size)) {
          e.preventDefault();
          setZone(z);
        } else setZone(null);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZone(null);
      }}
      onDrop={(e) => {
        const z = zone;
        setZone(null);
        if (!z || !dnd.active) return;
        e.preventDefault();
        dnd.drop(pane, z);
      }}
      data-pane-focused={focused || undefined}
      className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", focused && "ring-1 ring-inset ring-primary/50")}
      onPointerDownCapture={onPick}
    >
      {children(size)}
      {dnd.active && zone && (
        <div
          aria-hidden
          data-drop-zone={zone}
          className={cn(
            "pointer-events-none absolute z-20 border-2 border-primary bg-primary/15",
            zone === "center" && "inset-0",
            zone === "left" && "inset-y-0 left-0 w-1/2",
            zone === "right" && "inset-y-0 right-0 w-1/2",
            zone === "top" && "inset-x-0 top-0 h-1/2",
            zone === "bottom" && "inset-x-0 bottom-0 h-1/2",
          )}
        />
      )}
    </div>
  );
}

/** 파일 상태 낱말(§비주얼 §72 ④) — 아는 코드 넷은 사전 키로, 모르는 코드(충돌 `u` 등)는
 *  화면이 알아서 `font-mono`로 그대로 낸다. `useT`를 안 받는 것은 `t`가 이미 순수 함수라서다. */
function scmWordLabel(t: (key: string) => string, f: StatusFile): { text: string; mono: boolean } {
  return f.word ? { text: t(`home.scm.word.${f.word}`), mono: false } : { text: f.code, mono: true };
}

/** 소스 컨트롤 파일 한 줄(§11-3 결정 2 · §비주얼 §72 ④) — 누르면 스테이지 - 해제가 토글된다.
 *  **아이콘 0개** — 낱말이 이미 텍스트로 뜬다. 경로는 `font-mono break-all`(§3 경로 계열),
 *  `지움`은 그 경로에 `line-through`가 더 붙는다(그 줄을 눌러도 열 파일이 없다는 신호). */
function ScmFileRow({
  file,
  title,
  onClick,
  moving,
}: {
  file: StatusFile;
  title: string;
  onClick: () => void;
  /** 이 줄을 옮기는 git 명령이 도는 동안(§11-18 결정 2) — 상태 낱말이 `옮기는 중...`으로 가고
   *  줄 전체가 흐려진다. 겹쳐 누르기는 `busy`가 이미 막는다(같은 절 결정 2 겹쳐 누르기 계약). */
  moving: boolean;
}) {
  const t = useT();
  const label = moving ? { text: t("home.scm.word.moving"), mono: false } : scmWordLabel(t, file);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton className={cn(ROW, moving && "opacity-50")} title={title} onClick={onClick}>
        <span
          className={cn(
            "min-w-0 grow truncate break-all font-mono text-sm",
            file.word === "deleted" && "text-muted-foreground line-through",
          )}
        >
          {file.path}
        </span>
        <span className={cn("ml-auto shrink-0 text-xs text-muted-foreground", label.mono && "font-mono")}>
          {label.text}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** 소스 컨트롤 도는 것을 아는 값(§11-18 결정 2) — 겹쳐 누르기를 막는 계약은 종전 `busy` 불리언과
 *  같다: 무엇이든 값이 있으면 다른 액션은 안 먹힌다. 파일 한 줄만 `{ path }`로 어느 줄인지 싣는다. */
type ScmBusy = "refresh" | "push" | "pull" | "commit" | "stageAll" | "upstream" | { path: string } | null;

function isBusyPath(busy: ScmBusy, path: string): boolean {
  return typeof busy === "object" && busy !== null && busy.path === path;
}

/** 체크아웃을 갈거나 처음 열 때, status가 오기 전까지 그 자리를 채우는 스켈레톤(§11-18 결정 1) —
 *  버튼 두 개 - 파일 줄 셋. 브랜치 줄은 호출부가 각자의 헤더 자리에서 따로 그린다. */
function ScmSkeletonRows() {
  return (
    <>
      <div className="flex gap-2 px-2">
        <Skeleton className="h-7 flex-1" />
        <Skeleton className="h-7 flex-1" />
      </div>
      <div className="flex flex-col gap-1 px-2">
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-full" />
      </div>
    </>
  );
}

/** 소스 컨트롤 표면(§11-3 결정 1-2-3-4 · §비주얼 §72 ④⑤, P366-8 · P366-9) — 체크아웃 목록 +
 *  status + 파일 두 목록 + 업스트림 + 커밋 - push - pull.
 *
 *  **읽는 시점이 다른 표면과 다르다**(§11 결정 4 — 5초 폴링에 안 얹는다). 표면을 열 때(마운트)와
 *  `다시 읽기`를 누를 때, 그리고 커밋 - push - pull 직후에만 서버를 부른다 — 열어 둔 채 시간이
 *  가도 `git` 프로세스가 새로 안 뜬다.
 *
 *  **push 버튼은 향하는 곳을 라벨에 안 적는다**(§비주얼 §72 — 그룹 머리 두 낱말이 이미 그
 *  채널이다, 같은 사실을 두 자리에 안 둔다). 워크트리인데 `checkout.pushSh`가 거짓이면 버튼
 *  자리에 사유 문구가 뜬다 — 헬퍼를 화면이 만들어 넣지 않는다(§11-3 결정 4). */
function ScmSurface({ project, projectName }: { project: string; projectName: string }) {
  const t = useT();
  const [checkouts, setCheckouts] = useState<Checkout[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [remotes, setRemotes] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  // 일곱 조작이 전부 §0-25의 A/S를 지난다(결정 7-9) — 오류 카드를 먼저 그리고 그 위에서 A/S가 도는
  // 순서를 이 훅이 쥔다. `opError`가 곧 그 카드 한 장의 내용이고 `fixing`이 뜨는 동안 카드는 안 사라진다.
  // §P620 - `busy` - 오류 - 표식 - 성공 한 줄 - 체크아웃은 `projectId` 키의 모듈 보관 자리라 표면을
  // 떠났다 와도 남는다. 성공 한 줄(`successKey`)은 커밋 - push - pull이 막 끝난 자리에만 뜨고
  // 다음 액션이나 체크아웃 전환이 지운다. 오류 카드와 배타적이다.
  const { error: opError, fixing, setError: setOpError, run: runSelfHealRetry, held, patch } = useSelfHealRetry<ScmBusy>(project);
  const busy = held.busy;
  const setBusy = (b: ScmBusy) => patch({ busy: b });
  const successMsg = held.successKey ? t(held.successKey) : null;
  const setSuccessMsg = (k: string | null) => patch({ successKey: k });
  // 이 인스턴스가 시작한 조작인지 - 아니면(떠난 사이 끝난 조작) 끝날 때 status를 다시 읽는다.
  const ownRun = useRef(false);
  const prevBusy = useRef(busy);

  const loadStatus = async (id: string) => {
    setFailed(false);
    const [s, r] = await Promise.all([scmStatus(project, id), scmRemoteBranches(project, id)]);
    setStatus(s);
    setRemotes(r);
    if (!s) setFailed(true);
  };

  // 표면을 여는 순간 한 번(§11 결정 4) — `project`가 갈리는 것은 이 컴포넌트가 다시 마운트되는
  // 것과 같은 자리라(부모가 `surface === "scm"`으로 조건부 렌더한다) 매 마운트가 "열 때"다.
  useEffect(() => {
    let stop = false;
    void (async () => {
      const list = await scmCheckouts(project);
      if (stop) return;
      setCheckouts(list);
      const h = getHeld(project);
      const keep = h.busy !== null || h.error !== null ? h.checkoutId : null;
      const id =
        (keep && list.some((c) => c.id === keep) ? keep : null) ?? list.find((c) => c.isRoot)?.id ?? list[0]?.id ?? null;
      setSelected(id);
      if (id) await loadStatus(id);
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  // 떠난 사이 시작된 조작이 열려 있는 동안 끝나면 그 체크아웃의 status를 다시 읽는다(§P620).
  useEffect(() => {
    const was = prevBusy.current;
    prevBusy.current = busy;
    if (was === null || busy !== null) return;
    if (ownRun.current) ownRun.current = false;
    else if (selected) void (async () => loadStatus(selected))();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  // 같은 체크아웃의 재조회라 종전 값을 둔 채 갈아 끼운다(§11-18 결정 1) — `status`를 안 비운다.
  const refresh = async () => {
    if (busy) return;
    setSuccessMsg(null);
    ownRun.current = true;
    setBusy("refresh");
    const list = await scmCheckouts(project);
    setCheckouts(list);
    const id = selected && list.some((c) => c.id === selected) ? selected : (list.find((c) => c.isRoot)?.id ?? list[0]?.id ?? null);
    setSelected(id);
    if (id) await loadStatus(id);
    else setStatus(null);
    setBusy(null);
  };

  // 다른 체크아웃을 고르면 앞 status를 즉시 비운다(§11-18 결정 1) — 그 자리가 스켈레톤으로 간다.
  const pick = (id: string) => {
    setSelected(id);
    patch({ checkoutId: id, successKey: null, error: null });
    setMessage("");
    setStatus(null);
    void loadStatus(id);
  };

  // 소스 컨트롤 조작 일곱이 전부 이 하나를 지난다(§0-25 결정 9): 서버가 `ScmResult`를 돌려주면 status를
  // 갈아 끼우고, git 사유는 오류 카드 한 장으로 먼저 그리고 그 위에서 A/S가 한 번 돈다. 입력 검증
  // 표지(`EMPTY_MESSAGE` - `UNLISTED_UPSTREAM`)는 git 실패가 아니라 A/S에 안 넘기고 같은 카드에 문구만
  // 그린다 - 두 경우는 A/S 호출 전에 `errorOf`에서 갈린다. `NO_PUSH_SH`는 화면 문구로 옮긴 문장을
  // A/S에 넘긴다. `busy`는 A/S가 도는 동안도 유지돼 겹쳐 누르는 클릭을 막는다.
  const run = (
    fn: () => Promise<ScmResult>,
    kind: NonNullable<ScmBusy>,
    surface: string,
    successKey?: string,
    onSuccess?: () => void,
  ) => {
    if (!selected || busy) return;
    const checkoutId = selected;
    ownRun.current = true;
    patch({ successKey: null, busy: kind, checkoutId });
    const show = (e: string) =>
      e === "EMPTY_MESSAGE"
        ? t("home.scm.commitEmpty")
        : e === "UNLISTED_UPSTREAM"
          ? t("home.scm.upstreamUnlisted")
          : e === "NO_PUSH_SH"
            ? t("home.scm.noPushSh")
            : e;
    const local = (e: string | null) => e === "EMPTY_MESSAGE" || e === "UNLISTED_UPSTREAM";
    void runSelfHealRetry(fn, (r) => (r.error && !local(r.error) ? show(r.error) : null), {
      projectId: project,
      surface,
      checkoutId,
    })
      .then((r) => {
        if (r.status) setStatus(r.status);
        if (r.error && local(r.error)) setOpError(show(r.error));
        else if (!r.error) {
          if (successKey) setSuccessMsg(successKey);
          onSuccess?.();
        }
      })
      .finally(() => setBusy(null));
  };

  const runPull = () => selected && run(() => scmPull(project, selected), "pull", "home.sourceControl.pull", "home.scm.pulled");

  // 메시지 칸의 `Cmd/Ctrl+Enter`가 커밋 버튼과 같다(§11-18 결정 3). 메시지는 성공했을 때만 비운다
  // — 실패하면 적은 글이 그대로 남는다.
  const commit = () => {
    if (busy || !status || status.staged.length === 0 || !message.trim() || !selected) return;
    const clear = () => setMessage("");
    run(() => scmCommit(project, selected, message), "commit", "home.sourceControl.commit", "home.scm.committed", clear);
  };

  if (!checkouts) {
    return (
      <>
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="h-6 text-muted-foreground" render={<label htmlFor="scm-checkout" />}>
            {t("home.scm.checkout")}
          </SidebarGroupLabel>
          <Skeleton className="h-7 w-full" />
        </SidebarGroup>
        <SidebarGroup className="gap-2 p-0">
          <div className="px-2">
            <Skeleton className="h-4 w-24" />
          </div>
          <ScmSkeletonRows />
        </SidebarGroup>
      </>
    );
  }
  const root = checkouts.filter((c) => c.isRoot);
  const worktrees = checkouts.filter((c) => !c.isRoot);
  const selectedCheckout = checkouts.find((c) => c.id === selected) ?? null;

  return (
    <>
      <SidebarGroup className="p-0">
        <SidebarGroupLabel
          className="h-6 text-muted-foreground"
          render={<label htmlFor="scm-checkout" />}
        >
          {t("home.scm.checkout")}
        </SidebarGroupLabel>
        <Select value={selected ?? ""} onValueChange={(v) => v && pick(v)}>
          <SelectTrigger id="scm-checkout" size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{t("home.scm.root")}</SelectLabel>
              {root.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {projectName}
                </SelectItem>
              ))}
            </SelectGroup>
            {worktrees.length > 0 && (
              <SelectGroup>
                <SelectLabel>
                  {t("home.scm.worktreesPrefix")}
                  {worktrees.length}
                </SelectLabel>
                {worktrees.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.id}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      </SidebarGroup>

      {selected && (
        <SidebarGroup className="gap-2 p-0">
          <div className="flex items-center justify-between gap-2 px-2">
            {status ? (
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{status.branch}</span>
            ) : failed ? (
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" />
            ) : (
              <Skeleton className="h-4 w-24" />
            )}
            <Button
              variant="ghost"
              size="xs"
              className="shrink-0"
              aria-disabled={busy !== null || undefined}
              onClick={() => void refresh()}
            >
              {busy === "refresh" ? t("home.scm.refreshing") : t("home.scm.refresh")}
            </Button>
          </div>
          {failed && <p className="px-2 text-xs text-destructive">{t("home.scm.loadFailed")}</p>}
          {status ? (
            <>
              <div className="flex items-center gap-3 px-2 text-xs text-muted-foreground">
                <span>
                  {t("home.scm.aheadPrefix")}
                  {status.ahead}
                </span>
                <span>
                  {t("home.scm.behindPrefix")}
                  {status.behind}
                </span>
              </div>
              {opError && (
                <div className="px-2">
                  <SelfHealAlert
                    title={t("home.scm.pullFailedTitle")}
                    error={opError}
                    fixing={fixing}
                    fixingText={t("home.scm.pullFixing")}
                  />
                </div>
              )}
              <div className="flex gap-2 px-2">
                {selectedCheckout && (selectedCheckout.isRoot || selectedCheckout.pushSh) ? (
                  <Button
                    variant="outline"
                    size="xs"
                    className="flex-1"
                    aria-disabled={busy !== null || undefined}
                    onClick={() => run(() => scmPush(project, selected), "push", "home.sourceControl.push", "home.scm.pushed")}
                  >
                    {busy === "push" ? t("home.scm.pushing") : t("home.scm.push")}
                  </Button>
                ) : (
                  <p className="flex-1 self-center text-xs text-muted-foreground">{t("home.scm.noPushSh")}</p>
                )}
                <Button
                  variant="outline"
                  size="xs"
                  className="flex-1"
                  aria-disabled={busy !== null || undefined}
                  onClick={runPull}
                >
                  {busy === "pull" ? t("home.scm.pulling") : t("home.scm.pull")}
                </Button>
              </div>
              {!opError && successMsg && (
                <p className="px-2 text-xs text-muted-foreground">{successMsg}</p>
              )}
              <div className="px-2">
                <Select
                  value={status.upstream ?? ""}
                  onValueChange={(branch) => branch && run(() => scmSetUpstream(project, selected!, branch), "upstream", "home.sourceControl.upstream")}
                  disabled={busy !== null}
                >
                  <SelectTrigger size="sm" className="w-full">
                    <SelectValue placeholder={t("home.scm.noUpstream")} />
                  </SelectTrigger>
                  <SelectContent>
                    {remotes.map((r) => (
                      <SelectItem key={r} value={r}>
                        {r}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="px-2">
                <Button
                  variant="outline"
                  size="xs"
                  className="w-full"
                  aria-disabled={busy !== null || status.unstaged.length === 0 || undefined}
                  onClick={() => {
                    if (busy || status.unstaged.length === 0) return;
                    run(() => scmStageAll(project, selected), "stageAll", "home.sourceControl.stageAll");
                  }}
                >
                  {busy === "stageAll" ? t("home.scm.stagingAll") : t("home.scm.stageAll")}
                </Button>
              </div>
              <SidebarGroup className="p-0">
                <SidebarGroupLabel className="h-6 text-muted-foreground">
                  {t("home.scm.stagedPrefix")}
                  {status.staged.length}
                </SidebarGroupLabel>
                <SidebarMenu>
                  {status.staged.map((f) => (
                    <ScmFileRow
                      key={`s-${f.path}`}
                      file={f}
                      title={t("home.scm.unstageTitle")}
                      onClick={() => run(() => scmUnstage(project, selected, f.path), { path: f.path }, "home.sourceControl.unstage")}
                      moving={isBusyPath(busy, f.path)}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroup>
              <SidebarGroup className="p-0">
                <SidebarGroupLabel className="h-6 text-muted-foreground">
                  {t("home.scm.unstagedPrefix")}
                  {status.unstaged.length}
                </SidebarGroupLabel>
                <SidebarMenu>
                  {status.unstaged.map((f) => (
                    <ScmFileRow
                      key={`u-${f.path}`}
                      file={f}
                      title={t("home.scm.stageTitle")}
                      onClick={() => run(() => scmStage(project, selected, f.path), { path: f.path }, "home.sourceControl.stage")}
                      moving={isBusyPath(busy, f.path)}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroup>
              {status.staged.length === 0 && status.unstaged.length === 0 && (
                <p className="px-2 text-xs text-muted-foreground">{t("home.scm.noChanges")}</p>
              )}
              <div className="flex flex-col gap-2 px-2">
                <Textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      commit();
                    }
                  }}
                  placeholder={t("home.scm.commitPlaceholder")}
                  className="min-h-16 text-xs"
                />
                <Button
                  variant="default"
                  size="xs"
                  className="w-full"
                  aria-disabled={busy !== null || status.staged.length === 0 || !message.trim() || undefined}
                  onClick={commit}
                >
                  {busy === "commit" ? t("home.scm.committing") : t("home.scm.commit")}
                </Button>
              </div>
            </>
          ) : (
            !failed && <ScmSkeletonRows />
          )}
        </SidebarGroup>
      )}
    </>
  );
}

/** 터미널 표면(§11-1, P366-4 · §11-6 결정 1) — 우측 칸의 몸통만 갈아 끼운다(탭 줄 자신은
 *  표면을 가로지르는 `HomeUI`의 통합 `TabBar` 하나다 — §11 결정 1, 탭 닫기도 그쪽에서 왕복한다).
 *  **`작업 디렉터리` 고르기 - `새 터미널` - 상한 사유는 좌측 목록(`TerminalLeftPanel`)의 머리로
 *  옮겨 갔다** — 여기 남는 것은 셸 화면과 `끊긴 터미널입니다` - `다시 열기` 한 쌍뿐이다(§11-6
 *  결정 1). 그 쌍이 여기 남는 이유는 **고른 탭 하나에 붙는 것**이라서다 — 좌측 목록의 성질이
 *  아니라 화면 자리의 성질이다.
 *
 *  **탭마다 죽었다고 확인된 것만 `HomeUI`가 든다**(`disconnected` 프롭 — 서버 파일에 없는
 *  값이다). 마운트 직후(새로고침이든 표면을 다시 연 것이든)는 빈 집합이라 **모든 탭이 곧장
 *  이어 붙는다**(§11-1 §개정 — 판정의 출처는 서버의 `alive`이고 이 집합은 그 값이 죽었다고
 *  확인해 준 것의 캐시일 뿐이다). 이미 이어 붙은 탭은 안 보이게만(`hidden`) 해서 스크롤백이
 *  언마운트로 안 날아간다. */
function TerminalSurface({
  project,
  tabs,
  activeTab,
  disconnected,
  onReconnect,
  onDisconnect,
  apply,
}: {
  project: string;
  tabs: Tab[];
  activeTab: string | null;
  disconnected: Set<string>;
  onReconnect: (id: string) => void;
  /** 200이 아닌 응답 - 빈 스트림으로 판정된 탭을 `끊긴 터미널입니다` 화면으로 되돌린다
   *  (§11-1 §개정) - `HomeUI`가 든 `terminalDisconnected`에 그 id를 더한다. */
  onDisconnect: (id: string) => void;
  apply: (c: HomeChunk) => void;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reopen = async (tab: Tab) => {
    if (busy || !tab.cwd) return;
    setBusy(true);
    setError(null);
    const r = await restartTerminal(project, tab.id, tab.cwd);
    setBusy(false);
    if ("error" in r) {
      setError(r.error);
      return;
    }
    apply(r);
    onReconnect(tab.id);
  };

  if (tabs.length === 0) {
    // 몸통 패딩 그릇 안 세로 가운데(§P454 결정 1) — 탭이 있을 때는 터미널이 그릇 전체를 채워서
    // 패딩이 없지만, 0개일 때만 탐색기와 같은 `pl-8 pr-6 pb-6 pt-2`를 두른다.
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center pl-8 pr-6 pb-6 pt-2">
        <EmptyState text={t("home.surface.terminal.empty")} />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        {tabs.map((tab) =>
          !disconnected.has(tab.id) ? (
            // ponytail: `bg-black`은 `@xterm/xterm` 기본 테마 `background`(`#000`)를 인용한
            // 값이다 - `terminal-panel.tsx`가 `theme`을 안 넘겨 라이브러리 기본을 그대로 쓴다.
            // xterm에 `theme`을 넘기기 시작하면 두 값이 어긋나 이음선이 보인다 - 그때 한
            // 자리에서 읽게 고친다.
            <div key={tab.id} hidden={tab.id !== activeTab} className="h-full bg-black">
              <TerminalPanel projectId={project} id={tab.id} onDisconnect={() => onDisconnect(tab.id)} />
            </div>
          ) : tab.id === activeTab ? (
            <div key={tab.id} className="flex h-full flex-col items-center justify-center gap-2">
              <p className="text-sm text-muted-foreground">{t("terminal.disconnected")}</p>
              {error && <p className="text-xs text-destructive">{error}</p>}
              <Button size="sm" variant="outline" aria-disabled={busy || undefined} onClick={() => void reopen(tab)}>
                {t("terminal.reopen")}
              </Button>
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

/** `새 터미널` 한 벌(§P526 결정 3) - `HomeUI`가 들고 좌측 패널과 FAB에 같이 내린다. */
type TerminalNew = {
  checkouts: Checkout[];
  cwd: string;
  setCwd: (cwd: string) => void;
  busy: boolean;
  error: string | null;
  open: () => Promise<void>;
};

const CREATE_META: Record<CreateAction, { labelKey: string; icon: typeof MessageSquare }> = {
  session: { labelKey: "home.newConversation", icon: MessageSquare },
  schedules: { labelKey: "home.schedule.new", icon: CalendarClock },
  terminal: { labelKey: "terminal.newTab", icon: SquareTerminal },
  browser: { labelKey: "home.surface.browser.new", icon: Globe },
};

/** 홈 우측 아래 FAB와 다이얼(§P526). 누르면 지금 표면의 새로 만들기, 올리거나 포커스하면 나머지가
 *  위로 펼친다. 표면 -> 항목 규칙은 `fabPlan`(순수 함수)이 정한다. */
function CreateFab({
  surface,
  cornerComposer,
  locked,
  composer,
  chord,
  openSignal,
  onCreate,
}: {
  surface: Surface;
  /** §P600-9 우하단 모서리 칸이 초점 칸이고 대화일 때만 참이다 - 그 칸 입력창만 피한다 */
  cornerComposer: boolean;
  locked: boolean;
  composer: RefObject<HTMLTextAreaElement | null>;
  /** §P551 `⌘N` 코드 중 - 다이얼을 펼치고 순번 `kbd`를 붙인다 */
  chord: boolean;
  /** 값이 바뀌면 다이얼을 펼친다(§P551 결정 5 예외). 포커스가 밖에 있어도 `Esc`로 접힌다 */
  openSignal: number;
  onCreate: (a: CreateAction) => void;
}) {
  const t = useT();
  const [hover, setOpen] = useState(false);
  // 렌더 중 상태 보정(effect 안 setState 금지): 신호가 바뀐 그 렌더에서 펼친다
  const [seenSignal, setSeenSignal] = useState(openSignal);
  if (seenSignal !== openSignal) {
    setSeenSignal(openSignal);
    setOpen(true);
  }
  useEffect(() => {
    if (!hover) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [hover]);
  const open = hover || chord;
  const wrap = useRef<HTMLDivElement>(null);
  const escaping = useRef(false);
  const { primary, dial } = fabPlan(surface);
  const iconKey = fabIconKey(surface);
  const FabIcon = iconKey === "plus" ? Plus : CREATE_META[iconKey].icon;
  // `session`에서는 입력창 박스(InputGroup) 위 변보다 16px 위에 앉는다. 박스가 여러 줄로 자라거나
  // 창이 바뀔 때마다 다시 잰다. 그 밖의 표면은 `bottom-6` 그대로다.
  const [lift, setLift] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = cornerComposer ? composer.current?.parentElement : null;
    const host = wrap.current?.offsetParent as HTMLElement | null;
    if (!box || !host) {
      setLift(null);
      return;
    }
    const measure = () =>
      setLift(Math.max(24, Math.round(host.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 16)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(host);
    return () => ro.disconnect();
  }, [cornerComposer, composer]);
  const disabled = primary === "session" && locked;
  const label = primary ? t(CREATE_META[primary].labelKey) : t("home.fab.label");
  const items = () => Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  return (
    <div
      ref={wrap}
      className="absolute right-6 bottom-6 z-40 flex flex-col-reverse items-end gap-2"
      style={lift === null ? undefined : { bottom: lift }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => {
        if (!escaping.current) setOpen(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpen(false);
          // 포커스 이동이 일으키는 onFocus 가 방금 닫은 다이얼을 다시 열지 않게 한다
          escaping.current = true;
          wrap.current?.querySelector<HTMLElement>("[data-fab]")?.focus();
          escaping.current = false;
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          setOpen(true);
          const list = items();
          if (list.length === 0) return;
          const i = list.indexOf(document.activeElement as HTMLElement);
          const next = e.key === "ArrowUp" ? (i < 0 ? 0 : (i + 1) % list.length) : i <= 0 ? -1 : i - 1;
          if (next < 0) wrap.current?.querySelector<HTMLElement>("[data-fab]")?.focus();
          else list[next]?.focus();
        }
      }}
    >
      <div className="flex items-center gap-2">
        {open && (
          <span
            aria-hidden
            className="pointer-events-none rounded bg-popover px-2 py-1 text-xs text-popover-foreground shadow"
          >
            {label}
            <kbd data-slot="kbd" className="ml-1.5 rounded border px-1 font-mono text-[10px] text-muted-foreground">
              {chord ? "1" : formatCombo(FAB_COMBO)}
            </kbd>
          </span>
        )}
        <Button
          data-fab
          size="icon-lg"
          className="rounded-full shadow-lg aria-disabled:opacity-50"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!primary) setOpen((o) => !o);
            else if (!disabled) onCreate(primary);
          }}
        >
          <FabIcon />
        </Button>
      </div>
      <div
        role="menu"
        aria-label={t("home.fab.label")}
        hidden={!open}
        className="flex flex-col-reverse items-end gap-2 transition-opacity duration-150 motion-reduce:transition-none"
      >
        {dial.map((a, idx) => {
          const { labelKey, icon: Icon } = CREATE_META[a];
          const off = a === "session" && locked;
          return (
            <div key={a} className="flex items-center gap-2">
              <span className="rounded bg-popover px-2 py-1 text-xs text-popover-foreground shadow">
                {t(labelKey)}
                {chord ? (
                  <kbd data-slot="kbd" className="ml-1.5 rounded border px-1 font-mono text-[10px] text-muted-foreground">
                    {idx + 2}
                  </kbd>
                ) : null}
              </span>
              <Button
                role="menuitem"
                size="icon"
                variant="secondary"
                className="rounded-full shadow aria-disabled:opacity-50"
                aria-label={t(labelKey)}
                aria-disabled={off || undefined}
                onClick={() => {
                  setOpen(false);
                  onCreate(a);
                }}
              >
                <Icon />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 좌측 아래 단(§11-6) — `소스 컨트롤` · `탐색기`와 같은 모양이다: 머리 행(라벨 + `새 터미널`) +
 *  `작업 디렉터리` 고르기 + 줄 목록. cwd 후보는 소스 컨트롤과 **같은 목록**이다(결정 3 —
 *  `scmCheckouts`를 새로 안 부른다).
 *
 *  **줄 목록은 이 컴포넌트가 5초마다 `terminalStatuses`로 다시 읽는다**(§11-6 결정 4) — 표면을
 *  나가면 이 컴포넌트가 언마운트되어 그 효과가 함께 멎는다(다른 폴링 주기를 새로 안 만든다).
 *  `ps`는 그 서버 액션 안에서 열린 pty 전부를 한 번에 잰다. */
function TerminalLeftPanel({
  project,
  tabs,
  activeTab,
  disconnected,
  onFocus,
  terminalNew,
}: {
  project: string;
  tabs: Tab[];
  activeTab: string | null;
  terminalNew: TerminalNew;
  /** 우측 칸(`TerminalSurface`)과 같은 값 — `HomeUI`가 든 `terminalDisconnected`(§11-1
   *  §개정, §11-6 결정 6 `끊김` 배지). 마운트 직후(새로고침 포함)는 늘 비어 있다 — 그래서
   *  전부 살아 있다고 가정하고 곧장 이어 붙는다(수용조건). 죽은 pty(`row.alive === false`)는
   *  이 집합에 없어도 같이 `끊김`이다 — 아직 죽었다고 확인 못 받은 탭까지 서버 값으로 잡는다. */
  disconnected: Set<string>;
  onFocus: (id: string) => void;
}) {
  const t = useT();
  const { checkouts, cwd, setCwd, busy, error, open } = terminalNew;
  const [rows, setRows] = useState<Record<string, PtyStatus>>({});

  // §11-6 결정 4 — 표면이 열려 있는 동안 5초마다. 언마운트(표면 이탈)가 곧 정지다.
  //
  // **앞 왕복이 끝난 뒤에 다음을 예약한다 — `setInterval`이 아니다**(위 `pollHome` 루프 주석
  // `bcfcdda4`와 같은 이유, `08a94bc3` 실측). `setInterval`은 왕복 시간을 안 보고 5초마다
  // 또 쏘므로, 서버가 늦어지는 순간(티켓 수천 건 규모 큐의 전체 스캔과 겹칠 때) 응답 없는
  // 왕복이 계속 쌓여 요청이 눈덩이처럼 불어난다.
  const ids = tabs.map((tb) => tb.id).join(",");
  useEffect(() => {
    if (!ids) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 탭이 0개인 판의 캐시 비우기 한 갈래다. 뒤에 폴링을 안 걸므로 연쇄가 안 난다
      setRows({});
      return;
    }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void terminalStatuses(project, ids.split(",")).then(
        (r) => {
          if (stop) return;
          setRows(r);
          timer = setTimeout(poll, 5000);
        },
        () => {
          if (!stop) timer = setTimeout(poll, 5000);
        },
      );
    };
    poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [project, ids]);

  const cwdLabel = (path: string | undefined) => {
    if (!path) return "";
    const c = checkouts.find((c) => c.path === path);
    return c ? (c.isRoot ? t("home.scm.root") : c.id) : path;
  };

  return (
    <SidebarGroup className="p-0">
      <SidebarGroupLabel className="h-6 text-muted-foreground">
        {t("home.surface.terminal")}
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto text-foreground"
          aria-disabled={busy || !cwd || undefined}
          onClick={() => void open()}
        >
          {t("terminal.newTab")}
        </Button>
      </SidebarGroupLabel>
      <div className="flex flex-col gap-1 px-2 pb-2">
        <Select value={cwd} onValueChange={(v) => setCwd(v ?? "")}>
          <SelectTrigger size="sm" className="w-full">
            <SelectValue placeholder={t("terminal.pickCwd")} />
          </SelectTrigger>
          <SelectContent>
            {checkouts.map((c) => (
              <SelectItem key={c.id} value={c.path}>
                {c.isRoot ? t("home.scm.root") : c.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>

      {tabs.length === 0 ? (
        <EmptyState text={t("home.surface.terminal.empty")} />
      ) : (
        <SidebarMenu aria-label={t("home.surface.terminal")}>
          {tabs.map((tab) => {
            const row = rows[tab.id];
            // §11-1 §개정 — 우측 칸과 같은 값(`disconnected`)을 봐야 배지와 칸이 안 어긋난다.
            // `row.alive`도 같이 본다 — 아직 이 집합에 안 들어온(폴링이 안 닿은) 탭이 서버에서
            // 이미 죽어 있는 경우까지 잡는다(§11-6 결정 6, 버그 2 고침).
            const isDisconnected = disconnected.has(tab.id) || row?.alive === false;
            return (
              <SidebarMenuItem key={tab.id}>
                <SidebarMenuButton
                  className={cn(ROW, "items-start")}
                  isActive={tab.id === activeTab}
                  aria-current={tab.id === activeTab ? "true" : undefined}
                  onClick={() => onFocus(tab.id)}
                >
                  <div className="flex min-w-0 grow flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 grow truncate text-sm">
                        {row?.lastCommand || t("terminal.row.noCommand")}
                      </span>
                      {isDisconnected && <span className={MARK}>{t("terminal.row.disconnected")}</span>}
                      {!isDisconnected && row?.working && <span className={MARK}>{t("terminal.row.running")}</span>}
                    </div>
                    <div className="font-mono text-xs text-muted-foreground group-hover/menu-button:text-foreground">
                      {cwdLabel(tab.cwd)}
                    </div>
                  </div>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      )}
    </SidebarGroup>
  );
}

/** 우측 칸 — `browser` 탭마다 `BrowserMirror`(`components/browser-panel.tsx`) 하나를 마운트하고
 *  활성 탭만 보인다(§11-11 결정 5 · `TerminalSurface`와 같은 관용구 — 안 보이는 탭도 `hidden`
 *  으로만 접어서 랩 레이어의 걷힌 상태가 표면을 오가는 동안은 안 날아간다). */
function BrowserSurface({
  project,
  tabs,
  activeTab,
  browserRows,
  onReleaseTab,
  focusAddressToken,
}: {
  project: string;
  tabs: Tab[];
  activeTab: string | null;
  /** 미러 머리 줄의 주인 이름 · 점 출처(§11-13 결정 3) — `HomeUI`가 한 폴링으로 든 값을
   *  그대로 내려받는다. 탭에 슬롯이 없으면(회수된 뒤 남은 탭 등) 이름 없이 그린다. */
  browserRows: BrowserPoolRow[];
  /** 주소표시줄의 `반납`이 셸을 끝낸 뒤 부른다(§11-15 결정 5) — 탭 자체를 닫는 것은 `HomeUI`의
   *  `closeTab`(종전 X 닫기와 같은 통로) 몫이라 여기서는 그 탭을 넘겨 주기만 한다. */
  onReleaseTab: (tab: Tab) => void;
  /** `새 브라우저`가 연 뒤 주소표시줄에 포커스를 보내라는 신호(§11-17 결정 1) — 값이 바뀔
   *  때마다 `BrowserMirror`가 다시 포커스를 준다. 링크 슬롯이 아닌 미러는 무시한다. */
  focusAddressToken: number;
}) {
  const t = useT();
  if (tabs.length === 0) {
    // 몸통 패딩 그릇 안 세로 가운데(§P454 결정 1) — 탭이 있을 때는 브라우저 미러가 그릇 전체를
    // 채워서 패딩이 없지만, 0개일 때만 탐색기와 같은 `pl-8 pr-6 pb-6 pt-2`를 두른다.
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center pl-8 pr-6 pb-6 pt-2">
        <EmptyState text={t("home.surface.browser.empty")} />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        {tabs.map((tab) => {
          const row = browserRows.find((r) => r.hash === tab.id);
          return (
            <div key={tab.id} hidden={tab.id !== activeTab} className="h-full">
              <BrowserMirror
                projectId={project}
                hash={tab.id}
                ownerName={row ? browserOwnerLabel(row, t) : null}
                ticket={row?.ticket ?? null}
                busy={row?.busy ?? false}
                handoff={row?.handoff ?? null}
                onRelease={() => onReleaseTab(tab)}
                focusAddressToken={focusAddressToken}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 좌측 아래 단(§11-11 결정 5, §11-13 결정 3) — 풀 슬롯 줄이 한 줄씩 뜬다. **여기서 브라우저를
 *  띄우거나 `release`하지 않는다**(결정 7 §안 하는 것) — 누르면 그 해시로 탭을 열거나
 *  (`openBrowserTabAction`) 이미 열려 있으면 그 탭으로 옮긴다(로컬 `onFocus`만).
 *
 *  **폴링은 `HomeUI` 하나가 든다** — 이 패널이 종전에 홀로 돌리던 5초 폴을 걷어내고
 *  `browserRows` prop 하나로 그린다(§11-13 결정 3 §세 자리가 같은 값을 봐야 어긋나지 않는다). */
function BrowserLeftPanel({
  project,
  tabs,
  activeTab,
  apply,
  onFocus,
  browserRows,
  onNewBrowser,
}: {
  project: string;
  tabs: Tab[];
  activeTab: string | null;
  apply: (c: HomeChunk) => void;
  onFocus: (id: string) => void;
  browserRows: BrowserPoolRow[];
  /** `새 브라우저`(§11-17 결정 1) — 분기와 셸 호출은 `HomeUI`의 `openNewBrowser`가 다 들어서
   *  여기서는 그 함수를 그대로 부른다. */
  onNewBrowser: () => void;
}) {
  const t = useT();

  const open = async (hash: string) => {
    if (tabs.some((tb) => tb.id === hash)) {
      onFocus(hash);
      return;
    }
    apply(await openBrowserTabAction(project, hash));
    onFocus(hash);
  };

  return (
    <SidebarGroup className="p-0">
      <SidebarGroupLabel className="h-6 text-muted-foreground">
        {t("home.surface.browser")}
        <Button variant="ghost" size="xs" className="ml-auto text-foreground" onClick={onNewBrowser}>
          {t("home.surface.browser.new")}
        </Button>
      </SidebarGroupLabel>
      {browserRows.length === 0 ? (
        <div className="pt-2">
          <EmptyState
            text={t("home.surface.browser.empty")}
            action={
              <Button variant="outline" size="sm" onClick={onNewBrowser}>
                {t("home.surface.browser.new")}
              </Button>
            }
          />
        </div>
      ) : (
        <SidebarMenu aria-label={t("home.surface.browser")}>
          {browserRows.map((row) => {
            // §11-13 결정 3 — 줄 왼쪽 끝에 점, 그 옆에 `<주인 이름>` + 해시. 이름이 없으면
            // (`owner` 파일이 없는 옛 슬롯) 해시만 그린다(추정으로 안 메운다).
            const name = browserOwnerLabel(row, t);
            return (
              <SidebarMenuItem key={row.hash}>
                <SidebarMenuButton
                  className={ROW}
                  isActive={row.hash === activeTab}
                  aria-current={row.hash === activeTab ? "true" : undefined}
                  onClick={() => void open(row.hash)}
                >
                  {row.busy && (
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 animate-wip-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
                    />
                  )}
                  <span className="min-w-0 grow truncate text-sm">
                    {name && <span className="mr-1">{name}</span>}
                    <span className="font-mono text-muted-foreground">{row.hash}</span>
                  </span>
                  {row.handoff?.state === "pending" && row.handoff.by === "agent" && (
                    <span className="shrink-0 rounded bg-amber-200 px-1 text-[10px] font-medium text-amber-950 dark:bg-amber-900 dark:text-amber-100">
                      {t("browser.handoff.badge")}
                    </span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      )}
    </SidebarGroup>
  );
}

/** 좌측 패널 (§비주얼 §24 §좌측 패널 · §7 §좌측 패널 · §비주얼 §34) — **shadcn `sidebar`**다.
 *
 *  **팝오버가 걷혔다**(`01e5293b`, 요구 `48b13597`). 걷힌 것은 **자리와 그릇 둘뿐**이고 줄의
 *  값은 한 자도 안 갈렸다 — 제목 `truncate` · §26 ④ 시각 서식 · 도는 동안 `aria-disabled` +
 *  같은 `title`. 사유는 §7이다: 같은 목록이 두 자리에 뜨면 어느 쪽이 정본인지 화면이 말을 못 한다.
 *
 *  **`div` 둘 + `button` 목록이 `sidebar` 부품으로 갈렸다**(`bac53a2e`, 요구 `14529463` —
 *  §34가 그 판정표다). §5 미설치 표의 `sidebar`·`separator` 줄과 §4의 *그만큼의 값이 없다*
 *  한 문장이 같이 뽑혔다: 그 근거였던 *부수 컴포넌트 5개*가 틀린 수였다(실측 셋 · **새 npm 0**).
 *  **`command`는 여전히 안 쓴다** — 그 그릇이 곧 검색칸인데 이 패널은 상시라 §7이 뺀 기능이
 *  늘 화면에 서게 된다. `scroll-area`도 안 쓴다(`SidebarContent`가 네이티브로 이미 한다).
 *
 *  **스크롤은 패널 자신 하나다** — 바깥 상자에서 `SidebarContent`(`flex-1 overflow-auto`)로
 *  내려갔을 뿐 상자 하나에 스크롤 하나다. 그룹마다 스크롤러를 두지 않는다 — 256px 안에
 *  스크롤바가 둘이면 어느 쪽이 움직이는지 안 읽힌다(§24).
 *
 *  **그룹이 둘이고 지금 보는 것은 통틀어 하나다**(§24). 워커 세션을 고르면 `대화` 그룹의 표식이
 *  빠진다 — 본문이 그리는 것이 언제나 하나여서다. 이 패널이 빠지는 조건은 여전히 `대화` 0건
 *  하나이고(그 판정은 부르는 쪽에 있다) `워커 세션`은 0건이면 **그룹째** 안 뜬다(§24 §0건).
 *
 *  **정렬 · 제목 · 시각은 `chatRows`가 정한다**(`lib/urls.ts` — JSX를 `pnpm test`가 못 읽는다).
 *  워커 세션 줄의 순서·상한·값은 서버의 `workerSessions`가 정한다(§7 — `.wip` 전부 + `.done` 10).
 *  `session id`는 안 그린다: UUID 36자이고 사람이 이 화면에서 그 값을 쓸 일이 없다(§6과 같은 자). */
function SidePanel({
  project,
  projectName,
  home,
  personas,
  surface,
  onSurfaceChange,
  onOpenExplorerFile,
  runningIds,
  selected,
  noTurns,
  onNew,
  onPick,
  commands,
  selectedCommand,
  onPickCommand,
  onCommandsChange,
  apply,
  activeTab,
  onFocusTab,
  terminalDisconnected,
  browserRows,
  onNewBrowser,
  scheduleOpen,
  setScheduleOpen,
  terminalNew,
}: {
  project: string;
  /** 소스 컨트롤 표면 루트 줄의 이름(§비주얼 §72 ⑤) — `<ScmSurface>`로 그대로 내린다. */
  projectName: string;
  home: Panel;
  /** `새 스케줄` 다이얼로그의 페르소나 선택지(§7-4 결정 2) — `HomeUI`가 받은 값을 그대로 내린다. */
  personas: string[];
  /** 좌측 2단의 위 단이 고른 표면(§11 결정 1 · §비주얼 §72 ①). */
  surface: Surface;
  onSurfaceChange: (s: Surface) => void;
  /** `탐색기` 표면에서 파일 하나를 골랐다(§11-2 결정 2, P366-6) — 우측 칸이 그 결과를 그린다.
   *  `line`은 내용 찾기 결과 줄을 눌렀을 때만 온다(§11-2 결정 3) — 편집기가 그 줄로 스크롤한다. */
  onOpenExplorerFile: (relPath: string, line?: number) => void;
  /** 지금 도는 session id 전부 — **줄의 오른쪽 끝을 정하는 값 하나다**(§24 §도는 대화의 표식).
   *  세 그룹이 같은 목록을 본다: 대화·스케줄 줄은 시각이 자리를 내주고, 워커 줄은 비어 있던 자리다. */
  runningIds: string[];
  /** 세 그룹을 통틀어 지금 떠 있는 표식 하나(§34 ③ · §비주얼 §62 (2)). **`home.current`와
   *  다를 수 있다** — 회차 0건 스케줄을 보는 동안은 그 스케줄의 `id`가 대신 뜬다(부르는 쪽의
   *  `pendingSchedule`). */
  selected: string | null;
  /** `새 대화`를 잠글까 — `턴 0건` **그리고** `그 대화에 도는 것이 없다`(§24 §0건 · `1a925a73`).
   *  판정이 스레드 쪽 상태 둘에서 나오므로 `Panel`에 안 얹고 프롭으로 받는다. */
  noTurns: boolean;
  onNew: () => void;
  onPick: (id: string) => void;
  commands: CommandEntry[];
  selectedCommand: string | null;
  onPickCommand: (id: string) => void;
  onCommandsChange: (commands: CommandEntry[]) => void;
  /** `터미널` 좌측 목록의 `새 터미널` · `다시 열기`가 서버 액션 결과를 반영하는 통로 —
   *  `HomeUI`가 든 것을 그대로 내린다(§11-6 결정 1). */
  apply: (c: HomeChunk) => void;
  /** 지금 표식이 붙은 탭 — `터미널` 좌측 목록이 어느 줄에 표식을 그릴지 정한다(§11-10). */
  activeTab: string | null;
  /** `터미널` 좌측 목록에서 탭을 고르면 표식을 그 탭으로 옮긴다(§11-10 — 서버 왕복 없이 로컬). */
  onFocusTab: (tabId: string) => void;
  /** `HomeUI`가 든 `terminalDisconnected` 그 값 — `TerminalLeftPanel`의 `끊김` 배지가 우측 칸과
   *  같은 것을 보게 그대로 내린다(§11-1 §개정, §11-6 결정 6, 버그 2 고침). */
  terminalDisconnected: Set<string>;
  /** `HomeUI`가 든 브라우저 풀 슬롯 목록(§11-13 결정 3) — `BrowserLeftPanel`이 이 값 하나로
   *  줄을 그린다. 셀프 폴링을 안 한다(우측 미러 · 탭 줄과 같은 값을 봐야 어긋나지 않는다). */
  browserRows: BrowserPoolRow[];
  /** `브라우저` 좌측 패널의 `새 브라우저`(§11-17 결정 1) — 슬롯 유무 분기와 포커스 신호까지
   *  `HomeUI`가 들고 있어서 이 컴포넌트는 그 결과만 부른다. */
  onNewBrowser: () => void;
  /** `새 스케줄` 다이얼로그 열림 - `HomeUI`가 든다(우측 아래 FAB도 연다, §P526). */
  scheduleOpen: boolean;
  setScheduleOpen: (open: boolean) => void;
  /** `새 터미널` 한 벌 - `cwd` 고르기 값까지 `HomeUI`가 들어서 패널과 FAB가 같은 값으로 연다(§P526 결정 3). */
  terminalNew: TerminalNew;
}) {
  const t = useT();
  const locale = useLocale();
  const RUNNING = t("home.answering");
  // 연 줄 수(§7 §`대화` 목록은 3줄부터) — 저장 안 한다. `SidePanel`이 대화 0건에서만
  // 언마운트되므로(위 §0건) 폴링·전환·새 대화로는 이 값이 안 되돌아간다.
  const [openCount, setOpenCount] = useState(3);
  const { rows, showMore } = visibleChatRows(chatRows(home.conversations), openCount, selected);
  // **`스케줄` 표면 아래 단 — 상한이 없다**(§11-4 결정 3). `scheduleRows`가 만드는 순서
  // 그대로 전부 그린다 — `더보기`도 열린 줄 수 상태도 없다.
  return (
    // 표면 층(§비주얼 §33) — **가르는 쌍에서 드는 것은 목록 쪽 하나다.** 대화 스레드는
    // 무수정이고(산문은 페이지 폭을 그대로 쓴다), 둘 다 얹으면 남는 경계가 `gap-8`뿐이라
    // 시작한 자리로 돌아온다. 경계를 실제로 세우는 것은 면(1.04)이 아니라 `border`(1.21)다.
    // **면을 `bg-surface`가 낸다**(§34 ②) — 부품 기본 `bg-sidebar`를 덮는다. 그 토큰은
    // 라이트에서 `--surface`와 **같은 값**이지만 다크에서 `--card`(0.205)라, 그대로 두면
    // 카드 대 면이 1.00이 되고 칸반 레인(0.18)과 이 패널(0.205)이 갈려 층이 셋이라는
    // §33의 계약이 화면마다 깨진다.
    // **가로 여백은 16px이다**(요구 `6c196339` — 사람이 `1em 정도만` 늘리라고 적었다).
    // §39 §새로 정하는 것 ①이 재 놓고 버린 안 B가 그 값이고(줄 x 16 · 줄 폭 223 · 제목 글자가
    // 헤더·footer와 같은 x 24), 그때 A를 고른 근거였던 *글자를 팔아 여백을 사지 않는다*를
    // 요구가 뒤집었다. 자리는 `SidebarContent`의 `px-4` 한 곳이다 — `SidebarGroup p-0` 둘을
    // 각각 고치는 것과 같은 값이고 그룹이 늘어도 다시 안 고친다. 세로 8px은 종전 `py-2`다.
    //
    // **카드 겹이 걷혀 레일이 됐다**(요구 `bc2dc213` · §비주얼 §39). 이 화면에서만이고
    // 프로토콜·페르소나 패널은 종전 카드 그대로다 — 사람이 `다른곳들의 디자인과 다르게`라고
    // 적었다. 갈린 것은 셋이다:
    //  · `-my-6 -ml-6`가 셸 `main`의 네 여백 중 셋(위·아래·왼쪽)을 **패널만** 벗는다.
    //    셸에 홈 전용 분기를 만들지 않는다(그 `px-6 py-6`은 화면 다섯이 같이 쓴다 — §4).
    //    `main`이 `overflow-y-auto`인데 안 잘린다: 음수 값이 패딩과 정확히 같아 border box를
    //    안 넘는다(네 폭 전부 `scrollWidth == clientWidth` — 390의 종전 넘침만 24px 준다).
    //  · **`h-auto`가 부품 기본 `h-full`을 덮는다.** 이게 함정이다 — 안 덮으면 음수 마진이
    //    위로만 먹어 높이가 776 그대로이고 **바닥에 48px이 빈다**(§39 §프로토타입 표).
    //    덮으면 flex stretch가 마진을 빼고 824(48–872 = 헤더 밑에서 footer 위까지)를 준다.
    //  · `border`(네 변) → **`border-r` 하나**, 반경 유틸 제거(반경 0). 나머지 세 변은 새 값이
    //    필요 없다: 왼쪽은 창 끝, 위는 헤더의 `border-b`, 아래는 footer의 `border-t`다.
    //
    // **§비주얼 §78** — 벗을 여백이 아래·왼쪽에 0이라 `-mb-6 -ml-6`이 걷혔다. 위 한 변만
    // 남는다: `-mt-12`(셸 `main`이 홈에서 `-mt-12 pt-12`를 들어 위 마진 48이 헤더 높이에
    // 정확히 닿는다), 상자는 앞뒤로 x 0 - y 0 - 256x872 그대로다. `relative z-50`이 늘어
    // 헤더(`sticky z-50`) 위로 패널이 이긴다(§비주얼 §74 ①).
    // **면 `bg-surface`와 폭 `w-64 shrink-0`은 안 갈린다** — 요구가 뒤집은 것은 *떠 있는
    // 카드*이지 *자기 몸을 갖는 면*이 아니다. 면까지 걷으면 패널이 페이지와 같은 몸이 되고
    // 요구가 시킨 *왼쪽 영역을 차지한다*가 화면에서 사라진다(§39 §남는 규칙 1).
    // 대화 컬럼 x 288은 그대로다 — `SidebarProvider`의 `gap-0`이 §78에서 갈렸어도 패널
    // 폭 256이 그 자리를 이미 정한다.
    <Sidebar
      collapsible="none"
      className="relative z-50 -mt-12 h-auto w-64 shrink-0 border-r bg-surface"
    >
      {/* 위 단 — 표면 줄(§11 결정 7 · §비주얼 §72 ① 개정). **스크롤러 밖이다** — `SidebarContent`
          안에 두면 아래 그룹이 길어질 때 이 줄이 화면에서 밀려 사라진다. 헤더 패딩은
          `SidebarContent px-4`와 같은 열이 되도록 `px-4 py-2`로 부품 기본을 덮는다 - 안 덮으면
          아이콘 x가 24, 아래 단 글자가 16으로 두 열이 된다. `gap-0`은 안에 든 것이
          `SidebarMenu` 하나뿐이라 부품 기본(블록 사이 8px)이 필요 없어서다 - 버튼 사이 간격은
          `SidebarMenu`의 `gap-1`이 낸다. 보이는 글자는 0이고 이름은 `sr-only` + 툴팁(`side="bottom"`)이
          든다. 고른 표면의 표식은 면(hover와 공유)이 아니라 `SidebarMenuItem` 아래의 2px 줄
          하나뿐이다 - 두 상태가 서로 다른 채널을 쓴다. */}
      <SidebarHeader className="h-12 justify-center gap-0 border-b px-4 py-2">
        <SidebarMenu aria-label={t("home.title")} className="flex-row gap-1">
          {SURFACES.map(({ id, labelKey, icon: Icon }, i) => {
            const isActive = id === surface;
            const label = t(labelKey);
            return (
              <SidebarMenuItem
                key={id}
                className={cn(isActive && "after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:bg-foreground")}
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <SidebarMenuButton
                        className="size-8 justify-center"
                        isActive={isActive}
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => onSurfaceChange(id)}
                      >
                        <Icon aria-hidden />
                        <span className="sr-only">{label}</span>
                      </SidebarMenuButton>
                    }
                  />
                  {/* §11-19 결정 3 — 표면 이름 옆에 제 키를 붙인다. `SURFACE_COMBOS[i]`가
                      `SURFACES`와 같은 인덱스로 짝짓는 값이고 `formatCombo`가 화면 표기를
                      낸다(§0-6 — 표기를 하드코딩하지 않는다) */}
                  <TooltipContent side="bottom">
                    {label} <kbd data-slot="kbd" className="border-background/30 px-1 font-mono text-[10px] text-background/80">{formatCombo(SURFACE_COMBOS[i])}</kbd>
                  </TooltipContent>
                </Tooltip>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarHeader>
      {/* `gap-4`가 두 그룹 사이 간격(종전 flex 상자의 값 그대로), `py-2`가 면의 세로 패딩.
          부품 기본 `min-h-0 flex-1 overflow-auto`가 스크롤을 든다 — 종전 `overflow-y-auto`
          자리다. `no-scrollbar`도 같이 오는데 `globals.css`에 그 유틸이 없어(실측 0건)
          생성되지 않는다: 스크롤바가 종전대로 보인다.
          **아래 단은 고른 표면의 목록 하나만 뜬다**(§11 §셸 §자리 표) — `세션`이면 종전
          세 그룹 그대로다. `소스 컨트롤`은 이 티켓(P366-8)이 채운다 - 나머지 둘은 P366-5·6이
          채운다 - 지금은 빈 상태 한 줄이다. */}
      <SidebarContent className="gap-4 px-4 py-2">
        {surface === "scm" && <ScmSurface project={project} projectName={projectName} />}
        {surface === "explorer" && (
          <SidebarGroup className="p-0">
            <ExplorerTree projectId={project} onOpenFile={onOpenExplorerFile} />
          </SidebarGroup>
        )}
        {/* `터미널`(§11-6) — 열린 셸이 한 줄씩 뜬다. 머리 행(`새 터미널`)과 `작업 디렉터리`
            고르기도 여기 있다(§11-6 결정 1) — 오른쪽 칸에는 셸 화면만 남는다. */}
        {surface === "terminal" && (
          <TerminalLeftPanel
            project={project}
            tabs={home.tabs.filter((tb) => tb.kind === "terminal")}
            activeTab={activeTab}
            disconnected={terminalDisconnected}
            onFocus={onFocusTab}
            terminalNew={terminalNew}
          />
        )}
        {/* `브라우저`(§11-11 결정 5) — 풀 슬롯 줄이 한 줄씩 뜬다. 누르면 그 해시의 탭을 열거나
            (이미 있으면) 그 탭으로 옮긴다. */}
        {surface === "browser" && (
          <BrowserLeftPanel
            project={project}
            tabs={home.tabs.filter((tb) => tb.kind === "browser")}
            activeTab={activeTab}
            apply={apply}
            onFocus={onFocusTab}
            browserRows={browserRows}
            onNewBrowser={onNewBrowser}
          />
        )}
        {surface === "session" && (
          <>
        <SidebarGroup className="p-0">
          {/* 그룹 머리 — §3 테이블 헤더 행의 세 값 그대로(`text-xs` · `font-medium` ·
              `--muted-foreground`). 부품 기본은 `h-8` + `text-sidebar-foreground/70`이고
              **둘 다 덮는다**: 알파 전경은 밑면을 따라다녀서 §33이 면을 다시 판정할 때마다
              다시 재야 하는 값이다(불투명 `--muted-foreground`는 이미 재져 있다 — 4.53/7.25).
              `sticky`를 안 붙인다: 그룹이 둘뿐이고 줄 모양이 서로 달라 어느 그룹인지를 줄
              자신이 알려 준다(§24). 붙이면 `bg-*` 한 면이 늘어 대비 표에 잴 조합이 생긴다.
              **머리가 24px 행이 됐다**(`f1941cab`) — 이 머리가 `새 대화`를 오른쪽에 들어서다.
              두 머리를 다르게 두지 않으므로 `워커 세션`도 같은 `h-6`이다(§24 §그릇·자리 표). */}
          <SidebarGroupLabel className="h-6 text-muted-foreground">
            {t("home.conversationsLabel")}
            {/* `새 대화` (§24 §`새 대화` — 요구 `6f9dce32`로 `h1` 행에서 여기로 내려왔다).
              **도는 중 잠금이 걷혔다**(요구 `4e9e54c5` — 답이 도는 동안 다른 대화로 옮겨 거기서
              묻는 것이 그 요구의 전부이고, 새 줄을 여는 것이 곧 그 일이다). 남은 잠금은 0건
              하나다. 여는 버튼인 것은 무수정이다(확인 없음). 갈린 값은 자리·그릇·0건 셋이다 —
              `ghost` `size="xs"`(`h-6`·`text-xs`·`px-2`)로 무테 레일에 앉고, 왼쪽은 라벨 ·
              오른쪽은 컨트롤이 읽힌다. 0건이면 사라지지 않고 자리를 지킨다 —
              사라지면 목록이 12px 뛰는데 그 순간이 하필 첫 질문을 보내는 때다.
              **`text-foreground`가 는다** — 머리 낱말의 `text-muted-foreground`가 종전엔
              `span` 쪽에 있어 안 상속됐는데 이제 `SidebarGroupLabel`(= 머리 행 자신)이 든다.
              한 클래스로 종전 색을 지킨다: §24가 고정한 *왼쪽은 라벨 · 오른쪽은 컨트롤*이
              그릇 교체로 조용히 죽는 자리다. `ghost`의 `hover:text-foreground`와도 같은 값이다.
              **머리 행이 `px-2`를 들면서 이 버튼의 오른쪽 끝이 줄과 같은 x로 들어온다**
              (종전 8px 밖 — §34 §값 여덟이 세는 유일한 자리 변화다).
              **0건 판정에 조각이 하나 늘었다** — 걷힌 잠금이 가려 주던 창(첫 질문 직후:
              턴 0건인데 그 대화는 안 비었다)을 부르는 쪽이 닫는다(위 `noTurns` 프롭).
              `SidebarGroupAction`을 안 쓴다: `absolute` 정사각 `w-5` **아이콘 전용** 버튼이고
              §24가 이것을 글자 버튼으로 정했다(글리프를 안 얹는다). */}
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto text-foreground aria-disabled:opacity-50"
              aria-disabled={noTurns || undefined}
              title={noTurns ? t(NO_TURNS_KEY) : undefined}
              onClick={() => {
                if (noTurns) return;
                onNew();
              }}
            >
              {t("home.newConversation")}
            </Button>
          </SidebarGroupLabel>
          {/* 줄 사이 간격이 0이다 — 줄이 자기 `p-2`로 리듬을 만든다(§3 테이블 행과 같은 처리).
              부품 기본 `gap-0`이 그 값이라 덮을 것이 없다. */}
          <SidebarMenu aria-label={t("home.conversationsLabel")}>
            {rows.map((r) => (
              // **도는 동안에도 눌린다**(§24 §잠금 한 자리 — ①이 걷혔다. 요구 `4e9e54c5`):
              // 옮겨 간 대화에서 묻는 것까지 열렸고 흐르던 글도 안 사라진다. 이 줄에 남은 값은
              // 잠금이 아니라 **표식**이고, 그것이 오른쪽 끝 `span` 하나다(아래).
              <SidebarMenuItem key={r.id}>
                {/* **선택 표식이 `isActive` 하나다**(§34 ③) — 겹이 둘이다: 면
                    `bg-sidebar-accent`(= `--muted` 값, §24가 hover에 쓰던 그것) + `font-medium`.
                    §0이 요구하는 *색 말고도 하나*를 굵기가 든다. `Check`이 걷힌 자리에
                    **`aria-current`가 처음 뜬다** — 종전 체크는 `aria-hidden`이라 AT에 표식이
                    0개였다. `isActive`가 내는 것은 `data-active` 하나로 화면에만 있다.
                    **`hover:bg-sidebar-accent`와 보조 글자의 `group-hover/menu-button:
                    text-foreground`는 짝이다** — `--muted-foreground` on `--muted`는 §21이
                    금지한 4.34다. */}
                <SidebarMenuButton
                  className={ROW}
                  isActive={r.id === selected}
                  aria-current={r.id === selected ? "true" : undefined}
                  onClick={() => {
                    if (r.id !== selected) onPick(r.id);
                  }}
                >
                  {/* 체크 칸이 걷혀 줄 안쪽이 238px이다(§34 ③) — 제목이 ≈14자에서 잘린다
                      (§24 §폭). 식별자가 아니라 첫 질문의 첫 줄이고, 전문을 볼 자리는 그
                      대화를 열었을 때의 첫 말풍선이다(§6 경로 예외). */}
                  <span className="min-w-0 grow truncate text-sm">{r.title}</span>
                  {/* **시각이 도는 동안 자리를 내준다**(§24 §도는 대화의 표식) — 같은 `span` ·
                      같은 클래스 · 갈리는 것은 자식 문자열 하나다. 둘을 같이 세우면 제목이
                      ≈8자로 내려간다. 시각은 답이 끝나면 돌아온다(폴링 응답에서 이 목록이
                      빠지는 순간이다). 부품의 `[&>span:last-child]:truncate`가 이 `span`에
                      걸리지만 `shrink-0`이라 아무 일도 안 한다 — 제목의 `truncate`는 종전대로
                      **명시 클래스**다. */}
                  <span className={MARK}>{runningIds.includes(r.id) ? RUNNING : r.time}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
            {/* `더보기` (§7 §`대화` 목록은 3줄부터) — 새 그릇 0. 줄과 같은 `SidebarMenuButton` +
                `ROW`를 그대로 쓰고 표식 자리(오른쪽 `span`)를 비워 둔다 — 이 줄은 대화가 아니라
                패널 자신의 컨트롤이라 시각도 도는 표식도 없다. 한 번에 3줄씩 연다. */}
            {showMore && (
              <SidebarMenuItem>
                <SidebarMenuButton className={ROW} onClick={() => setOpenCount((c) => c + 3)}>
                  <span className="min-w-0 grow truncate text-sm text-muted-foreground">
                    {t("home.showMore")}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>

      {/* `워커 세션` (§24 §좌측 패널 · §7 §워커 세션 목록) — 0건이면 **그룹째** 안 그린다.
          한 줄이 **2행**인 것은 담는 사실이 다섯이라서다(워커 · 제목 · 해시 · 도는지 · 지금 것):
          256px 한 줄에 넣으면 제목이 5자에서 잘려 식별이 안 된다. 시각을 안 그린다 — 이 그룹의
          정렬 근거는 **도는지**이고 그건 배지가 알려 준다(대화 쪽은 시각 내림차순이라 그 수가
          정렬 근거를 화면에 세운다). §19 워커 칩도 안 쓴다: 저건 *지금 물고 있다*(`.wip` 전용)고
          이 줄은 *이 세션을 돈 워커*라 끝난 줄에도 떠야 한다 — `owner`의 원문 표기를 쓴다. */}
      {home.workers.length > 0 && (
        <SidebarGroup className="p-0">
          {/* `대화` 머리와 같은 `h-6`이다 — 머리 높이는 그룹의 성질이 아니라 패널의 눈금이다(§24). */}
          <SidebarGroupLabel className="h-6 text-muted-foreground">
            {t("home.workerSessionsLabel")}
          </SidebarGroupLabel>
          <SidebarMenu aria-label={t("home.workerSessionsLabel")}>
          {home.workers.map((w) => (
            <SidebarMenuItem key={w.id}>
            <SidebarMenuButton
              // 갈리는 클래스가 `items-start` 하나다 — 2줄 묶음이 통째로 앉고 부품 기본
              // `items-center`를 덮는다(§24 한 줄의 모양 표). 잠금은 여기서도 걷혔다(위).
              className={cn(ROW, "items-start")}
              isActive={w.id === selected}
              aria-current={w.id === selected ? "true" : undefined}
              onClick={() => {
                if (w.id !== selected) onPick(w.id);
              }}
            >
              <div className="flex min-w-0 grow flex-col gap-0.5">
                {/* 윗줄 = 티켓 제목. 두 그룹의 1행이 같은 x에서 시작해 세로로 훑는 눈이
                    한 번에 읽는다(§24). ≈15자에서 잘리고 전문은 해시가 가는 상세에 있다.
                    **오른쪽 끝이 표식의 자리다**(§24 §도는 대화의 표식) — 이 그룹은 윗줄에
                    시각을 안 그려 비어 있던 자리이고, 그래서 표식의 x가 `대화` 줄과 같다.
                    도는 줄에서만 `gap-2`가 걸린다(안 뜨면 제목이 폭 전부를 갖는다 — 무수정). */}
                <div className="flex items-center gap-2">
                  <span className="min-w-0 grow truncate text-sm">{w.title}</span>
                  {runningIds.includes(w.id) && <span className={MARK}>{RUNNING}</span>}
                </div>
                {/* 아랫줄 = 어디 것인가. 워커 이름이 빈 값이면(형식이 아닌 `owner:`) 감춘다 —
                    모르는 것을 `?`로 그리지 않는다. **해시는 여기서 글자다** — 이 줄 전체가
                    `button`이라 안에 링크를 넣으면 상호작용 요소가 겹친다(HTML 위반 · 키보드가
                    두 정거장). 티켓 상세로 가는 길은 고른 뒤 손잡이 줄의 `<Hash>`다(아래
                    `<WorkerNote>`) — 판정 `077d3b2d`: 이대로 둔다. 되돌리려면 §24
                    §줄의 해시는 링크가 아니다가 거절한 셋이 아니라 `button` 그릇째 개정이다 */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-muted-foreground group-hover/menu-button:text-foreground">
                    {[w.worker, w.hash].filter(Boolean).join(" · ")}
                    {w.count > 1 && <span className="ml-1">+{w.count - 1}</span>}
                  </span>
                  {/* 값이 둘뿐인 것은 이 절의 선택이 아니라 **목록의 성질**이다(출처가 `.wip` +
                      `.done`이라 나머지 넷은 파일 상태로 이미 빠진다). 모든 줄에 붙인다 —
                      도는 것에만 붙이면 나머지 줄의 빈 자리가 *모른다*로 읽힌다(§4-3 슬롯 규칙) */}
                  <StatusBadge status={w.running ? "wip" : "done"} className="shrink-0" locale={locale} />
                </div>
              </div>
            </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          </SidebarMenu>
        </SidebarGroup>
      )}
          </>
        )}
        {/* `스케줄` 표면(§11-4) — 아래 단 전부를 이 그룹 하나가 쓴다. 머리 행은 스케줄이
            0개여도 뜬다(§72 ⑧ §0건 — `새 스케줄`의 그릇이 이 머리 행이다). 상한이 없다
            (§11-4 결정 3) — `더보기`도 열린 줄 수 상태도 없이 전부 그린다. */}
        {surface === "schedules" && (
          <SidebarGroup className="p-0">
            <SidebarGroupLabel className="h-6 text-muted-foreground">
              {t("home.schedulesLabel")}
              <CommandDialog
                project={project}
                withTrigger
                personas={personas}
                open={scheduleOpen}
                setOpen={setScheduleOpen}
                onSaved={onCommandsChange}
              />
            </SidebarGroupLabel>
            {commands.length === 0 ? (
              <div className="pt-2">
                <EmptyState text={t("home.surface.schedules.empty")} />
              </div>
            ) : (
              <CommandRows commands={commands} selected={selectedCommand} onPick={onPickCommand} />
            )}
          </SidebarGroup>
        )}
      </SidebarContent>
    </Sidebar>
  );
}

/** 화면의 갈래 다섯(§비주얼 §62 (5)) — `when`에 저장되는 값은 §7-2 §단발과 주기가 한 칸에
 *  담긴다의 형식 그대로다. 낱말이 `단발`이 아니라 `한 번만`인 이유는 §0-9다 — 화면의 말은
 *  사람의 말이고 `단발`은 이 문서의 어휘다. **다섯째 `cron`은 안 옮긴다** — §0-9라도 이 갈래를
 *  고르는 사람의 말이 `cron`이다(요구 `81397aae`, §7-2 §손으로 쓰는 cron 칸). */
type ScheduleKind = "once" | "daily" | "weekly" | "monthly" | "cron";

/** `SelectValue`는 `items`를 안 준 Root에서 값 문자열 그대로를 그린다(`ticket-ui.tsx`의 같은
 *  주석) — `once`·`daily` 같은 내부 값이 트리거에 그대로 나온다. 렌더 프롭으로 라벨을 덮는다
 *  (`personas-ui.tsx`의 엔진 select와 같은 처방). */
const KIND_LABEL_KEY: Record<ScheduleKind, string> = {
  once: "home.schedule.kind.once",
  daily: "home.schedule.kind.daily",
  weekly: "home.schedule.kind.weekly",
  monthly: "home.schedule.kind.monthly",
  cron: "home.schedule.kind.cron",
};

const WEEKDAY_KEYS = [
  { key: "home.weekday.mon", value: "1" },
  { key: "home.weekday.tue", value: "2" },
  { key: "home.weekday.wed", value: "3" },
  { key: "home.weekday.thu", value: "4" },
  { key: "home.weekday.fri", value: "5" },
  { key: "home.weekday.sat", value: "6" },
  { key: "home.weekday.sun", value: "0" },
];

/** `매월`의 일 — **1~28뿐이다**(§7-2 §단발과 주기가 한 칸에 담긴다 §매월의 일이 28까지인
 *  이유 — 29~31을 허용하면 그 날이 없는 달에 회차가 조용히 없어진다). */
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => String(i + 1));

/** 갈래 다섯 → `when`(§7-2 §단발과 주기가 한 칸에 담긴다). cron 필드 순서는 `lib/urls.ts`의
 *  `isValidWhen`과 같다(분 · 시 · 일 · 월 · 요일) — 이 순서가 갈리면 화면이 만든 스케줄이
 *  서버에서 다른 요일 · 다른 날에 돈다. `date`·`time`이 아직 비어 있으면 빈 문자열을 낸다 —
 *  호출부의 `disabled`가 이미 그 창을 막으므로 여기서 값을 지어내지 않는다. **`cron`은 사람이
 *  넣은 문자열을 손대지 않고 그대로 낸다**(§비주얼 §62 (5) — `when`에 저장되는 것: 사람이 넣은
 *  5필드 문자열 그대로). */
function buildWhen(kind: ScheduleKind, date: string, time: string, weekday: string, day: string, cron: string): string {
  if (kind === "once") return date ? new Date(date).toISOString() : "";
  if (kind === "cron") return cron;
  if (!time) return "";
  const [h, m] = time.split(":");
  if (kind === "daily") return `${Number(m)} ${Number(h)} * * *`;
  if (kind === "weekly") return `${Number(m)} ${Number(h)} * * ${weekday}`;
  return `${Number(m)} ${Number(h)} ${day} * *`;
}

/** 반복 갈래 + 시각 칸(§비주얼 §62 (5)) - `새 커맨드` 다이얼로그의 `스케줄` 스위치를 켜면 나온다. 값 여덟은
 *  부모가 들고(만들기 잠금과 `when` 조립이 부모 몫이다) 여기는 그리기만 한다. */
function ScheduleWhenFields(w: {
  kind: ScheduleKind;
  setKind: (k: ScheduleKind) => void;
  date: string;
  setDate: (v: string) => void;
  time: string;
  setTime: (v: string) => void;
  weekday: string;
  setWeekday: (v: string) => void;
  day: string;
  setDay: (v: string) => void;
  cron: string;
  setCron: (v: string) => void;
}) {
  const t = useT();
  const { kind, setKind, date, setDate, time, setTime, weekday, setWeekday, day, setDay, cron, setCron } = w;
  return (
    <>
          <div className="space-y-2">
            <Label htmlFor="schedule-kind">{t("home.schedule.kindLabel")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as ScheduleKind)}>
              {/* 여는 초점 — 첫 칸이 나머지 칸의 모양을 정한다(§62 (5), 에픽 다이얼로그의 첫
                  `Input`과 같은 자리). */}
              <SelectTrigger id="schedule-kind" autoFocus className="w-full">
                <SelectValue>{t(KIND_LABEL_KEY[kind])}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(KIND_LABEL_KEY) as ScheduleKind[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(KIND_LABEL_KEY[k])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="schedule-time">{t("home.schedule.timeLabel")}</Label>
            {/* 갈래마다 컨트롤이 하나 또는 둘로 갈린다(§62 (5) §갈래 넷) — 라벨은 `시각` 하나로
                안 갈린다. **네이티브 입력이다 — 캘린더 라이브러리 0개**(§1-4와 같은 판정). */}
            {kind === "once" && (
              <Input
                id="schedule-time"
                type="datetime-local"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            )}
            {kind === "daily" && (
              <Input id="schedule-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            )}
            {kind === "weekly" && (
              <div className="flex gap-2">
                <Select value={weekday} onValueChange={(v) => setWeekday(v ?? "1")}>
                  <SelectTrigger className="w-24">
                    <SelectValue>
                      {(() => {
                        const key = WEEKDAY_KEYS.find((w) => w.value === weekday)?.key;
                        return key ? t(key) : undefined;
                      })()}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {WEEKDAY_KEYS.map((w) => (
                      <SelectItem key={w.value} value={w.value}>
                        {t(w.key)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  id="schedule-time"
                  type="time"
                  className="grow"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
            )}
            {kind === "monthly" && (
              <div className="space-y-1">
                <div className="flex gap-2">
                  <Select value={day} onValueChange={(v) => setDay(v ?? "1")}>
                    <SelectTrigger className="w-24">
                      <SelectValue>
                        {day}
                        {t("common.unit.day")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {MONTH_DAYS.map((d) => (
                        <SelectItem key={d} value={d}>
                          {d}
                          {t("common.unit.day")}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    id="schedule-time"
                    type="time"
                    className="grow"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                </div>
                {/* 없는 항목은 사람이 고장으로 읽는다(§62 (5)) — 28로 닫은 근거를 화면이
                    한 번 알려 준다. `말일`이라는 값을 발명하지 않는다. */}
                <p className="text-xs text-muted-foreground">{t("home.schedule.dayLimitNote")}</p>
              </div>
            )}
            {kind === "cron" && (
              <div className="space-y-1">
                {/* 새 그릇 0개(§62 (5) §다섯째 갈래) — 이 다이얼로그가 이미 쓰는 `Input` 하나뿐이다.
                    `font-mono`·placeholder는 그 절의 슬롯 표 그대로다. */}
                <Input
                  id="schedule-time"
                  className="font-mono"
                  placeholder="0 9 * * 1"
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                />
                {/* 칸 아래 한 줄 — 세 갈래(§62 (5) 슬롯 표): 유효하면 다음 회차, 31일 안에 없으면
                    없다는 말, 유효하지 않으면 무엇이 틀렸는지. 비어 있을 때는 아무 말도 안 한다
                    (§비주얼 §62 (5) §칸이 비어서 열리는 것). */}
                {cron !== "" &&
                  (() => {
                    if (!isValidWhen(cron)) {
                      return <p className="text-xs text-destructive">{t("home.schedule.cronInvalid")}</p>;
                    }
                    const next = nextScheduleDue({ when: cron, created: new Date().toISOString() });
                    return (
                      <p className="text-xs text-muted-foreground">
                        {next ? `${dateTimeLabel(next.at)}${t("home.schedule.cronNextRunSuffix")}` : t("home.schedule.cronNoNextRun")}
                      </p>
                    );
                  })()}
              </div>
            )}
          </div>
    </>
  );
}

// ── P623-3 노드 줄(§P623 결정 7 - 8) ──
// 트리거 - 액션 종류마다 UI 모듈 하나(아이콘, 요약, 설정 칸)를 등록부에 둔다. 종류를 더하려면 한 줄을 더한다.
// ponytail: 요약 문구는 `lib/commands.ts`의 `summary`와 겹친다. 그 모듈은 node:fs를 불러 클라이언트에서 못 쓴다.
type T = ReturnType<typeof useT>;
type TriggerUi = {
  icon: LucideIcon;
  init: () => Trigger;
  ok: (v: Trigger) => boolean;
  summary: (v: Trigger, t: T) => string;
  /** 다음 회차 문구(스케줄만). `armedMs`가 창의 시작이다 */
  next?: (v: Trigger, armedMs: number, locale: Locale) => string | null;
  Config: (p: { value: Trigger; onChange: (v: Trigger) => void; personas: string[] }) => ReactNode;
};
type ActionUi = { icon: LucideIcon; stepPlaceholder: string; rows: number; mono: boolean };

type WhenState = { kind: ScheduleKind; date: string; time: string; weekday: string; day: string; cron: string };
const EMPTY_WHEN: WhenState = { kind: "cron", date: "", time: "", weekday: "1", day: "1", cron: "" };

/** 저장된 `when`을 칸으로 되돌린다 - 단발은 `한 번만`, 나머지는 사람이 읽을 수 있는 cron 그대로다. */
function whenState(when: string | undefined): WhenState {
  if (!when) return EMPTY_WHEN;
  if (isOnceWhen(when)) {
    const d = new Date(when);
    const p = (n: number) => String(n).padStart(2, "0");
    return {
      ...EMPTY_WHEN,
      kind: "once",
      date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`,
    };
  }
  return { ...EMPTY_WHEN, cron: when };
}
const whenOf = (v: Trigger) => (typeof v.when === "string" ? v.when : "");

function ScheduleConfig({ value, onChange }: { value: Trigger; onChange: (v: Trigger) => void }) {
  const [w, setW] = useState(() => whenState(whenOf(value)));
  const upd = (patch: Partial<WhenState>) => {
    const n = { ...w, ...patch };
    setW(n);
    onChange({ kind: value.kind, when: buildWhen(n.kind, n.date, n.time, n.weekday, n.day, n.cron) });
  };
  return (
    <div className="space-y-4">
      <ScheduleWhenFields
        kind={w.kind}
        setKind={(kind) => upd({ kind })}
        date={w.date}
        setDate={(date) => upd({ date })}
        time={w.time}
        setTime={(time) => upd({ time })}
        weekday={w.weekday}
        setWeekday={(weekday) => upd({ weekday })}
        day={w.day}
        setDay={(day) => upd({ day })}
        cron={w.cron}
        setCron={(cron) => upd({ cron })}
      />
    </div>
  );
}

const ANY_PERSONA = "*";
function TicketConfig({ value, onChange, personas }: { value: Trigger; onChange: (v: Trigger) => void; personas: string[] }) {
  const t = useT();
  const event = value.event === "created" ? "created" : "done";
  const persona = typeof value.persona === "string" ? value.persona : "";
  const choices = [...new Set([...personas, ...(persona ? [persona] : [])])];
  const set = (e: string, p: string) => onChange({ kind: value.kind, event: e, ...(p ? { persona: p } : {}) });
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>{t("home.cmd.eventLabel")}</Label>
        <Select value={event} onValueChange={(v) => set(v ?? "done", persona)}>
          <SelectTrigger className="w-full">
            <SelectValue>{t(`home.cmd.event.${event}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {["created", "done"].map((e) => (
              <SelectItem key={e} value={e}>
                {t(`home.cmd.event.${e}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label>{t("home.cmd.personaLabel")}</Label>
        <Select value={persona || ANY_PERSONA} onValueChange={(v) => set(event, !v || v === ANY_PERSONA ? "" : v)}>
          <SelectTrigger className="w-full">
            <SelectValue>{persona || t("home.cmd.personaAny")}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_PERSONA}>{t("home.cmd.personaAny")}</SelectItem>
            {choices.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

const TRIGGER_UI: Record<string, TriggerUi> = {
  manual: {
    icon: Play,
    init: () => ({ kind: "manual" }),
    ok: () => true,
    summary: () => "",
    Config: function ManualConfig() {
      return <p className="text-sm text-muted-foreground">{useT()("home.cmd.manualNote")}</p>;
    },
  },
  schedule: {
    icon: CalendarClock,
    init: () => ({ kind: "schedule", when: "" }),
    ok: (v) => isValidWhen(whenOf(v)),
    summary: (v) => (isOnceWhen(whenOf(v)) ? dateTimeLabel(Date.parse(whenOf(v))) : whenOf(v)),
    next: (v, armedMs, locale) =>
      whenOf(v) && isValidWhen(whenOf(v))
        ? scheduleRows(
            [{ id: "-", prompt: "", ...(nextScheduleDue({ when: whenOf(v), created: new Date(armedMs).toISOString() }) ?? { at: null, overdue: false }) }],
            undefined,
            locale,
          )[0]!.time
        : null,
    Config: ScheduleConfig,
  },
  ticket: {
    icon: Ticket,
    init: () => ({ kind: "ticket", event: "done" }),
    ok: (v) => v.event === "created" || v.event === "done",
    summary: (v, t) => `${t(`home.cmd.event.${v.event === "created" ? "created" : "done"}`)}${v.persona ? ` (${String(v.persona)})` : ""}`,
    Config: TicketConfig,
  },
};
const ACTION_UI: Record<string, ActionUi> = {
  shell: { icon: Terminal, stepPlaceholder: "home.cmd.stepShellPlaceholder", rows: 3, mono: true },
  prompt: { icon: MessageSquare, stepPlaceholder: "home.cmd.stepPromptPlaceholder", rows: 4, mono: false },
};
const actionTitle = (kind: string, t: T) => t(ACTION_UI[kind] ? `home.cmd.step${kind === "shell" ? "Shell" : "Prompt"}` : "home.cmd.stepShell");
const triggerTitle = (v: Trigger, t: T) =>
  TRIGGER_UI[v.kind] ? t(`home.cmd.trigger.${v.kind}`) : t("home.cmd.trigger.unknown").replace("{kind}", v.kind);
const triggerSummary = (v: Trigger, t: T) => (TRIGGER_UI[v.kind] ? TRIGGER_UI[v.kind]!.summary(v, t) : "");
const firstLineOf = (s: string) => s.trim().split("\n")[0]!.slice(0, 80);
/** 목록 행 - 스케줄은 다음 회차, 나머지는 종류 이름 + 요약이다. */
const triggerRow = (v: Trigger, t: T, locale: Locale, armedMs: number) => {
  const sum = triggerSummary(v, t);
  return TRIGGER_UI[v.kind]?.next?.(v, armedMs, locale) ?? `${triggerTitle(v, t)}${sum ? `: ${sum}` : ""}`;
};

type StepDraft = { key: number; kind: string; body: string };
let stepKey = 0;
const newStep = (kind = "shell", body = ""): StepDraft => ({ key: ++stepKey, kind, body });

const STATE_VARIANT = { success: "secondary", fail: "destructive", skip: "outline" } as const;

/** 노드 줄 - 트리거 카드 1장 + 액션 카드 n장과 연결선. `edit`이 있으면 편집기(고르기 - `+` - 끌기), 없으면 몸통(읽기 전용). */
function FlowLine({
  trigger,
  steps,
  states,
  triggerNote,
  edit,
}: {
  trigger: Trigger;
  steps: StepDraft[];
  states?: CardState[] | null;
  triggerNote?: string | null;
  edit?: {
    sel: "trigger" | number;
    onSel: (s: "trigger" | number) => void;
    onInsert: (at: number) => void;
    onMove: (from: number, to: number) => void;
    triggerInvalid: boolean;
  };
}) {
  const t = useT();
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const connector = (at: number) => (
    <div key={`c${at}`} className="flex flex-col items-center" aria-hidden={!edit}>
      <span className="h-3 w-px bg-border" />
      {edit && (
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          className="rounded-full"
          aria-label={t("home.cmd.insertHere")}
          title={t("home.cmd.insertHere")}
          onClick={() => edit.onInsert(at)}
        >
          <Plus />
        </Button>
      )}
      <span className="h-3 w-px bg-border" />
    </div>
  );
  const card = ({
    icon: Icon,
    label,
    title,
    summary,
    selected,
    invalid,
    state,
    onClick,
    dragProps,
    key,
  }: {
    key?: string;
    icon: LucideIcon;
    label: string;
    title: string;
    summary: string;
    selected?: boolean;
    invalid?: boolean;
    state?: CardState | null;
    onClick?: () => void;
    dragProps?: React.HTMLAttributes<HTMLElement> & { draggable?: boolean };
  }) => {
    const cls = cn(
      "flex w-full items-start gap-2 rounded-md border bg-card p-2 text-left text-sm",
      onClick && "hover:bg-muted/50",
      selected && "border-primary ring-1 ring-primary",
      invalid && "border-destructive",
    );
    const inner = (
      <>
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 grow flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{label}</span>
          <span className="truncate font-medium">{title}</span>
          {summary && <span className="truncate text-xs text-muted-foreground">{summary}</span>}
        </span>
        {invalid && <span className="mt-1 size-2 shrink-0 rounded-full bg-destructive" title={t("home.cmd.invalidTrigger")} role="img" aria-label={t("home.cmd.invalidTrigger")} />}
        {state && <Badge variant={STATE_VARIANT[state]}>{t(`home.cmd.state.${state}`)}</Badge>}
      </>
    );
    return onClick ? (
      <button key={key} type="button" className={cls} aria-pressed={selected} onClick={onClick} {...dragProps}>
        {inner}
      </button>
    ) : (
      <div key={key} className={cls}>{inner}</div>
    );
  };
  const trigUi = TRIGGER_UI[trigger.kind];
  return (
    <div className="flex flex-col items-stretch">
      {card({
        icon: trigUi?.icon ?? CircleHelp,
        label: t("home.cmd.triggerCard"),
        title: triggerTitle(trigger, t),
        summary: triggerNote ?? triggerSummary(trigger, t),
        selected: edit?.sel === "trigger",
        invalid: edit?.triggerInvalid,
        onClick: edit ? () => edit.onSel("trigger") : undefined,
      })}
      {steps.map((s, i) => (
        <div key={s.key} className="flex flex-col items-stretch">
          {connector(i)}
          {card({
            icon: (ACTION_UI[s.kind] ?? ACTION_UI.shell!).icon,
            label: `${t("home.cmd.actionCard")} ${i + 1}`,
            title: actionTitle(s.kind, t),
            summary: firstLineOf(s.body),
            selected: edit?.sel === s.key,
            state: states?.[i] ?? null,
            onClick: edit ? () => edit.onSel(s.key) : undefined,
            dragProps: edit
              ? {
                  draggable: true,
                  onDragStart: (e) => {
                    setDragFrom(i);
                    e.dataTransfer.effectAllowed = "move";
                  },
                  onDragOver: (e) => e.preventDefault(),
                  onDrop: (e) => {
                    e.preventDefault();
                    if (dragFrom !== null) edit.onMove(dragFrom, i);
                    setDragFrom(null);
                  },
                  onDragEnd: () => setDragFrom(null),
                }
              : undefined,
          })}
        </div>
      ))}
      {edit && (
        <>
          {connector(steps.length)}
          <Button type="button" size="xs" variant="outline" className="self-center" onClick={() => edit.onInsert(steps.length)}>
            <Plus /> {t("home.cmd.addAction")}
          </Button>
        </>
      )}
    </div>
  );
}

/** `새 커맨드` / `커맨드 편집` 편집기(§P623 결정 7) - 왼쪽 노드 줄, 오른쪽 고른 카드의 설정 칸. 이름과 환경변수는 머리에 둔다.
 *  편집이면 `entry`가 있고 `저장`이다. 열림은 부모가 들고(FAB도 연다) 닫을 때 초기값으로 되돌린다.
 *  환경변수는 이름만 고른다 - 값은 서버가 `dira_env.py`로 자식 프로세스에 넣는다. */
function CommandDialog({
  project,
  entry,
  open,
  setOpen,
  withTrigger,
  personas,
  onSaved,
}: {
  project: string;
  entry?: Extract<CommandEntry, { editable: true }>;
  open: boolean;
  setOpen: (open: boolean) => void;
  withTrigger?: boolean;
  personas: string[];
  onSaved: (commands: CommandEntry[]) => void;
}) {
  const t = useT();
  const init = () => ({
    name: entry?.spec.name ?? "",
    steps: entry ? entry.spec.steps.map((s) => newStep(s.kind, s.body)) : [newStep()],
    env: entry?.spec.env ?? [],
    trigger: entry?.spec.trigger ?? TRIGGER_UI.manual!.init(),
  });
  const [name, setName] = useState(() => init().name);
  const [steps, setSteps] = useState<StepDraft[]>(() => init().steps);
  const [env, setEnv] = useState<string[]>(() => init().env);
  const [trigger, setTrigger] = useState<Trigger>(() => init().trigger);
  const [sel, setSel] = useState<"trigger" | number>("trigger");
  const [envNames, setEnvNames] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // 초안 자동 채우기(만들기 모드만) - 사람이 손댄 칸은 덮어쓰지 않는다. `reqRef`는 이름이 바뀌면 올라가 늦은 응답을 버린다.
  const touched = useRef({ steps: false, env: false, trigger: false });
  const reqRef = useRef(0);
  const [drafting, setDrafting] = useState(false);
  const [draftFail, setDraftFail] = useState(false);
  const [draftBy, setDraftBy] = useState<string | null>(null);
  const generate = (nm: string) => {
    const id = ++reqRef.current;
    setDrafting(true);
    setDraftFail(false);
    void draftCommandAction(project, nm)
      .catch(() => ({ ok: false as const }))
      .then((r) => {
        if (id !== reqRef.current) return;
        setDrafting(false);
        if (!r.ok) {
          setDraftFail(true);
          setDraftBy(null);
          return;
        }
        const d = r.draft;
        const tc = touched.current;
        if (!tc.steps && d.steps.length > 0) {
          setSteps(d.steps.map((x) => newStep(x.kind, x.body)));
          setSel("trigger");
        }
        if (!tc.env) setEnv(d.env);
        if (!tc.trigger) setTrigger(d.trigger ?? TRIGGER_UI.manual!.init());
        setDraftBy(r.model);
      });
  };
  useEffect(() => {
    if (!open || entry || !name.trim()) return;
    const timer = setTimeout(() => generate(name.trim()), 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- generate는 매 렌더 새 함수지만 name이 바뀔 때만 다시 돈다
  }, [open, entry, name]);

  useEffect(() => {
    reqRef.current++;
    touched.current = { steps: false, env: false, trigger: false };
  }, [open]);

  const reset = () => {
    setDrafting(false);
    setDraftFail(false);
    setDraftBy(null);
    const v = init();
    setName(v.name);
    setSteps(v.steps);
    setEnv(v.env);
    setTrigger(v.trigger);
    setSel("trigger");
    setError(null);
  };
  // 열릴 때 현재 파일 값으로 다시 채운다(렌더 중 조정 - 이펙트에서 setState를 안 부른다).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) reset();
  }
  useEffect(() => {
    if (!open) return;
    let stop = false;
    void listEnvAction(project).then((r) => {
      if (!stop) setEnvNames(r.ok ? r.items.map((i) => i.name) : []);
    });
    return () => {
      stop = true;
    };
  }, [open, project]);

  // `만들기` 잠금(§P623 결정 7) - 이름 + 비지 않은 액션 하나 이상 + 트리거 설정이 성립할 때만 열린다.
  const stepsOk = steps.length > 0 && steps.every((s) => s.body.trim() !== "");
  const triggerOk = TRIGGER_UI[trigger.kind]?.ok(trigger) ?? true;
  const editTrigger = (v: Trigger) => {
    touched.current.trigger = true;
    setTrigger(v);
  };
  const editSteps = (fn: (xs: StepDraft[]) => StepDraft[]) => {
    touched.current.steps = true;
    setSteps(fn);
  };
  const insertAt = (at: number) => {
    const s = newStep();
    editSteps((xs) => [...xs.slice(0, at), s, ...xs.slice(at)]);
    setSel(s.key);
  };
  const cur = typeof sel === "number" ? steps.find((s) => s.key === sel) : undefined;
  const curIdx = cur ? steps.indexOf(cur) : -1;
  const envChoices = [...new Set([...(envNames ?? []), ...env])];
  const TrigCfg = TRIGGER_UI[trigger.kind]?.Config;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {withTrigger && (
        <DialogTrigger render={<Button variant="ghost" size="xs" className="ml-auto text-foreground" />}>
          {t("home.schedule.new")}
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{entry ? t("home.cmd.editTitle") : t("home.schedule.new")}</DialogTitle>
          <DialogDescription>{t("home.cmd.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="command-name">{t("home.cmd.nameLabel")}</Label>
              <Input
                id="command-name"
                autoFocus
                value={name}
                onChange={(e) => {
                  reqRef.current++;
                  setDrafting(false);
                  setName(e.target.value);
                }}
              />
              {!entry && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {drafting && <span>{t("home.cmd.drafting")}</span>}
                  {!drafting && draftFail && <span>{t("home.cmd.draftFail")}</span>}
                  {!drafting && !draftFail && draftBy && <span>{t("home.cmd.draftBy").replace("{model}", draftBy)}</span>}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    disabled={drafting || !name.trim()}
                    onClick={() => generate(name.trim())}
                  >
                    {t("home.cmd.draftRetry")}
                  </Button>
                </div>
              )}
            </div>
            <div className="space-y-2">
              <Label>{t("home.cmd.envLabel")}</Label>
              {envNames !== null && envChoices.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("home.cmd.envNone")}</p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {envChoices.map((n) => (
                    <Button
                      key={n}
                      type="button"
                      size="xs"
                      className="font-mono"
                      variant={env.includes(n) ? "secondary" : "outline"}
                      aria-pressed={env.includes(n)}
                      onClick={() => {
                        touched.current.env = true;
                        setEnv((xs) => (xs.includes(n) ? xs.filter((x) => x !== n) : [...xs, n]));
                      }}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-[18rem_1fr]">
            <FlowLine
              trigger={trigger}
              steps={steps}
              edit={{
                sel,
                onSel: setSel,
                onInsert: insertAt,
                onMove: (from, to) => editSteps((xs) => moveItem(xs, from, to)),
                triggerInvalid: !triggerOk,
              }}
            />
            <div className="min-w-0 space-y-4 rounded-md border p-3">
              {sel === "trigger" ? (
                <>
                  <div className="space-y-2">
                    <Label>{t("home.cmd.kindLabel")}</Label>
                    <Select
                      value={trigger.kind}
                      onValueChange={(k) => {
                        if (k && k !== trigger.kind && TRIGGER_UI[k]) editTrigger(TRIGGER_UI[k]!.init());
                      }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue>{triggerTitle(trigger, t)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {Object.keys(TRIGGER_UI).map((k) => (
                          <SelectItem key={k} value={k}>
                            {t(`home.cmd.trigger.${k}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {TrigCfg ? (
                    <TrigCfg key={trigger.kind} value={trigger} onChange={editTrigger} personas={personas} />
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">{t("home.cmd.unknownNote")}</p>
                      <pre className="whitespace-pre-wrap break-words rounded-md border p-2 font-mono text-xs">
                        {`# trigger: ${trigger.kind}${trigger.raw ? ` ${trigger.raw}` : ""}`}
                      </pre>
                    </>
                  )}
                </>
              ) : cur ? (
                <>
                  <div className="space-y-2">
                    <Label>{t("home.cmd.kindLabel")}</Label>
                    <Select value={cur.kind} onValueChange={(k) => k && editSteps((xs) => xs.map((x) => (x.key === cur.key ? { ...x, kind: k } : x)))}>
                      <SelectTrigger className="w-full">
                        <SelectValue>{actionTitle(cur.kind, t)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {Object.keys(ACTION_UI).map((k) => (
                          <SelectItem key={k} value={k}>
                            {actionTitle(k, t)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Textarea
                    rows={(ACTION_UI[cur.kind] ?? ACTION_UI.shell!).rows}
                    className={(ACTION_UI[cur.kind] ?? ACTION_UI.shell!).mono ? "font-mono" : undefined}
                    aria-label={`${t("home.cmd.actionCard")} ${curIdx + 1}`}
                    placeholder={t((ACTION_UI[cur.kind] ?? ACTION_UI.shell!).stepPlaceholder)}
                    value={cur.body}
                    onChange={(e) => editSteps((xs) => xs.map((x) => (x.key === cur.key ? { ...x, body: e.target.value } : x)))}
                  />
                  <div className="flex gap-1">
                    <Button type="button" size="xs" variant="ghost" disabled={curIdx === 0} onClick={() => editSteps((xs) => moveItem(xs, curIdx, curIdx - 1))}>
                      {t("home.cmd.moveUp")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={curIdx === steps.length - 1}
                      onClick={() => editSteps((xs) => moveItem(xs, curIdx, curIdx + 1))}
                    >
                      {t("home.cmd.moveDown")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="ml-auto"
                      disabled={steps.length === 1}
                      onClick={() => {
                        editSteps((xs) => xs.filter((x) => x.key !== cur.key));
                        setSel("trigger");
                      }}
                    >
                      {t("home.cmd.removeStep")}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{t("home.cmd.saveFailTitle")}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
          <Button
            disabled={pending || !name.trim() || !stepsOk || !triggerOk}
            onClick={() =>
              start(async () => {
                const spec: CommandSpec = {
                  name: name.trim(),
                  steps: steps.map((s) => ({ kind: s.kind, body: s.body })),
                  env,
                  trigger,
                };
                const r = entry
                  ? await updateCommandAction(project, entry.id, spec)
                  : await createCommandAction(project, spec);
                if (!r.ok) {
                  setError(r.error);
                  return;
                }
                onSaved(r.commands);
                setOpen(false);
              })
            }
          >
            {pending ? t("common.creating") : entry ? t("home.cmd.save") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 좌측 `커맨드` 표면의 행들(결정 5) - 행 하나가 커맨드 하나이고 이름과 스케줄 요약이 보인다. */
function CommandRows({
  commands,
  selected,
  onPick,
}: {
  commands: CommandEntry[];
  selected: string | null;
  onPick: (id: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [openedMs] = useState(() => Date.now());
  return (
    <SidebarMenu aria-label={t("home.schedulesLabel")}>
      {commands.map((c) => {
        const spec = c.editable ? c.spec : null;
        const time = spec ? triggerRow(spec.trigger ?? { kind: "manual" }, t, locale, openedMs) : t("home.cmd.notEditable");
        return (
          <SidebarMenuItem key={c.id}>
            <SidebarMenuButton
              className={cn(ROW, "items-start")}
              isActive={c.id === selected}
              aria-current={c.id === selected ? "true" : undefined}
              onClick={() => onPick(c.id)}
            >
              <div className="flex min-w-0 grow flex-col gap-0.5">
                <span className="min-w-0 truncate text-sm" title={spec?.name ?? c.id}>
                  {spec?.name ?? c.id}
                </span>
                <span className={SCHEDULE_TIME}>{time}</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

/** `steps`(`commands/<id>.steps`에 적힌 단계 번호)와 `trigger`(발화 때의 트리거 값 한 줄)는 P623-2가 채운다. 없으면 빈 상태다. */
type LastRun = Awaited<ReturnType<typeof lastCommandRunAction>>;

/** 우측 몸통(결정 5) - 단계, 환경변수 이름, 스케줄, 마지막 예약 실행(시각, 종료 코드, 출력 끝 200줄)과
 *  `실행` `편집` `삭제`. 삭제는 확인 다이얼로그를 거쳐 파일을 지운다. 마지막 실행은 5초마다 다시 읽는다. */
function CommandPane({
  project,
  entry,
  runError,
  personas,
  onRun,
  onChange,
}: {
  project: string;
  entry: CommandEntry | null;
  runError: string | null;
  personas: string[];
  onRun: (id: string) => void;
  onChange: (commands: CommandEntry[]) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [last, setLast] = useState<LastRun>(null);
  const [openedMs] = useState(() => Date.now());
  const [editOpen, setEditOpen] = useState(false);
  const [pending, start] = useTransition();
  const id = entry?.id ?? null;
  useEffect(() => {
    if (!id) return;
    let stop = false;
    const load = () =>
      void lastCommandRunAction(project, id).then((r) => {
        if (!stop) setLast(r);
      });
    load();
    const timer = setInterval(load, 5000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [project, id]);
  if (!entry)
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center pl-8 pr-6 pb-6 pt-2">
        <EmptyState text={t("home.cmd.pick")} />
      </div>
    );
  const spec = entry.editable ? entry.spec : null;
  // 창의 시작은 서버가 기록한 armed 시각이다(결정 9). 값이 바뀌어 아직 다시 기록되기 전이면 지금이다.
  const trig: Trigger = spec?.trigger ?? { kind: "manual" };
  const armedHit = last?.armedMs != null && (last.armedWhen === null || last.armedWhen.endsWith(String(trig.when ?? "\0")));
  const nextLabel = TRIGGER_UI[trig.kind]?.next?.(trig, armedHit ? last!.armedMs! : openedMs, locale) ?? null;
  const flowSteps = (spec?.steps ?? []).map((s, i) => ({ key: i, ...s }));
  const states = last?.at && last.cards.length ? last.cards : null;
  const fired = last?.at ? `${t("home.cmd.firedAt")} ${dateTimeLabel(Date.parse(last.at))}${last.label ? ` - ${last.label}` : ""}` : null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto pl-8 pr-6 pb-6 pt-2">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 grow truncate text-sm font-medium">{spec?.name ?? entry.id}</h2>
        {!entry.editable && <Badge variant="outline">{t("home.cmd.notEditable")}</Badge>}
        <Button size="sm" onClick={() => onRun(entry.id)}>
          {t("home.cmd.run")}
        </Button>
        {entry.editable && (
          <>
            <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
              {t("home.cmd.edit")}
            </Button>
            <CommandDialog project={project} entry={entry} personas={personas} open={editOpen} setOpen={setEditOpen} onSaved={onChange} />
          </>
        )}
        <AlertDialog>
          <AlertDialogTrigger render={<Button size="sm" variant="outline" />}>{t("home.cmd.deleteTrigger")}</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("home.cmd.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {spec?.name ?? entry.id}
                <br />
                {t("home.cmd.deleteNote")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await deleteCommandAction(project, entry.id);
                    if (r.ok) onChange(r.commands);
                  })
                }
              >
                {t("home.schedule.deleteConfirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {last?.halted && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <span className="grow">{t("home.cmd.halted")}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await resumeCommandAction(project, entry.id);
                if (r.ok) setLast((l) => (l ? { ...l, halted: null } : l));
              })
            }
          >
            {t("home.cmd.resume")}
          </Button>
        </div>
      )}
      {runError && (
        <Alert variant="destructive">
          <AlertTitle>{t("home.cmd.runFailTitle")}</AlertTitle>
          <AlertDescription>{runError}</AlertDescription>
        </Alert>
      )}
      {spec && (
        <>
          <section className="max-w-md space-y-1">
            <h3 className="text-xs text-muted-foreground">{t("home.cmd.stepsLabel")}</h3>
            <FlowLine trigger={trig} steps={flowSteps} states={states} triggerNote={fired ?? undefined} />
          </section>
          <section className="space-y-1">
            <h3 className="text-xs text-muted-foreground">{t("home.cmd.envLabel")}</h3>
            <div className="flex flex-wrap gap-1">
              {spec.env.length === 0 ? (
                <span className="text-sm text-muted-foreground">-</span>
              ) : (
                spec.env.map((n) => (
                  <Badge key={n} variant="outline" className="font-mono">
                    {n}
                  </Badge>
                ))
              )}
            </div>
          </section>
        </>
      )}
      {nextLabel && (
        <section className="space-y-1">
          <h3 className="text-xs text-muted-foreground">{t("home.cmd.scheduleLabel")}</h3>
          <p className="text-sm">{nextLabel}</p>
        </section>
      )}
      {last?.at && (
        <section className="space-y-1">
          <h3 className="text-xs text-muted-foreground">{t("home.cmd.lastRun")}</h3>
          {last?.at ? (
            <>
              <p className="text-sm tabular-nums">
                {dateTimeLabel(Date.parse(last.at))} - {t("home.cmd.exitCode")}{" "}
                {last.code === null ? t("home.cmd.running") : last.code}
              </p>
              <pre className="max-h-80 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap break-words">
                {last.log || t("home.cmd.logEmpty")}
              </pre>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("home.cmd.neverRun")}</p>
          )}
        </section>
      )}
    </div>
  );
}
