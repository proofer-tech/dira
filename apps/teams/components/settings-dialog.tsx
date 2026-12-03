"use client";

/** `설정` 다이얼로그 — 두 셸(`/` · `/p/<project>`)이 헤더 **우측 끝**에 같이 갖는 앱 액션
 *  (DESIGN.md §0-4 자리 표 · §비주얼 §4). 라우트가 아니다.
 *
 *  섹션은 **인증 · 키설정 · 사용 통계 셋**이다(§0-4 · §0-6 · §0-11). 그릇 이름이 `인증`이 아니라
 *  `설정`인 이유가 "다음 항목이 올 때 자리를 또 옮기지 않는다"였고 키설정이 그 다음, 사용 통계가
 *  그 다음이다 — 섹션이 하나 늘 뿐 자리도 라우트도 다이얼로그 폭도 안 바뀐다.
 *
 *  인증 층은 셋이다: ①상태 · ②`claude setup-token`을 GUI가 몬다 · ③직접 넣기.
 *  **③은 ②가 된 뒤에도 남는다** — 남의 TUI를 긁는 일이라 깨질 수 있고, 깨지면 여기가 바닥이다.
 *
 *  진입점 둘(헤더 버튼 · 셸 알림 종 ① 항목의 CTA)은 **이 컴포넌트를 두 번 쓴다.** 전역 상태도
 *  URL 파라미터도 만들지 않는다 — 동시에 열릴 수 없고, 상태는 어느 쪽이든 서버가 준 같은
 *  props에서 온다(§0-4). 트리거를 JSX로 받지 않고 두 값 중 하나로 받는 이유는 부르는 쪽이
 *  **서버 컴포넌트**라서다: 넘길 수 있는 것은 값이고, 모양은 두 가지뿐이다. */
import { keyUrl } from "@/lib/key-url";
import { openProjectRows } from "@/lib/guest";
import { CopyCommand } from "@/components/copy-command";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  CirclePlay,
  Circle as CircleIcon,
  Clock,
  Pencil,
  Power,
  RotateCcw,
  Settings,
  Trash2,
  TriangleAlert,
  Unlink,
} from "lucide-react";
import {
  captureEngineProfileAction,
  changeEnvAction,
  listEnvAction,
  deleteEngineProfileAction,
  deleteTokenAction,
  readAnalyticsAction,
  createPreregAction,
  createStaticTokenAction,
  decideMcpAction,
  readMcpAction,
  readRemoteAction,
  readHostingAction,
  readProjectHostingAction,
  setProjectHostingAction,
  setGuestScopeAction,
  revokeGrantAction,
  setRemoteAction,
  emaAction,
  readEmergencyStopAction,
  enableEmergencyStopAction,
  disableEmergencyStopAction,
  readAutonomyAction,
  readEngineProfileRowsAction,
  readIntegrationBranchAction,
  readSlimAction,
  setSlimAction,
  readMultiplayAction,
  readMultitokenAction,
  readTokenRowsAction,
  readWebhookAction,
  readWorkersPanelAction,
  renameProjectAction,
  resetKeymapAction,
  resolveProjectAction,
  saveIntegrationBranchAction,
  saveSessionLimitAction,
  previewSelfishAction,
  readSelfishPanelAction,
  saveSelfishSettingsAction,
  startSelfishAction,
  stopSelfishAction,
  saveTokenAction,
  sendSetupCodeAction,
  setActiveEngineProfileAction,
  setAnalyticsAction,
  setAutonomyAction,
  setAutopilotAction,
  setBindingAction,
  setEngineProfileEnabledAction,
  setEngineProfileLabelAction,
  setLanguageAction,
  setMultiplayAction,
  setMultitokenAction,
  setTokenEnabledAction,
  setTokenLabelAction,
  setWebhookAction,
  startSetupAction,
  pollSetupAction,
  stopSetupAction,
  setActiveTokenAction,
  testWebhookAction,
  unregisterProjectAction,
  type ResolvedView,
} from "@/app/actions";
import type {
  OtherEngine,
  OtherEngineAuth,
  ProfileEngine,
  ProfileRow,
  SetupState,
  TokenRow,
  TokenStatus,
} from "@/lib/auth";
import { useHotkey, useKeymap } from "@/components/keymap-provider";
import { useLocale, useT } from "@/components/language-provider";
import Link from "@/components/link";
import { OntologyImport, OntologyLocationEditor } from "@/components/ontology-ui";
import { ConfigTable, OntologyMetricsField, OntologyMigration } from "@/components/projects-ui";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import type { Locale } from "@/lib/i18n";
import type { Autonomy, AutonomyLevel } from "@/lib/projects";
import type { SlimView } from "@/lib/slim";
import { VercelEnvLine } from "@/components/vercel-env-line";
import { codeAfterList, rowMarkKey, type EnvErrorCode, type EnvItem, type VercelMeta, type VercelOnlyItem } from "@/lib/project-env";
import { saveFailure } from "@/lib/selfish-mode";
import { DEFAULT_KEYMAP, MODIFIER_KEYS, actionName, formatCombo, type ActionId } from "@/lib/keymap";
import { wrap } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  EMPTY_WORKERS_FILTERS,
  filteredGroups,
  type SessionCapProjectRow,
  type WorkersFilters,
  type WorkersPanelSessionCap,
  type WorkersPanelView,
} from "@/lib/workers-panel";
import type { WorkerStatus } from "@/lib/workers";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** §0-17 트리 — `claude` + §4-3 카탈로그의 나머지 엔진(`OtherEngine`) + §0-16 다섯째 `language`.
 *  순서가 §45 ③ 트리 그림·검색 인덱스의 순서다. 노드 목록을 여기서 다시 적지 않는다 —
 *  카탈로그(`OtherEngine`)가 늘면 이 유니온도 트리도 저절로 는다. */
/** `multiplay` — §0-18 §자리의 숨은 여섯째 노드. 트리에는 안 뜬다(사이드바에 항목이 없다),
 *  검색으로만 닿는다. 잠금 밖으로 나온 뒤로는 조건 없이 존재한다(§0-18 §기본값이 된다). */
/** `workers` — 열째 노드(§4-16 결정 5, 티켓 `757c4d04`). 그 티켓이 트리 줄과 패널을 낸다 —
 *  이 유니온에 이름만 먼저 얹는 것은 §4-16 결정 6(이 파일이 아니라 프로젝트 워커 표의 `공통`
 *  배지)이 이 노드로 여는 문을 열어야 해서다(`openWorkerSettingsNode` 아래). */
/** `project` — §설정이 프로젝트와 공통으로 갈린다 결정 1의 첫 그룹 노드. `SettingsDialog`이
 *  `project` prop을 받은 자리에서만 존재한다(아래 §트리 §첫 그룹) — 트리에 노드가 없으면
 *  `activeNode`가 이 값이 될 길이 없다. */
type SettingsNode =
  | "claude"
  | OtherEngine
  | "keymap"
  | "stats"
  | "mcp"
  | "hosting"
  | "language"
  | "autonomy"
  | "webhook"
  | "multiplay"
  | "workers"
  | "project";

/** 다른 화면(프로젝트 워커 표의 `공통` 배지, §4-16 결정 6)이 이 다이얼로그를 `workers` 노드로
 *  연다. **아이콘 트리거 인스턴스만 듣는다** — 두 셸 어디서나 하나뿐인 헤더 버튼이 기준이다
 *  (`⌘;`가 icon만 듣는 것과 같은 이유, 위 주석 참조). 전역 상태·URL 파라미터를 새로 만들지
 *  않는다는 §0-4 원칙은 그대로다 — DOM 이벤트 하나로 판을 넘긴다(새 커스텀 컴포넌트 0). */
const OPEN_WORKERS_NODE_EVENT = "dira:settings-open-workers";
/** 시스템 알림 `MCP 연결 요청`을 누르면 데스크톱 main이 이 이벤트를 보내 설정 `MCP` 절을 연다(P584-5). */
const OPEN_MCP_NODE_EVENT = "dira:settings-open-mcp";
export function openWorkerSettingsNode(opts?: { advanced?: boolean }) {
  window.dispatchEvent(new CustomEvent(OPEN_WORKERS_NODE_EVENT, { detail: { advanced: !!opts?.advanced } }));
}

/** §0-15 §검색 레지스트리 한 줄 — `{트리 경로, 항목 이름, 이동 대상}`. `crumbs`가 빈 문자열이면
 *  결과 줄은 `name` 하나만 그린다(트리 노드 이름 자신 — §45 ⑤ 예시의 `키설정`). `anchor`는
 *  `data-setting="<anchor>"`를 짚는 문자열 하나다(§45 ⑥ §자리). */
type SearchEntry = { node: SettingsNode; crumbs: string; name: string; anchor: string; alias?: string };

/** 머신당 하나뿐인 Claude 장기 토큰의 자리와 저장 시각. 프로젝트마다 있지 않다(§0-4). */
export type AuthView = {
  path: string;
  savedAt: string | null;
  /** 층 ⓪ 준비물 — `claude` 실행파일을 찾은 절대경로, 없으면 `null`. 판정은 서버의
   *  `findClaude()`고 층 ②가 실제로 모는 값과 같다(§0-4 ⓪). */
  cli: string | null;
  /** claude 엔진 워커가 어딘가에 있는가 — **끄는 쪽에 증거가 필요하다**(§0-4). 등록된 프로젝트를
   *  전부 읽었고 그 전부에서 claude가 0일 때만 `false`고, 그때만 `인증 필요`가 안 뜬다.
   *  못 읽은 프로젝트·프로젝트 0건은 판정 불가라 `true`다. 판정은 부르는 쪽(서버)이 한다. */
  claudeUsed: boolean;
  /** §4-3 카탈로그의 claude 아닌 나머지 — 상태 층뿐이다(§0-4 §개정 `b0966e66`).
   *  claude 블록은 이 필드가 있든 없든 한 줄도 안 갈린다. */
  otherEngines: OtherEngineAuth[];
};

/** §0-6 섹션의 층 셋 — ①목록 ②캡처 ③되돌리기. 값은 전부 `DEFAULT_KEYMAP`·props에서 오고
 *  **이 파일에 키 문자열이 없다**(표기는 `formatCombo` 하나가 그린다). */
function KeymapSection({ className }: { className?: string }) {
  // 루트 레이아웃이 읽어 내린 값이다(§0-6 배선) — 다이얼로그가 열릴 때 이미 손에 있다
  const keymap = useKeymap();
  const router = useRouter();
  const t = useT();
  const locale = useLocale();
  const name = (id: ActionId) => actionName(locale, id);
  // 캡처 중인 줄. `null`이면 목록이다 — 한 번에 하나만 잡는다(§비주얼 §22)
  const [capturing, setCapturing] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const changed = DEFAULT_KEYMAP.filter((a) => keymap.bindings[a.id] !== a.combo);
  const busy = capturing !== null || pending;

  const stop = () => {
    setCapturing(null);
    setRejected(null);
  };
  const reset = (id?: string) =>
    start(async () => {
      await resetKeymapAction(id);
      router.refresh();
    });

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="keymap" className="text-sm font-medium">
        {t("settings.tree.keymap")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("settings.keymap.description")}</p>

      {/* 깨진 파일만 `Alert`다 — 원문 블록이 있는 쪽이 여기고, 줄 단위 거절은 보조 줄이다
          (§비주얼 §22 ③). 조용히 기본값으로 돌아가면 사람은 자기 키가 왜 안 듣는지 모른다 */}
      {keymap.broken && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>{t("settings.keymap.brokenTitle")}</AlertTitle>
          <AlertDescription className="grid gap-1">
            <span className="font-mono text-xs break-all">{keymap.error}</span>
            <span className="font-mono text-xs break-all">{keymap.path}</span>
            <span>{t("settings.keymap.brokenHint")}</span>
          </AlertDescription>
        </Alert>
      )}

      {/* 격자는 **목록이 갖고 줄은 빌린다**(§비주얼 §22 ①). 줄마다 `flex ml-auto`로 밀면
          여덟 줄이 서로를 몰라 키가 각자 다른 x에 뜬다 — `auto` 트랙이 여덟 줄의 최대폭이다 */}
      <ul className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-3">
        {DEFAULT_KEYMAP.map((a) => {
          const combo = keymap.bindings[a.id];
          const active = capturing === a.id;
          return (
            <li
              key={a.id}
              data-setting={a.id}
              className={cn("col-span-4 grid grid-cols-subgrid items-center", !active && "h-9")}
            >
              <span className="min-w-0 truncate text-sm">{name(a.id)}</span>
              {active ? (
                <>
                  {/* `<input>`이 아닌 이유: 캐럿·IME·자동완성이 전부 딸려 오고 그중 무엇도
                      이 상자가 원하는 것이 아니다. 값은 `input.tsx`의 포커스 상태를 빌린 것 */}
                  <button
                    type="button"
                    autoFocus
                    className="col-span-3 h-8 w-full rounded-lg border border-ring px-2.5 text-left text-sm text-muted-foreground ring-3 ring-ring/50 outline-none"
                    onBlur={stop}
                    onKeyDown={(e) => {
                      // **`stopPropagation`이 이 기능의 전제다.** 없으면 `Esc`가 캡처를 끄면서
                      // 다이얼로그까지 닫고, 전역 핸들러(`⌘K` 등)가 지정하려는 키를 같이 먹는다.
                      // `preventDefault`는 `Space`·`Enter`가 버튼 click으로 새는 것을 막는다
                      e.preventDefault();
                      e.stopPropagation();
                      if (pending) return;
                      const ne = e.nativeEvent;
                      if (ne.isComposing) return; // 한글 조합 중의 key는 누른 글자가 아니다
                      if (e.key === "Escape") return stop(); // 취소다. 지정 대상이 아니다
                      // ⌘를 먼저 누르는 사이 거절이 번쩍이지 않는다 — 아직 누르는 중이다
                      if (MODIFIER_KEYS.has(e.key)) return;
                      start(async () => {
                        // 조합 문자열은 **서버가** 만든다(`comboOf`) — 여기서 조립해 보내면
                        // 액션이 받는 것이 임의 문자열이 된다
                        const r = await setBindingAction(a.id, {
                          key: ne.key,
                          metaKey: ne.metaKey,
                          ctrlKey: ne.ctrlKey,
                          altKey: ne.altKey,
                          shiftKey: ne.shiftKey,
                        });
                        if (r.error) return setRejected(r.error);
                        // 큐가 아니라 머신 설정이 바뀌었다 — 다시 그릴 것은 루트 레이아웃이다
                        router.refresh();
                        stop();
                      });
                    }}
                  >
                    {pending ? t("common.saving") : t("settings.keymap.capturePrompt")}
                  </button>
                  {/* 거절은 **보조 줄 그 자리**에 뜬다 — 줄이 하나 더 생기지 않으므로 아래
                      일곱 줄이 안 밀린다. 아이콘이 붙는 이유는 색만으로 뜻을 전하지 않기 위해서다 */}
                  {rejected ? (
                    <p
                      role="alert"
                      className="col-span-4 flex items-center gap-1 pb-1 text-xs text-destructive"
                    >
                      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                      {rejected} {t("settings.keymap.captureRejectedSuffix")} <Kbd>Esc</Kbd>{" "}
                      {t("settings.keymap.captureCancelSuffix")}
                    </p>
                  ) : (
                    <p className="col-span-4 pb-1 text-xs text-muted-foreground">
                      {t("settings.keymap.captureHint")}{" "}
                      <Kbd>Esc</Kbd> {t("settings.keymap.captureCancelSuffix")}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <Kbd className="justify-self-start">{formatCombo(combo)}</Kbd>
                  {/* 트랙은 **항상 자리를 차지한다**(`invisible`) — `hidden`으로 지우면 폭이
                      0↔28px로 흔들리고, 사람 눈이 정확히 거기 있는 순간 키 열이 미끄러진다 */}
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={wrap(
                            t("settings.keymap.resetActionPrefix"),
                            name(a.id),
                            t("settings.keymap.resetActionSuffix"),
                          )}
                          className={combo === a.combo ? "invisible" : undefined}
                          disabled={busy}
                          onClick={() => reset(a.id)}
                        >
                          <RotateCcw aria-hidden />
                        </Button>
                      }
                    />
                    <TooltipContent>
                      {t("settings.keymap.resetTooltipPrefix")} {formatCombo(a.combo)}
                      {t("settings.keymap.resetTooltipSuffix")}
                    </TooltipContent>
                  </Tooltip>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setCapturing(a.id)}
                  >
                    {t("settings.keymap.change")}
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>

      {/* 바꾼 것이 하나라도 있을 때만 뜬다 — 늘 떠 있는 되돌리기는 누를 일이 없는 동안
          층 하나를 차지한다(§비주얼 §22 ③층) */}
      {changed.length > 0 && (
        <div data-setting="keymap.resetAll" className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => reset()}>
            {t("settings.keymap.resetAll")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** §0-11 §끄는 자리 — 층은 둘이다: ①지금 보내는지 한 줄 ②끄기/켜기 버튼 하나.
 *
 *  **`switch`도 `checkbox`도 설치하지 않는다**(§비주얼 §5의 이 판정 문단). 켜짐/꺼짐 둘뿐인
 *  상태는 라벨이 바뀌는 버튼 하나가 이미 알려 준다 — 위 인증 섹션의 버튼들과 같은 벌이다.
 *
 *  값은 **다이얼로그가 열릴 때** 읽는다(닫히면 이 컴포넌트가 unmount된다). 서버 프롭으로 안
 *  내리는 이유는 `readAnalyticsAction`의 주석에 있다. */
function AnalyticsSection({ className }: { className?: string }) {
  const [view, setView] = useState<{ configured: boolean; enabled: boolean } | null>(null);
  const [pending, start] = useTransition();
  const t = useT();

  useEffect(() => {
    void readAnalyticsAction().then(setView);
  }, []);

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="stats" className="text-sm font-medium">
        {t("settings.tree.stats")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("settings.stats.description")}</p>

      {/* 파일을 읽어 오기 전에는 층 둘 다 안 그린다 — 기본값을 먼저 그리면 껐던 사람에게
          `보내는 중입니다`가 한 번 번쩍인다(그 한 줄이 이 섹션의 유일한 사실이다) */}
      {view && (
        <div className="flex items-center justify-between gap-4">
          {/* ① 자격값이 없으면 켜짐/꺼짐과 무관하게 아무것도 안 나간다 — 그렇게 알려 준다 */}
          <p data-setting="stats.status" className="text-sm">
            {!view.configured
              ? t("settings.stats.notConfigured")
              : view.enabled
                ? t("settings.stats.sending")
                : t("settings.stats.disabled")}
          </p>
          {/* ② 안 보내는 빌드에는 버튼이 없다 — 거기 선 `끄기`는 켜져 있다는 거짓말이다.
              끌 것이 없는 자리에 끄는 버튼을 두지 않는다(위 한 줄이 이미 전부를 적었다) */}
          {view.configured && (
            <Button
              variant="outline"
              size="sm"
              data-setting="stats.toggle"
              disabled={pending}
              onClick={() => start(async () => setView(await setAnalyticsAction(!view.enabled)))}
            >
              {pending ? t("common.saving") : view.enabled ? t("settings.stats.turnOff") : t("settings.stats.turnOn")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** 승인 카드 하나. P584 MCP 카드와 P585 손님 카드(`kind: "guest"`)를 같이 그린다 - 손님 카드만 이름 고치기와 범위 고르기가 붙는다. */
function ApproveCard({ c, onDone }: { c: { id: string; clientName: string; host: string; confirm: string; kind: "mcp" | "guest" | "ema_setup"; project: string }; onDone: () => void }) {
  const t = useT();
  const [name, setName] = useState(c.clientName);
  const [scope, setScope] = useState<"view" | "edit">("view");
  const guest = c.kind === "guest";
  return (
    <div data-setting={guest ? "guest.approve" : "mcp.approve"} className="space-y-2 rounded-md border border-primary/40 bg-muted/50 p-3">
      <p className="text-sm font-medium">
        {guest ? `${t("settings.guest.approve.title")} - ${c.clientName} (${c.confirm})` : t(c.kind === "ema_setup" ? "settings.mcp.approve.ema.title" : "settings.mcp.approve.title")}
      </p>
      {guest ? (
        <>
          <p className="text-sm">
            {t("settings.guest.approve.project")}: {c.project}
          </p>
          <input
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            aria-label={t("settings.guest.approve.name")}
            className="h-8 w-full rounded-md border bg-background px-2 text-sm"
          />
          <div role="radiogroup" aria-labelledby={`scope-${c.id}`} className="flex items-center gap-4 text-sm">
            <span id={`scope-${c.id}`} className="text-muted-foreground">{t("settings.hosting.scopeLabel")}</span>
            {(["view", "edit"] as const).map((v) => (
              <label key={v} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name={`scope-${c.id}`}
                  data-scope={v}
                  checked={scope === v}
                  onChange={() => setScope(v)}
                  className="size-4 accent-primary"
                />
                {t(`settings.hosting.scope.${v}`)}
              </label>
            ))}
          </div>
          {scope === "edit" && <p data-setting="guest.approve.warn" className="text-xs text-destructive">{t("settings.guest.approve.editWarn")}</p>}
        </>
      ) : (
        <>
          {c.kind === "ema_setup" && <p className="text-sm">{t("settings.mcp.approve.ema.body")}</p>}
          <p className="text-sm">
            {c.clientName}
            {c.host && <span className="text-muted-foreground"> ({c.host})</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("settings.mcp.approve.confirm")}: <code className="font-mono text-base text-foreground">{c.confirm}</code>
          </p>
        </>
      )}
      <div className="flex gap-2 border-t pt-3">
        <Button size="sm" disabled={guest && !name.trim()} onClick={() => void decideMcpAction(c.id, "approve", guest ? { name, scope } : undefined).then(onDone)}>
          {t("settings.mcp.approve.accept")}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void decideMcpAction(c.id, "deny").then(onDone)}>
          {t("settings.mcp.approve.deny")}
        </Button>
      </div>
    </div>
  );
}

/** P605-4 `Claude 자동 연결` 소절: 발급자 한 줄과 허용 이메일 목록. 모든 변경은 `emaAction` 한 길로 `ema.json`에 간다. */
function EmaSection({ ema, refresh }: { ema: { issuer: string; emails: string[] }; refresh: () => void }) {
  const t = useT();
  const [issuer, setIssuer] = useState("");
  const [email, setEmail] = useState("");
  const [bad, setBad] = useState(false);
  const run = (op: "issuer" | "add" | "remove", v: string, after?: () => void) =>
    void emaAction(op, v).then((ok) => { setBad(!ok && op === "issuer"); if (ok) after?.(); refresh(); });
  const input = "h-8 grow rounded-md border bg-background px-2 text-sm";
  return (
    <div className="space-y-2" data-setting="mcp.ema">
      <p className="text-sm font-medium">{t("settings.mcp.ema.title")}</p>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span data-setting="mcp.ema.issuer" className="break-all">{ema.issuer || t("settings.mcp.ema.none")}</span>
        {ema.issuer && <Button size="sm" variant="outline" onClick={() => run("issuer", "")}>{t("settings.mcp.ema.clear")}</Button>}
      </div>
      <div className="flex gap-2">
        <input value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder={t("settings.mcp.ema.issuer")} aria-label={t("settings.mcp.ema.issuer")} className={input} />
        <Button size="sm" variant="outline" disabled={!issuer.trim()} onClick={() => run("issuer", issuer, () => setIssuer(""))}>{t("settings.mcp.ema.save")}</Button>
      </div>
      {bad && <p className="text-xs text-destructive">{t("settings.mcp.ema.invalid")}</p>}
      <p className="text-xs text-muted-foreground">{t("settings.mcp.ema.emails")}</p>
      {ema.emails.length === 0 && <p className="text-xs text-muted-foreground">{t("settings.mcp.ema.emailsEmpty")}</p>}
      {ema.emails.map((e) => (
        <div key={e} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm">
          <span className="break-all">{e}</span>
          <Button size="sm" variant="outline" onClick={() => run("remove", e)}>{t("settings.mcp.ema.remove")}</Button>
        </div>
      ))}
      <div className="flex gap-2">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("settings.mcp.ema.emails")} aria-label={t("settings.mcp.ema.emails")} className={input} />
        <Button size="sm" variant="outline" disabled={!email.trim()} onClick={() => run("add", email, () => setEmail(""))}>{t("settings.mcp.ema.add")}</Button>
      </div>
    </div>
  );
}

/** P586 공통 `호스팅` 노드 - 열린 프로젝트 목록(이름 - 손님 수 - 링크 복사 - `관리`). 스위치는 프로젝트 설정에 있다. 3초마다 다시 읽는다. */
function HostingSection({ className, currentProject, onManage }: { className?: string; currentProject?: string; onManage: () => void }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof readHostingAction>> | null>(null);
  const t = useT();
  const refresh = () => void readHostingAction().then(setView).catch(() => {});
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, []);
  const rows = view ? openProjectRows(view) : [];
  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="hosting" className="text-sm font-medium">
        {t("settings.tree.hosting")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("settings.hosting.openEach")}</p>
      {view && rows.length === 0 && <p className="text-xs text-muted-foreground" data-setting="hosting.empty">{t("settings.hosting.noneOpen")}</p>}
      {rows.map((r) => (
        <div key={r.id} data-setting="hosting.open" className="space-y-1 rounded-md border px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm">
              {r.name} <span className="text-xs text-muted-foreground">{t("settings.hosting.guests")} {r.guests}</span>
            </p>
            {/* ponytail: 설정 다이얼로그는 지금 보는 프로젝트 노드 하나만 가진다. 다른 프로젝트 `관리`는 그 프로젝트를 열어야 한다 */}
            {r.id === currentProject && (
              <Button type="button" size="sm" variant="outline" onClick={onManage}>
                {t("settings.hosting.manage")}
              </Button>
            )}
          </div>
          {r.link && <CopyCommand cmd={r.link} />}
        </div>
      ))}
    </section>
  );
}

/** P586 프로젝트 노드 `호스팅` 절 - 스위치 - 링크 - 이 프로젝트 승인 카드 - 이 프로젝트 손님 목록. 프로젝트별 필터는 서버(`readProjectHostingAction`)가 한다. */
function ProjectHostingField({ projectId, open }: { projectId: string; open: boolean }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof readProjectHostingAction>> | null>(null);
  const [failed, setFailed] = useState(false);
  const t = useT();
  const refresh = useCallback(() => void readProjectHostingAction(projectId).then(setView).catch(() => {}), [projectId]);
  useEffect(() => {
    if (!open) return;
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [open, refresh]);
  const toggle = async () => {
    if (!view) return;
    setFailed(false);
    const ok = await setProjectHostingAction(projectId, !view.open);
    setFailed(!ok);
    refresh();
  };
  return (
    <div data-setting="project.hosting" className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">{t("settings.tree.hosting")}</h3>
      {view && (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("settings.hosting.openProject")}</p>
            <ToggleSwitch
              checked={view.open}
              label={t("settings.hosting.openProject")}
              data-setting="project.hosting.switch"
              onClick={() => void toggle()}
            />
          </div>
          {failed && <p className="text-xs text-destructive">{t("settings.hosting.failed")}</p>}
          {view.open && !view.link && <p className="text-xs">{t("settings.hosting.starting")}</p>}
          {view.link && <CopyCommand cmd={view.link} />}
          {view.pending.map((c) => <ApproveCard key={c.id} c={c} onDone={refresh} />)}
          <div className="space-y-2" data-setting="project.hosting.guests">
            <p className="text-sm font-medium">{t("settings.hosting.guests")}</p>
            {view.guests.length === 0 && <p className="text-xs text-muted-foreground">{t("settings.hosting.noGuestsYet")}</p>}
            {view.guests.map((g) => (
              <div key={g.grantId} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                <div className="text-xs">
                  <p className="text-sm">{g.guest?.name}</p>
                  <p className="text-muted-foreground">{t("settings.hosting.lastUsed")} {g.lastUsedAt}</p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={g.guest?.scope}
                    aria-label={t("settings.hosting.scopeLabel")}
                    className="h-8 rounded-md border bg-background px-2 text-sm"
                    onChange={(e) => void setGuestScopeAction(g.grantId, e.target.value as "view" | "edit").then(refresh)}
                  >
                    <option value="view">{t("settings.hosting.scope.view")}</option>
                    <option value="edit">{t("settings.hosting.scope.edit")}</option>
                  </select>
                  <Button size="sm" variant="outline" onClick={() => void revokeGrantAction(g.grantId).then(refresh)}>
                    {t("settings.hosting.export")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {!view.open && view.guests.length > 0 && <p className="text-xs text-muted-foreground">{t("settings.hosting.closedNote")}</p>}
        </>
      )}
    </div>
  );
}

/** P476 `MCP` 절 - 상태 한 줄과 복사 버튼이 붙은 연결 설정 두 벌. 값은 다이얼로그가 열릴 때 읽는다
 *  (`AnalyticsSection`과 같은 이유). 상태는 `mcp.json`의 `pid`가 살아 있는지로 판정한다(서버).
 *  P584-5: 맨 위 승인 카드, 아래 `외부 접속` 스위치 - 연결 방법 - 헤더 토큰 - 연결된 앱. 외부 접속 값은 3초마다 다시 읽는다. */
function McpSection({ className }: { className?: string }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof readMcpAction>> | null>(null);
  const [remote, setRemote] = useState<Awaited<ReturnType<typeof readRemoteAction>> | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState<{ token?: string; prereg?: { clientId: string; secret: string } }>({});
  const [name, setName] = useState("");
  const t = useT();

  useEffect(() => {
    void readMcpAction().then(setView);
    const load = () => void readRemoteAction().then(setRemote);
    load();
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, []);

  const refresh = () => void readRemoteAction().then(setRemote);
  const toggle = async () => {
    if (!remote) return;
    setFailed(false);
    if (remote.on) {
      await setRemoteAction(false);
      setStarting(false);
    } else {
      const ok = await setRemoteAction(true);
      setStarting(ok);
      setFailed(!ok);
    }
    refresh();
  };

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="mcp" className="text-sm font-medium">
        {t("settings.tree.mcp")}
      </h3>
      {remote?.pending.map((c) => <ApproveCard key={c.id} c={c} onDone={refresh} />)}
      <p className="text-xs text-muted-foreground">{t("settings.mcp.description")}</p>
      {view && (
        <div className="space-y-2">
          <p data-setting="mcp.status" className="text-sm">
            {view.status.state === "alive"
              ? `${t("settings.mcp.on")} - ${view.status.url}`
              : t("settings.mcp.off")}
          </p>
          <p className="text-xs text-muted-foreground">{t("settings.mcp.stdio")}</p>
          <CopyCommand cmd={view.stdio} />
          <p className="text-xs text-muted-foreground">{t("settings.mcp.http")}</p>
          {view.status.state === "alive" ? (
            <CopyCommand cmd={view.status.httpConfig} />
          ) : (
            <>
              <p className="text-xs">{t("settings.mcp.off")}</p>
              <p className="text-xs text-muted-foreground">{t("settings.mcp.offHint")}</p>
            </>
          )}
        </div>
      )}
      {remote && (
        <div className="space-y-2 border-t pt-3" data-setting="mcp.remote">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("settings.mcp.remote.label")}</p>
            <ToggleSwitch
              checked={remote.on}
              label={t("settings.mcp.remote.label")}
              data-setting="mcp.remote.switch"
              onClick={() => void toggle()}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.hint")}</p>
          {failed && <p className="text-xs text-destructive">{t("settings.mcp.remote.failed")}</p>}
          {remote.on && !remote.mcpUrl && starting && <p className="text-xs">{t("settings.mcp.remote.starting")}</p>}
          {remote.on && remote.mcpUrl && (
            <>
              <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.url")}</p>
              <CopyCommand cmd={remote.mcpUrl} />
              <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.connector")}</p>
              <CopyCommand cmd={remote.mcpUrl} />
              <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.claudeCode")}</p>
              {remote.claudeCode && <CopyCommand cmd={remote.claudeCode} />}
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">{t("settings.mcp.remote.header")}</summary>
                <div className="space-y-2 pt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void createStaticTokenAction().then((token) => { setShown((p) => ({ ...p, token })); refresh(); })}
                  >
                    {remote.staticToken ? t("settings.mcp.remote.tokenRemake") : t("settings.mcp.remote.tokenMake")}
                  </Button>
                  {shown.token && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {t("settings.mcp.remote.tokenOnce")}. {t("settings.mcp.remote.tokenUse")}
                      </p>
                      <CopyCommand cmd={shown.token} />
                      <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.keyUrl")}</p>
                      <CopyCommand cmd={keyUrl(remote.mcpUrl, shown.token)} />
                      <p className="text-xs text-muted-foreground">{t("settings.mcp.remote.keyUrlHint")}</p>
                    </>
                  )}
                </div>
              </details>
            </>
          )}
          {remote.on && (
            <div className="space-y-2" data-setting="mcp.apps">
              <p className="text-sm font-medium">{t("settings.mcp.apps.title")}</p>
              {remote.grants.length === 0 && <p className="text-xs text-muted-foreground">{t("settings.mcp.apps.empty")}</p>}
              {remote.grants.map((g) => (
                <div key={g.grantId} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  <div className="text-xs">
                    <p className="text-sm">{g.clientName}</p>
                    <p className="text-muted-foreground">
                      {t("settings.mcp.apps.connected")} {g.createdAt} / {t("settings.mcp.apps.lastUsed")} {g.lastUsedAt}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => void revokeGrantAction(g.grantId).then(refresh)}>
                    {t("settings.mcp.apps.revoke")}
                  </Button>
                </div>
              ))}
              <EmaSection ema={remote.ema} refresh={refresh} />
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">{t("settings.mcp.prereg.make")}</summary>
                <div className="space-y-2 pt-2">
                  <div className="flex gap-2">
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t("settings.mcp.prereg.name")}
                      aria-label={t("settings.mcp.prereg.name")}
                      className="h-8 grow rounded-md border bg-background px-2 text-sm"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!name.trim()}
                      onClick={() => void createPreregAction(name).then((prereg) => { setShown((p) => ({ ...p, prereg: prereg ?? undefined })); setName(""); refresh(); })}
                    >
                      {t("settings.mcp.prereg.create")}
                    </Button>
                  </div>
                  {shown.prereg && (
                    <>
                      <p className="text-xs text-muted-foreground">{t("settings.mcp.prereg.once")}</p>
                      <p className="text-xs text-muted-foreground">{t("settings.mcp.prereg.clientId")}</p>
                      <CopyCommand cmd={shown.prereg.clientId} />
                      <p className="text-xs text-muted-foreground">{t("settings.mcp.prereg.secret")}</p>
                      <CopyCommand cmd={shown.prereg.secret} />
                    </>
                  )}
                </div>
              </details>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** §0-16 §설정 노드 — 다섯째 트리 노드. 항목은 `한국어`/`English` 둘, 하나만 고른다.
 *
 *  **`switch`도 `radio-group`도 설치하지 않는다** — `AnalyticsSection`과 같은 판정이다. 고르는
 *  즉시 반영되는 이유는 값이 머신 설정(파일 하나)이고 루트 레이아웃이 그 값을 읽어
 *  `LanguageProvider`로 내리기 때문이다: `router.refresh()`가 레이아웃을 다시 그리면
 *  `useLocale()`을 쓰는 화면 전부가 새 값을 받는다(§0-6 키설정 저장과 같은 배선). */
function LanguageSection({ className }: { className?: string }) {
  const locale = useLocale();
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();

  const choose = (next: Locale) => {
    if (next === locale) return;
    start(async () => {
      await setLanguageAction(next);
      router.refresh();
    });
  };

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="language" className="text-sm font-medium">
        {t("settings.language.label")}
      </h3>
      <div role="radiogroup" aria-label={t("settings.language.label")} className="flex gap-2">
        <Button
          type="button"
          role="radio"
          aria-checked={locale === "ko"}
          variant={locale === "ko" ? "default" : "outline"}
          size="sm"
          disabled={pending}
          data-setting="language.ko"
          onClick={() => choose("ko")}
        >
          {t("settings.language.ko")}
        </Button>
        <Button
          type="button"
          role="radio"
          aria-checked={locale === "en"}
          variant={locale === "en" ? "default" : "outline"}
          size="sm"
          disabled={pending}
          data-setting="language.en"
          onClick={() => choose("en")}
        >
          {t("settings.language.en")}
        </Button>
      </div>
    </section>
  );
}

/** §주도성 §설정 노드 — `언어` 바로 아래 노드(결정 4). 항목은 1~5 라디오 다섯 줄, 4에
 *  `기본` 배지가 붙는다. `LanguageSection`과 같은 판정으로 `switch`도 새 `radio-group`도
 *  설치하지 않는다 — `role="radio"` Button을 줄마다 두고 옆에 그 수준이 묻는 것 한 줄을 적는다.
 *
 *  값은 다이얼로그가 열릴 때 읽는다(`AnalyticsSection`과 같은 이유 — 이 컴포넌트가 마운트되는
 *  자리가 하나뿐이라 프롭으로 안 내린다). 고르면 즉시 저장하고 그 값으로 라디오가 갈린다 —
 *  `router.refresh()`는 안 부른다, 이 값을 읽는 화면이 이 패널 자신뿐이라서다(언어와 다른 점). */
function AutonomySection({ className }: { className?: string }) {
  const t = useT();
  const [state, setState] = useState<Autonomy | null>(null);
  const [pending, start] = useTransition();
  const level = state?.level ?? null;

  useEffect(() => {
    void readAutonomyAction().then(setState);
  }, []);

  const choose = (next: AutonomyLevel) => {
    if (next === level) return;
    start(async () => setState(await setAutonomyAction(next)));
  };

  const toggleAutopilot = () => {
    if (!state) return;
    start(async () => setState(await setAutopilotAction(!state.autopilot)));
  };

  const rows: { value: AutonomyLevel; label: string }[] = [
    { value: 1, label: t("settings.autonomy.level1") },
    { value: 2, label: t("settings.autonomy.level2") },
    { value: 3, label: t("settings.autonomy.level3") },
    { value: 4, label: t("settings.autonomy.level4") },
    { value: 5, label: t("settings.autonomy.level5") },
  ];

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="autonomy" className="text-sm font-medium">
        {t("settings.autonomy.label")}
      </h3>

      {level !== null && (
        <>
          <div
            role="radiogroup"
            aria-label={t("settings.autonomy.label")}
            className="space-y-1.5"
          >
            {rows.map((row) => {
              const isFive = row.value === 5;
              return (
                <div
                  key={row.value}
                  data-setting={`autonomy.${row.value}`}
                  className={isFive ? "grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1" : "flex items-center gap-2"}
                >
                  <Button
                    type="button"
                    role="radio"
                    aria-checked={level === row.value}
                    variant={level === row.value ? "default" : "outline"}
                    size="icon-sm"
                    disabled={pending}
                    onClick={() => choose(row.value)}
                  >
                    {row.value}
                  </Button>
                  <span className="text-sm">{row.label}</span>
                  {row.value === 4 && (
                    <Badge variant="outline">{t("settings.autonomy.default")}</Badge>
                  )}
                  {isFive && (
                    /* §P517 결정 8 - 5 줄의 하위 요소. 둘째 열이라 들여쓰기가 버튼 폭과 gap에서 나온다.
                       `components/ui`에 Switch가 없어 role="switch" 버튼이다. */
                    <div data-setting="autonomy.autopilot" className="col-start-2 space-y-1">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={state?.autopilot ?? false}
                          disabled={pending || level !== 5}
                          onClick={toggleAutopilot}
                          className={cn(
                            "relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-50",
                            state?.autopilot ? "bg-destructive border-destructive" : "bg-muted",
                          )}
                        >
                          <span
                            className={cn(
                              "absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background transition-transform",
                              state?.autopilot && "translate-x-4",
                            )}
                          />
                        </button>
                        <span className="text-sm">{t("settings.autonomy.autopilot")}</span>
                      </div>
                      <p className="text-xs text-destructive">{t("settings.autonomy.autopilotWarn")}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 1·2에서만 뜬다(결정 4, 수용조건 9) — 되묻기가 큐를 늦춘다는 사실 한 줄 */}
          {(level === 1 || level === 2) && (
            <p className="text-xs text-muted-foreground">{t("settings.autonomy.delayHint")}</p>
          )}

          <p className="text-xs text-muted-foreground">{t("settings.autonomy.savedHint")}</p>
        </>
      )}
    </section>
  );
}

/** §0-10 §화면 · §비주얼 §45 ⑪ — 여섯째 노드 `웹훅`. 값-조작-요건은 §0-10이 정본이다(저장이
 *  `webhook.json` 0600 - `https`만 받는다 - 나가는 것은 답변 대기 델타 하나) — 이 컴포넌트는
 *  그 절이 넘긴 자리-옷-글자만 그린다(⑪). 원문 URL은 서버 밖으로 안 나간다 — `readWebhookAction`이
 *  이미 가린 요약으로 바꿔 내린다(§0-13 §화면과 같은 판단).
 *
 *  행 1(주소 칸 + `저장`)은 값이 오기 전에도 그린다 — 빈 칸은 거짓말이 아니다. 행 2(상태 줄 +
 *  `테스트 보내기`)와 결과 줄은 `view`가 온 뒤에만 그린다(⑪ (6) — `AnalyticsSection`과 같은
 *  이유, 기본값을 먼저 그리면 번쩍인다). */
function WebhookSection({ className }: { className?: string }) {
  const t = useT();
  const [view, setView] = useState<{ masked: string | null } | null>(null);
  const [url, setUrl] = useState("");
  const [pending, start] = useTransition();
  const [testPending, startTest] = useTransition();
  // ⑪ (4) — 결과 줄 하나를 셋(성공-실패-저장 거절)이 나눠 쓴다. 수명은 다음 사건까지(다시
  // 누름 · 칸의 글자가 갈림 · 저장 성공 · 다이얼로그 닫힘 — 마지막은 이 컴포넌트가 다이얼로그
  // 닫힘에 언마운트되므로 상태가 저절로 죽는다).
  const [result, setResult] = useState<
    { kind: "ok" } | { kind: "fail"; host: string; reason: string } | { kind: "reject" } | null
  >(null);

  useEffect(() => {
    void readWebhookAction().then(setView);
  }, []);

  const save = () =>
    start(async () => {
      const r = await setWebhookAction(url);
      if (r.error) {
        // 거절 사유는 고정 문구다(⑪ §문구) — 서버가 돌려준 원문 메시지를 화면에 안 옮긴다
        setResult({ kind: "reject" });
        return;
      }
      setResult(null);
      setUrl("");
      setView(await readWebhookAction());
    });

  // 값은 그 순간의 답변 대기 첫 건 - 0건이면 자리표시(lib/webhook.ts §테스트 보내기). 델타
  // 집합은 서버 쪽 함수가 안 건드린다 — 여기서 더 할 일이 없다.
  const testSend = () =>
    startTest(async () => {
      const r = await testWebhookAction();
      setResult(r.ok ? { kind: "ok" } : { kind: "fail", host: r.host, reason: r.reason });
    });

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="webhook" className="text-sm font-medium">
        {t("settings.tree.webhook")}
      </h3>

      {/* 행 1 — §0-4 층 ③(claude 직접 넣기)과 같은 벌: Label + flex gap-2 안에 Input + 저장 */}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Label htmlFor="webhook-url" data-setting="webhook.url">
          {t("settings.webhook.urlLabel")}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="webhook-url"
            className="font-mono"
            placeholder={t("settings.webhook.urlPlaceholder")}
            autoComplete="off"
            spellCheck={false}
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setResult(null); // ⑪ 수명 ② — 칸의 글자가 갈리면 결과 줄이 죽는다
            }}
          />
          <Button type="submit" disabled={pending}>
            {pending ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </form>

      {view && (
        <>
          {/* 행 2 — §0-11 사용 통계 패널의 그 행과 같은 벌: 왼쪽 상태 줄(가린 요약 또는
              `보내지 않습니다`), 오른쪽 `테스트 보내기`. 주소가 없으면 보낼 곳이 없어 끈다.
              `font-mono`는 값(가린 요약)에만 붙는다 — 문장(`보내지 않습니다`)은 sans다
              (⑪ (3) — ③ §벌과 같은 구분, 폭 산식 84.7 = 한글 7자 x 12.10이 sans를 전제한다). */}
          <div className="flex items-center justify-between gap-4">
            <p className={cn("text-sm break-all", view.masked && "font-mono")}>
              {view.masked ?? t("settings.webhook.off")}
            </p>
            <Button
              variant="outline"
              size="sm"
              data-setting="webhook.test"
              disabled={testPending || !view.masked}
              onClick={testSend}
            >
              {testPending ? t("settings.webhook.testing") : t("settings.webhook.test")}
            </Button>
          </div>

          {/* 결과 줄 — §22 ③의 그 벌(Alert가 아니라 문장 하나). 낭독은 polite 하나뿐이다(⑪ (4)) */}
          {result && (
            <p
              role="status"
              className={cn(
                "text-xs",
                result.kind !== "ok" && "flex items-center gap-2 text-destructive",
              )}
            >
              {result.kind === "ok" && t("settings.webhook.testOk")}
              {result.kind === "fail" && (
                <>
                  <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                  {t("settings.webhook.testFailPrefix")} — {result.host} {result.reason}
                </>
              )}
              {result.kind === "reject" && (
                <>
                  <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                  {t("settings.webhook.rejectHttps")}
                </>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** §0-18 §자리 — 숨은 여섯째 노드. 사이드바에 항목이 없다(§0-18 §자리 표) — 이 컴포넌트를
 *  거는 유일한 길은 검색이다. 이제 잠금 밖이라 부르는 쪽이 조건 없이 렌더한다
 *  (§0-18 §기본값이 된다 — 패널은 잠금 밖으로 나온다).
 *
 *  `switch`를 새로 설치하지 않는다 — `AnalyticsSection`과 같은 판정(버튼 하나가 라벨로 상태를
 *  알려 준다). 값은 다이얼로그가 열릴 때 읽는다 — 같은 이유(다이얼로그를 그리는 자리가 셋).
 *
 *  토글이 둘이다 — `다중계정 허용`(신설, `multitoken` 파일)과 `다중계정 동시사용`(기존
 *  `multiplay`, 무수정). 서로 다른 파일-다른 서버 액션이라 한쪽이 다른 쪽을 막지 않는다. 두
 *  줄이 같은 문구 `허용되어 있습니다`류를 쓰면 어느 쪽인지 이름으로 안 갈리므로 각 줄에
 *  검색 색인과 같은 이름을 그대로 접두로 단다(중복 값 0 — `lib/i18n.ts` §키 규약).
 *
 *  `다중계정 허용`은 부르는 쪽(`SettingsDialog`)의 상태를 받는다 — `claude` 절의 설명·트리거
 *  문구·힌트도 같은 값을 읽어서다(`accountCount`/`onCount`와 같은 벌 — 콜백으로 올려 바로
 *  갱신해야 재시작 없이 같은 화면에서 목록이 갈린다, §0-18 §검증 2). `다중계정 동시사용`은
 *  이 값이 다른 자리에 안 쓰이므로 종전대로 자기 상태를 스스로 든다. */
function MultiplaySection({
  className,
  multiToken,
  onMultiTokenChange,
}: {
  className?: string;
  multiToken: boolean | null;
  onMultiTokenChange: (v: boolean) => void;
}) {
  const [enabled, setEnabledState] = useState<boolean | null>(null);
  const [pendingAllow, startAllow] = useTransition();
  const [pendingEnabled, startEnabled] = useTransition();
  const t = useT();

  useEffect(() => {
    void readMultiplayAction().then(setEnabledState);
  }, []);

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="multiplay" className="text-sm font-medium">
        {t("settings.tree.multiplay")}
      </h3>
      <p className="text-xs text-muted-foreground">{t("settings.multiplay.description")}</p>

      {multiToken !== null && (
        <div data-setting="multiplay.allow" className="flex items-center justify-between gap-4">
          <p className="text-sm">
            <span className="font-medium">{t("settings.search.multitokenToggle")}</span>{" "}
            {multiToken ? t("settings.multitoken.enabled") : t("settings.multitoken.disabled")}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={pendingAllow}
            onClick={() =>
              startAllow(async () => onMultiTokenChange(await setMultitokenAction(!multiToken)))
            }
          >
            {pendingAllow
              ? t("common.saving")
              : multiToken
                ? t("settings.multitoken.turnOff")
                : t("settings.multitoken.turnOn")}
          </Button>
        </div>
      )}

      {enabled !== null && (
        <div data-setting="multiplay.toggle" className="flex items-center justify-between gap-4">
          <p className="text-sm">
            <span className="font-medium">{t("settings.search.multiplayToggle")}</span>{" "}
            {enabled ? t("settings.multiplay.enabled") : t("settings.multiplay.disabled")}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={pendingEnabled}
            onClick={() =>
              startEnabled(async () => setEnabledState(await setMultiplayAction(!enabled)))
            }
          >
            {pendingEnabled
              ? t("common.saving")
              : enabled
                ? t("settings.multiplay.turnOff")
                : t("settings.multiplay.turnOn")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** 필터 축 하나(§비주얼 §68 ③) — 보드 `BoardFilter`와 같은 마크업(트리거·팝오버·`Command` 다중
 *  선택)이지만 상태는 URL이 아니라 이 다이얼로그의 React 상태다(§45가 이미 고정한 판정 — 담으면
 *  서버 재렌더가 패널 캡처 모드를 날린다). 부품을 안 빌려 오고 마크업만 같다. */
function WorkersFilterAxis({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm" role="combobox" aria-expanded={open} className="h-8 max-w-52 gap-2" />
        }
      >
        <span className="truncate">
          {label}
          {selected.length > 0 &&
            `: ${selected.map((v) => options.find((o) => o.value === v)?.label ?? v).join(", ")}`}
        </span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command>
          <CommandInput placeholder={label} />
          <CommandList className="max-h-72">
            <CommandEmpty>{label}</CommandEmpty>
            {options.map((o) => (
              <CommandItem key={o.value} value={`${o.value} ${o.label}`} onSelect={() => toggle(o.value)}>
                <span className="w-4 shrink-0">{selected.includes(o.value) && <Check aria-hidden className="size-4" />}</span>
                <span className="truncate">{o.label}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** P487 이기적 모드 섹션. `지금 켜기`는 30초 카운트다운과 종료될 앱 목록을 먼저 보여 주고, 그 안에
 *  `취소`하면 아무것도 안 바뀐다. 예약 저장은 서버가 권한 확인을 먼저 하고 거절되면 저장하지 않는다. */
const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));
const hhmm = (cron: string | undefined, fallback: string) => {
  const m = /^(\d+) (\d+) \* \* \*$/.exec(cron ?? "");
  return m ? `${m[2]!.padStart(2, "0")}:${m[1]!.padStart(2, "0")}` : fallback;
};
const toCron = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return `${m} ${h} * * *`;
};

function SelfishModeSection() {
  const t = useT();
  const k = (key: string) => t(`settings.workers.selfish.${key}`);
  const [data, setData] = useState<Awaited<ReturnType<typeof readSelfishPanelAction>> | null>(null);
  const [countdown, setCountdown] = useState<{ left: number; targets: string[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [sched, setSched] = useState(false);
  const [startT, setStartT] = useState("23:00");
  const [endT, setEndT] = useState("07:00");
  const [cap, setCap] = useState("");
  const [exclude, setExclude] = useState("");
  const [pending, run] = useTransition();
  const load = () =>
    void readSelfishPanelAction().then((d) => {
      setData(d);
      setSched(d.config.schedule !== null);
      setStartT(hhmm(d.config.schedule?.start, "23:00"));
      setEndT(hhmm(d.config.schedule?.end, "07:00"));
      setCap(d.config.cap === null ? "" : String(d.config.cap));
      setExclude(d.config.exclude.join("\n"));
    });
  useEffect(load, []);

  const left = countdown?.left;
  useEffect(() => {
    if (left === undefined) return;
    const id = setTimeout(() => {
      if (left > 1) return setCountdown((c) => (c ? { ...c, left: c.left - 1 } : c));
      setCountdown(null);
      run(async () => {
        const r = await startSelfishAction();
        setMsg(r.ok ? null : (r.message ?? k("permission")));
        load();
      });
    }, 1000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  if (!data) return null;
  const { config, lastRun } = data;
  const a = config.active;

  const begin = () =>
    run(async () => {
      const p = await previewSelfishAction();
      if (!p.ok) return setMsg(k("permission"));
      setMsg(null);
      setCountdown({ left: 30, targets: p.targets });
    });
  const save = () =>
    run(async () => {
      const capN = cap.trim() === "" ? null : Number(cap);
      if (capN !== null && !Number.isInteger(capN)) return setMsg(k("cap"));
      const r = await saveSelfishSettingsAction({
        schedule: sched ? { start: toCron(startT), end: toCron(endT) } : null,
        cap: capN,
        exclude: exclude.split("\n").map((x) => x.trim()).filter(Boolean),
      });
      const fail = r.ok ? null : saveFailure(r.error);
      setMsg(!fail ? k("saved") : fail.kind === "invalid" ? fmt(k("invalid"), { reason: fail.reason }) : k("permission"));
      load();
    });

  return (
    <div data-setting="workers.selfish" className="space-y-2">
      <h4 className="text-sm font-medium">{k("heading")}</h4>
      <p className="text-xs text-muted-foreground">{k("hint")}</p>
      {a ? (
        <div className="flex items-center gap-2 text-xs">
          <span>{fmt(k("on"), { n: a.quit.length, left: a.left.length })}</span>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(async () => { await stopSelfishAction(); load(); })}>
            {k("stop")}
          </Button>
        </div>
      ) : countdown ? (
        <div className="space-y-1 text-xs">
          <p>{fmt(k("countdown"), { s: countdown.left })}</p>
          <p className="text-muted-foreground">{countdown.targets.length ? countdown.targets.join(", ") : k("noTargets")}</p>
          <Button size="sm" variant="outline" onClick={() => setCountdown(null)}>{k("cancel")}</Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={pending} onClick={begin}>{k("start")}</Button>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={sched} onChange={(e) => setSched(e.target.checked)} />
          {k("scheduleOn")}
        </label>
        <Label>{k("startTime")}<Input type="time" className="h-7 w-28" value={startT} disabled={!sched} onChange={(e) => setStartT(e.target.value)} /></Label>
        <Label>{k("endTime")}<Input type="time" className="h-7 w-28" value={endT} disabled={!sched} onChange={(e) => setEndT(e.target.value)} /></Label>
      </div>
      <Label className="flex-col items-start text-xs">
        {k("cap")}
        <Input className="h-7 w-28" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
      </Label>
      <Label className="flex-col items-start text-xs">
        {k("exclude")}
        <textarea className="w-full rounded-md border bg-transparent p-1 text-xs" rows={4} value={exclude} onChange={(e) => setExclude(e.target.value)} />
      </Label>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={pending} onClick={save}>{k("save")}</Button>
        {msg && <span className="text-xs text-status-stale">{msg}</span>}
      </div>
      <div className="space-y-1 text-xs">
        <h5 className="font-medium">{k("lastRun")}</h5>
        {lastRun ? (
          <>
            <p>
              {fmt(k("lastRunLine"), {
                since: new Date(lastRun.since).toLocaleString(),
                until: new Date(lastRun.until_actual).toLocaleString(),
                n: lastRun.quit.length,
                left: lastRun.left.join(", ") || k("none"),
              })}
            </p>
            {lastRun.per_project.map((p) => (
              <p key={p.project} className="text-muted-foreground">
                {fmt(k("project"), {
                  p: p.project, d: p.dispatch, done: p.done, stall: p.stall,
                  ratio: p.dispatch ? Math.round((p.stall / p.dispatch) * 100) : 0,
                  cap: p.cap_skip, lim: p.limit_reap, last: p.last_dispatch ?? k("none"),
                })}
              </p>
            ))}
          </>
        ) : (
          <p className="text-muted-foreground">{k("lastRunNone")}</p>
        )}
      </div>
    </div>
  );
}

/** 머신 전체 세션 상한 칸(§세션이 120초 안에 못 뜬다 §개정 결정 2-3) — 관용구는 값이 곧 트리거,
 *  팝오버 안 세로 스택, 닫는 것이 취소다. 빈 값 저장은 `0`이 아니라 **파일 삭제**다(결정 2) —
 *  `saved`가 빈 문자열이면
 *  트리거가 `없음`이고, 그 값 그대로 저장해도(`ready`가 `false`라 버튼이 막힌다) 없음 유지다.
 *  합계·분포·상한 도달 문구는 그 아래 표시 전용 줄들이다(결정 2-3, `runner.log`를 안 읽는다). */
function SessionCapField({
  cap,
  onSaved,
}: {
  cap: WorkersPanelSessionCap;
  onSaved: (next: { limit: number | null; total: number; byProject: SessionCapProjectRow[] }) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const saved = cap.limit === null ? "" : String(cap.limit);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ready = !pending && value.trim() !== saved;

  const save = () =>
    start(async () => {
      const r = await saveSessionLimitAction(value, locale);
      if (r.ok) {
        onSaved({ limit: r.limit ?? null, total: r.total ?? 0, byProject: r.byProject ?? [] });
        setValue(r.limit === null || r.limit === undefined ? "" : String(r.limit));
        setError(null);
        setOpen(false);
      } else {
        setError(r.message ?? t("settings.workers.sessionCapSaveFailedTitle"));
      }
    });

  const atCap = cap.limit !== null && cap.total >= cap.limit;

  return (
    <div data-setting="workers.sessionCap" className="space-y-1">
      <span className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{t("settings.workers.sessionCapLimitLabel")}</span>
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) {
              setValue(saved);
              setError(null);
            }
          }}
        >
          <PopoverTrigger render={<Button variant="ghost" size="sm" className="font-normal" />}>
            <span className={cap.limit !== null ? "font-mono text-xs" : undefined}>
              {cap.limit === null ? t("settings.workers.sessionCapLimitNone") : cap.limit}
            </span>
            <ChevronDown aria-hidden className="size-3" />
          </PopoverTrigger>
          <PopoverContent align="start">
            <div className="space-y-2">
              <Label htmlFor="session-cap-input">{t("settings.workers.sessionCapPopoverLabel")}</Label>
              <Input
                id="session-cap-input"
                type="number"
                min={0}
                step={1}
                placeholder={t("settings.workers.sessionCapLimitNone")}
                className="w-full font-mono"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">{t("settings.workers.sessionCapPopoverHint")}</p>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex items-center justify-between gap-2">
              <Button
                size="sm"
                className="ml-auto"
                aria-disabled={!ready}
                onClick={() => {
                  if (ready) save();
                }}
              >
                {pending ? t("common.saving") : t("common.save")}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        {cap.warn && (
          <span className="text-xs text-status-stale">{t("settings.workers.sessionCapWarnUnreadable")}</span>
        )}
      </span>
      <p className="text-xs tabular-nums text-muted-foreground">
        {t("settings.workers.sessionCapTotalPrefix")}
        {cap.total}
        {cap.limit !== null && `${t("settings.workers.sessionCapTotalSep")}${cap.limit}`}
      </p>
      {cap.byProject.length > 0 && (
        <ul className="space-y-0.5">
          {cap.byProject.map((p) => (
            <li key={p.id} className="flex h-6 items-center gap-2 px-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="shrink-0 tabular-nums">{p.count}</span>
            </li>
          ))}
        </ul>
      )}
      {atCap && <p className="text-xs text-status-stale">{t("settings.workers.sessionCapAtCap")}</p>}
    </div>
  );
}

/** 설정 트리 열째 노드 `워커` (DESIGN.md §4-16 결정 5 · §비주얼 §68). 읽는 시점은 이 컴포넌트가
 *  마운트될 때뿐이다 — 다른 패널(`WebhookSection` 등)과 같은 결로 `useEffect(() => {...}, [])`
 *  하나가 전부이고, 상시 폴링에 안 붙는다(§4-16 결정 5 §읽는 시점). `closeDialog`는 전체 목록 줄이
 *  프로젝트 워커 화면으로 갈 때 이 다이얼로그를 닫는다. */
function WorkersSection({
  className,
  closeDialog,
  advancedOpen,
  onAdvancedToggle,
}: {
  className?: string;
  closeDialog: () => void;
  advancedOpen: boolean;
  onAdvancedToggle: (open: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [view, setView] = useState<WorkersPanelView | null>(null);
  const [filters, setFilters] = useState<WorkersFilters>(EMPTY_WORKERS_FILTERS);

  const load = () => void readWorkersPanelAction().then(setView);
  useEffect(load, []);

  const hasFilters = filters.project.length > 0 || filters.status.length > 0;
  const groups = view ? filteredGroups(view, filters) : [];

  const projectOptions = view?.projects.map((p) => ({ value: p.id, label: p.name })) ?? [];
  const statusOptions: { value: WorkerStatus; label: string }[] = (
    ["running", "idle", "stopped", "stale"] as const
  ).map((s) => ({ value: s, label: statusLabel(s, locale) }));

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="workers" className="text-sm font-medium">
        {t("settings.tree.workers")}
      </h3>

      {view && (
        <div className="space-y-1">
          <h4 className="text-sm font-medium">{t("settings.workers.sessionCapHeading")}</h4>
          <SessionCapField
            cap={view.sessionCap}
            onSaved={(next) =>
              setView((v) => (v ? { ...v, sessionCap: { ...next, warn: false } } : v))
            }
          />
        </div>
      )}
      {view && <SelfishModeSection />}

      <div data-setting="workers.filter" className="flex flex-wrap items-center gap-2">
        <WorkersFilterAxis
          label={t("settings.workers.filterProject")}
          options={projectOptions}
          selected={filters.project}
          onChange={(project) => setFilters((f) => ({ ...f, project }))}
        />
        <WorkersFilterAxis
          label={t("settings.workers.filterStatus")}
          options={statusOptions}
          selected={filters.status}
          onChange={(status) => setFilters((f) => ({ ...f, status: status as WorkerStatus[] }))}
        />
        {hasFilters && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => setFilters(EMPTY_WORKERS_FILTERS)}
          >
            {t("settings.workers.filterReset")}
          </Button>
        )}
      </div>

      <div className="space-y-4">
        <div className="space-y-1">
          <div data-setting="workers.all">
            <h4 className="text-sm font-medium">{t("settings.workers.allHeading")}</h4>
          </div>
          {!view || view.projects.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.workers.projectsEmpty")}</p>
          ) : groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.workers.filteredEmpty")}</p>
          ) : (
            groups.map((g) => (
              <div key={g.id}>
                <div className="flex h-7 items-center gap-2 px-2 text-xs font-medium text-muted-foreground">
                  <span>{g.name}</span>
                  {g.connected ? (
                    <span className="ml-auto tabular-nums">{g.workers.length}</span>
                  ) : (
                    <StatusBadge status="disconnected" locale={locale} className="ml-auto shrink-0" />
                  )}
                </div>
                {!g.connected && g.error && (
                  <p className="pl-4 text-xs text-muted-foreground break-all">{g.error}</p>
                )}
                {g.workers.map((w) => (
                  <Link
                    key={w.name}
                    href={`/p/${g.id}/workers`}
                    onClick={closeDialog}
                    className="flex h-8 items-center gap-2 rounded-md px-2 pl-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{w.name}</span>
                    <StatusBadge status={w.status} locale={locale} />
                  </Link>
                ))}
              </div>
            ))
          )}
        </div>
      </div>

      {/* P545 결정 2 - 검색 색인(`entries`)에 안 넣는다. 접힘이 기본이다. */}
      <div data-setting="workers.advanced" className="border-t pt-2">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => onAdvancedToggle(!advancedOpen)}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronDown aria-hidden className={cn("size-3 transition-transform", !advancedOpen && "-rotate-90")} />
          {t("settings.workers.advanced")}
        </button>
        {advancedOpen && <EmergencyStopField />}
      </div>
    </section>
  );
}

/** P545 결정 2-3 - 비상정지 토글. 켜기는 확인 다이얼로그를 거치고, 결과 요약을 그 자리에 둔다. 끄기는 바로 한다. */
function EmergencyStopField() {
  const t = useT();
  const [state, setState] = useState<{ on: boolean; at: string | null } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [summary, setSummary] = useState<string[] | null>(null);
  const [failures, setFailures] = useState<{ item: string; reason: string }[]>([]);

  useEffect(() => {
    void readEmergencyStopAction().then(setState);
  }, []);

  const enable = () =>
    startTransition(async () => {
      const r = await enableEmergencyStopAction();
      setSummary([
        `${t("settings.workers.emergency.removed")} ${r.workersRemoved}`,
        `${t("settings.workers.emergency.killed")} ${r.sessionsKilled}`,
        `${t("settings.workers.emergency.backlog")} ${r.backlog.length > 0 ? r.backlog.join(", ") : "0"}`,
        `${t("settings.workers.emergency.browsers")} ${r.browsersKilled}`,
      ]);
      setFailures(r.failures);
      setState(await readEmergencyStopAction());
    });
  const disable = () =>
    startTransition(async () => {
      const r = await disableEmergencyStopAction();
      setSummary([
        `${t("settings.workers.emergency.restored")} ${r.restored}`,
        `${t("settings.workers.emergency.kicked")} ${r.kicked}`,
      ]);
      setFailures(r.failures);
      setState(await readEmergencyStopAction());
    });

  const on = state?.on ?? false;
  return (
    <div data-setting="workers.emergency" className="space-y-1 pt-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={pending || state === null}
          onClick={() => (on ? disable() : setConfirming(true))}
          className={cn(
            "relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-50",
            on ? "bg-destructive border-destructive" : "bg-muted",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background transition-transform",
              on && "translate-x-4",
            )}
          />
        </button>
        <span className="text-sm">{t("settings.workers.emergency.label")}</span>
      </div>
      <p className="text-xs text-muted-foreground">{t("settings.workers.emergency.hint")}</p>
      {summary && (
        <ul data-testid="emergency-result" className="space-y-0.5 text-xs">
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
          {failures.map((f) => (
            <li key={f.item} className="text-destructive">
              {t("settings.workers.emergency.failed")} {f.item}: {f.reason}
            </li>
          ))}
        </ul>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.workers.emergency.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.workers.emergency.confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("settings.workers.emergency.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={enable}>
              {t("settings.workers.emergency.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 행 하나의 상태 배지 — §0-13 §화면의 네 상태. 색·아이콘 레시피는 `status-badge.tsx`와 같은
 *  토큰(`text-status-active`·`text-status-stale`)을 그대로 쓴다(`projects-ui.tsx`도 같은 문자열을
 *  그대로 반복한다 — Tailwind가 클래스명을 정적으로 봐야 해서 이 프로젝트는 상수로 묶지 않는다). */
function TokenStatusBadge({ status }: { status: TokenStatus }) {
  const t = useT();
  switch (status.kind) {
    case "active":
      return (
        <Badge
          variant="outline"
          className="text-status-active bg-status-active/10 border-status-active/30"
        >
          <CirclePlay aria-hidden />
          {t("settings.tokens.active")}
        </Badge>
      );
    case "pending":
      return (
        <Badge variant="secondary">
          <CircleIcon aria-hidden />
          {t("settings.tokens.pending")}
        </Badge>
      );
    case "disabled":
      return (
        <Badge variant="outline">
          <Power aria-hidden />
          {t("settings.tokens.disabledBadge")}
        </Badge>
      );
    case "exhausted":
      return (
        <Badge
          variant="outline"
          className="text-status-stale bg-status-stale/10 border-status-stale/30"
        >
          <Clock aria-hidden />
          {t("settings.tokens.exhausted")} · {status.resumesAt}
        </Badge>
      );
  }
}

/** §0-13 §화면 — 인증 섹션의 목록 층. 값은 다이얼로그가 열릴 때 읽는다(`AnalyticsSection`과
 *  같은 이유 — `readTokenRowsAction`의 주석에 있다: 다이얼로그를 그리는 자리가 셋이라 값 하나
 *  때문에 레이아웃 둘·컴포넌트 둘의 프롭이 같이 늘어난다).
 *
 *  `추가`는 새 버튼을 만들지 않는다 — 바로 아래 층 ②·③(발급·직접 넣기)이 이미 그 자리다. 결과가
 *  덮어쓰기가 아니라 append고, **활성은 안 움직인다**(§0-13 §화면, P179) — 새/중복 토큰은 `대기`로
 *  들어간다(eligible한 활성이 없을 때만 예외로 활성이 된다). 지금 쓸 토큰은 `대기` 행의 `사용`
 *  버튼으로 사람이 직접 고른다. 활성화·사용 어느 쪽도 `oauth-token` 쓰기는 이 컴포넌트가 직접
 *  하지 않는다 — `setTokenEnabledAction`·`setActiveTokenAction`이 `lib/auth.ts`의 `writeTokens` 안에서만 한다.
 *
 *  **`engine`이 있으면 codex · grok 계정 목록이다**(§0-23 §화면 — 행·상태·조작을 claude와
 *  그대로 재사용한다, 새 컴포넌트 0). 갈리는 것은 부르는 서버 액션 넷뿐이고 렌더 트리는
 *  한 벌이다 — `ProfileRow`에는 가릴 비밀이 없어 `masked` 줄만 조건부로 접힌다. */
function TokensSection({
  engine,
  refreshKey,
  onCount,
  multiToken,
}: {
  engine?: ProfileEngine;
  refreshKey: string | null;
  /** §0-13 §트리거 문구 — 트리거가 행 수를 알아야 `추가`/`변경`을 가른다. 새 서버 왕복을 안 낸다. */
  onCount?: (n: number) => void;
  /** §0-18 §읽는 쪽 — 부르는 쪽(`SettingsDialog`)이 다이얼로그가 열릴 때 읽어 내린 상태다.
   *  이 컴포넌트가 또 읽지 않는 이유는 §0-18 §패널이 그 값을 바꾸는 자리라서다 — 여기서 따로
   *  읽으면 토글 직후 이 목록만 옛 값에 머문다(§0-18 §검증 2, 재시작 없이 같은 화면에서 갈린다).
   *  `null`(로딩 중)은 잠김 쪽으로 그린다(§0-18 §읽는 쪽 — 누락이 안전한 쪽). */
  multiToken: boolean | null;
}) {
  const t = useT();
  const [rows, setRows] = useState<(TokenRow | ProfileRow)[] | null>(null);
  const [pending, start] = useTransition();
  // 행 라벨 편집(P180-1, §0-13 §라벨) — 한 번에 한 행만 연다. `editValue`는 `rawLabel`에서
  // 시작한다(표시용 `label`은 `계정 N` 순번이 섞여 있어 그대로 프리필하면 그 문자열이 저장된다).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");

  const apply = (r: (TokenRow | ProfileRow)[]) => {
    setRows(r);
    onCount?.(r.length);
  };

  // `refreshKey`는 부르는 쪽의 `savedAt`(claude) 또는 담기 횟수(codex·grok)다 — 층 ②·③(또는
  // 담기 버튼)이 저장하면 그 값이 바뀌어 목록을 다시 읽는다. 새 폴링 루프를 따로 만들지 않는다 —
  // 이미 있는 신호를 의존성으로 빌린다.
  // `multiToken`도 의존성이다 — 서버의 목록 함수가 잠금 여부로 행 자체를 거른다(§0-13 §잠금
  // 계약 ②, §0-23 §잠금). 이 값이 없으면 `다중계정 허용`을 켜도 목록이 옛 필터(행 하나)에
  // 머문다(§0-18 §검증 2 — 재시작 없이 같은 화면에서 갈린다).
  useEffect(() => {
    void (engine ? readEngineProfileRowsAction(engine) : readTokenRowsAction()).then(apply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, multiToken, engine]);

  const setEnabled = (row: TokenRow | ProfileRow, enabled: boolean) =>
    start(async () =>
      apply(
        engine
          ? await setEngineProfileEnabledAction(engine, row.id, enabled)
          : await setTokenEnabledAction(row.id, enabled),
      ),
    );
  const remove = (row: TokenRow | ProfileRow) =>
    start(async () =>
      apply(engine ? await deleteEngineProfileAction(engine, row.id) : await deleteTokenAction(row.id)),
    );
  const use = (row: TokenRow | ProfileRow) =>
    start(async () =>
      apply(engine ? await setActiveEngineProfileAction(engine, row.id) : await setActiveTokenAction(row.id)),
    );
  const saveLabel = (row: TokenRow | ProfileRow) =>
    start(async () => {
      apply(
        engine
          ? await setEngineProfileLabelAction(engine, row.id, editValue)
          : await setTokenLabelAction(row.id, editValue),
      );
      setEditingId(null);
    });

  // 아직 안 읽었다 - 빈 목록과 헷갈리지 않게 행 모양 스켈레톤을 그린다. 장식이라 보조기술과
  // 탭 순서에서 뺀다(스켈레톤은 포커스 대상이 없고 aria-hidden). 재조회는 rows가 남아 있어 여기로 안 온다.
  if (rows === null) {
    return (
      <ul className="space-y-1.5" aria-busy="true" data-testid="tokens-skeleton">
        {[0, 1].map((i) => (
          <li key={i} aria-hidden="true" className="flex items-center justify-between gap-3 rounded-md border p-2">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-20" />
            </div>
            <Skeleton className="h-7 w-16" />
          </li>
        ))}
      </ul>
    );
  }
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("settings.tokens.empty")}</p>;
  }

  return (
    <ul className="space-y-1.5">
      {rows.map((row) => (
        <li
          key={row.id}
          className="flex items-center justify-between gap-x-3 gap-y-1 rounded-md border p-2"
        >
          <div className="min-w-0 space-y-0.5">
            {/* §개정 요구 6bd79a47 — flex-wrap이었다. flex는 줄을 가를 때 아이템의 content
                크기로 먼저 판정해 갈 줄이 있으면 줄이지 않고 감는데, 배지가 가장 넓은
                행에서 그 감김이 라벨의 truncate보다 먼저 일어났다. 라벨만 flex-1(basis 0%)로
                줄 판정에서 빠지게 하면 배지·연필 버튼(둘 다 shrink-0)만으로 줄을 가르므로
                배지가 넘칠 때만 라벨 줄 아래로 내려간다. */}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {editingId === row.id ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveLabel(row);
                  }}
                >
                  <Input
                    autoFocus
                    className="h-7 w-40 text-sm"
                    placeholder={t("settings.tokens.labelPlaceholder")}
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={pending}>
                    {t("common.save")}
                  </Button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={row.label}>
                    {row.label}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={wrap(
                      t("settings.tokens.editLabelPrefix"),
                      row.label,
                      t("settings.tokens.editLabelSuffix"),
                    )}
                    disabled={pending}
                    onClick={() => {
                      setEditingId(row.id);
                      setEditValue(row.rawLabel);
                    }}
                  >
                    <Pencil aria-hidden />
                  </Button>
                </>
              )}
              <TokenStatusBadge status={row.status} />
            </div>
            {/* 가린 값 — 값 전체를 그리지 않는다. `복사` 버튼도 없다(§0-13 §화면).
                `ProfileRow`(codex·grok)에는 가릴 값 자체가 없다 — `masked` 줄이 접힌다 */}
            <p className="font-mono text-xs break-all text-muted-foreground">
              {"masked" in row && `${row.masked} `}
              <span className="font-sans">
                · {row.addedAt} {t("settings.tokens.addedSuffix")}
              </span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {/* eligible이면서 공유(`active`)가 아닌 행에 붙는다 — `비활성`·`소진`은 각각
                `활성화` 버튼(사람 축)과 §4-9 "지우는 손잡이는 안 만든다"가 이미 막은 자리다
                (§0-13 §화면 · P179). 동시사용(§0-18)이 켜지면 eligible 전부가 `활성` 배지를
                달지만 실제로 `tokens.json`이 가리키는 것은 하나뿐이다 — 배지(`kind`)가 아니라
                `row.shared`로 그 하나를 가른다. */}
            {/* §0-13 §잠금 계약 ② — 회전을 전제한 조작(`사용`·`활성화/비활성화`)은 잠김에서
                안 그려진다. 고를 대상이 목록에 하나뿐이라 도달 불가한 상태다. */}
            {multiToken &&
              (row.status.kind === "active" || row.status.kind === "pending") &&
              !row.shared && (
                <Button variant="outline" size="sm" disabled={pending} onClick={() => use(row)}>
                  {t("settings.tokens.use")}
                </Button>
              )}
            {multiToken && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => setEnabled(row, row.status.kind === "disabled")}
              >
                {row.status.kind === "disabled" ? t("settings.tokens.enable") : t("settings.tokens.disable")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={wrap(
                t("settings.tokens.deletePrefix"),
                row.label,
                t("settings.tokens.deleteSuffix"),
              )}
              disabled={pending}
              onClick={() => remove(row)}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 트리 행 표식 — CLI를 못 찾은 엔진 줄에만 뜨는 빈 링 하나(§비주얼 §45 §표식, 요구
 *  `475d3385` 후보 11, `9a0dfbee`). 판정을 안 내린다(자격증명은 안 본다) — 채운 점이 아니라
 *  빈 링인 이유, 색이 `--status-stale`이 아니라 `border-muted-foreground`인 이유는 그 절에
 *  있다. 접근가능 이름은 기존 키 하나(새 문구 0). */
function NotInstalledMark({ show }: { show: boolean }) {
  const t = useT();
  if (!show) return null;
  return (
    <span
      role="img"
      aria-label={t("settings.other.notInstalled")}
      className="ml-auto size-2 shrink-0 rounded-full border border-muted-foreground"
    />
  );
}

/** claude 아닌 엔진 노드 하나 — 사실 둘(CLI 경로 · 자격증명 파일)만 알려 준다. 판정을 안 내리므로
 *  `TriangleAlert`도 색도 안 쓴다 — claude ⓪처럼 "이게 없으면 워커가 못 뜬다"를 아는 것이
 *  아니라 "찾았다/못 찾았다"만 아는 층이다(§0-4 §개정 `b0966e66`). §0-17로 자기 트리 노드가
 *  됐으므로 머리도 claude와 같은 벌(패널 `h3` · `font-mono`, §비주얼 §45 ③ §벌)이다.
 *
 *  **codex · grok은 계정 목록 + 담기 버튼도 얻는다**(§0-23 §화면). 새 컴포넌트를 안 둔다 — 목록은
 *  `TokensSection` 그대로(claude와 같은 행 · 상태 · 조작), 담기는 이 함수 안의 상태 셋뿐이다.
 *  agy는 `engine.engine`이 `ProfileEngine`이 아니므로 그 블록을 안 그린다. */
function OtherEngineSection({
  engine,
  multiToken,
  className,
}: {
  engine: OtherEngineAuth;
  multiToken: boolean | null;
  className?: string;
}) {
  const t = useT();
  const [pending, start] = useTransition();
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const isProfileEngine = engine.engine === "codex" || engine.engine === "grok";

  const capture = () =>
    start(async () => {
      const r = await captureEngineProfileAction(engine.engine as ProfileEngine);
      setError(r.error);
      if (!r.error) setRefreshKey((k) => k + 1);
    });

  const cred =
    engine.engine === "agy" ? (
      t("settings.other.agyCred")
    ) : engine.credPath ? (
      <>
        <span className="font-mono text-xs break-all">{engine.credPath}</span> · {engine.credMtime}
      </>
    ) : engine.engine === "codex" ? (
      t("settings.other.codexMissing")
    ) : (
      t("settings.other.grokMissing")
    );
  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting={engine.engine} className="font-mono text-sm font-medium">
        {engine.engine}
      </h3>
      <p className="text-sm">
        {engine.cli ? (
          <span className="font-mono text-xs break-all">{engine.cli}</span>
        ) : (
          t("settings.other.notInstalled")
        )}
      </p>
      <p className="text-sm text-muted-foreground">{cred}</p>
      {/* agy는 목록도 버튼도 없다 — 갈리는 것은 위 `자격증명` 문구 하나뿐이다(§0-23 §화면) */}
      {isProfileEngine && (
        <>
          <h4 className="text-sm font-medium">{t("settings.other.accounts")}</h4>
          <TokensSection
            engine={engine.engine as ProfileEngine}
            refreshKey={String(refreshKey)}
            multiToken={multiToken}
          />
          <div className="space-y-1">
            {/* 담기 버튼의 활성 판정 — `자격증명` 줄이 이미 잰 그 사실 하나다(§0-23 §화면, 새 판정 0) */}
            <Button
              variant="outline"
              size="sm"
              disabled={pending || engine.credPath === null}
              onClick={capture}
            >
              {pending ? t("common.saving") : t("settings.other.capture")}
            </Button>
            <p className="text-xs text-muted-foreground">
              {engine.credPath === null ? t("settings.other.captureBlocked") : t("settings.other.captureHint")}
            </p>
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </>
      )}
    </section>
  );
}

/** 화면에 키를 적는 그릇 하나 — 값은 §비주얼 §21이 정했다(**배경 없음**: `bg-muted`를 깔면
 *  라이트 4.34로 AA 미달). 안에 들어가는 글자는 `formatCombo`가 만든다. */
function Kbd({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <kbd className={cn("border px-1 font-mono text-xs text-muted-foreground", className)}>
      {children}
    </kbd>
  );
}

/** `통합 브랜치` 칸 — §통합 브랜치가 설정이 된다 결정 7. 행 모양은 값이 곧 트리거인 팝오버 관용구를
 *  그대로 쓴다(로드맵 P348 — 모양 0장, 새 관용구 0) — 저장은
 *  `saveIntegrationBranchAction` 하나뿐이다. 값이 갈리면 서버(`writeIntegrationBranch`)가 쓰인
 *  자리 다섯을 같이 다시 쓰고 그 상대경로 목록을 돌려준다(결정 3) — 그 목록을 저장 성공 위에
 *  얹는 줄로 그대로 보여준다(결정 7). 값이 안 갈렸으면(팝오버가 `ready` 게이트로 막는다) 저장을
 *  안 부르니 목록도 안 뜬다.
 *
 *  값을 구할 길이 셋 다 막힌 큐(`readIntegrationBranchAction`이 `null`)는 트리거가 빈 칸이고
 *  그 아래 값을 요구하는 한 줄이 `session-cap`의 `warn` 줄과 같은 자리에 뜬다. */
function IntegrationBranchField({ projectId, open }: { projectId: string; open: boolean }) {
  const t = useT();
  const [branch, setBranch] = useState<string | null>(null);
  const [openPopover, setOpenPopover] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState<string[]>([]);
  const [pending, start] = useTransition();

  // 다이얼로그가 열릴 때마다 다시 읽는다 — `ProjectSection`의 `load()`와 같은 자리(옛 값이 다른
  // 세션에서 바뀌었을 수 있다).
  useEffect(() => {
    if (!open) return;
    void readIntegrationBranchAction(projectId).then((b) => {
      setBranch(b);
      setValue(b ?? "");
      setChanged([]);
    });
  }, [projectId, open]);

  const saved = branch ?? "";
  const ready = !pending && value.trim() !== saved;

  const save = () =>
    start(async () => {
      const r = await saveIntegrationBranchAction(projectId, value);
      if (r.ok) {
        setBranch(r.branch ?? "");
        setValue(r.branch ?? "");
        setError(null);
        setChanged(r.changed ?? []);
        setOpenPopover(false);
      } else {
        setError(r.message ?? null);
      }
    });

  return (
    <div data-setting="project.branch" className="space-y-1 border-t pt-4">
      <span className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">{t("project.create.branchLabel")}</span>
        <Popover
          open={openPopover}
          onOpenChange={(o) => {
            setOpenPopover(o);
            if (!o) {
              setValue(saved);
              setError(null);
            }
          }}
        >
          <PopoverTrigger render={<Button variant="ghost" size="sm" className="font-normal" />}>
            <span className={branch ? "font-mono text-xs" : undefined}>{branch ?? ""}</span>
            <ChevronDown aria-hidden className="size-3" />
          </PopoverTrigger>
          <PopoverContent align="start">
            <div className="space-y-2">
              <Label htmlFor="project-branch-input">{t("project.create.branchLabel")}</Label>
              <Input
                id="project-branch-input"
                className="w-full font-mono"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex items-center justify-between gap-2">
              <Button
                size="sm"
                className="ml-auto"
                aria-disabled={!ready}
                onClick={() => {
                  if (ready) save();
                }}
              >
                {pending ? t("common.saving") : t("common.save")}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </span>
      {branch === null && <p className="text-xs text-status-stale">{t("project.branchRequired")}</p>}
      {changed.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("project.settings.branchChangedPrefix")}
          {changed.join(", ")}
        </p>
      )}
    </div>
  );
}

/** 트랙-손잡이 스위치. `components/ui`에 Switch가 없어 role="switch" 버튼이다. */
function ToggleSwitch({
  checked,
  label,
  disabled,
  onClick,
  ...rest
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onClick: () => void;
  "data-setting"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      {...rest}
      className={cn(
        "relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-50",
        checked ? "bg-primary border-primary" : "bg-muted",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background transition-transform",
          checked && "translate-x-4",
        )}
      />
    </button>
  );
}

/** 슬림 체크아웃 스위치와 상태 줄(§P519 결정 9). `components/ui`에 Switch가 없어 role="switch" 버튼이다. */
function SlimCheckoutField({ projectId, open }: { projectId: string; open: boolean }) {
  const t = useT();
  const [v, setV] = useState<SlimView | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (open) void readSlimAction(projectId).then(setV);
  }, [projectId, open]);

  if (!v) return null;
  const toggle = () =>
    start(async () => {
      const r = await setSlimAction(projectId, !v.enabled);
      if (r) setV(r);
    });
  const reason = v.eligible ? v.message || (v.enabled ? v.reason : null) : t("project.slim.ineligible");

  return (
    <div data-setting="project.slimCheckout" className="space-y-1 border-t pt-4">
      <div className="flex items-center gap-2">
        <ToggleSwitch
          checked={v.enabled}
          label={t("project.slim.label")}
          disabled={pending || !v.eligible}
          onClick={toggle}
        />
        <span className="text-sm">{t("project.slim.label")}</span>
      </div>
      <p className="text-xs text-muted-foreground">{t("project.slim.desc")}</p>
      {v.eligible && (
        <p data-slim-state={v.state} className="text-xs text-muted-foreground">
          {t(v.state === "empty" ? "project.slim.empty" : "project.slim.full")}
          {v.last_active ? ` · ${t("project.slim.lastActive")} ${v.last_active}` : ""}
        </p>
      )}
      {reason && <p className="text-xs text-status-stale">{reason}</p>}
    </div>
  );
}

/** 프로젝트 환경변수(요구 04daa929 · ENV-3). 이름 · 수정 시각 · 고정 마스크만 그린다 — 값을 읽는
 *  길이 없고(브리지가 목록에 값을 안 준다) 입력은 빈 비밀번호 칸으로 시작해 성공이나 닫힘에서
 *  버린다. 목록은 성공 응답으로만 바꾼다(실패한 쓰기는 오류 줄만 남긴다). 프로젝트가 바뀌면
 *  `projectId` 의존 effect가 목록과 입력을 비우고, 늦게 온 이전 프로젝트 응답은 버린다. */
/** 변수 행의 동기화 표시. 연결 전에는 아무것도 그리지 않는다. 값은 어디에도 없다. */
function SyncMark({ item }: { item: EnvItem | VercelOnlyItem }) {
  const t = useT();
  const k = rowMarkKey(item);
  if (!k) return null;
  const side = "sync" in item && item.sync?.side ? t(`env.sync.side.${item.sync.side}`) : "";
  const reason = "reason" in item && item.reason ? ` (${t(`env.sync.reason.${item.reason}`)})` : "";
  return (
    <span data-sync={k} className="text-xs text-muted-foreground">
      {t(`env.sync.${k}`)}
      {k === "conflict" ? ` - ${side}` : ""}
      {reason}
    </span>
  );
}

function ProjectEnvField({ projectId, open }: { projectId: string; open: boolean }) {
  const t = useT();
  const [items, setItems] = useState<EnvItem[] | null>(null);
  const [only, setOnly] = useState<VercelOnlyItem[]>([]);
  const [meta, setMeta] = useState<VercelMeta | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [replacing, setReplacing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [filling, setFilling] = useState<string | null>(null);
  const [code, setCode] = useState<EnvErrorCode | null>(null);
  const [pending, start] = useTransition();
  const live = useRef(projectId);

  const discardInput = () => {
    setName("");
    setValue("");
    setReplacing(null);
    setDeleting(null);
    setFilling(null);
  };

  // keep: 충돌 뒤 재읽기는 방금 낸 안내를 지우지 않는다(다음 동작이나 닫힘까지 남는다)
  const load = useCallback((keep = false) => {
    const mine = projectId;
    void listEnvAction(mine).then((r) => {
      if (live.current !== mine) return;
      if (r.ok) {
        setItems(r.items);
        setOnly(r.vercelOnly);
        setMeta(r.vercel);
        setCode((prev) => codeAfterList(prev, keep));
      } else {
        setCode(r.code);
      }
    });
  }, [projectId]);

  useEffect(() => {
    live.current = projectId;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 프로젝트 전환과 닫힘에서 이전 값을 버리는 한 갈래뿐이다
    setItems(null);
    setOnly([]);
    setMeta(null);
    discardInput();
    setCode(null);
    if (open) load();
  }, [projectId, open, load]);

  const submit = (
    change:
      | { op: "create"; name: string; value: string }
      | { op: "replace"; name: string; value: string; expectedRevision: string }
      | { op: "delete"; name: string; expectedRevision: string },
  ) =>
    start(async () => {
      const mine = projectId;
      const r = await changeEnvAction(mine, change);
      if (live.current !== mine) return;
      if (r.ok) {
        setCode(null);
        discardInput();
        load(true);
        setItems((cur) => {
          const rest = (cur ?? []).filter((i) => i.name !== change.name);
          return change.op === "delete" ? rest : [...rest, r.item].sort((a, b) => a.name.localeCompare(b.name));
        });
      } else {
        setCode(r.code);
        setValue("");
        if (r.code === "conflict" || r.code === "not-found") {
          setReplacing(null);
          setDeleting(null);
          load(true);
        }
      }
    });

  const fieldCode = code === "invalid-name" || code === "reserved" || code === "duplicate" || code === "invalid-value";

  return (
    <div data-setting="project.env" className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">{t("env.title")}</h3>
      <p className="text-xs text-muted-foreground">{t("env.note")}</p>
      <VercelEnvLine projectId={projectId} open={open} meta={meta} onChanged={() => load(true)} />
      {code && (
        <p role="alert" className="text-xs text-status-stale">
          {t(`env.err.${code}`)}
        </p>
      )}
      {items === null ? (
        !code && <p className="text-sm text-muted-foreground">{t("env.loading")}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("env.empty")}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((i) => (
            <li key={i.name} className="space-y-1">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono">{i.name}</span>
                <span className="font-mono text-muted-foreground">{t("env.mask")}</span>
                <SyncMark item={i} />
                <span className="ml-auto text-xs text-muted-foreground">{i.updatedAt}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    setReplacing(replacing === i.name ? null : i.name);
                    setDeleting(null);
                    setValue("");
                  }}
                >
                  {t("env.replace")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    setDeleting(deleting === i.name ? null : i.name);
                    setReplacing(null);
                  }}
                >
                  <Trash2 className="size-4" aria-label={t("env.delete")} />
                </Button>
              </div>
              {replacing === i.name && (
                <div className="flex gap-2">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    aria-label={t("env.valueLabel")}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => submit({ op: "replace", name: i.name, value, expectedRevision: i.revision })}
                  >
                    {pending ? t("env.saving") : t("env.replaceSave")}
                  </Button>
                </div>
              )}
              {deleting === i.name && (
                <div className="flex items-center gap-2 text-sm">
                  <span>
                    <span className="font-mono">{i.name}</span>
                    {t("env.deleteConfirm")}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(null)}>
                    {t("env.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={pending}
                    onClick={() => submit({ op: "delete", name: i.name, expectedRevision: i.revision })}
                  >
                    {pending ? t("env.saving") : t("env.deleteConfirmYes")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {only.length > 0 && (
        <ul className="space-y-1">
          {only.map((o) => (
            <li key={o.name} className="space-y-1">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono">{o.name}</span>
                <SyncMark item={o} />
                {o.kind === "vercel_only" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    disabled={pending}
                    onClick={() => {
                      setFilling(filling === o.name ? null : o.name);
                      setValue("");
                    }}
                  >
                    {t("env.fillValue")}
                  </Button>
                )}
              </div>
              {filling === o.name && (
                <div className="flex gap-2">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    aria-label={t("env.valueLabel")}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <Button size="sm" disabled={pending || !value} onClick={() => submit({ op: "create", name: o.name, value })}>
                    {pending ? t("env.saving") : t("env.add")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          className="font-mono"
          placeholder={t("env.nameLabel")}
          aria-label={t("env.nameLabel")}
          aria-invalid={fieldCode || undefined}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          type="password"
          autoComplete="new-password"
          placeholder={t("env.valueLabel")}
          aria-label={t("env.valueLabel")}
          value={replacing ? "" : value}
          disabled={!!replacing}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button size="sm" disabled={pending || !name || !!replacing} onClick={() => submit({ op: "create", name, value })}>
          {pending && !replacing ? t("env.saving") : t("env.add")}
        </Button>
      </div>
    </div>
  );
}

/** §설정이 프로젝트와 공통으로 갈린다 — 트리 첫 그룹의 유일한 노드가 여는 패널(§비주얼 §45 ⑫).
 *  다섯 자리(해석 결과 · 온톨로지 마이그레이션 · 온톨로지 가져오기 · 이름 · 등록 해제)는 옛
 *  `ProjectSettingsDialog`에서 그대로 옮겨 온 것이다 — 조작도 문구도 안 바뀐다(결정 1 · 3).
 *  `active`가 꺼지거나(다른 노드 선택) `open`이 닫히면 확인 화면을 되돌린다(⑫(3) 수명). */
function ProjectSection({
  id,
  name,
  shortRoot,
  className,
  active,
  open,
  closeDialog,
  onUnregistered,
}: {
  id: string;
  name: string;
  shortRoot: string;
  className?: string;
  active: boolean;
  open: boolean;
  closeDialog: () => void;
  /** 레지스트리에서 뺀 뒤 호출된다 — 지금 보던 화면이 그 프로젝트였으면 어디로 보낼지는
   *  호출부(전환기)가 안다. 이 컴포넌트는 "지금 어디 있나"를 모른다. */
  onUnregistered?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [pending, start] = useTransition();
  const [view, setView] = useState<ResolvedView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [newName, setNewName] = useState(name);

  const load = useCallback(() => {
    start(async () => {
      setError(null);
      const r = await resolveProjectAction(id);
      if ("rows" in r) setView(r);
      else setError(r.message);
    });
  }, [id]);

  // 옛 `ProjectSettingsDialog`과 같은 자리 — 열릴 때마다 다시 읽는다(`5e7d0faf`)
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  // 다른 노드로 옮기거나 다이얼로그가 닫히면 확인 화면이 남아 있지 않는다(⑫(3) 수명)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 되돌리는 한 갈래뿐이라 연쇄 렌더가 안 난다(위 주석)
    if (!active || !open) setConfirming(false);
  }, [active, open]);

  return (
    <section className={cn("space-y-2 border-t pt-4 md:border-t-0 md:pt-0", className)}>
      <h3 data-setting="project" className="text-sm font-medium">
        {name}
      </h3>
      <p className="font-mono text-xs break-all text-muted-foreground">{shortRoot}</p>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>{t("project.settings.readFailedTitle")}</AlertTitle>
          <AlertDescription>
            <span className="font-mono text-xs break-all">{error}</span>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex items-center justify-between gap-4">
        <h3 data-setting="project.resolve" className="text-sm font-medium">
          {t("project.settings.resolveResultsHeading")}
        </h3>
        <Button variant="outline" size="sm" disabled={pending} onClick={load}>
          {pending ? t("project.settings.loading") : t("project.settings.reload")}
        </Button>
      </div>
      {view ? (
        <>
          <ConfigTable view={view} />
          <div data-setting="project.migration">
            <OntologyMigration projectId={id} ticket={view.ontologyMigrationTicket} />
          </div>
          <div data-setting="project.import" className="space-y-2 border-t pt-4">
            <OntologyImport projectId={id} tickets={view.ontologyImportTickets} />
          </div>
          <div data-setting="project.ontologyLocation" className="space-y-2 border-t pt-4">
            <h3 className="text-sm font-medium">{t("ontology.location.edit")}</h3>
            <OntologyLocationEditor
              projectId={id}
              initialValue={view.ontologyLocation.assumed ? "" : view.ontologyLocation.value}
              locale={locale}
              placeholder={t("ontology.location.placeholder")}
              saveLabel={t("ontology.location.save")}
              failureTitle={t("ontology.location.saveFailed")}
              browseLabel={t("ontology.location.browse")}
            />
          </div>
          <OntologyMetricsField projectId={id} open={open} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("project.settings.loading")}</p>
      )}

      <div data-setting="project.rename" className="space-y-2 border-t pt-4">
        <Label htmlFor={`rename-${id}`}>{t("project.settings.renameLabel")}</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`rename-${id}`}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await renameProjectAction(id, newName);
                if (r.ok) closeDialog();
                else setError(r.message ?? t("project.settings.renameFailed"));
              })
            }
          >
            {t("project.settings.save")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("project.settings.slugNotePrefix")} <span className="font-mono">{id}</span>
          {t("project.settings.slugNoteSuffix")}
        </p>
      </div>

      <ProjectHostingField projectId={id} open={open} />
      <IntegrationBranchField projectId={id} open={open} />
      <SlimCheckoutField projectId={id} open={open} />
      <ProjectEnvField projectId={id} open={open} />

      {/* 자리 5 — 등록 해제. 확인은 이 자리 안에서 뜬다(결정 4) — 다이얼로그 머리도 트리도
          안 갈린다 */}
      <div data-setting="project.unregister" className="border-t pt-4">
        {confirming ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("project.settings.confirmTitle")}</p>
            <p className="text-sm text-muted-foreground">
              &quot;{name}&quot;{t("project.settings.confirmDescSuffix")}
            </p>
            <p className="font-mono text-xs break-all">{shortRoot}</p>
            <p className="text-sm text-muted-foreground">{t("project.settings.confirmNote")}</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" autoFocus onClick={() => setConfirming(false)}>
                {t("project.settings.cancel")}
              </Button>
              <Button
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await unregisterProjectAction(id);
                    if (r.ok) {
                      closeDialog();
                      onUnregistered?.();
                    } else setError(r.message ?? t("project.settings.unregisterFailed"));
                  })
                }
              >
                {t("project.settings.unregisterButton")}
              </Button>
            </div>
          </div>
        ) : (
          // 빨강을 쓰지 않는다: 파일을 지우지 않고 다시 등록하면 돌아온다(§8)
          <Button variant="outline" onClick={() => setConfirming(true)}>
            <Unlink aria-hidden />
            {t("project.settings.unregisterButton")}
          </Button>
        )}
      </div>
    </section>
  );
}

export function SettingsDialog({
  auth,
  trigger = "icon",
  project = null,
  initialNode: initialNodeProp,
  open: openProp,
  onOpenChange: onOpenChangeProp,
  onUnregistered,
}: {
  auth: AuthView;
  /** `icon` = 두 셸 헤더 우측 끝. `link` = 셸 알림 종 ① 항목의 `토큰 저장`(§0-10 문구 표 ①).
   *  `text` = 홈 헤더(랜딩 `.btn`, §비주얼 §46 ③ — 아이콘 0개·글자만·`인증 필요` 확장 없음).
   *  `none` = 여는 손잡이를 안 그린다 — `open`·`onOpenChange`를 호출부가 쥔다(§설정이 프로젝트와
   *  공통으로 갈린다 결정 3 — 목록 행 톱니·전환기 레일 톱니가 이 벌로 연다). */
  trigger?: "icon" | "link" | "text" | "none";
  /** 트리 첫 그룹 `프로젝트`의 유일한 노드(결정 1). 없으면 그 그룹이 통째로 안 뜬다(결정 2). */
  project?: { id: string; name: string; shortRoot: string } | null;
  /** 다이얼로그가 열릴 때 트리에서 처음 선택되는 노드 — 안 주면 `claude`다(§0-15 §첫 선택).
   *  톱니 둘(`trigger="none"`)만 `"project"`를 준다(결정 3). */
  initialNode?: SettingsNode;
  /** `trigger="none"`일 때만 쓴다 — 호출부가 쥔 열림 상태. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 프로젝트 등록 해제 뒤 호출된다 — 지금 보던 화면이 그 프로젝트였으면 어디로 보낼지는
   *  호출부(전환기)가 안다. `trigger="none"`에서만 의미가 있다. */
  onUnregistered?: () => void;
}) {
  const controlled = trigger === "none";
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlled ? (openProp ?? false) : internalOpen;
  const setOpen = controlled ? (onOpenChangeProp ?? (() => {})) : setInternalOpen;
  const [pending, start] = useTransition();
  const [token, setToken] = useState("");
  const [label, setLabel] = useState(""); // 층 ③ 라벨 칸(선택, P180-1 · §0-13 §라벨)
  const [result, setResult] = useState<{ savedAt?: string; error?: string }>({});
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [code, setCode] = useState("");
  // §0-13 §화면 — 층 ②·③(발급·직접 넣기)을 토큰 목록 자리에 딸린 하나의 자리로 접는다.
  // 닫혀 있다가도 인증이 필요하면 자동으로 펼친다(아래 `onOpenChange` · 폴링 effect의 `savedAt` 판정).
  const [addOpen, setAddOpen] = useState(false);
  // §0-13 §트리거 문구 — 잠김에서 행이 있으면 트리거가 `추가`가 아니라 `변경`이다. 행 수는
  // `TokensSection`만 안다 — `readTokenRowsAction`을 여기서 또 부르지 않고 그 컴포넌트가 이미
  // 읽은 값을 콜백으로 올려 받는다.
  const [accountCount, setAccountCount] = useState<number | null>(null);
  // §0-18 §읽는 쪽 — 동기 `isMultiToken()` 다섯 자리가 갈린 상태. `auth`(서버 `AuthView`) 프롭에
  // 안 얹는 이유는 `readTokenRowsAction` 주석과 같다 — 이 컴포넌트를 그리는 자리가 셋이라 값
  // 하나 때문에 레이아웃 둘·컴포넌트 둘의 프롭이 같이 는다. 다이얼로그가 열릴 때 서버 액션
  // 하나로 여기서 읽고, `TokensSection`·`MultiplaySection`에는 보통 프롭으로 내린다(`accountCount`
  // 콜백과 같은 벌) — 그래야 `다중계정 허용`을 켠 순간 셋 다 재시작 없이 같은 값을 본다
  // (§0-18 §검증 2). `null`(로딩 중)은 잠김 쪽으로 그린다.
  const [multiToken, setMultiToken] = useState<boolean | null>(null);
  // §0-15 트리 선택 — 첫 선택은 `claude`다(§45 ③), 종 CTA로 열려도 같다. 톱니 둘로 열렸을 때만
  // `initialNode`가 `"project"`다(결정 3) — `controlled` 인스턴스는 대상이 바뀔 때마다 호출부가
  // `key`로 이 컴포넌트를 다시 마운트하므로(`projects-ui.tsx`·`project-switcher.tsx`) 이 초기값이
  // 그때마다 다시 먹는다.
  // P588 결정 1: 안 주면 프로젝트를 받은 다이얼로그는 `project`, 아니면 `claude`다(`needsAuth`는 여는 자리에서 `claude`가 이긴다).
  const initialNode: SettingsNode = initialNodeProp ?? (project ? "project" : "claude");
  const [activeNode, setActiveNode] = useState<SettingsNode>(initialNode);
  // 워커 노드 맨 아래 `고급`(P545 결정 2) - 기본으로 접혀 있고 비상정지 배너 링크만 펼쳐서 연다
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // 저장 직후엔 서버 프롭이 아직 옛 값이다 — 방금 쓴 것이 이긴다(층 ②·③ 어느 쪽이든)
  const savedAt = setup?.savedAt ?? result.savedAt ?? auth.savedAt;
  // 토큰이 없어도 **claude 워커가 하나도 없으면** 이 컴퓨터는 이 토큰을 안 쓴다 — 안 알려 준다(§0-4)
  const needsAuth = !savedAt && auth.claudeUsed;
  // §0-16 §설정 노드 — 트리 라벨·검색 인덱스 이름에 쓰는 그 하나의 키
  const t = useT();
  const locale = useLocale();
  const languageLabel = t("settings.language.label");
  const autonomyLabel = t("settings.autonomy.label");

  // §0-15 §검색 — 항목 열 전부 + 트리 노드 이름 자신(§45 ④). 키설정 8줄은 `DEFAULT_KEYMAP`에서
  // 유도한다(레지스트리에 문자열 복사 0) — 이름을 옮기면 검색도 저절로 따라온다(§0-6).
  const projectGroupCrumb = t("settings.tree.projectGroup");
  const authCrumb = t("settings.tree.authGroup");
  // §0-17 — 이름은 §4-3 카탈로그의 엔진 id 그대로다. 사전 키가 아니다(id는 번역이 없다).
  const claudeCrumb = "claude";
  const keymapCrumb = t("settings.tree.keymap");
  const statsCrumb = t("settings.tree.stats");
  const mcpCrumb = t("settings.tree.mcp");
  const webhookCrumb = t("settings.tree.webhook");
  const workersCrumb = t("settings.tree.workers");
  const multiplayCrumb = t("settings.tree.multiplay");
  const searchIndex: SearchEntry[] = [
    // §설정이 프로젝트와 공통으로 갈린다 결정 1 §검색 인덱스 — 노드 자신 + 자리 다섯(§비주얼 §45
    // ⑫(5)). `claude`가 `인증` 그룹 안에서 crumbs=authCrumb를 쓰는 것과 같은 벌이다 — 홈에서 연
    // 자리(`project`가 없다)에는 이 여섯이 하나도 안 실린다(결정 2).
    ...(project
      ? ([
          { node: "project", crumbs: projectGroupCrumb, name: project.name, anchor: "project" },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("project.settings.resolveResultsHeading"),
            anchor: "project.resolve",
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("project.ontologyMigration.title"),
            anchor: "project.migration",
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("ontology.import.folderLabel"),
            anchor: "project.import",
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("project.settings.renameLabel"),
            anchor: "project.rename",
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("settings.tree.hosting"),
            anchor: "project.hosting",
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("project.slim.label"),
            anchor: "project.slimCheckout",
            alias: "비우기 slim", // 어느 언어에서든 둘 다 잡힌다
          },
          {
            node: "project",
            crumbs: `${projectGroupCrumb} › ${project.name}`,
            name: t("project.settings.unregisterButton"),
            anchor: "project.unregister",
          },
        ] satisfies SearchEntry[])
      : []),
    { node: "claude", crumbs: authCrumb, name: claudeCrumb, anchor: "claude" },
    {
      node: "claude",
      crumbs: `${authCrumb} › ${claudeCrumb}`,
      name: t("settings.search.claudeCli"),
      anchor: "claude.cli",
    },
    {
      node: "claude",
      crumbs: `${authCrumb} › ${claudeCrumb}`,
      name: t("settings.search.claudeAccounts"),
      anchor: "claude.accounts",
    },
    {
      node: "claude",
      crumbs: `${authCrumb} › ${claudeCrumb}`,
      name: t("settings.search.claudeAdd"),
      anchor: "claude.add",
    },
    // §0-17 — codex·grok·agy는 노드 이름 하나만 인덱스에 싣는다. 엔진별 CLI·자격증명 항목은
    // 인덱스에 안 더한다(§0-17 §검증 6).
    ...auth.otherEngines.map(
      (e): SearchEntry => ({ node: e.engine, crumbs: authCrumb, name: e.engine, anchor: e.engine }),
    ),
    { node: "keymap", crumbs: "", name: keymapCrumb, anchor: "keymap" },
    ...DEFAULT_KEYMAP.map(
      (a): SearchEntry => ({
        node: "keymap",
        crumbs: keymapCrumb,
        name: actionName(locale, a.id),
        anchor: a.id,
      }),
    ),
    {
      node: "keymap",
      crumbs: keymapCrumb,
      name: t("settings.keymap.resetAll"),
      anchor: "keymap.resetAll",
    },
    { node: "stats", crumbs: "", name: statsCrumb, anchor: "stats" },
    {
      node: "stats",
      crumbs: statsCrumb,
      name: t("settings.search.statsStatus"),
      anchor: "stats.status",
    },
    {
      node: "stats",
      crumbs: statsCrumb,
      name: t("settings.search.statsToggle"),
      anchor: "stats.toggle",
    },
    { node: "mcp", crumbs: "", name: mcpCrumb, anchor: "mcp" },
    { node: "hosting", crumbs: "", name: t("settings.tree.hosting"), anchor: "hosting" },
    { node: "mcp", crumbs: mcpCrumb, name: t("settings.mcp.on"), anchor: "mcp.status" },
    { node: "language", crumbs: "", name: languageLabel, anchor: "language" },
    {
      node: "language",
      crumbs: languageLabel,
      name: t("settings.language.ko"),
      anchor: "language.ko",
    },
    {
      node: "language",
      crumbs: languageLabel,
      name: t("settings.language.en"),
      anchor: "language.en",
    },
    // §주도성 §설정 노드 검색 — 노드 자신 하나면 충분하다(수용조건 10). 라디오 다섯 줄은
    // 이름이 아니라 문장이라 검색 색인에 안 싣는다(다른 노드의 상태 줄과 같은 판단).
    { node: "autonomy", crumbs: "", name: autonomyLabel, anchor: "autonomy" },
    // §P517 결정 7 — `오토파일럿` - `autopilot`을 쳐도 주도성 노드가 나온다(이름은 로케일 사전).
    {
      node: "autonomy",
      crumbs: autonomyLabel,
      name: t("settings.autonomy.autopilot"),
      anchor: "autonomy.autopilot",
      alias: "오토파일럿 autopilot", // 어느 언어에서든 둘 다 잡힌다
    },
    // §0-10 §화면 · §비주얼 §45 ⑪ 검색 — 노드 이름 하나 + 항목 둘(§검색 층 규칙 그대로).
    // 지금 상태 한 줄은 값이라 안 싣는다(정적 인덱스에 실을 이름이 없다).
    { node: "webhook", crumbs: "", name: webhookCrumb, anchor: "webhook" },
    {
      node: "webhook",
      crumbs: webhookCrumb,
      name: t("settings.webhook.urlLabel"),
      anchor: "webhook.url",
    },
    {
      node: "webhook",
      crumbs: webhookCrumb,
      name: t("settings.webhook.test"),
      anchor: "webhook.test",
    },
    // §4-16 §롤백 §검색 인덱스 — 노드 자신 + 항목 둘(전체 워커 · 필터). `공통 워커 풀` 항목은
    // 롤백으로 빠졌다.
    { node: "workers", crumbs: "", name: workersCrumb, anchor: "workers" },
    {
      node: "workers",
      crumbs: workersCrumb,
      name: t("settings.workers.allHeading"),
      anchor: "workers.all",
    },
    {
      node: "workers",
      crumbs: workersCrumb,
      name: t("settings.workers.filterCrumb"),
      anchor: "workers.filter",
    },
    // §0-18 §기본값이 된다 — 패널이 잠금 밖으로 나온 뒤로 이 세 줄은 조건 없이 뜬다(§검증 5).
    // 노드 자신 + 토글 둘(§0-18 §패널).
    { node: "multiplay" as const, crumbs: "", name: multiplayCrumb, anchor: "multiplay" },
    {
      node: "multiplay" as const,
      crumbs: multiplayCrumb,
      name: t("settings.search.multitokenToggle"),
      anchor: "multiplay.allow",
    },
    {
      node: "multiplay" as const,
      crumbs: multiplayCrumb,
      name: t("settings.search.multiplayToggle"),
      anchor: "multiplay.toggle",
    },
  ];

  const [query, setQuery] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  const highlightedRef = useRef<HTMLElement | null>(null);

  const clearHighlight = () => {
    highlightedRef.current?.classList.remove("rounded-md", "ring-2", "ring-primary");
    highlightedRef.current = null;
  };

  // §45 ⑥ 하이라이트 — 링 하나(밑면 무수정) + 포커스(AT 채널) + 즉시 스크롤. `tabIndex`는
  // 이미 포커스 가능한 요소(버튼 등)를 실수로 짚었을 때 탭 순서를 깨지 않도록 음수일 때만 준다.
  const applyHighlight = (anchor: string) => {
    clearHighlight();
    const el = panelRef.current?.querySelector<HTMLElement>(`[data-setting="${anchor}"]`);
    if (!el) return;
    el.classList.add("rounded-md", "ring-2", "ring-primary");
    if (el.tabIndex < 0) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "center" });
    highlightedRef.current = el;
  };

  // 트리에서 직접 고르는 것 — 검색이 아니라 사람이 다른 노드를 눌렀다(§45 ⑥ 수명 ③)
  const selectNode = (node: SettingsNode) => {
    setActiveNode(node);
    clearHighlight();
  };

  // 결과 선택 — 그 노드로 이동 + 질의를 비워 목록을 닫고(패널이 다시 보인다) + 하이라이트를 건다.
  // `flushSync`로 노드 전환을 먼저 커밋시킨다 — 안 그러면 `md:hidden`이 아직 안 걷힌 섹션을
  // `querySelector`가 짚는다(md+에서 숨은 섹션은 앵커가 있어도 스크롤·포커스가 안 먹는다).
  const selectSearchResult = (entry: SearchEntry) => {
    setQuery("");
    flushSync(() => setActiveNode(entry.node));
    applyHighlight(entry.anchor);
  };

  // `⌘;`(§0-6 `settings.open`) — 두 셸 어디서나 이 다이얼로그를 연다. **`icon` 트리거만 듣는다**:
  // 프로젝트 셸에는 이 컴포넌트가 둘(헤더 버튼 · 알림 종 ① 항목의 CTA)이고 둘 다 들으면 키 한 번에
  // 다이얼로그가 둘 열린다. 헤더 버튼은 두 셸에 항상 하나씩 있고 종 안은 조건부라 이쪽이 기준이다 —
  // 전역 상태도 URL 파라미터도 만들지 않는다는 §0-4의 자리 그대로다.
  // 글 쓰는 중 가드는 `useHotkey`가 들고, 캡처 중에는 위 캡처 상자의 `stopPropagation`이
  // 이벤트를 window까지 안 보낸다 — 이 키도 그래서 안 듣는다(§0-6 `언제 안 듣는가`).
  useHotkey("settings.open", () => {
    if (trigger === "icon") setOpen(true);
  });

  // `openWorkerSettingsNode`(위) — `공통` 배지가 이 다이얼로그를 `workers` 노드로 연다. 같은
  // 기준(`icon` 트리거만)으로 이중 오픈을 피한다. 여는 부수효과는 `onOpenChange(true)`와 같은
  // 셋(`addOpen` 초기화·`multiToken` 다시 읽기)이고, 마지막에 `activeNode`만 `workers`로 덮는다 —
  // 안 그러면 `onOpenChange`가 이미 `claude`로 되돌려 놓는다.
  useEffect(() => {
    // `text`는 홈 헤더(프로젝트 목록)의 유일한 인스턴스다 - 비상정지 배너 링크(P545)가 거기서도 열어야 한다
    if (trigger !== "icon" && trigger !== "text") return;
    const onOpen = (e: Event) => {
      setOpen(true);
      setAddOpen(needsAuth);
      setActiveNode("workers");
      setAdvancedOpen(!!(e as CustomEvent<{ advanced?: boolean }>).detail?.advanced);
      void readMultitokenAction().then(setMultiToken);
    };
    window.addEventListener(OPEN_WORKERS_NODE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WORKERS_NODE_EVENT, onOpen);
  }, [trigger, needsAuth]);

  useEffect(() => {
    if (trigger !== "icon" && trigger !== "text") return;
    const onOpen = () => {
      setOpen(true);
      setActiveNode("mcp");
    };
    window.addEventListener(OPEN_MCP_NODE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MCP_NODE_EVENT, onOpen);
  }, [trigger]);

  // `controlled`(트리거 `none`, 톱니 둘)는 이 컴포넌트에 `DialogTrigger`가 없어 `open` prop이
  // 호출부에서 바로 바뀐다 — Radix의 `onOpenChange`는 **사용자 상호작용 전용**이라 prop이 밖에서
  // `true`로 바뀌는 전이에는 안 불린다(`ProjectSettingsDialog`의 옛 주석·`5e7d0faf`와 같은 함정).
  // 그래서 열림 부수효과(§0-13 §추가 자동 펼침 · §0-18 §읽는 쪽)를 여기서 `open` 자체로 잡는다 —
  // 같은 행 톱니를 다시 눌러 재마운트 없이 다시 열어도 `activeNode`가 매번 `"project"`로 돌아온다.
  useEffect(() => {
    if (!controlled || !open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Radix가 안 부르는 전이라 여는 부수효과를 잡을 자리가 여기뿐이다(위 주석)
    setAddOpen(needsAuth);
    setActiveNode(initialNode);
    void readMultitokenAction().then(setMultiToken);
    // initialNode·needsAuth는 이 여닫음 한 판의 초기값이지 재실행 트리거가 아니다(`controlled`·`open`만 전이를 잰다)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 위 한 줄
  }, [controlled, open]);

  // 진행 로그는 폴링으로 받는다 — 이 앱에 소켓은 없다(세션 스트림과 같은 방식).
  // 돌고 있을 때만 돈다: `running`이 꺼지면 effect가 정리되고 폴링이 멈춘다.
  // 층 ②가 코드 입력 없이 끝나는 길도 여기서 닫는다 — `savedAt`이 폴링으로 늦게 도착하고, 층
  // ③·코드 보내기의 onSubmit(위 `setSetup(s); if (s.savedAt) setAddOpen(false);`)과 같은
  // 자리에서 같은 값 하나로 판정한다(§0-13 §저장이 끝나면).
  useEffect(() => {
    if (!setup?.running) return;
    const id = setInterval(async () => {
      const s = await pollSetupAction();
      setSetup(s);
      if (s.savedAt) setAddOpen(false);
    }, 1000);
    return () => clearInterval(id);
  }, [setup?.running]);

  // §0-13 §`추가`를 다시 열면 지난 시도가 안 보인다 — 다이얼로그 닫힘·팝오버 열림 두 자리가
  // 나눠 쓰는 초기화 손 하나(층 ②-③ 상태 다섯). 발급이 도는 중(`setup.running`)이면 아무것도
  // 안 비운다 — 살아 있는 pty로 가는 진행 로그·코드 칸을 지우면 폴링 effect가 정리돼 결과를
  // 영영 못 받는다.
  const resetAddAttempt = () => {
    if (setup?.running) return;
    setToken("");
    setLabel("");
    setResult({});
    setCode("");
    setSetup(null);
  };

  // 닫는 손 하나 — Radix가 부르는 `onOpenChange(false)`(오버레이·`Esc`)와 `ProjectSection`의
  // `closeDialog`(이름 저장·등록 해제 성공)가 같이 쓴다. 두 자리 다 이 다이얼로그를 닫으면서
  // 옆의 인증 층 상태(추가 폼·하이라이트·`setup-token` pty)까지 같이 정리해야 해서다 — 프로젝트
  // 노드 하나만 닫고 나머지는 그대로 두면 다음에 열었을 때 지난 추가 시도가 남아 있다.
  const closeSettings = () => {
    setOpen(false);
    resetAddAttempt();
    setAddOpen(false);
    setAdvancedOpen(false);
    setQuery("");
    setMultiToken(null);
    clearHighlight(); // §45 ⑥ 수명 ④ — 다이얼로그가 닫히면 하이라이트도 죽는다
    // 닫으면 죽인다 — 살아남은 `setup-token`은 pty를 물고 다음 시도를 막는다(§0-4)
    void stopSetupAction();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setOpen(true);
          // 토큰이 없어 인증이 필요하면 열자마자 그 경로가 보인다 — 클릭을 더 요구하지 않는다.
          setAddOpen(needsAuth);
          setActiveNode(needsAuth ? "claude" : initialNode);
          // §0-18 §읽는 쪽 — 이 함수 몸통이 직접 쓰는 세 자리(설명·트리거 문구·힌트)의 상태.
          // `TokensSection`은 자기 몫을 자기가 읽는다(위 그 컴포넌트의 effect).
          void readMultitokenAction().then(setMultiToken);
        } else {
          closeSettings();
        }
      }}
    >
      {/* 인증이 필요하면 **이 버튼이** 알려 준다 — 배지를 따로 세우지 않는다(§0-4 · §비주얼 §4).
          그때만 아이콘 칸(size-9 정사각)을 풀어 글자를 들인다. 접근가능 이름은 두 경우 다
          `t("settings.dialog.title")`로 같다. `trigger="none"`은 여는 손잡이를 안 그린다 —
          호출부가 이미 자기 버튼(행 톱니 · 레일 톱니)으로 `open`을 쥔다(§설정이 프로젝트와
          공통으로 갈린다 결정 3). */}
      {trigger !== "none" && (
        <DialogTrigger
          render={
            trigger === "icon" ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("settings.dialog.title")}
                className={needsAuth ? "w-auto gap-1 px-2" : undefined}
              >
                <Settings aria-hidden />
                {needsAuth && (
                  <>
                    <TriangleAlert aria-hidden className="text-status-stale" />
                    <span className="text-sm">{t("settings.dialog.needsAuth")}</span>
                  </>
                )}
              </Button>
            ) : trigger === "text" ? (
              <button type="button" className="btn">
                {t("settings.dialog.title")}
              </button>
            ) : (
              <button type="button" className="text-sm underline">
                {t("settings.dialog.triggerLink")}
              </button>
            )
          }
        />
      )}
      {/* 폭·높이는 §비주얼 §45(요구 `6793ecb7`)가 고정한 값이다 — 패널 내용폭 480 정박에서
          역산된다. `md:overflow-hidden`이 다이얼로그 쪽 스크롤을 닫는다 — md+에서는 패널만
          스크롤한다(아래 SidebarProvider). md 미만은 종전처럼 다이얼로그 하나가 스크롤한다. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto md:overflow-hidden sm:max-w-[44rem]">
        <DialogHeader>
          <DialogTitle>{t("settings.dialog.title")}</DialogTitle>
          <DialogDescription>{t("settings.dialog.description")}</DialogDescription>
        </DialogHeader>

        {/* 2단 행 하나가 `Command`다(§45 ① §개정 · §0-15 §검색) — 그릇 후보는 이미 설치된
            `command`(§4-1 전환기 선례), 고르는 이유는 키보드(↑↓·Enter·활성 항목 표식이 전부
            등록 항목이다). 덮는 것은 `p-1` 하나 — 나머지 등록 클래스는 이 자리에서 하는 일이
            없다(배경·모서리가 다이얼로그 면과 같은 값이라 안 보인다, §45 ①). `filter`를 안
            준다 — cmdk 기본 필터(대소문자 무시 부분수열)가 §0-15의 하한(부분 일치)을 덮는다.
            `gap-4`가 없다 — 자식이 SidebarProvider 하나다(검색칸이 트리 안으로 옮겨서). */}
        <Command className="min-h-0 min-w-0 p-0">
          {/* 2단 행 자신이다(§45 ① · §34 ①) — `Sidebar`가 `collapsible="none"`에서도
              `useSidebar()`를 무조건 부르므로 Provider가 있어야 한다. `min-h-0`이 Provider 기본
              `min-h-svh`를 덮는다 — 안 덮으면 다이얼로그가 뷰포트 높이만큼 자란다. `min-w-0`은
              그리드 아이템(`DialogContent`가 `grid`)의 `min-width: auto` 함정을 막는다(§3).
              행 상한이 `7.75rem`이다 — 검색칸이 트리로 들어가 행 밖 세로가 144에서 92로 줄었다
              (§45 ②). */}
          <SidebarProvider className="min-h-0 min-w-0 flex-col gap-4 md:h-[32rem] md:max-h-[calc(100dvh-7.75rem)] md:flex-row">
          {/* 왼쪽 열 — 요구 `530f8e2c`가 더하는 요소 하나(§45 ①). 검색칸과 트리가 md+에서 한
              상자(테두리·면·폭)를 나누고 md 미만에서는 그 상자가 안 걸려 검색칸만 남는다(종전
              검색 줄과 같은 모양). `Sidebar`가 지던 상자 클래스가 여기로 옮겨 왔다. */}
          <div className="flex flex-col gap-2 md:w-44 md:shrink-0 md:rounded-lg md:border md:bg-surface md:p-1">
            <CommandInput
              autoFocus
              placeholder={t("settings.search.placeholder")}
              aria-label={t("settings.search.placeholder")}
              value={query}
              onValueChange={(v) => {
                setQuery(v);
                clearHighlight(); // §45 ⑥ 수명 ② — 질의가 갈리거나 비워지면 하이라이트가 죽는다
              }}
              onKeyDown={(e) => {
                // `Esc` 두 번 — 질의가 있으면 질의만 비운다(같은 자리의 캡처 상자 `stopPropagation`과
                // 같은 전제: 안 막으면 Radix가 다이얼로그까지 닫는다, §45 ④).
                if (e.key === "Escape" && query !== "") {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {/* md 미만(767 이하)은 트리가 없다 — 종전 모양(섹션 넷 세로 나열 + 단일 스크롤)이
                그대로 뜨고 검색칸만 그대로다(§45 ③). `w-full`이 등록 `w-(--sidebar-width)`를 덮고
                `bg-transparent`는 다크에서 필요하다(`--sidebar` 0.205 ≠ `--surface` 0.18, ③). */}
            <Sidebar collapsible="none" className="hidden min-h-0 w-full flex-1 bg-transparent md:flex">
              <SidebarContent className="gap-4 px-1 pb-1">
              {/* 첫 그룹 — 프로젝트를 받은 자리에서만 뜬다(결정 2). 노드는 하나, 이름은
                  그 프로젝트의 이름 — sans, 표식 칸 없음(§비주얼 §45 §프로젝트 노드). */}
              {project && (
                <SidebarGroup className="p-0">
                  <SidebarGroupLabel className="text-muted-foreground">
                    {projectGroupCrumb}
                  </SidebarGroupLabel>
                  <SidebarMenu aria-label={projectGroupCrumb}>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={activeNode === "project"}
                        aria-current={activeNode === "project" ? "true" : undefined}
                        onClick={() => selectNode("project")}
                      >
                        <span className="truncate">{project.name}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroup>
              )}
              <SidebarGroup className="p-0">
                <SidebarGroupLabel className="text-muted-foreground">{authCrumb}</SidebarGroupLabel>
                <SidebarMenu aria-label={authCrumb}>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "claude"}
                      aria-current={activeNode === "claude" ? "true" : undefined}
                      onClick={() => selectNode("claude")}
                    >
                      <span className="truncate font-mono">{claudeCrumb}</span>
                      <NotInstalledMark show={auth.cli === null} />
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {/* §0-17 — 나머지 §4-3 카탈로그 엔진. 목록을 여기서 다시 적지 않는다
                      (`auth.otherEngines`가 이미 그 카탈로그의 유도값이다 — 카탈로그가 늘면
                      이 트리도 는다). */}
                  {auth.otherEngines.map((e) => (
                    <SidebarMenuItem key={e.engine}>
                      <SidebarMenuButton
                        isActive={activeNode === e.engine}
                        aria-current={activeNode === e.engine ? "true" : undefined}
                        onClick={() => selectNode(e.engine)}
                      >
                        <span className="truncate font-mono">{e.engine}</span>
                        <NotInstalledMark show={e.cli === null} />
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroup>
              {/* 둘째 그룹은 머리가 없다 — `키설정`·`사용 통계`는 최상위 노드 자신이 항목인
                  분류다(§45 ③). 묶는 낱말을 새로 만들지 않는다. */}
              <SidebarGroup className="p-0">
                <SidebarMenu aria-label={t("settings.tree.categoryGroup")}>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "keymap"}
                      aria-current={activeNode === "keymap" ? "true" : undefined}
                      onClick={() => selectNode("keymap")}
                    >
                      <span>{keymapCrumb}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "stats"}
                      aria-current={activeNode === "stats" ? "true" : undefined}
                      onClick={() => selectNode("stats")}
                    >
                      <span>{statsCrumb}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "mcp"}
                      aria-current={activeNode === "mcp" ? "true" : undefined}
                      onClick={() => selectNode("mcp")}
                    >
                      <span>{mcpCrumb}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "hosting"}
                      aria-current={activeNode === "hosting" ? "true" : undefined}
                      onClick={() => selectNode("hosting")}
                    >
                      <span>{t("settings.tree.hosting")}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {/* §0-16 다섯째 노드 — 넷과 같은 그릇, 같은 헤더 없는 그룹(§45 ③ 판정 그대로) */}
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "language"}
                      aria-current={activeNode === "language" ? "true" : undefined}
                      onClick={() => selectNode("language")}
                    >
                      <span>{languageLabel}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {/* §주도성 §설정 노드 결정 4 — `언어` 바로 아래, 같은 그릇·같은 헤더 없는 그룹 */}
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "autonomy"}
                      aria-current={activeNode === "autonomy" ? "true" : undefined}
                      onClick={() => selectNode("autonomy")}
                    >
                      <span>{autonomyLabel}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {/* §0-10 §화면 · §비주얼 §45 §개정 `475d3385` — 여섯째 노드, `언어` 다음이자
                      둘째 그룹의 마지막 줄. sans(엔진 넷의 `font-mono`가 아니다) - 표식이 설 수
                      없는 줄이다(§45 §표식). */}
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "webhook"}
                      aria-current={activeNode === "webhook" ? "true" : undefined}
                      onClick={() => selectNode("webhook")}
                    >
                      <span>{webhookCrumb}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {/* 열째 노드(§4-16 결정 5) — `설정 분류` 그룹의 마지막, `웹훅` 다음. sans, 표식 0개
                      (§비주얼 §68 ① — 분류 이름이지 엔진 id가 아니다). */}
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={activeNode === "workers"}
                      aria-current={activeNode === "workers" ? "true" : undefined}
                      onClick={() => selectNode("workers")}
                    >
                      <span>{workersCrumb}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroup>
            </SidebarContent>
            </Sidebar>
          </div>

          {/* 패널 — 선택된 노드 하나만 렌더한다(md+). 넷 다 항상 마운트해 두고 `md:hidden`으로
              가린다 — 조건부 마운트는 트리 선택마다 언마운트된 섹션의 데이터를 다시 읽고
              (`TokensSection`·`AnalyticsSection`의 마운트 시 fetch), 입력 중이던 캡처 상자·
              편집 칸의 상태를 날린다. 패딩 0 — 오른쪽 여백은 `DialogContent p-4`가 이미 낸다. */}
          <div ref={panelRef} className="relative min-w-0 flex-1 md:overflow-y-auto">
            {/* §45 ④ 목록 자리 — 패널을 덮는다(md+, 트리는 그대로 보인다) · md 미만은 흐름에 떠서
                섹션들을 밀어낸다. 뜨는 조건은 질의가 비어 있지 않을 때뿐이다. */}
            {query && (
              <CommandList className="max-h-72 bg-popover md:absolute md:inset-0 md:z-10 md:max-h-none">
                <CommandEmpty>{`"${query}"${t("settings.search.emptySuffix")}`}</CommandEmpty>
                {searchIndex.map((entry) => (
                  <CommandItem
                    key={entry.anchor}
                    value={[entry.crumbs, entry.name, entry.alias].filter(Boolean).join(" ")}
                    onSelect={() => selectSearchResult(entry)}
                  >
                    <span className="truncate">
                      {entry.crumbs && (
                        <span className="text-muted-foreground group-data-selected/command-item:text-foreground">
                          {entry.crumbs} ›{" "}
                        </span>
                      )}
                      {entry.name}
                    </span>
                  </CommandItem>
                ))}
              </CommandList>
            )}

            {/* 트리 첫 그룹의 패널 — 프로젝트를 받은 자리에서만 마운트한다. `project`가 없으면
                노드도 없어 `activeNode`가 `"project"`가 될 길이 없다(결정 2). */}
            {project && (
              <ProjectSection
                id={project.id}
                name={project.name}
                shortRoot={project.shortRoot}
                className={cn(activeNode !== "project" && "md:hidden")}
                active={activeNode === "project"}
                open={open}
                closeDialog={closeSettings}
                onUnregistered={onUnregistered}
              />
            )}

            <section className={cn("space-y-2", activeNode !== "claude" && "md:hidden")}>
              {/* 제목이 엔진 이름을 알려 준다 — 이 토큰을 읽는 것은 `TICKET_ENGINE[0]`이 claude인
                  워커뿐이다(`tick.sh:52`). 다른 엔진(Codex 등)은 자체 인증을 쓴다(§0-4).
                  §0-17 — 이름은 카탈로그 id 그대로, 넷 다 같은 벌(`font-mono`)이다. */}
              <h3 data-setting="claude" className="font-mono text-sm font-medium">
                {claudeCrumb}
              </h3>
              <p className="text-xs text-muted-foreground">
                {multiToken
                  ? t("settings.claude.descriptionMulti")
                  : t("settings.claude.descriptionSingle")}
              </p>

              {/* ⓪ 준비물 — 한 줄. 없으면 설치를 대신하지도 바깥으로 링크하지도 않는다(§0-4 ⓪) */}
              {auth.cli ? (
                <p data-setting="claude.cli" className="text-sm">
                  claude CLI —{" "}
                  <span className="font-mono text-xs break-all text-muted-foreground">{auth.cli}</span>
                </p>
              ) : (
                <p data-setting="claude.cli" className="flex items-center gap-2 text-sm">
                  <TriangleAlert aria-hidden className="size-4 shrink-0 text-status-stale" />
                  {t("settings.claude.cliMissing")}
                </p>
              )}

              {/* ① 목록 — 토큰 하나가 아니라 여러 계정을 확인·사용·활성화/비활성화·삭제한다(§0-13 §화면) */}
              <div data-setting="claude.accounts">
                <TokensSection refreshKey={savedAt} onCount={setAccountCount} multiToken={multiToken} />
              </div>

              {/* ②·③(발급·직접 넣기)은 상시 렌더되는 블록이 아니라 이 트리거 하나로 접힌다
                  (§0-13 §화면 — 목록 통합). 로직·문구·에러 처리는 무수정, 렌더 위치만 옮겼다.
                  §0-13 §트리거 문구 — 잠김(!multiToken)에서 행이 있으면 `추가`가 아니라
                  `변경`이다. 해금은 행 수와 무관하게 늘 `추가`(요구 `1681a5d9`). */}
              <Popover
                open={addOpen}
                onOpenChange={(o) => {
                  // §0-13 §`추가`를 다시 열면 지난 시도가 안 보인다 — 방아쇠는 열리는 것,
                  // 성공-실패를 안 가른다. `stopSetupAction()`은 안 부른다(`startSetup()`
                  // 첫 줄이 이미 `stopSetup()`을 부른다 — `lib/auth.ts:531`).
                  if (o) resetAddAttempt();
                  setAddOpen(o);
                }}
              >
                <PopoverTrigger render={<Button variant="outline" size="sm" data-setting="claude.add" />}>
                  {!multiToken && accountCount !== null && accountCount > 0
                    ? t("settings.claude.changeTrigger")
                    : t("common.add")}
                </PopoverTrigger>
                <PopoverContent align="start" className="w-96 max-h-[70vh] space-y-4 overflow-y-auto">
                  {/* ② 발급 — CLI에게 터미널을 대신 내어 준다 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-4">
                      <Label>{t("settings.claude.authBrowserLabel")}</Label>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={setup?.running}
                        onClick={() => start(async () => setSetup(await startSetupAction()))}
                      >
                        {setup?.running
                          ? t("settings.claude.authBrowserRunning")
                          : setup
                            ? t("settings.claude.authBrowserRetry")
                            : t("settings.claude.authBrowserStart")}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">{t("settings.claude.authBrowserDesc")}</p>

                    {setup && setup.lines.length > 0 && (
                      // 원문 그대로 흘리면 `Opening[12Gbrowser[20Gto`가 뜬다 — 서버가 escape를 걷어낸
                      // 뒤 사람이 읽을 줄만 넘긴다(§0-4)
                      <div className="max-h-40 overflow-y-auto rounded-md border bg-muted/40 p-2">
                        {setup.lines.map((l, i) => (
                          <p key={i} className="font-mono text-xs break-all text-muted-foreground">
                            {l}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* CLI가 코드를 기다린다(실측: `Paste code here if prompted`). 이 입력이 그
                        통로다 — 프롬프트 문구로 감지하지 않는다: 남의 TUI 문구는 바뀌고, 안 쓰면
                        그만인 칸이다 */}
                    {setup?.running && (
                      <form
                        className="flex items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          start(async () => {
                            const s = await sendSetupCodeAction(code);
                            setSetup(s);
                            setCode("");
                            if (s.savedAt) setAddOpen(false);
                          });
                        }}
                      >
                        <Input
                          className="font-mono"
                          placeholder={t("settings.claude.codePlaceholder")}
                          autoComplete="off"
                          spellCheck={false}
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                        />
                        <Button type="submit" variant="outline" disabled={!code.trim()}>
                          {t("settings.claude.codeSubmit")}
                        </Button>
                      </form>
                    )}

                    {/* 조용히 실패하지 않는다 — 사유 원문 + 다음 행동(§비주얼 §6 에러 3요소).
                        층 ③은 바로 아래 그대로 떠 있다: 이 폴백이 제품의 바닥이다(§0-4 천장 항) */}
                    {setup?.error && (
                      <Alert variant="destructive">
                        <TriangleAlert aria-hidden />
                        <AlertTitle>{t("settings.claude.authErrorTitle")}</AlertTitle>
                        <AlertDescription className="grid gap-1">
                          <span>{setup.error}</span>
                          {/* 원인 원문은 위 진행 로그가 이미 그대로 담고 있다 — 여기 문장을
                              `font-mono`로 쓰지 않는다(§비주얼 §3). 다음 행동은 `다시 시도`와 아래
                              층 ③ 둘이다 */}
                          <span>{t("settings.claude.authErrorFallback")}</span>
                        </AlertDescription>
                      </Alert>
                    )}
                    {setup?.savedAt && <p className="text-xs">{t("settings.claude.authSaved")}</p>}
                  </div>

                  {/* ③ 직접 넣기 */}
                  <form
                    className="space-y-2 border-t pt-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      start(async () => {
                        const r = await saveTokenAction(token, label);
                        setResult(r);
                        if (r.savedAt) {
                          setToken("");
                          setLabel("");
                          setAddOpen(false);
                        }
                      });
                    }}
                  >
                    <Label htmlFor="auth-token">{t("settings.claude.tokenLabel")}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="auth-token"
                        className="font-mono"
                        placeholder="sk-ant-oat…"
                        autoComplete="off"
                        spellCheck={false}
                        value={token}
                        onChange={(e) => {
                          setToken(e.target.value);
                          setResult({});
                        }}
                      />
                      <Button type="submit" disabled={pending}>
                        {pending ? t("common.saving") : t("common.save")}
                      </Button>
                    </div>
                    {/* 선택 칸 — 형식을 검증하지 않는다(§0-13 §라벨). 비우면 종전대로 `계정 N` */}
                    <Label htmlFor="auth-token-label">{t("settings.claude.tokenLabelOptional")}</Label>
                    <Input
                      id="auth-token-label"
                      placeholder={t("settings.tokens.labelPlaceholder")}
                      autoComplete="off"
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {multiToken
                        ? t("settings.claude.tokenHintMulti")
                        : t("settings.claude.tokenHintSingle")}
                    </p>
                    {result.error && <p className="text-xs text-destructive">{result.error}</p>}
                    {/* 삼키지 않는 것이 요건이지 미리 아는 것이 요건이 아니다 — 형식으로 거르지
                        않으므로 "저장했다"까지만 알려 준다(§0-4) */}
                    {result.savedAt && <p className="text-xs">{t("settings.claude.tokenSaved")}</p>}
                  </form>
                </PopoverContent>
              </Popover>
            </section>

            {/* claude 아닌 나머지 §4-3 카탈로그 엔진 — 각자 자기 트리 노드다(§0-17). 조작·문구는
                한 줄도 안 바뀐다 — 종전에 한 섹션으로 접혀 있던 껍데기가 노드마다 하나씩으로
                갈릴 뿐이다. */}
            {auth.otherEngines.map((e) => (
              <OtherEngineSection
                key={e.engine}
                engine={e}
                multiToken={multiToken}
                className={cn(activeNode !== e.engine && "md:hidden")}
              />
            ))}

            <KeymapSection className={cn(activeNode !== "keymap" && "md:hidden")} />
            <AnalyticsSection className={cn(activeNode !== "stats" && "md:hidden")} />
            <McpSection className={cn(activeNode !== "mcp" && "md:hidden")} />
            <HostingSection
              className={cn(activeNode !== "hosting" && "md:hidden")}
              currentProject={project?.id}
              onManage={() => selectNode("project")}
            />
            <LanguageSection className={cn(activeNode !== "language" && "md:hidden")} />
            <AutonomySection className={cn(activeNode !== "autonomy" && "md:hidden")} />
            <WebhookSection className={cn(activeNode !== "webhook" && "md:hidden")} />
            <WorkersSection
              className={cn(activeNode !== "workers" && "md:hidden")}
              closeDialog={() => setOpen(false)}
              advancedOpen={advancedOpen}
              onAdvancedToggle={setAdvancedOpen}
            />
            {/* §0-18 §자리 — 가리는 클래스가 다섯과 다르다: `hidden`이라 폭과 무관하게 검색으로
                고른 뒤에만 뜬다(§검증 11 — 767 이하에서도 세로로 쌓이는 섹션에 안 낀다).
                §0-18 §기본값이 된다 — 패널이 잠금 밖으로 나와 조건 없이 렌더한다. */}
            <MultiplaySection
              className={cn(activeNode !== "multiplay" && "hidden")}
              multiToken={multiToken}
              onMultiTokenChange={setMultiToken}
            />
          </div>
          </SidebarProvider>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
