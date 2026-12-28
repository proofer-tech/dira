"use client";

/** 페르소나 화면(`/p/<project>/personas`)의 클라이언트 조각 — 생성 · 편집 · 삭제.
 *
 *  fs를 만지는 건 서버 액션뿐이다(`app/p/[project]/personas/actions.ts`). 파일 하나에 모은 이유는
 *  `workers-ui.tsx`와 같다 — 같은 화면의 세 액션이 같은 문구(엔진이 WARN만 남긴다 · 이름 규칙)를
 *  쓰므로 쪼개면 자리가 갈린다. */
import { memo, type ReactNode, useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  createPersonaAction,
  createSquadAction,
  createSquadDesignTicketAction,
  issueSquadReviewTicketAction,
  deletePersonaAction,
  hidePersonaAction,
  unhidePersonaAction,
  deletePersonaMemoryAction,
  deleteSquadAction,
  installSkillAction,
  openPersonaProfileAction,
  purgeTrashAction,
  restoreTrashAction,
  copySharedToLocalAction,
  savePersonaAction,
  savePersonaEngineAction,
  savePersonaLimitAction,
  savePersonaSkillsAction,
  saveSquadMembersAction,
  saveSquadRulesAction,
  setPersonaColorAction,
  type PersonaResult,
} from "@/app/(app)/p/[project]/personas/actions";
import {
  deployPersonaAction,
  deploySquadAction,
  missingSquadMembersAction,
} from "@/app/(app)/p/[project]/personas/market-actions";
import { importPersonaAction, importSquadAction, previewMarketUpdateAction } from "@/app/(app)/market/actions";
import type { SquadMember } from "@/lib/projects";
import { Markdown } from "@/components/markdown";
import { MarkdownEditor } from "@/components/markdown-editor";
import type { RefIndex } from "@/lib/markdown-refs";
import type { Vault } from "@/lib/markdown-wikilinks";
import { useLocale, useT } from "@/components/language-provider";
import { wrap } from "@/lib/i18n";
// 왼쪽 목록 줄의 점도 보드·칸반·필터와 **같은 컴포넌트**다(§5) — 색 조회의 출처는 하나다
import { PersonaDot } from "@/components/persona-badge";
import { SelfHealAlert, useSelfHealRetry } from "@/components/self-heal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { AssignmentOptions, assignmentLabel, newTicketAssignmentDefault } from "@/components/ticket-ui";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  budgetLabel,
  byteLength,
  MEMORY_MAX_BYTES,
  PERSONA_MAX_BYTES,
  SQUAD_BLOCK_MAX_BYTES,
  squadBlockBytes,
} from "@/lib/budgets";
import { deployNoteHintKey, shouldResetDeployForm } from "@/lib/deploy-form";
import type { MarketRecord } from "@/lib/market";
import { skillUploadError } from "@/lib/skill-upload-limit";
import type { Memory, Skill } from "@/lib/skills";
import { applyLeaderOverride, orderedSquadMembers, sameSquadMembers } from "@/lib/squads";
import {
  agoLabel,
  dateTimeLabel,
  decodeHash,
  engineLabel,
  engineMissing,
  PERSONA_COLORS,
  personaDotClass,
  splitModel,
  versionedModel,
  type ModelVersions,
} from "@/lib/urls";
import { daysSince, kindLabel } from "@/components/status-badge";
import type {
  PersonaActivity,
  PersonaNowItem,
  PersonaRecentItem,
  PersonaThirtyDay,
  PersonaWaitingItem,
} from "@/lib/persona-activity";
import { cn } from "@/lib/utils";

/** `engine` 사이드카가 읽어 낸 값 3종(`readPersonaEngine`과 같은 모양). `{ raw }`는 카탈로그와
 *  안 맞는 커스텀 인자다 — 사람이 손으로 얹은 꼬리를 "지정 없음"으로 뭉개지 않는다(`77ca2128`). */
export type PersonaEngineValue = { engineId: string; model: string; effort: string } | { raw: string } | null;

/** 서버가 읽어 넘긴 한 항목. `body: null` = PROFILE.md가 없다(엔진의 WARN 케이스). */
export type PersonaRow = {
  name: string;
  file: string;
  body: string | null;
  refs: { open: number; wip: number; total: number };
  /** `skills.md`의 목록 줄(§5-1). 문법에 안 맞는 줄은 여기 없고 파일에는 그대로 있다 */
  skills: Skill[];
  /** `skills.md` **파일 전체** 바이트 수 — 왼쪽 목록 줄의 예산 합이 이걸 더한다(§비주얼 §25 ①,
   *  §프롬프트 층 결정 11) */
  skillsChars: number;
  /** `skills-off.md`의 목록 줄(§5-1 §n:m 배정과 비활성). 서버가 이미 활성과 겹치는 이름을 뺀
   *  값이다(§5-1 §충돌 — 활성이 이긴다). 바이트 수를 안 든다 — 이 파일은 인라인되지 않는다 */
  offSkills: Skill[];
  /** `memory/*.md` 한 단계 글롭. 세션이 쓰고 사람이 지운다(§5-2). **`text`가 파일 전체라
   *  바이트 수는 화면이 더한다** — `skillsChars`와 달리 프로필+스킬 예산 합에는 안 든다
   *  (§프롬프트 층 결정 11 (4) — 자기 예산을 따로 든다) */
  memories: Memory[];
  /** `limit` 사이드카의 정수(§5-4). `null` = 파일 없음·빈 파일·정수 아님 = **상한 없음**.
   *  예산 합에 안 더한다 — 이 파일은 프롬프트에 안 실린다(엔진이 디스패치 앞에서 읽는 정책값이다) */
  limit: number | null;
  /** `engine` 사이드카의 값(§제약 1 §결정 기록 §열한 번째). `null` = 파일 없음·모양이 다름 =
   *  **지정 없음**(그 페르소나는 워커 자신의 엔진을 쓴다). `limit`과 같은 이유로 예산 합에 안 더한다 */
  engine: PersonaEngineValue;
  /** `runner.log`의 이 페르소나 최신 종료 줄(§5-6 §머리 2행 "마지막 활동"). 한 번도 안 돌았으면
   *  `null` — 자리를 비운다. `4ea1147a`(활동 데이터 자리)가 뜨면 그 값이 이 자리를 흡수한다 —
   *  이 필드는 그때까지 `personaRuns`에서 직접 뽑는다(§5-6 §머리 참고). */
  lastActivity: { minutesAgo: number; hash: string } | null;
  /** 이 페르소나를 멤버로 든 스쿼드 이름(§5-5). 0개면 머리 2행에서 자리를 비운다. */
  squads: string[];
  /** `활동` 탭 절 넷의 값 전부(§비주얼 §66, 티켓 `46d7ef1e`) — `personaActivity`(4ea1147a)가
   *  이 렌더에서 이미 뽑아 둔 것. 이 화면은 값을 다시 세지 않고 포맷만 한다. */
  activity: PersonaActivity;
  /** 마켓 배포 이력·가져간 기록·갱신 배지(§원본에서 보는 기록, 티켓 `1c06035e`) —
   *  `marketRecord`(`lib/market.ts`)가 이 렌더에서 이미 뽑아 둔 것. */
  market: MarketRecord;
  /** `team/apm_modules` 안 공용 패키지다(P506-5) - 저장을 막고 `로컬로 복사`를 보인다 */
  shared: boolean;
};

/** 서버가 읽어 넘긴 스쿼드 한 항목(DESIGN.md §5-5). 색·자수·스킬·메모리·상한이 **없다** —
 *  스쿼드는 후보 풀이지 프로필을 든 신원이 아니다. */
export type SquadRow = {
  name: string;
  /** `squads/<이름>/members` 한 줄에 하나. 저장된 값 그대로다 — **첫 항목이 리더다**(§5-5 §개정) */
  members: SquadMember[];
  /** `squads/<이름>/rules` 전문. 없으면 `""`(§5-5 §개정 — 리더 세션에만 실린다) */
  rules: string;
  /** 멤버 중 `personas/`에 `PROFILE.md`가 없는 이름이 있다(§5-5 §경고) */
  missingProfile: boolean;
  /** `PersonaRow.shared`와 같다 */
  shared: boolean;
  /** 마켓 배포 이력·가져간 기록·갱신 배지(§원본에서 보는 기록, 티켓 `1c06035e`) — `PersonaRow.market`과 같다. */
  market: MarketRecord;
};

/** 역할이 빈 멤버 줄의 자리표시 — 프로필 첫 줄(§5-5 §개정 "역할이 없는 줄"). 값이 아니다. */
function profileTitle(body: string | null): string {
  return body ? body.split("\n")[0] : "";
}

/** §6 에러 3요소 중 1·2번. 사유는 원문 그대로 — 삼키지 않는다. */
function Failure({ title, message }: { title: string; message: string }) {
  return (
    <Alert variant="destructive">
      <TriangleAlert aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <span className="font-mono text-xs break-all">{message}</span>
      </AlertDescription>
    </Alert>
  );
}

/** 공용 패키지 안내 + `로컬로 복사`(P506-5). 복사는 서버가 하고 끝나면 화면을 다시 읽는다. */
function SharedNotice({ projectId, kind, name }: { projectId: string; kind: "persona" | "squad"; name: string }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <Alert>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{t("persona.shared.notice")}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await copySharedToLocalAction(projectId, kind, name);
              if (r.ok) router.refresh();
              else setError(r.message ?? "");
            })
          }
        >
          {pending ? t("persona.shared.copying") : t("persona.shared.copy")}
        </Button>
        {error && <span className="font-mono text-xs break-all text-destructive">{error}</span>}
      </AlertDescription>
    </Alert>
  );
}

/** `열린 2 · 진행중 1` — 0인 종류는 뺀다. 참조가 없으면 null(호출자가 자리를 비운다). */
function refsLabel(refs: PersonaRow["refs"], t: (key: string) => string): string | null {
  const parts = [
    refs.open > 0 && wrap(t("persona.refs.openPrefix"), String(refs.open), ""),
    refs.wip > 0 && wrap(t("status.label.wip"), String(refs.wip), ""),
    refs.total - refs.open - refs.wip > 0 &&
      wrap(t("status.label.done"), String(refs.total - refs.open - refs.wip), ""),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

// ── 색 (DESIGN.md §5 · §비주얼 §12) ─────────────────────────────────────────

/** **오른쪽 칸 머리**의 점이 곧 트리거다(§5 · §12). 왼쪽 목록 줄의 점은 읽기 전용이고, 이 자리는
 *  `<summary>`도 선택 버튼도 아니라 `preventDefault` 처방이 아예 없다 — 2단이 그걸 없앴다.
 *  `command`도 `select`도 아니다: 9개는 검색할 양이 아니고 항목의 내용이 글자가 아니라 색이다. */
function ColorPicker({
  projectId,
  name,
  color,
  onError,
}: {
  projectId: string;
  name: string;
  color?: string;
  onError: (message: string | null) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(color);
  const [, start] = useTransition();

  const pick = (next: string | null) =>
    start(async () => {
      setCurrent(next ?? undefined);
      setOpen(false);
      const r = await setPersonaColorAction(projectId, name, next);
      onError(r.ok ? null : (r.message ?? t("persona.color.saveFailedMessage")));
      if (!r.ok) setCurrent(color);
    });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="flex shrink-0 cursor-pointer items-center rounded-full p-1 hover:bg-accent"
          />
        }
      >
        <PersonaDot color={current} />
        {/* 색만으로 뜻을 전하지 않는다(§0) — 점은 aria-hidden이고 값은 여기서 알려 준다 */}
        <span className="sr-only">
          {current ? wrap(t("persona.color.labelPrefix"), current, "") : t("persona.color.none")}
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2">
        <div className="grid grid-cols-3 gap-2">
          {PERSONA_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => pick(c)}
              className={cn(
                "size-6 cursor-pointer rounded-full",
                personaDotClass(c),
                c === current && "ring-2 ring-ring ring-offset-2",
              )}
            />
          ))}
          {/* 9번째 칸이 `색 없음`이다 — 3×3이 정확히 차서 빈 칸이 없다(§12) */}
          <button
            type="button"
            aria-label={t("persona.color.none")}
            onClick={() => pick(null)}
            className={cn(
              "size-6 cursor-pointer rounded-full border border-muted-foreground",
              !current && "ring-2 ring-ring ring-offset-2",
            )}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 스쿼드 칸의 `점검 티켓 발행`(P469-3) - 확인 없이 발행하고 성공 문장에 티켓 링크를 건다. */
function ReviewTicketButton({
  projectId,
  name,
  onError,
}: {
  projectId: string;
  name: string;
  onError: (message: string | null) => void;
}) {
  const t = useT();
  const [pending, start] = useTransition();
  const [hash, setHash] = useState<string | null>(null);
  return (
    <>
      {hash && (
        <Link href={`/p/${projectId}/tickets/${hash}`} className="font-mono text-xs underline">
          {t("persona.squad.reviewIssuedPrefix")} {hash}
        </Link>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await issueSquadReviewTicketAction(projectId, name);
            onError(r.ok ? null : (r.message ?? t("persona.squad.reviewFailTitle")));
            setHash(r.ok ? (r.hash ?? null) : null);
          })
        }
      >
        {t("persona.squad.reviewTicket")}
      </Button>
    </>
  );
}

// ── 생성 ────────────────────────────────────────────────────────────────────

type CreateKind = "persona" | "squad" | "design";

/** 이름 규칙은 **서버가** 판정한다(`tickets.py PERSONA_RE`와 같은 규칙). 여기서 미리 막지 않는
 *  이유: 클라이언트 검증은 검증이 아니고, 규칙이 두 군데 있으면 갈린다. 대신 사유를 그 자리에 띄운다.
 *
 *  **만들기 입구는 하나다**(§5-5 §화면) — 종류 칸(`페르소나`/`스쿼드`) 하나가 늘었을 뿐, 다이얼로그도
 *  트리거도 이 하나뿐이다. 이름이 페르소나·스쿼드 한 이름공간이라 겹치면 서버가 거부한다. */
export function CreatePersonaButton({
  projectId,
  variant,
  personas = [],
  squads = [],
  colors,
}: {
  projectId: string;
  variant?: "default" | "outline";
  /** 설계 티켓 수행자 select의 선택지(P469-3) */
  personas?: string[];
  squads?: string[];
  colors?: Record<string, string>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState<string | null>(newTicketAssignmentDefault(undefined, squads));
  const [kind, setKind] = useState<CreateKind>("persona");
  const [name, setName] = useState("");
  const [result, setResult] = useState<PersonaResult | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setKind("persona");
          setName("");
          setDescription("");
          setResult(null);
        }
      }}
    >
      <DialogTrigger render={<Button size="sm" variant={variant} />}>{t("common.create")}</DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {kind === "persona"
              ? t("persona.create.personaTitle")
              : kind === "design"
                ? t("persona.create.designTitle")
                : t("persona.create.squadTitle")}
          </DialogTitle>
          <DialogDescription>
            {kind === "design" ? (
              t("persona.create.designDesc")
            ) : kind === "persona" ? (
              <>
                {t("persona.create.personaDescPrefix")} <span className="font-mono text-xs">persona:</span>{" "}
                {t("persona.create.personaDescSuffix")}
              </>
            ) : (
              <>
                {t("persona.create.squadDescPrefix")}{" "}
                <span className="font-mono text-xs">squad:</span> {t("persona.create.squadDescSuffix")}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="create-kind">{t("persona.create.kindLabel")}</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as CreateKind)}>
            <SelectTrigger id="create-kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="persona">{t("shell.nav.personas")}</SelectItem>
              <SelectItem value="squad">{t("persona.word.squad")}</SelectItem>
              <SelectItem value="design">{t("persona.create.designKind")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="persona-name">{t("persona.create.nameLabel")}</Label>
          <Input
            id="persona-name"
            className="font-mono"
            placeholder={kind === "persona" ? "developer" : "frontend"}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("persona.create.nameHintPrefix")}{" "}
            {kind === "persona"
              ? t("persona.create.nameHintPersonaFile")
              : kind === "squad"
                ? t("persona.create.nameHintSquadFile")
                : ""}
            {t("persona.create.nameHintSuffix")}
          </p>
        </div>
        {kind === "design" && (
          <>
            <div className="space-y-2">
              <Label htmlFor="design-desc">{t("persona.create.designDescLabel")}</Label>
              <Textarea
                id="design-desc"
                rows={5}
                placeholder={t("persona.create.designDescPlaceholder")}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="design-assignee">{t("persona.create.designAssigneeLabel")}</Label>
              <Select value={assignee} onValueChange={(v) => setAssignee(v)}>
                <SelectTrigger id="design-assignee" className="w-40">
                  <SelectValue placeholder={t("ticketDetail.none")}>
                    {(v: string | null) => assignmentLabel(v, t)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <AssignmentOptions
                    personas={personas}
                    squads={squads}
                    colors={colors}
                    current={{}}
                    outOfListLabel={t("ticketDetail.originalValue")}
                  />
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        {result?.message && (
          <Failure
            title={
              kind === "persona"
                ? t("persona.create.personaFailTitle")
                : kind === "design"
                  ? t("persona.create.designFailTitle")
                  : t("persona.create.squadFailTitle")
            }
            message={result.message}
          />
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
          <Button
            disabled={pending || !name.trim() || (kind === "design" && !description.trim())}
            onClick={() =>
              start(async () => {
                const r =
                  kind === "persona"
                    ? await createPersonaAction(projectId, name)
                    : kind === "design"
                      ? await createSquadDesignTicketAction(projectId, name, description, assignee ?? "")
                      : await createSquadAction(projectId, name);
                setResult(r);
                if (r.ok) setOpen(false);
              })
            }
          >
            {pending ? t("common.creating") : kind === "design" ? t("persona.create.designSubmit") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── 편집 · 삭제 ─────────────────────────────────────────────────────────────

/** 화면이 들고 있는 한 페르소나의 편집 상태. **오른쪽 칸이 아니라 `PersonasPane`이 든다** —
 *  고른 페르소나만 오른쪽에 서므로 이 상태가 오른쪽에 살면 다른 줄을 고르는 순간 언마운트돼
 *  저장 안 한 편집이 사라진다(§5 "다른 페르소나의 편집도 살아 있다"). 왼쪽 줄의 `저장 안 됨` ·
 *  `스킬 n` · `메모리 n` · 자수도 이 값을 읽으므로 어차피 한 자리에 있어야 한다. */
type PersonaEdit = {
  /** 파일에 저장된 원문. `null` = PROFILE.md가 없다 */
  saved: string | null;
  /** textarea의 현재 값 */
  body: string;
  skills: Skill[];
  /** **서버가 쓴 뒤 되읽어 준 값**이다 — 파일에는 사람이 덧붙인 산문도 있어서 목록만으로는
   *  계산이 안 된다(§비주얼 §25) */
  skillsChars: number;
  /** `skills-off.md` — 서버가 되읽어 준 값(§비주얼 §25 ⑥) */
  offSkills: Skill[];
  memories: Memory[];
  /** **저장된 값이다** — 입력칸의 초안이 아니다(초안은 오른쪽 머리가 든다). 왼쪽 줄의
   *  `상한 n`이 이걸 그리므로 저장 직후에 여기까지 올라와야 목록이 파일과 같아진다 */
  limit: number | null;
  /** **저장된 값이다** — 팝오버의 초안은 `EngineField`가 지역 상태로 든다(상한과 같은 벌) */
  engine: PersonaEngineValue;
};

/** 서버가 방금 준 값 그대로. 아직 손대지 않은 페르소나는 이걸 읽으므로 **다른 세션이 파일을
 *  고치면 목록이 따라간다** — 오버레이에 들어가는 것은 사람이 만진 이름뿐이다. */
const initialEdit = (row: PersonaRow): PersonaEdit => ({
  saved: row.body,
  body: row.body ?? "",
  skills: row.skills,
  skillsChars: row.skillsChars,
  offSkills: row.offSkills,
  memories: row.memories,
  limit: row.limit,
  engine: row.engine,
});

/** 주소 → 페르소나 세그먼트(없으면 `null`). **`popstate` 하나가 쓴다** — 서버가 `params`로
 *  받는 것과 같은 값을 만들어야 해서 디코드도 같은 `decodeHash`다(§5 §선택이 경로에 담긴다).
 *  `lib/urls.ts`에 안 두는 이유는 그 파일이 **서버와 클라이언트가 같이 쓰는 것**만 담아서다 —
 *  서버는 이 파싱을 안 한다(Next가 이미 세그먼트를 쪼개 준다). 검증은 `pnpm test`가 아니라
 *  CDP 뒤로가기 실측이다(JSX 파일이라 `node --test`가 못 읽는다 — AGENTS.md). */
const personaSegment = (pathname: string): string | null => {
  const rest = /\/personas\/(.+)$/.exec(pathname)?.[1];
  return rest === undefined ? null : rest.split("/").map(decodeHash).join("/");
};

/** 프로필+스킬 합 바이트 — `PERSONA_MAX_BYTES`와 비교되는 값이다(§프롬프트 층 결정 11 (4)).
 *  메모리는 안 든다 — 프롬프트에 안 실려 이 상한과 무관하고, 자기 예산(`MEMORY_MAX_BYTES`)을
 *  `MemorySection` 머리가 따로 든다. */
const editBytes = (e: PersonaEdit) => byteLength(e.body) + e.skillsChars;

/** 2단 — 왼쪽이 목록, 오른쪽이 고른 페르소나(§5). 조립은 §6 프로토콜 화면과 같다
 *  (왼쪽 고정폭 + 오른쪽 `grow`, 좁으면 세로로 쌓인다).
 *
 *  **왼쪽 그릇이 shadcn `sidebar`다**(`0740c4dc`, 요구 `14529463` — §비주얼 §34 판정표
 *  `페르소나 목록` 행). `2e303100`이 이 2단을 세울 때 적은 *새 shadcn 컴포넌트 0개다*를 그
 *  요구가 뒤집었다. **갈린 것은 그릇과 면 둘뿐**이고 §5의 값은 한 자도 안 갈렸다 —
 *  줄이 이는 값 여덟 · baseline 정렬 · 줄 안에 버튼 0개 · 오른쪽 칸 전부 · 0개면
 *  `<EmptyState>`(그 판정은 부르는 쪽에 있다: 2단도 사이드바도 안 그린다).
 *
 *  **선택은 경로가 담고 `pushState`로 담는다**(§5 §선택이 경로에 담긴다. 사람 요구 `8429c041`).
 *  `router.push`도 `<Link>`도 아니다 — 그러면 서버가 다시 렌더하면서 앞 페르소나의 textarea가
 *  언마운트돼 저장 안 한 편집이 사라진다(그 규칙은 그대로 뜬다. 뽑은 것은 *딥링크 경로가 없다*는
 *  근거뿐이다). native History API는 Next 16이 그대로 받아서 `usePathname()`은 따라오고 서버
 *  왕복은 없다. `?persona=` 쿼리는 안 만든다 — 값이 두 벌이 된다. */
/** 스쿼드 오른쪽 칸의 편집 상태 — 페르소나의 `PersonaEdit`과 같은 이유로 `PersonasPane`이
 *  든다(§5-5 §화면 "미저장 멤버 변경도 다른 줄을 고르는 동안 살아 있다" = §5 그대로). */
type SquadEdit = {
  /** 파일에 저장된 값(서버가 되읽어 준 것) */
  saved: { members: SquadMember[]; rules: string };
  /** 체크한 이름들의 초안. 순서는 저장이 `orderedSquadMembers`로 다시 정하므로(§5-5 §개정 —
   *  파일 순서 보존 + 새 체크만 화면 목록 순서로 뒤에 붙는다) 여기서는 뜻이 없다 */
  picked: string[];
  /** 이름별 역할 초안. 프로필이 없어진(orphan) 멤버의 역할도 여기 남아 있어야 저장 때 잃지
   *  않는다 — `initialSquadEdit`이 저장된 멤버 전원의 역할로 채운다 */
  roles: Record<string, string>;
  /** `rules` 초안 */
  rules: string;
  /** §5-5 §개정("멤버 칸이 로스터가 된다") — 사람이 리더 절의 `추가`로 고른 이름. `null` = 지정
   *  없음, 리더는 저장 순서 계약(`orderedSquadMembers`)이 낸 첫 이름 그대로다. `applyLeaderOverride`가
   *  이 값을 얹는다 */
  leader: string | null;
  /** §비주얼 §61 (21) §빈 묶음 — 리더 카드의 `제거`를 누른 뒤 화면이 `리더 없음`을 보이는 저장 전
   *  상태다(계약 §깨지는 계약). `leader`가 `null`이면 `finalOrderedMembers`의 첫 이름이 그대로
   *  리더로 계산되므로(§엔진 무수정), 이 플래그가 없으면 화면이 그 이름을 다시 리더로 그린다 —
   *  화면 표시만 가르는 값이라 저장 값(`orderedMembers`)에는 영향을 안 준다. 리더 절의 `추가`가
   *  다시 고르면 `false`로 되돌아온다 */
  leaderCleared: boolean;
};

const initialSquadEdit = (row: SquadRow): SquadEdit => ({
  saved: { members: row.members, rules: row.rules },
  picked: row.members.map((m) => m.name),
  roles: Object.fromEntries(row.members.map((m) => [m.name, m.role])),
  rules: row.rules,
  leader: null,
  leaderCleared: false,
});

/** `personas`(§5-5 §개정 계약 표의 화면 목록) 중 프로필이 있는 이름 — `orderedSquadMembers`의
 *  `eligibleNames` 인자다. 왼쪽 배지와 `SquadDetail` 양쪽이 같은 `rows`를 넘겨 판정이 갈리지
 *  않는다. */
const eligibleNames = (personas: PersonaRow[]): string[] =>
  personas.filter((p) => p.body !== null).map((p) => p.name);

/** 지금 칸에서 저장될 순서 — `orderedSquadMembers`(P311-2 계약, 안 다시 쓴다) 위에
 *  `applyLeaderOverride`(이 티켓이 더한 "첫 자리 하나를 사람이 옮기는 것")를 얹는다. 왼쪽 배지
 *  (`membersDirty`)와 `SquadDetail` 오른쪽 칸이 이 함수 하나를 같이 불러 판정이 갈리지 않는다. */
const finalOrderedMembers = (edit: SquadEdit, personas: PersonaRow[]): SquadMember[] =>
  applyLeaderOverride(
    orderedSquadMembers(edit.picked, edit.roles, edit.saved.members, eligibleNames(personas)),
    edit.leader,
  );

/** 지금 칸에서 저장될 순서(`finalOrderedMembers`)가 파일과 실제로 갈렸나(§5-5 §개정 "저장 안
 *  됨") — 저장이 순서를 만드는 그 함수를 그대로 불러 비교한다. 리더 이동도 순서를 갈므로 여기서
 *  같이 걸린다(§비주얼 §61 (21) §리더 "저장 버튼이 살아난다"). */
const membersDirty = (edit: SquadEdit, personas: PersonaRow[]): boolean =>
  !sameSquadMembers(finalOrderedMembers(edit, personas), edit.saved.members);

/** 왼쪽 목록 줄의 `저장 안 됨` 판정 — 멤버(순서 포함) + `rules` 둘을 합쳐 본다. */
const squadDirty = (edit: SquadEdit, personas: PersonaRow[]): boolean =>
  membersDirty(edit, personas) || edit.rules !== edit.saved.rules;

export function PersonasPane({
  projectId,
  initial,
  rows,
  squads,
  trash,
  colors,
  installed: initialInstalled,
  configDir,
  engines,
  modelPattern,
  engineHint,
  refs,
  nowMs,
}: {
  projectId: string;
  /** 경로의 페르소나 세그먼트(없으면 `null` = 명시 선택 없음 → 목록 첫 줄). 서버가 준 것은
   *  **첫 값뿐**이다 — 그 뒤 선택은 이 컴포넌트와 `popstate`가 든다 */
  initial: string | null;
  /** `rows`와 `squads` 중 **하나는 1개 이상**이다 — 둘 다 0개면 호출부가 `<EmptyState>`로
   *  갈라 2단을 안 그린다(§비주얼 §61 (8)). `rows`만 0개면 스쿼드가 기본 선택으로 뜬다. */
  rows: PersonaRow[];
  /** 스쿼드 그룹(§5-5) — 0개면 그 그룹을 안 그린다. 페르소나와 이름공간을 공유하므로 선택은
   *  여전히 세그먼트 하나다 */
  squads: SquadRow[];
  /** 휴지통 항목(P464) - 서버가 최근 순으로 준다. `at`은 지운 시각 epoch ms */
  trash: TrashRow[];
  /** 레지스트리의 팔레트 키 맵. 없거나 팔레트 밖이면 빈 점이다(§12) */
  colors: Record<string, string>;
  /** 이 머신에 설치된 스킬(§5-1). 페르소나 수와 무관하게 서버가 한 번 읽어 내렸다 */
  installed: Skill[];
  /** 해석된 `<config>` — 후보가 0개일 때 "어디를 봤는지"를 적는다(§비주얼 §25 다섯 상태) */
  configDir: string;
  /** 엔진 카탈로그 — `lib/workers.ts`의 `ENGINES` 그대로(§23 재사용, `node:fs`라 클라이언트가
   *  직접 못 부른다) */
  engines: EngineCatalog;
  /** 서버 `MODEL_RE.source`. 화면이 정규식을 따로 적지 않는다(§23 재사용) */
  modelPattern: string;
  /** 엔진 `지정 없음`에 다는 실효값 힌트(§23 §개정 · 요구 `445ff9e1`). 워커가 0개거나 판정할
   *  것이 없으면 `null` — 페르소나 이름과 무관하게 워커 목록 하나에서 나온 값이라 모든 카드가
   *  같은 문자열을 받는다(engine 파일이 있는 카드는 어차피 안 그린다). */
  engineHint: string | null;
  /** 산문 속 해시-P번호 표식의 값(§9) — 이 프로젝트의 모든 페르소나 `memory/*.md`를 훑어
   *  서버가 한 번에 내려준다(`rows`가 이미 그 전문을 같은 렌더에 들고 있는 것과 같은 이유 —
   *  카드를 펼칠 때 새 요청이 없다). `MemorySection`에 그대로 흘려보낸다. */
  refs?: RefIndex;
  /** 서버가 이 렌더에서 한 번 잰 `Date.now()`(§비주얼 §66 ⑦ "경과" · "닫힌 상대 시각") — 클라이언트
   *  가 다시 재지 않는다. `force-dynamic`이라 새로고침 전까지 이 화면의 다른 값도 이미 그 순간의
   *  스냅샷이라, 여기서 새로 `Date.now()`를 부르면 SSR과 하이드레이션이 다른 시각을 잴 수 있다
   *  (`when()`·`lastActivityFor`와 같은 이유로 서버 값을 그대로 흘려보낸다). */
  nowMs: number;
}) {
  const t = useT();
  const locale = useLocale();
  const [selected, setSelected] = useState<string | null>(initial);
  // 휴지통 칸(P464) - 선택(URL)과 별개의 화면 상태다. 줄을 고르면 꺼진다. 둘 다 0개인데 휴지통만
  // 있으면(빈 상태 화면을 우회한 경우) 처음부터 켠다.
  const [showTrash, setShowTrash] = useState(rows.length === 0 && squads.length === 0);
  const [edits, setEdits] = useState<Record<string, PersonaEdit>>({});
  const [squadEdits, setSquadEdits] = useState<Record<string, SquadEdit>>({});
  // import(§5-1 §import)가 이 머신에 스킬을 하나 깔면 후보 목록이 는다 — 서버가 준 초기값이
  // 아니라 이 상태를 그린다. 위 `edits`와 같은 이유로 여기(페인 전체)에 있다: 다른 줄을 고르는
  // 순간 오른쪽 칸이 바뀌어도 방금 깐 스킬은 모든 페르소나의 다이얼로그에서 보여야 한다.
  const [installed, setInstalled] = useState<Skill[]>(initialInstalled);

  /** 이름을 `members`에 든 스쿼드들(§비주얼 §61 (17) §펼침). 스쿼드 자신의 이름은 어느
   *  `members`에도 안 실리므로(한 이름공간이라도 스쿼드가 스쿼드를 못 먹는다) 스쿼드를 골라도
   *  빈 배열이다 — 그래서 스쿼드 선택은 펼침을 안 만든다(§검증 아래 §접힘 설명 그대로). */
  const squadsContaining = (name: string): string[] =>
    squads.filter((squad) => squad.members.some((m) => m.name === name)).map((squad) => squad.name);

  /** 펼친 스쿼드 이름의 집합 — localStorage도 URL도 안 쓴다(계약 §접힘 상태의 저장 — 없다).
   *  처음 값은 **고른 페르소나를 든 스쿼드들뿐**이다: `initial`이 스쿼드 이름이거나 `null`이면
   *  펼 자식이 없어 빈 집합이다(§비주얼 §61 (19) 8행 — 기본 선택이 `squads[0]`으로 갈린 뒤의 값). */
  const [expandedSquads, setExpandedSquads] = useState<Set<string>>(
    () => new Set(initial === null ? [] : squadsContaining(initial)),
  );

  /** 모아보기 — 켜면 최상위가 스쿼드(위 집합이 그리는 화면), 끄면 묶음 둘(`스쿼드` -
   *  `페르소나`, 이 순서)이 나란히 뜬다(§5-5 §개정 - 모아보기 토글, 요구 `998b7849`). 기본
   *  켜짐, **저장 0** — localStorage · 쿠키 · URL 파라미터 어디에도 안 싣는다. 끄는 동안에도
   *  `expandedSquads`는 그대로 둔다 — 다시 켜면 종전 펼침이 그대로다(계약 §왕복). */
  const [groupBySquad, setGroupBySquad] = useState(true);

  /** 손잡이 하나가 이름 하나를 들고 낸다(§비주얼 §61 (17) §펼침 — "안 접히는 줄이 0개") */
  const toggleSquad = (name: string) => {
    setExpandedSquads((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  /** 선택이 갈리면 그 이름을 든 스쿼드가 집합에 는다 — **빠지는 것은 없다**(§검증 `(F5)`) */
  const expandForSelection = (name: string | null) => {
    if (name === null) return;
    const containing = squadsContaining(name);
    if (containing.length === 0) return;
    setExpandedSquads((prev) => new Set([...prev, ...containing]));
  };

  // **뒤로가기가 왼쪽 선택과 오른쪽 칸을 같이 되돌린다**(§5 표 ③ — 지금은 URL만 되돌아가고
  // 화면이 안 따라온다). `pushState`는 이 이벤트를 안 쏘므로 여기 오는 것은 사람의 뒤로/앞으로뿐이다.
  // **뒤로가기도 펼침 집합을 든다** — 계약이 저장 채널을 하나로 고정해서다(§비주얼 §61 (17)).
  useEffect(() => {
    const sync = () => {
      const name = personaSegment(location.pathname);
      setSelected(name);
      expandForSelection(name);
    };
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [squads]);

  /** 선택을 바꾸는 유일한 자리 — 상태와 주소를 같이 옮긴다. `router.push`가 아닌 것이 계약이다
   *  (서버 왕복이 없어 편집 중 textarea가 안 죽는다 — 위 절 머리). */
  const select = (name: string | null) => {
    setShowTrash(false);
    setSelected(name);
    expandForSelection(name);
    const seg = name === null ? "" : `/${encodeURIComponent(name)}`;
    history.pushState(null, "", `/p/${projectId}/personas${seg}`);
  };

  // 명시 선택이 없으면 **스쿼드 목록 첫 줄**이다(§비주얼 §61 (19) 8행 — `rows[0] ?? squads[0]`이
  // `squads[0] ?? rows[0]`으로 갈렸다). 있는데 목록에 없으면 오른쪽 칸에 사유가 뜬다: 세그먼트가
  // 둘 이상인 경로도 같은 자리로 온다(이어 붙인 값이 이름과 안 맞는다).
  const current =
    selected === null ? (squads.length > 0 ? undefined : rows[0]) : rows.find((r) => r.name === selected);
  const editOf = (row: PersonaRow) => edits[row.name] ?? initialEdit(row);
  // 스쿼드는 페르소나와 한 이름공간이라(§5-5) `selected`가 겹치는 일이 없다 — `current`가
  // 없을 때만 스쿼드 목록에서 찾는다.
  const currentSquad =
    current === undefined ? (selected === null ? squads[0] : squads.find((s) => s.name === selected)) : undefined;
  const squadEditOf = (row: SquadRow) => squadEdits[row.name] ?? initialSquadEdit(row);

  // 어느 `members`에도 없는 페르소나만 `스쿼드 없음` 묶음에 뜬다(§비주얼 §61 (17) — `rows` 순서
  // 그대로, 새 정렬 0). 스쿼드가 0개면 이 집합을 안 쓴다 — 그때는 아래에서 `rows`가 평평하게 뜬다.
  const assignedNames = new Set(squads.flatMap((squad) => squad.members.map((m) => m.name)));
  const unassigned = rows.filter((row) => !assignedNames.has(row.name));

  /** 페르소나 줄 — 값 일곱은 무수정이다(§비주얼 §61 (17) §자식 줄). 스쿼드가 0개면 종전대로
   *  `p-2`(`indent=false`)로 평평하게 뜨고, 스쿼드나 `스쿼드 없음`의 자식이면 `pl-11`(`indent=true`,
   *  한 칸 12px)이 붙는다 — 그 밖의 값·조립은 두 자리가 완전히 같다. */
  const renderPersonaRow = (row: PersonaRow, indent: boolean) => {
    const e = editOf(row);
    const refs = refsLabel(row.refs, t);
    const active = row.name === current?.name;
    return (
      <SidebarMenuItem key={row.name}>
        {/* **선택 표식이 `isActive` 하나다**(§34 ③) — 겹이 둘이고(면
            `bg-sidebar-accent` = `--muted` 값 + `font-medium`) 종전 `bg-muted
            font-medium`과 **같은 값**이다. `aria-current`는 종전에도 있었다.
            **`render`를 안 준다** — 기본 태그 `<button>`이고, 여기에
            `render={<Link>}`를 쓰면 선택이 URL에 담겨 서버 재렌더가 편집 중
            textarea를 언마운트한다(§34 남는 규칙 4 · 아래 절 머리 주석).
            남는 클래스: 부품에 없는 `cursor-pointer` · 접기용 고정 높이
            `h-8`을 덮는 `h-auto`(2행 줄이 눌린다) · 2행 묶음을 윗줄에 붙이는
            `items-start` · 자식일 때만 붙는 `pl-11`(§비주얼 §61 (17)). */}
        <SidebarMenuButton
          type="button"
          className={cn("h-auto cursor-pointer items-start", indent && "pl-11")}
          isActive={active}
          aria-current={active ? "true" : undefined}
          onClick={() => select(row.name)}
        >
          {/* 값이 여덟이고 칸이 좁다 — 이름 줄과 메타 줄로 만든다(§5). 값을 빼지 않는다.
              글자는 밑선이고(§5 정렬 표) 껍데기(점 · 배지 2종)는 행의 세로 중앙이다.
              **`span`이 아니라 `div`다** — 부품의 `[&>span:last-child]:truncate`가
              직계 `span`을 물어서, 이 묶음이 `span`이면 두 줄짜리 상자에 `truncate`가
              걸린다(홈의 2행 줄과 같은 처리) */}
          <div className="flex min-w-0 grow flex-col gap-0.5">
            <span className="flex items-baseline gap-2">
              {/* 왼쪽 줄의 점은 **읽기 전용**이다 — 고르는 자리는 오른쪽 머리다(§5) */}
              <PersonaDot color={colors[row.name]} />
              <span className="min-w-0 truncate font-mono text-sm">{row.name}</span>
              {e.saved === null && (
                <Badge variant="outline" className="self-center">
                  {t("persona.badge.noProfile")}
                </Badge>
              )}

              <MarketBadges record={row.market} />
              {/* 저장 버튼이 오른쪽에 있다 — 다른 줄을 고른 채 잊으면 이게 유일한 표시다(§5) */}
              {e.body !== (e.saved ?? "") && (
                <Badge variant="outline" className="ml-auto self-center">
                  {t("persona.badge.unsaved")}
                </Badge>
              )}
            </span>
            <span className="flex items-baseline gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate" title={row.file}>
                {refs ? wrap(t("persona.refs.ticketPrefix"), refs, "") : t("persona.refs.none")}
              </span>
              {/* `티켓 n` 뒤 · 자수 앞 — "무엇을 참조하나 → 무엇을 쓰나 → 얼마나 먹나"다
                  (§비주얼 §25 ①). 0개면 안 그린다: 고정폭 메타라 빠져도 줄이 안 흔들린다 */}
              {e.skills.length > 0 && (
                <span className="whitespace-nowrap">
                  {t("persona.word.skills")} {e.skills.length}
                </span>
              )}
              {/* `스킬 n` 뒤 · `자수` 앞이다(§비주얼 §32 ①) — "무엇을 참조하나 → 무엇을 쓰나 →
                  **무엇을 배웠나** → 얼마나 먹나". `장`을 안 붙인다: 앞 둘과 같은 종류의 값이다 */}
              {e.memories.length > 0 && (
                <span className="whitespace-nowrap">
                  {t("persona.word.memory")} {e.memories.length}
                </span>
              )}
              {/* `메모리 n` 뒤 · `자수` 앞이다(§5-4 §화면) — 앞의 셋이 *무엇이 실리나*고
                  이건 정책값이라 실리는 것들 뒤에 뜬다. **파일이 없으면 아무것도 안
                  그린다**: 빈 값이 기본이라 `상한 없음`을 쓸 자리가 아니다.
                  **`상한 n / 지금 m`을 안 그린다** — 지금 도는 수는 보드가 준다(§5-4) */}
              {e.limit !== null && (
                <span className="whitespace-nowrap">
                  {t("persona.word.limit")} {e.limit}
                </span>
              )}
              {/* 프로필 본문은 **모든 디스패치 프롬프트에 인라인된다** — 길이가 곧 비용이다(§5).
                  목록에 둬야 "누가 프롬프트를 얼마나 먹는가"를 비교할 수 있다. `skills.md`도
                  디스패치마다 인라인되지만 `memory/*.md`는 `9d7ba932` 뒤로 프롬프트에 안
                  실린다 — 그래서 이 합에 메모리는 안 든다(§프롬프트 층 결정 11 (4)).
                  `PERSONA_MAX_BYTES`(5,000B)와 비교되는 것도 이 합뿐이다 */}
              <span className="ml-auto font-mono whitespace-nowrap">
                {budgetLabel(editBytes(e), PERSONA_MAX_BYTES, locale)}
              </span>
            </span>
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  /** 스쿼드 줄 — 겹친 점 · 이름 · `멤버 n` · `멤버 프로필 없음` · `저장 안 됨`은 두 상태에서
   *  값이 같다(§비주얼 §61 (20) §끈 상태의 값). 갈리는 것은 접기 손잡이 · `pl-8` · 자식 —
   *  `collapsible`이 그 갈래다(모아보기를 끄면 `false`, 자식과 손잡이가 0이 된다). */
  const renderSquadRow = (squad: SquadRow, collapsible: boolean) => {
    const active = squad.name === currentSquad?.name;
    const dirty = squadDirty(squadEditOf(squad), rows);
    const expanded = collapsible && expandedSquads.has(squad.name);
    const childrenId = `squad-members-${squad.name}`;
    // `rows`에 없는 멤버 이름은 줄을 안 만든다(§비주얼 §61 (17) §자식 줄).
    const memberRows = squad.members
      .map((m) => rows.find((r) => r.name === m.name))
      .filter((r): r is PersonaRow => r !== undefined);
    return (
      <SidebarMenuItem key={squad.name}>
        {collapsible && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={childrenId}
            onClick={() => toggleSquad(squad.name)}
            className="absolute top-1 left-1 flex size-6 items-center justify-center rounded-md hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 aria-expanded:[&>svg]:rotate-90"
          >
            <ChevronRight aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">{wrap(squad.name, t("persona.squad.toggleMembersSuffix"), "")}</span>
          </button>
        )}
        <SidebarMenuButton
          type="button"
          className={collapsible ? "pl-8" : undefined}
          isActive={active}
          aria-current={active ? "true" : undefined}
          onClick={() => select(squad.name)}
        >
          <span className="flex min-w-0 grow items-baseline gap-2">
            <span className="flex shrink-0 -space-x-0.5" title={squad.members.map((m) => m.name).join(", ")}>
              {squad.members.slice(0, 5).map((m) => (
                <PersonaDot key={m.name} color={colors[m.name]} className="ring-1 ring-border" />
              ))}
            </span>
            {/* `font-medium`은 켠 축(모아보기 켬)에서만 — 덩어리의 머리 굵기다(§비주얼 §61 (22)
                §경계). 끈 축은 자식 줄이 0개라 덩어리가 될 것이 없어 무수정이다. */}
            <span
              className={cn("min-w-0 truncate font-mono text-sm", collapsible && "font-medium")}
              title={squad.name}
            >
              {squad.name}
            </span>
            <span className="whitespace-nowrap text-xs text-muted-foreground">
              {t("persona.word.members")} {squad.members.length}
            </span>
            {squad.missingProfile && (
              <Badge variant="outline" className="self-center">
                {t("persona.badge.squadNoProfile")}
              </Badge>
            )}
            <MarketBadges record={squad.market} />
            {dirty && (
              <Badge variant="outline" className="ml-auto self-center">
                {t("persona.badge.unsaved")}
              </Badge>
            )}
          </span>
        </SidebarMenuButton>
        {collapsible && expanded && (
          // `mt-0.5`(§비주얼 §61 (22) §경계) — 스쿼드 줄과 첫 자식 사이도 2. 종전엔 그 자리에
          // 여백 클래스가 없어 0이었다. 자식 사이는 `gap-0.5` 그대로 2다.
          <SidebarMenu id={childrenId} className="mt-0.5 gap-0.5">
            {memberRows.map((row) => renderPersonaRow(row, true))}
          </SidebarMenu>
        )}
      </SidebarMenuItem>
    );
  };

  return (
    // **이 2단 행 자신이 `SidebarProvider`다**(§비주얼 §34 ①) — `Sidebar`가 `collapsible="none"`
    // 에서도 `useSidebar()`를 무조건 부르므로 Provider가 있어야 하는데, Provider가 내는 것도
    // `flex` `div` 하나라 **새 요소가 0개다.** `layout.tsx`에 세우지 않는 이유는 2단이 없는
    // 다섯 화면에도 그 `div`가 얹혀서다(§34 §범위).
    // **`min-h-0`이 Provider 기본 `min-h-svh`를 덮는다**(`cn`이 `min-h-*`를 병합한다) —
    // 안 덮으면 페르소나가 적은 큐에서 빈 화면 높이가 생긴다.
    <SidebarProvider className="min-h-0 flex-col gap-6 lg:flex-row">
      {/* 왼쪽 목록 — 줄 자체가 선택을 받는다. **안에 버튼이 없다**(§5): 색·삭제가 오른쪽 머리로
          갔으므로 버튼 안의 버튼도 `preventDefault` 처방도 없다.
          **그릇이 `nav` + `button` 목록에서 shadcn `sidebar`로 갈렸다**(요구 `14529463` ·
          §비주얼 §34 판정표 `페르소나 목록` 행). **랜드마크를 안 만든다** — 줄이 링크가 아니라
          버튼이라 내비가 아니다. 이름은 아래 `SidebarMenu`(ul)의 `aria-label`이 든다.
          **면이 뜬다**(§34 ④ — 이 자리는 종전에 면도 테두리도 없었다). 면을 내는 것은
          `bg-surface`이고 부품 기본 `bg-sidebar`를 덮는다(§34 ②): 그 토큰은 라이트에서
          `--surface`와 **같은 값**이지만 다크에서 `--card`(0.205)라, 그대로 두면 카드 대 면이
          1.00이 되고 칸반 레인(0.18)과 갈려 층이 셋이라는 §33의 계약이 화면마다 깨진다.
          폭은 종전 그대로 `w-full … lg:w-80`이다 — CSS 변수 `--sidebar-width`로는 브레이크포인트를
          못 주므로 `Sidebar`의 className이 든다(§34 ①). */}
      <Sidebar collapsible="none" className="w-full shrink-0 rounded-lg border bg-surface lg:w-80">
        {/* 모아보기 — 좌측 목록 면 안, 목록 위 첫 정거장(§5-5 §개정 - 모아보기 토글 §자리).
            `SidebarContent`가 스크롤을 들어서(부품 기본 `overflow-auto`) 이 헤더는 목록과 같이
            안 구른다. **스쿼드 0개면 아예 안 만든다** — 두 상태가 한 픽셀도 안 갈리는 스위치는
            소음이다(계약 §스위치 §스쿼드 0개). 부품 기본 `flex flex-col gap-2 p-2` 그대로 —
            새 눈금 0. */}
        {squads.length > 0 && (
          <SidebarHeader>
            {/* 답변 폼 선택지 줄(§29 ⑤ - `ticket-ui.tsx:956`)과 같은 벌 — `cursor-pointer` 하나가
                는다. 낱말은 `모아보기` 하나, 켬-끔에 다른 문구를 안 붙인다(§비주얼 §61 (20)). */}
            <label className="flex min-h-6 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="size-4 shrink-0"
                checked={groupBySquad}
                onChange={(e) => setGroupBySquad(e.target.checked)}
              />
              {t("persona.squad.collapseToggle")}
            </label>
          </SidebarHeader>
        )}
        {/* `py-2`가 면의 세로 패딩이고, 부품 기본 `min-h-0 flex-1 overflow-auto`가 스크롤을 든다.
            **가로 패딩은 0이다**(`SidebarGroup className="p-0"`) — 줄이 `p-2`로 그 8px을 이미
            들고 있어 면이 더하면 줄 안쪽이 16px 줄어 잘리는 자리가 옮겨 간다(§33 · §34 §값 여덟).
            **최상위 축이 스쿼드다**(§비주얼 §61 (17)) — `페르소나` 그룹 머리가 없다. 그 낱말은
            이제 24px 위 `<h1>스쿼드`가 든다(P304-20, (18)). `gap-4`가 그룹 사이 간격이다
            (`home-ui.tsx`의 두 그룹과 같은 조립).
            **모아보기를 끄면 이 축 자체가 갈린다**(§5-5 §개정 - 모아보기 토글) — 최상위가
            묶음 둘 `스쿼드` - `페르소나`(이 순서)로 바뀌고 자식 - 접기 손잡이가 0이 된다. */}
        <SidebarContent className="gap-4 py-2">
          {squads.length === 0 ? (
            <SidebarGroup className="p-0">
              {/* 스쿼드가 0개면 묶음 머리가 0개고 페르소나가 종전 `p-2`로 평평하게 뜬다 —
                  종전 화면과 마크업 diff 0줄(§비주얼 §61 (17) §스쿼드가 0개면) */}
              <SidebarMenu aria-label={t("shell.nav.personas")} className="gap-0.5">
                {rows.map((row) => renderPersonaRow(row, false))}
              </SidebarMenu>
            </SidebarGroup>
          ) : groupBySquad ? (
            <SidebarGroup className="p-0">
              {/* `gap-2`(종전 `gap-0.5`, §비주얼 §61 (22) §경계) — 스쿼드 덩어리 사이를 8로
                  벌린다. 덩어리 안(스쿼드 줄-자식)은 위 `mt-0.5`가 2로 든다. */}
              <SidebarMenu aria-label={t("persona.word.squad")} className="gap-2">
                {squads.map((squad) => renderSquadRow(squad, true))}
              </SidebarMenu>
            </SidebarGroup>
          ) : (
            // 끈 상태 — 묶음 둘, 이 순서(요구가 부른 순서). `페르소나` 묶음은 전원이다 — 스쿼드에
            // 든 이름도 여기 한 줄로 뜬다(계약 §안 하는 것). 묶음 머리는 둘 다 값이 있을 때만
            // 뜬다(§5-5 §개정 §값 표 - (2) §그룹 머리와 같은 판정) — `rows`가 0개면 스쿼드 묶음도
            // 머리 없이 뜬다.
            <>
              <SidebarGroup className="p-0">
                {rows.length > 0 && (
                  <SidebarGroupLabel className="h-6 text-muted-foreground">
                    {t("persona.word.squad")}
                  </SidebarGroupLabel>
                )}
                <SidebarMenu aria-label={t("persona.word.squad")} className="gap-0.5">
                  {squads.map((squad) => renderSquadRow(squad, false))}
                </SidebarMenu>
              </SidebarGroup>
              {rows.length > 0 && (
                <SidebarGroup className="p-0">
                  <SidebarGroupLabel className="h-6 text-muted-foreground">
                    {t("shell.nav.personas")}
                  </SidebarGroupLabel>
                  <SidebarMenu aria-label={t("shell.nav.personas")} className="gap-0.5">
                    {rows.map((row) => renderPersonaRow(row, false))}
                  </SidebarMenu>
                </SidebarGroup>
              )}
            </>
          )}

          {/* `스쿼드 없음` — 어느 `members`에도 없는 페르소나만 목록 맨 아래에 뜬다. 안 접힌다 —
              스쿼드가 아니고, 접으면 어디에도 안 든 페르소나가 화면에서 사라진다(§비주얼 §61 (17)).
              `미배정`을 안 쓴다 — §12의 빈 점 `미할당`과 한 글자 차이라 §0-9(한 값에 한 낱말)의
              반대쪽이 된다. 끈 상태에는 이 묶음이 없다(§5-5 §개정 §값 표) — `페르소나` 묶음이
              이미 전원을 든다. */}
          {groupBySquad && squads.length > 0 && unassigned.length > 0 && (
            <SidebarGroup className="p-0">
              <SidebarGroupLabel className="h-6 text-muted-foreground">
                {t("persona.squad.unassignedGroup")}
              </SidebarGroupLabel>
              <SidebarMenu aria-label={t("persona.squad.unassignedGroup")} className="gap-0.5">
                {unassigned.map((row) => renderPersonaRow(row, true))}
              </SidebarMenu>
            </SidebarGroup>
          )}

          {trash.length > 0 && (
            <SidebarGroup className="p-0">
              <SidebarMenu aria-label={t("persona.trash.row")} className="gap-0.5">
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    className="cursor-pointer"
                    isActive={showTrash}
                    aria-current={showTrash ? "true" : undefined}
                    onClick={() => setShowTrash(true)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                    <span className="text-sm">
                      {t("persona.trash.row")} {trash.length}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
          )}
        </SidebarContent>
      </Sidebar>

      <div className="min-w-0 grow @container">
        {showTrash && trash.length > 0 ? (
          <TrashPane projectId={projectId} trash={trash} nowMs={nowMs} />
        ) : currentSquad !== undefined ? (
          <SquadDetail
            key={currentSquad.name}
            projectId={projectId}
            row={currentSquad}
            personas={rows}
            colors={colors}
            edit={squadEditOf(currentSquad)}
            onEdit={(next) => setSquadEdits((prev) => ({ ...prev, [currentSquad.name]: next }))}
            onDeleted={() => select(null)}
            onSelect={select}
            nowMs={nowMs}
          />
        ) : current === undefined ? (
          // **404가 아니다** — 왼쪽 목록은 계속 뜬다(§5). 그릇은 §6 프로토콜의 `?core=` 거부와
          // 같은 것 그대로다: 새 컴포넌트도 새 문구도 0이다.
          <Alert variant="destructive">
            <TriangleAlert aria-hidden />
            <AlertTitle>{t("persona.route.notFound")}</AlertTitle>
            <AlertDescription>
              <span className="font-mono text-xs break-all">{selected}</span>
            </AlertDescription>
          </Alert>
        ) : (
          <PersonaDetail
            // 이름이 바뀌면 절 안의 지역 상태(저장 결과 · 실패 사유 · 제거 중)를 새로 시작한다.
            // **편집 상태는 여기 없다** — 위 `edits`에 있어서 이 재마운트가 아무것도 안 버린다
            key={current.name}
            projectId={projectId}
            row={current}
            edit={editOf(current)}
            onEdit={(next) => setEdits((prev) => ({ ...prev, [current.name]: next }))}
            // 지운 뒤에도 그 이름이 주소에 남으면 다음 렌더가 `이 경로는 열 수 없습니다`가 된다 —
            // 기본 선택(목록 첫 줄)으로 돌리는 것이 §5의 값이다. 주소도 같이 돌아간다.
            onDeleted={() => select(null)}
            color={colors[current.name]}
            installed={installed}
            onInstalled={setInstalled}
            configDir={configDir}
            engines={engines}
            modelPattern={modelPattern}
            engineHint={engineHint}
            refs={refs}
            nowMs={nowMs}
          />
        )}
      </div>
    </SidebarProvider>
  );
}

// ── 휴지통 (DESIGN.md P464) ──────────────────────────────────────────────────

export type TrashRow = { kind: "persona" | "squad" | "hidden"; name: string; at: number; entry: string };

/** 휴지통 칸 - 줄마다 종류 - 이름 - 지운 시각 - 되살리기 - 영구 삭제. 서버가 준 순서(최근 우선) 그대로다.
 *  동작 뒤에는 `router.refresh()`로 서버 목록을 다시 읽는다(왼쪽 목록과 `휴지통 n`이 같이 갈린다). */
function TrashPane({ projectId, trash, nowMs }: { projectId: string; trash: TrashRow[]; nowMs: number }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (act: () => Promise<PersonaResult>) =>
    start(async () => {
      const r = await act();
      if (r.ok) {
        setError(null);
        router.refresh();
      } else setError(r.message ?? t("persona.trash.failed"));
    });

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t("persona.trash.row")}</h2>
      {error !== null && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      <ul className="flex flex-col divide-y rounded-lg border bg-surface">
        {trash.map((e) => (
          <li key={`${e.kind}/${e.entry}`} className="flex flex-wrap items-center gap-3 p-3">
            <Badge variant="outline">
              {e.kind === "persona"
                ? t("persona.trash.kindPersona")
                : e.kind === "hidden"
                  ? t("persona.trash.kindHidden")
                  : t("persona.trash.kindSquad")}
            </Badge>
            <span className="min-w-0 grow truncate font-mono text-sm" title={e.name}>
              {e.name}
            </span>
            <span className="text-xs text-muted-foreground" title={t("persona.trash.deletedAt")}>
              {dateTimeLabel(e.at, nowMs)}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() =>
                run(() =>
                  e.kind === "hidden"
                    ? unhidePersonaAction(projectId, e.name)
                    : restoreTrashAction(projectId, e.kind, e.entry),
                )
              }
            >
              {e.kind === "hidden" ? t("persona.trash.unhide") : t("persona.trash.restore")}
            </Button>
            {e.kind !== "hidden" && <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button variant="ghost" size="sm" disabled={pending}>
                    <Trash2 aria-hidden />
                    {t("persona.trash.purge")}
                  </Button>
                }
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t("persona.trash.purgeTitlePrefix")} {e.name}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    <span className="font-mono text-xs break-all">{e.entry}</span> {t("persona.trash.purgeBody")}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => run(() => purgeTrashAction(projectId, e.kind, e.entry))}
                  >
                    {t("persona.trash.purge")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── 마켓 (DESIGN.md §페르소나 마켓 §배포 §원본에서 보는 기록, 티켓 `1c06035e`) ────────

/** `마켓에 배포` 버튼 + 다이얼로그. 페르소나 상세·스쿼드 상세 머리에서 같은 컴포넌트를
 *  `kind`만 갈아 쓴다(§배포 "입구는 두 곳이다"). 스쿼드는 배포를 누른 뒤 서버가 없는 멤버를
 *  먼저 판정해 확인 단계로 넘어간다(§배포 §스쿼드 배포) — 페르소나는 그 단계가 없다. */
function DeployButton({
  projectId,
  kind,
  name,
}: {
  projectId: string;
  kind: "persona" | "squad";
  name: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [tags, setTags] = useState("");
  const [bump, setBump] = useState<"patch" | "minor" | "major">("patch");
  const [missing, setMissing] = useState<string[] | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const [pending, start] = useTransition();

  const reset = () => {
    setNote("");
    setTags("");
    setBump("patch");
    setMissing(null);
    setResult(null);
  };

  const tagList = () =>
    tags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const runDeploy = () =>
    start(async () => {
      const r =
        kind === "persona"
          ? await deployPersonaAction(projectId, name, note, tagList(), bump)
          : await deploySquadAction(projectId, name, note, tagList(), bump);
      setResult(r);
      if (shouldResetDeployForm(r)) {
        setOpen(false);
        reset();
      }
    });

  const onSubmit = () => {
    if (kind === "persona") {
      runDeploy();
      return;
    }
    // 스쿼드는 먼저 없는 멤버를 물어야 한다(§배포 §스쿼드 배포 1-2) — 확인 없이 바로 배포하면
    // 사람이 몇이 같이 올라가는지 모른 채 누른 셈이 된다.
    start(async () => {
      const m = await missingSquadMembersAction(projectId, name);
      if (!m.ok) {
        setResult({ ok: false, message: m.message });
        return;
      }
      if (m.missing && m.missing.length > 0) setMissing(m.missing);
      else runDeploy();
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" />}>{t("market.deploy.button")}</DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        {missing !== null ? (
          // §배포 §스쿼드 배포 2 — 없는 멤버 전부를 보여 주고 같이 배포할지 묻는다.
          <>
            <DialogHeader>
              <DialogTitle>{t("market.deploy.missingMembersTitle")}</DialogTitle>
              <DialogDescription>{t("market.deploy.missingMembersBody")}</DialogDescription>
            </DialogHeader>
            <ul className="space-y-1">
              {missing.map((m) => (
                <li key={m} className="font-mono text-xs">
                  {m}
                </li>
              ))}
            </ul>
            {result && !result.ok && (
              <Failure title={t("market.deploy.failedTitle")} message={result.message ?? ""} />
            )}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => {
                  // §배포 §스쿼드 배포 4 — 거절하면 스쿼드를 안 배포하고 사유를 남긴다. 다이얼로그는
                  // 안 닫는다(§0) — 폼으로 돌아가 사람이 무엇을 거절했는지 그대로 보인다.
                  setMissing(null);
                  setResult({ ok: false, message: t("market.deploy.declinedMessage") });
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button disabled={pending} onClick={runDeploy}>
                {pending ? t("common.creating") : t("market.deploy.missingMembersConfirm")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {kind === "persona" ? t("market.deploy.titlePersona") : t("market.deploy.titleSquad")}
              </DialogTitle>
              <DialogDescription>{t("market.deploy.description")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="market-deploy-note">{t("market.deploy.noteLabel")}</Label>
              <Input
                id="market-deploy-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("market.deploy.notePlaceholder")}
              />
              {deployNoteHintKey(note) && (
                <p className="text-xs text-muted-foreground">{t(deployNoteHintKey(note)!)}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="market-deploy-bump">{t("market.deploy.bumpLabel")}</Label>
              <select
                id="market-deploy-bump"
                value={bump}
                onChange={(e) => setBump(e.target.value as typeof bump)}
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
              >
                {(["patch", "minor", "major"] as const).map((b) => (
                  <option key={b} value={b}>
                    {t(`market.deploy.bump.${b}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="market-deploy-tags">{t("market.deploy.tagsLabel")}</Label>
              <Input
                id="market-deploy-tags"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder={t("market.deploy.tagsPlaceholder")}
              />
            </div>
            {result && !result.ok && (
              <Failure title={t("market.deploy.failedTitle")} message={result.message ?? ""} />
            )}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
              <Button disabled={pending || !note.trim()} onClick={onSubmit}>
                {pending ? t("market.deploy.submitting") : t("market.deploy.submit")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 갱신 배지 — 마켓에서 가져온 이름이고 원본이 그 뒤 더 배포했을 때만 뜬다(§원본에서 보는
 *  기록). 누르면 확인 없이 바로 다시 받지 않는다 — 로컬에서 고친 내용이 있을 수 있어 한 번
 *  묻는다(`AlertDialog`, `DeleteButton`과 같은 관용구). 다이얼로그가 짧은 이유는 이름이 이미
 *  정해져 있어서다(§원본에서 보는 기록 "대상 선택 칸이 없다") — 대상도 이름도 다시 안 묻는다. */
function UpdateBadge({
  projectId,
  kind,
  name,
  update,
}: {
  projectId: string;
  kind: "persona" | "squad";
  name: string;
  update: NonNullable<MarketRecord["update"]>;
}) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const [pending, start] = useTransition();
  const [diff, setDiff] = useState<Awaited<ReturnType<typeof previewMarketUpdateAction>> | "loading" | undefined>();

  const refetch = () =>
    start(async () => {
      const r =
        kind === "persona"
          ? await importPersonaAction(update.owner, update.name, projectId, name, true, locale)
          : await importSquadAction(update.owner, update.name, projectId, name, true, locale);
      setResult(r);
      if (r.ok) setOpen(false);
    });

  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setResult(null);
          setDiff(undefined);
        } else {
          // `<큐>/team/` 프로젝트면 받기 전에 파일별 diff를 먼저 보인다. 아니면 null이라 옛 확인 문구다.
          setDiff("loading");
          void previewMarketUpdateAction(kind, update.owner, update.name, projectId).then(setDiff, () => setDiff(null));
        }
      }}
    >
      <AlertDialogTrigger
        render={
          <Badge
            variant="secondary"
            className="cursor-pointer self-center"
            title={t("market.update.badgeTitle")}
          />
        }
      >
        {t("market.update.badgePrefix")} v{update.latestVersion}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("market.update.confirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {diff && diff !== "loading"
              ? t("market.update.diffBody")
              : `${t("market.update.confirmBodyPrefix")} v${update.latestVersion}${t("market.update.confirmBodySuffix")}`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {diff === "loading" && <p className="text-xs text-muted-foreground">{t("market.update.diffLoading")}</p>}
        {diff && diff !== "loading" && (
          <div className="max-h-80 space-y-3 overflow-y-auto">
            <h3 className="text-xs font-medium text-muted-foreground">
              {t("market.update.diffTitle")} · v{update.installedVersion} → v{diff.version}
            </h3>
            {diff.files.length === 0 && <p className="text-xs">{t("market.update.diffNone")}</p>}
            {diff.files.map((f) => (
              <div key={f.file} className="space-y-1">
                <div className="font-mono text-xs">
                  {f.file}{" "}
                  <span className="text-muted-foreground">
                    {t(f.status === "added" ? "market.update.diffAdded" : f.status === "removed" ? "market.update.diffRemoved" : "market.update.diffChanged")}
                  </span>
                </div>
                <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">
                  {f.lines.map((l, i) => (
                    <div key={i} className={l.sign === "+" ? "text-emerald-600" : l.sign === "-" ? "text-red-600" : "text-muted-foreground"}>
                      {l.sign} {l.text}
                    </div>
                  ))}
                </pre>
              </div>
            ))}
          </div>
        )}
        {result && !result.ok && <Failure title={t("market.update.failedTitle")} message={result.message ?? ""} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction disabled={pending || diff === "loading"} onClick={refetch}>
            {pending ? t("market.deploy.submitting") : diff && diff !== "loading" ? t("market.update.takeAction") : t("market.update.confirmAction")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 왼쪽 목록 줄의 마켓 배지 둘(§P552 결정 1) — 둘 다 아니면 아무것도 안 그린다. */
function MarketBadges({ record }: { record: MarketRecord }) {
  const t = useT();
  return (
    <>
      {record.deploy && (
        <Badge variant="outline" className="self-center" title={t("market.badge.deployedTitle")}>
          {t("market.badge.deployed")} v{record.deploy.latest}
        </Badge>
      )}
      {record.source && (
        <Badge
          variant="outline"
          className="self-center"
          title={`${record.source.owner}/${record.source.name} v${record.source.v}`}
        >
          {t("market.badge.imported")}
        </Badge>
      )}
    </>
  );
}

/** 배포 이력 · 가져간 기록 절(§원본에서 보는 기록). 둘 다 읽기 전용이고 최신이 위다 — 마켓에서
 *  내용을 고치는 자리가 이 앱에 없다(§화면 "마켓에서 내용을 고치지 않는다"와 같은 판단). */
function MarketHistorySection({ record, nowMs }: { record: MarketRecord; nowMs: number }) {
  const t = useT();
  return (
    <section className="space-y-3 border-t pt-3">
      {record.source && (
        <p className="text-xs">
          <span className="text-muted-foreground">{t("market.history.source")}</span>{" "}
          <span className="font-mono">
            {record.source.owner}/{record.source.name} v{record.source.v}
          </span>
        </p>
      )}
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t("market.history.deployHeading")}</h3>
        {record.deploy === null ? (
          <p className="text-xs text-muted-foreground">{t("market.history.notDeployed")}</p>
        ) : (
          <ul className="space-y-1">
            {[...record.deploy.versions]
              .reverse()
              .map((v) => (
                <li key={v.v} className="text-xs">
                  <span className="font-mono">v{v.v}</span>{" "}
                  <span className="text-muted-foreground">{dateTimeLabel(Date.parse(v.at), nowMs)}</span>{" "}
                  <span className="break-all">{v.note}</span>
                </li>
              ))}
          </ul>
        )}
      </div>
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t("market.history.installsHeading")}</h3>
        {record.installs.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("market.history.noInstalls")}</p>
        ) : (
          <ul className="space-y-1">
            {[...record.installs]
              .reverse()
              .map((i, idx) => (
                <li key={`${i.at}-${idx}`} className="text-xs">
                  <span className="font-mono">{i.project}</span>{" "}
                  <span className="font-mono">v{i.v}</span>{" "}
                  <span className="text-muted-foreground">{dateTimeLabel(Date.parse(i.at), nowMs)}</span>
                </li>
              ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** 오른쪽 칸 하나. `body: null`(프로필 없음)이면 빈 textarea가 열리고 **저장이 곧 생성**이다 —
 *  티켓이 부르는데 프로필이 없는 이름을 그 자리에서 채우게 하려고 경로를 하나로 둔다. */
function PersonaDetail({
  projectId,
  row,
  edit,
  onEdit,
  onDeleted,
  color,
  installed,
  onInstalled,
  configDir,
  engines,
  modelPattern,
  engineHint,
  refs,
  nowMs,
}: {
  projectId: string;
  row: PersonaRow;
  edit: PersonaEdit;
  onEdit: (next: PersonaEdit) => void;
  onDeleted: () => void;
  color?: string;
  installed: Skill[];
  /** 방금 이 머신에 스킬을 깐 뒤 서버가 돌려준 후보 목록 전체(§5-1 §import) — `PersonasPane`의
   *  상태를 갈아끼운다. 현재 페르소나뿐 아니라 모든 다이얼로그가 같은 값을 봐야 해서 여기서
   *  끝내지 않고 그대로 위로 흘려보낸다. */
  onInstalled: (installed: Skill[]) => void;
  configDir: string;
  engines: EngineCatalog;
  modelPattern: string;
  engineHint: string | null;
  /** 산문 속 해시-P번호 표식의 값(§9) — `MemorySection`에 그대로 흘려보낸다 */
  refs?: RefIndex;
  /** `PersonasPane`의 그 값 그대로 — `활동` 탭의 "경과"·"닫힌 상대 시각"이 쓴다. */
  nowMs: number;
}) {
  const t = useT();
  const [result, setResult] = useState<PersonaResult | null>(null);
  // 삭제·색은 둘 다 이 칸 머리에서 누르므로 사유도 머리 아래다 — 실패는 **누른 곳**이다(§5).
  const [headError, setHeadError] = useState<{ title: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  const dirty = edit.body !== (edit.saved ?? "");

  // 본문 textarea가 키마다 `onEdit`을 불러 `edit`을 갈아 끼운다(§편집 칸의 입력 지연) — 아래
  // 세 절(정책·스킬·메모리)에 넘기는 콜백을 여기서 매 렌더 새로 만들면 `memo`가 무의미해진다.
  // `edit`·`onEdit`의 **최신 값**은 ref로 받고 콜백 자체는 마운트에 한 번만 만든다.
  const editRef = useRef(edit);
  const onEditRef = useRef(onEdit);
  useEffect(() => {
    editRef.current = edit;
    onEditRef.current = onEdit;
  });
  const onLimitSaved = useCallback(
    (limit: number | null) => onEditRef.current({ ...editRef.current, limit }),
    [],
  );
  const onEngineSaved = useCallback(
    (engine: PersonaEngineValue) => onEditRef.current({ ...editRef.current, engine }),
    [],
  );
  const onSkillsSaved = useCallback(
    (skills: Skill[], skillsChars: number, offSkills: Skill[]) =>
      onEditRef.current({ ...editRef.current, skills, skillsChars, offSkills }),
    [],
  );
  const onMemoryDeleted = useCallback(
    (file: string) =>
      onEditRef.current({
        ...editRef.current,
        memories: editRef.current.memories.filter((m) => m.file !== file),
      }),
    [],
  );

  // 1행 역할 자리(§비주얼 §66 ②) — `body === null`이면 `프로필 없음` 배지가 대신 뜬다.
  const roleFirstLine = row.body !== null ? profileTitle(row.body) : null;
  // 2행 첫 값(§비주얼 §66 ③) — 상한이 없으면 `/ 상한 m`을 안 붙인다(§5-4).
  const runningLabel = `${t("persona.head.runningSessionsPrefix")} ${row.refs.wip}`;
  const sessionsText =
    row.limit !== null ? `${runningLabel} / ${t("persona.word.limit")} ${row.limit}` : runningLabel;

  return (
    <div className="space-y-3">
      {/* 머리 1행 — 색 점 · 이름(mono) · 프로필 첫 줄(역할) · `삭제`(§5-6 §머리, §비주얼 §66 ②).
          §5 왼쪽 목록 줄과 같은 baseline 규칙 — 글자는 밑선, 알약·점은 세로 중앙(self-center) */}
      <div className="flex items-baseline gap-2">
        {/* 색을 고르는 자리는 이 화면 하나뿐이고, 그 자리가 여기다(§5) */}
        <span className="self-center">
          <ColorPicker
            projectId={projectId}
            name={row.name}
            color={color}
            onError={(message) =>
              setHeadError(message ? { title: t("persona.color.saveFailedTitle"), message } : null)
            }
          />
        </span>
        <span className="shrink-0 font-mono text-sm">{row.name}</span>
        {roleFirstLine !== null ? (
          <span className="min-w-0 grow truncate text-sm text-muted-foreground" title={roleFirstLine}>
            {roleFirstLine}
          </span>
        ) : (
          <Badge variant="outline" className="self-center">
            {t("persona.badge.noProfile")}
          </Badge>
        )}
        {row.market.update && (
          <UpdateBadge projectId={projectId} kind="persona" name={row.name} update={row.market.update} />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 self-center">
          {edit.saved !== null && (
            <>
              <DeployButton projectId={projectId} kind="persona" name={row.name} />
              <OpenInAppButton action={() => openPersonaProfileAction(projectId, row.name)} />
            </>
          )}
          <DeleteButton
            projectId={projectId}
            row={row}
            hide={edit.saved === null}
            onDeleted={onDeleted}
            onError={(message) => setHeadError({ title: t("persona.action.deleteFailedTitle"), message })}
          />
        </span>
      </div>

      {/* 머리 2행 — 메타(§비주얼 §66 ③): `도는 세션 n / 상한 m` · 마지막 활동 · 스쿼드.
          구분자를 안 넣는다 — `gap-4`가 이미 가른다. 정책값 컨트롤·예산은 여기 안 올린다(§5-6 §머리) */}
      <div className="flex items-baseline gap-4 text-xs text-muted-foreground">
        <span>{sessionsText}</span>
        {row.lastActivity && (
          <span>
            {row.lastActivity.minutesAgo}
            {t("common.unit.minute")} {t("common.suffix.ago")}{" "}
            <Link
              href={`/p/${projectId}/tickets/${encodeURIComponent(row.lastActivity.hash)}`}
              className="font-mono underline"
            >
              {row.lastActivity.hash}
            </Link>{" "}
            {t("persona.head.closedSuffix")}
          </span>
        )}
        {row.squads.length > 0 && (
          <span>
            {t("persona.head.squadPrefix")} {row.squads.join(", ")}
          </span>
        )}
      </div>

      {headError && <Failure title={headError.title} message={headError.message} />}

      {/* 탭 둘 — `활동`(기본, 빈 그릇 — 본문은 `46d7ef1e`) · `프로필`(종전 내용 그대로, 순서
          무변경). URL에 안 담는다 — 경로가 이미 페르소나 이름을 담는다(§5-6 §탭 둘) */}
      <Tabs defaultValue="activity">
        <TabsList variant="line">
          <TabsTrigger value="activity" className="flex-none">
            {t("persona.tab.activity")}
          </TabsTrigger>
          <TabsTrigger value="profile" className="flex-none">
            {t("persona.tab.profile")}
            {/* 미저장 편집은 `활동` 탭에 있는 동안 화면에서 사라진다 — 왼쪽 목록 줄의 같은
                배지가 오른쪽 칸 밖이라 그 자리를 못 대신한다(§5-6 §탭 둘) */}
            {dirty && (
              <Badge variant="outline" className="self-center">
                {t("persona.badge.unsaved")}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="activity" className="space-y-3">
          {/* 30일 - 지금 - 기다리는 것 - 최근 (§5-6 §활동 탭 §개정, 요구 `cd96f485`) — `최근`
              20줄이 그래프를 스크롤 밖으로 밀던 것을 요약을 먼저 그리는 순서로 뒤집는다 */}
          <ActivityThirtyDaySection thirtyDay={row.activity.thirtyDay} />
          <ActivityNowSection projectId={projectId} items={row.activity.now} nowMs={nowMs} />
          {row.activity.waiting.length > 0 && (
            <ActivityWaitingSection projectId={projectId} items={row.activity.waiting} />
          )}
          <ActivityRecentSection
            projectId={projectId}
            personaName={row.name}
            items={row.activity.recent}
            nowMs={nowMs}
          />
        </TabsContent>

        {/* 왼쪽 2/3 - 오른쪽(사이드바) 1/3, 임계 폭 아래는 종전 세로 한 줄(§5-6 §탭 둘 §개정,
            요구 `b157aee4` - §비주얼 §66 ⑭). 재는 자는 뷰포트가 아니라 위 `@container`다 */}
        <TabsContent
          value="profile"
          className="grid grid-cols-1 items-start gap-3 @4xl:grid-cols-[2fr_1fr] @4xl:gap-6"
        >
          <div className="space-y-3">
            {/* §비주얼 §44 ① — 정책값 둘(상한·엔진)은 신원(머리)도 프롬프트 3절(PROFILE·스킬·메모리)도
                아니라 그 사이에 낀 절 하나다. 프롬프트 3절은 디스패치에 실리는 순서를 그대로 보이는데
                정책값은 한 바이트도 안 실려서, 그 연속 **앞**에 뜬다(뒤에 두면 textarea 16행 아래로
                내려가 스크롤 없이 안 보인다) */}
            <DispatchPolicySection
              projectId={projectId}
              name={row.name}
              limit={edit.limit}
              engine={edit.engine}
              engines={engines}
              modelPattern={modelPattern}
              engineHint={engineHint}
              onLimitSaved={onLimitSaved}
              onEngineSaved={onEngineSaved}
            />

            {row.shared && <SharedNotice projectId={projectId} kind="persona" name={row.name} />}
            <MarkdownEditor
              name="body"
              defaultValue={edit.body}
              rows={16}
              className="font-mono"
              onChange={(body) => onEdit({ ...edit, body })}
            />
            {result && !result.ok && (
              <Failure title={t("persona.action.saveFailedTitle")} message={result.message ?? ""} />
            )}
            {/* 오른쪽 정렬, 1차 액션이 가장 오른쪽 — 결과 문구는 버튼 왼쪽이다(§비주얼 §4-3) */}
            <div className="flex items-center justify-end gap-4">
              {result?.ok && !dirty && (
                <span className="text-sm text-muted-foreground">{t("persona.action.savedNotice")}</span>
              )}
              <Button
                size="sm"
                disabled={pending || !dirty || row.shared}
                onClick={() =>
                  start(async () => {
                    const body = edit.body;
                    const r = await savePersonaAction(projectId, row.name, body);
                    setResult(r);
                    if (r.ok) onEdit({ ...edit, saved: body, body });
                  })
                }
              >
                {pending ? t("common.saving") : t("common.save")}
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            {/* 스킬 절(§비주얼 §25 ②). 값이 한 줄도 안 바뀐다 — 카드에서 오른쪽 칸으로 따라왔을 뿐이다 */}
            <SkillsSection
              projectId={projectId}
              name={row.name}
              skills={edit.skills}
              chars={edit.skillsChars}
              offSkills={edit.offSkills}
              installed={installed}
              onInstalled={onInstalled}
              configDir={configDir}
              onSaved={onSkillsSaved}
            />

            {/* 메모리 절(§비주얼 §32 ②) — 스킬 절 **바로 뒤**다. 화면이 주입 순서를 그대로 보인다
                (PROFILE → 스킬 → 메모리). 0장이어도 그린다: `삭제`가 있는 자리를 사람이 배우는
                화면이 여기뿐이고, 오늘 이 큐의 카드가 전부 0장이다 */}
            <MemorySection
              projectId={projectId}
              name={row.name}
              dir={row.file.replace(/\/PROFILE\.md$/, "")}
              memories={edit.memories}
              chars={edit.memories.reduce((n, m) => n + byteLength(m.text), 0)}
              onDeleted={onMemoryDeleted}
              refs={refs}
            />

            {/* 마켓 절(§원본에서 보는 기록, 티켓 `1c06035e`) — 메모리 절 바로 뒤. 배포·가져오기
                둘 다 이 페르소나가 마켓과 맺은 관계라 스킬·메모리와 같은 사이드바 열에 묶인다. */}
            <MarketHistorySection record={row.market} nowMs={nowMs} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── 활동 탭 절 넷 (DESIGN.md §5-6 §활동 탭 · §비주얼 §66, 값은 4ea1147a) ────────────

/** 절 셋(`지금`·`기다리는 것`·`최근`)이 공유하는 한 줄 그릇(§비주얼 §66 ⑦) — 해시와 제목만
 *  한 `<Link>`로 감싼다(§31 갈래 A2, `hover:underline` 하나로 알려 준다 — 해시 자신은 밑줄이
 *  없다). 나머지 값은 형제 `<span>`이다. */
function ActivityRow({
  projectId,
  hash,
  title,
  children,
}: {
  projectId: string;
  hash: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2 py-1 text-xs text-muted-foreground">
      <Link
        href={`/p/${projectId}/tickets/${encodeURIComponent(hash)}`}
        className="flex min-w-0 grow items-baseline gap-2 hover:underline"
      >
        <span className="shrink-0 font-mono">{hash}</span>
        <span className="min-w-0 grow truncate text-sm text-foreground" title={title}>
          {title}
        </span>
      </Link>
      {children}
    </div>
  );
}

/** §5-6 (1) `지금` — `.wip` 중 이 persona. 0장이면 한 줄 문구다(§0-20 — 판정 문장이 아니라
 *  사실 문장). `상태 점`을 안 그린다(§비주얼 §66 ⑧) — 갈리는 값은 `막힘` 하나뿐이다. */
function ActivityNowSection({
  projectId,
  items,
  nowMs,
}: {
  projectId: string;
  items: PersonaNowItem[];
  nowMs: number;
}) {
  const t = useT();
  const locale = useLocale();
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">{t("persona.activity.nowHeading")}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("persona.activity.nowEmpty")}</p>
      ) : (
        items.map((item) => (
          <ActivityRow key={item.hash} projectId={projectId} hash={item.hash} title={item.title}>
            <span className="shrink-0">{kindLabel(item.kind, locale)}</span>
            {item.blocked && <span className="shrink-0">{t("persona.activity.blocked")}</span>}
            {item.worker && <span className="shrink-0 font-mono">{item.worker}</span>}
            {item.assignedAt && (
              <span className="shrink-0">{agoLabel(nowMs - Date.parse(item.assignedAt), locale)}</span>
            )}
            {item.plan && (
              <span className="shrink-0 font-mono">
                {item.plan.done}/{item.plan.total}
              </span>
            )}
          </ActivityRow>
        ))
      )}
    </section>
  );
}

/** §5-6 (2) `기다리는 것` — `isAwaiting`인 것. 0장이면 **절 자체를 안 그린다**(호출부가 이미
 *  거른다) — `지금`과 갈리는 지점: 여기는 비어 있는 것이 정상이라 빈 절이 자리만 먹는다. */
function ActivityWaitingSection({
  projectId,
  items,
}: {
  projectId: string;
  items: PersonaWaitingItem[];
}) {
  const t = useT();
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">{t("persona.activity.waitingHeading")}</h3>
      {items.map((item) => {
        const days = daysSince(item.mtime);
        return (
          <ActivityRow key={item.hash} projectId={projectId} hash={item.hash} title={item.title}>
            {/* 경과 표시는 `<n>일` 한 벌이다(§2 §경과 표시) — 0이면 안 붙인다 */}
            {days > 0 && (
              <span className="shrink-0">
                {days}
                {t("common.unit.day")}
              </span>
            )}
          </ActivityRow>
        );
      })}
    </section>
  );
}

/** §5-6 (3) `최근` — `.done` 중 이 persona, 최신 20장. 성공 배지가 없다(§성공률을 안 만든다).
 *  소요·되돌아옴은 로그가 안 닿으면 `null`이라 자리를 비운다(0으로 안 채운다). 머리 오른쪽의
 *  `보드에서 보기`가 `더 보기`를 대신한다(§5-6 — 페이지네이션을 새로 안 만든다). */
function ActivityRecentSection({
  projectId,
  personaName,
  items,
  nowMs,
}: {
  projectId: string;
  personaName: string;
  items: PersonaRecentItem[];
  nowMs: number;
}) {
  const t = useT();
  const locale = useLocale();
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        {t("persona.activity.recentHeading")}
        <Link
          href={`/p/${projectId}/board?persona=${encodeURIComponent(personaName)}`}
          className="ml-auto text-xs font-normal text-muted-foreground hover:underline"
        >
          {t("persona.activity.recentBoardLink")}
        </Link>
      </h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("persona.activity.recentEmpty")}</p>
      ) : (
        items.map((item) => (
          <ActivityRow key={item.hash} projectId={projectId} hash={item.hash} title={item.title}>
            <span className="shrink-0">{kindLabel(item.kind, locale)}</span>
            <span className="shrink-0">{agoLabel(nowMs - item.closedAt, locale)}</span>
            {item.durationMin !== null && (
              <span className="shrink-0 font-mono">{Math.round(item.durationMin)}m</span>
            )}
            {/* 1회 이상일 때만 뜬다(§5-6) — `0회`도 자리를 안 먹는다 */}
            {item.reassigns !== null && item.reassigns >= 1 && (
              <span className="shrink-0">
                {t("persona.activity.reassignLabel")} {item.reassigns}
                {t("persona.activity.reassignUnit")}
              </span>
            )}
            {item.worker && <span className="shrink-0 font-mono">{item.worker}</span>}
          </ActivityRow>
        ))
      )}
    </section>
  );
}

/** §5-6 (4) `30일` — 숫자 넷 한 줄 + 막대(§비주얼 §66 ⑩). 절은 항상 뜨고 값이 0이어도 그대로
 *  그린다(§비주얼 §66 ⑨) — `소요 중앙값`만 로그 창 밖(`null`)이면 자리를 비운다. */
function ActivityThirtyDaySection({ thirtyDay }: { thirtyDay: PersonaThirtyDay }) {
  const t = useT();
  const valueClass = "text-sm font-mono text-foreground tabular-nums";
  const scale = Math.max(4, ...thirtyDay.daily.map((d) => d.count));
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">{t("persona.activity.thirtyDayHeading")}</h3>
      <div className="flex flex-wrap items-baseline gap-4 text-xs text-muted-foreground">
        <span>
          {t("persona.activity.closedLabel")} <span className={valueClass}>{thirtyDay.closed}</span>
          {t("persona.activity.closedUnit")}
        </span>
        {thirtyDay.durationMedianMin !== null && (
          <span>
            {t("persona.activity.durationLabel")}{" "}
            <span className={valueClass}>{thirtyDay.durationMedianMin.toFixed(1)}m</span>
          </span>
        )}
        <span>
          {t("persona.activity.reassignLabel")} <span className={valueClass}>{thirtyDay.reassignSum}</span>
          {t("persona.activity.reassignUnit")}
        </span>
        <span>
          {t("persona.activity.issuedLabel")} <span className={valueClass}>{thirtyDay.issued}</span>
          {t("persona.activity.closedUnit")}
        </span>
      </div>
      {thirtyDay.daily.length > 0 && (
        <div className="flex h-6 items-end gap-px">
          {thirtyDay.daily.map((d) => (
            <div
              key={d.date}
              aria-hidden
              className={cn("flex-1", d.count === 0 ? "bg-border" : "bg-foreground")}
              style={{ height: d.count === 0 ? 1 : Math.max(2, Math.round((d.count / scale) * 24)) }}
              title={`${d.date} ${d.count}${t("persona.activity.closedUnit")}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

// ── 스쿼드 상세 (DESIGN.md §5-5 §화면) ───────────────────────────────────────

/** 오른쪽 칸 — 스쿼드일 때는 `멤버` 절 하나 + `삭제`만 뜬다. textarea도 `디스패치 정책`도
 *  스킬·메모리 절도 없다(§5-5 §화면 표) — 스쿼드는 프로필을 든 신원이 아니라 후보 풀이다.
 *  머리에 색 점이 없는 이유도 같다: 색은 페르소나의 신원 표식이다(§12). */
function SquadDetail({
  projectId,
  row,
  personas,
  colors,
  edit,
  onEdit,
  onDeleted,
  onSelect,
  nowMs,
}: {
  projectId: string;
  row: SquadRow;
  /** 체크리스트가 고르는 후보 — `body !== null`인 것만 선택 가능하다(§5-5 §화면 "PROFILE.md가
   *  있는 것") */
  personas: PersonaRow[];
  /** 페르소나 색 점(§12) — 로스터·후보 줄의 신원 표식이다(§비주얼 §61 (21), 계약 §값 §색) */
  colors: Record<string, string>;
  edit: SquadEdit;
  onEdit: (next: SquadEdit) => void;
  onDeleted: () => void;
  /** 로스터 카드의 이름 손잡이가 부르는 그 채널(§5-5 §개정 - 로스터의 이름이 그 페르소나로
   *  가는 손잡이가 된다) — `PersonasPane`의 `select` 그대로다. `<Link>`도 `router.push`도
   *  아니다: 서버 왕복이 나면 이 화면의 미저장 편집(`edit`)이 죽는다. */
  onSelect: (name: string) => void;
  /** `PersonasPane`의 그 값 그대로 — 마켓 절(§원본에서 보는 기록)의 시각 표시가 쓴다. */
  nowMs: number;
}) {
  const t = useT();
  const [membersResult, setMembersResult] = useState<PersonaResult | null>(null);
  const [rulesResult, setRulesResult] = useState<PersonaResult | null>(null);
  const [headError, setHeadError] = useState<string | null>(null);
  const [membersPending, startMembers] = useTransition();
  const [rulesPending, startRules] = useTransition();
  // 이동의 결과를 읽는 라이브 리전(§비주얼 §61 (21) §라이브 리전) — 그릇 소속은 `aria-labelledby`가
  // 이미 읽으므로 여기서는 "끝난 이동"만 알린다. 절 사이 이동과 스쿼드에서 빠지는 것은 다른 문장이다.
  const [announce, setAnnounce] = useState("");
  const leaderHeadingId = useId();
  const memberHeadingId = useId();
  const leaderAddTriggerId = useId();
  const memberAddTriggerId = useId();

  // 교체 · 리더 카드의 `제거`가 같은 confirm 한 벌을 쓴다(§비주얼 §61 (22) §confirm) —
  // `name`은 그 confirm이 지키는 앞 리더, `hasRole`이 문장 2(역할 손실)를 켜고, `onConfirm`은
  // "진행"을 눌렀을 때 실행할 변화 자체다.
  const [leaderConfirm, setLeaderConfirm] = useState<{
    name: string;
    hasRole: boolean;
    onConfirm: () => void;
  } | null>(null);

  // 카드의 `제거` 뒤 포커스가 그 묶음 머리의 `추가`로 옮겨간다(§비주얼 §61 (21) §키보드) — 누른
  // 카드가 그 자리에서 사라지므로 안 옮기면 포커스가 `body`로 떨어진다. `rAF`는 이 클릭이 낸
  // `onEdit` 재렌더가 커밋된 다음 프레임에 돈다. `추가` 쪽은 팝오버가 닫히며 트리거로 포커스를
  // 스스로 돌려준다(Radix 포커스 복귀) — 여기서 옮길 필요가 없다.
  const focusTrigger = (id: string) => {
    requestAnimationFrame(() => {
      document.getElementById(id)?.focus();
    });
  };

  const eligible = personas.filter((p) => p.body !== null).map((p) => p.name);
  const profileOf = (name: string) => personas.find((p) => p.name === name)?.body ?? null;
  // 로스터 = 저장 순서 계약의 출력(`finalOrderedMembers`, §5-5 §개정) — 프로필 없는 멤버도
  // 그 함수가 이미 꼬리에 둔다(순위 3). `leaderCleared`는 그 출력의 첫 이름을 화면에서만 감춘다 —
  // 저장 값(`orderedMembers` 그 자체)은 안 갈린다(§비주얼 §61 (21) §깨지는 계약, 계약 무수정).
  const orderedMembers: SquadMember[] = finalOrderedMembers(edit, personas);
  const leaderMember = edit.leaderCleared ? undefined : orderedMembers[0];
  const memberSection = edit.leaderCleared ? orderedMembers : orderedMembers.slice(1);
  // `추가` 목록에 안 드는 이름 — 리더든 멤버든 이미 이 스쿼드에 있으면 안 든다(계약 §값).
  const candidates = eligible.filter((name) => !edit.picked.includes(name));
  // 리더 절 `추가`의 위 묶음(§비주얼 §61 (21) §닫힌 목록) — 지금 멤버 중 프로필이 있는 이름만.
  // 프로필 없는 멤버는 리더가 못 된다 — 그 판정은 `eligible` 필터가 저절로 낸다(계약 §안 갈리는 것).
  const currentMemberNames = memberSection.filter((m) => eligible.includes(m.name)).map((m) => m.name);

  const addMember = (name: string) => {
    onEdit({ ...edit, picked: [...edit.picked, name] });
    setAnnounce(wrap(name, t("persona.squad.announceAdded"), ""));
  };
  const removeMember = (name: string) => {
    onEdit({ ...edit, picked: edit.picked.filter((x) => x !== name) });
    setAnnounce(wrap(name, t("persona.squad.announceRemoved"), ""));
    focusTrigger(memberAddTriggerId);
  };
  // 리더를 갈아 끼우는 것(§비주얼 §61 (21) §값) — 교체(`nextName`이 온다)와 리더 카드의 `제거`
  // (`nextName === null`)가 이 함수 하나다. **앞 리더는 confirm을 거치든 안 거치든 스쿼드에서
  // 빠진다** — confirm은 역할 칸에 글자가 있을 때만 "묻는 것"이고 무엇이 일어나는지는 안 가른다.
  const changeLeader = (nextName: string | null) => {
    const prevName = leaderMember?.name ?? null;
    const commit = () => {
      let nextPicked = prevName ? edit.picked.filter((n) => n !== prevName) : edit.picked;
      if (nextName && !nextPicked.includes(nextName)) nextPicked = [...nextPicked, nextName];
      onEdit({ ...edit, picked: nextPicked, leader: nextName, leaderCleared: nextName === null });
      // 교체는 두 문장이 한 줄에 한 번에 뜬다(§비주얼 §61 (21) §라이브 리전).
      setAnnounce(
        [
          prevName ? wrap(prevName, t("persona.squad.announceRemoved"), "") : "",
          nextName ? wrap(nextName, t("persona.squad.announceLeader"), "") : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      if (nextName === null) focusTrigger(leaderAddTriggerId);
    };
    // §5-5 §개정(2026-08-23) — confirm은 리더 절이 차 있으면 언제나 앞선다. 역할 칸이 빈
    // 앞 리더를 갈 때도 뜬다(넓어진 조건). `hasRole`만 문장 2(역할 손실)를 켜고 끈다.
    if (prevName) {
      setLeaderConfirm({ name: prevName, hasRole: (edit.roles[prevName] ?? "").trim() !== "", onConfirm: commit });
    } else {
      commit();
    }
  };

  const blockBytes = squadBlockBytes(
    row.name,
    orderedMembers.map((m) => ({ name: m.name, role: m.role || profileTitle(profileOf(m.name)) })),
  );
  const overBudget = blockBytes > SQUAD_BLOCK_MAX_BYTES;
  const rulesBytes = new TextEncoder().encode(edit.rules).length;
  // 절이 둘(멤버 - 규칙)이라 저장도 둘이다(§비주얼 §61 (15) 4행) — 왼쪽 줄의 `저장 안 됨`은
  // 여전히 `squadDirty` 하나로 합쳐 본다(그 배지는 절이 아니라 줄의 값이다).
  const isMembersDirty = membersDirty(edit, personas);
  const rulesDirty = edit.rules !== edit.saved.rules;

  const setRole = (name: string, role: string) => onEdit({ ...edit, roles: { ...edit.roles, [name]: role } });

  // 카드 — 두 묶음(리더 · 멤버)에서 같은 모양이다(§비주얼 §61 (21) §카드). 프로필 없는 멤버는
  // 후보 줄과 같은 한 줄이다 — 역할 칸도 색 점도 없다. 리더는 `추가` 목록이 프로필 있는 이름만
  // 드니 orphan이 될 수 없다(계약 §안 갈리는 것).
  const renderCard = (m: SquadMember, onRemove: () => void) => {
    if (!eligible.includes(m.name)) {
      return (
        <li key={m.name} className="flex items-center gap-2 rounded-md px-2">
          <span className="font-mono text-xs">{m.name}</span>
          <Badge variant="outline" className="self-center">
            {t("persona.badge.noProfile")}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-label={wrap(m.name, t("persona.action.remove"), "")}
            onClick={onRemove}
          >
            {t("persona.action.remove")}
          </Button>
        </li>
      );
    }
    return (
      <li key={m.name} className="space-y-1 rounded-md border p-2">
        <div className="flex items-center gap-2">
          <PersonaDot color={colors[m.name]} />
          {/* 이름 손잡이 — 카드 전체가 아니라 이름 하나다(§5-5 §개정 - 로스터의 이름이 그
              페르소나로 가는 손잡이가 된다). 모양은 새로 안 정한다: 부품도 색 토큰도 그대로고
              `hover:underline`만 늘어 손잡이라는 것을 알린다. */}
          <button
            type="button"
            className="cursor-pointer font-mono text-xs hover:underline"
            aria-label={wrap(m.name, t("persona.squad.openPersonaAriaSuffix"), "")}
            onClick={() => onSelect(m.name)}
          >
            {m.name}
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-label={wrap(m.name, t("persona.action.remove"), "")}
            onClick={onRemove}
          >
            {t("persona.action.remove")}
          </Button>
        </div>
        {/* 역할 칸(§5-5 §개정 · §61 (14)) — 빈 값은 프로필 첫 줄이 placeholder로 보일 뿐 저장되는
            값이 아니다("역할이 없는 줄"). 이름은 식별자라 mono, 역할은 문장이라 sans */}
        <Input
          value={edit.roles[m.name] ?? ""}
          onChange={(e) => setRole(m.name, e.target.value)}
          placeholder={profileTitle(profileOf(m.name))}
          className="ml-4 w-[calc(100%-1rem)] text-xs md:text-xs"
          aria-label={`${m.name}${t("persona.squad.roleAriaSuffix")}`}
        />
      </li>
    );
  };

  return (
    <div className="space-y-3">
      {/* 머리 — 이름 · `삭제`(§5-5 §화면). 색 점이 없다: 스쿼드는 신원이 아니다 */}
      <div className="flex items-center gap-2">
        <span className="font-mono text-sm break-all">{row.name}</span>
        {row.market.update && (
          <UpdateBadge projectId={projectId} kind="squad" name={row.name} update={row.market.update} />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <ReviewTicketButton projectId={projectId} name={row.name} onError={setHeadError} />
          <DeployButton projectId={projectId} kind="squad" name={row.name} />
          <DeleteSquadButton
            projectId={projectId}
            row={row}
            onDeleted={onDeleted}
            onError={setHeadError}
          />
        </span>
      </div>

      {headError && <Failure title={t("persona.action.deleteFailedTitle")} message={headError} />}

      {/* `rules` — 사이드카 둘째(§5-5 §개정). 리더 세션 프롬프트에만 실린다, 없어도 된다.
          모양은 §비주얼 §61 (12)가 정한다 — `Textarea` 한 면이다: `rules`는 md가 아니고
          (파서 없음), 렌더되는 자리가 앱에 0개다(유일한 독자가 리더 세션의 프롬프트다). */}
      {row.shared && <SharedNotice projectId={projectId} kind="squad" name={row.name} />}
      <section className="space-y-2 border-t pt-3">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          {t("persona.squad.rulesHeading")}
          {/* 규칙 배지 — §61 (13). 상한이 없다: §5-5 §개정이 안 줬고 이 절이 발명하지 않는다 */}
          <Badge
            variant="secondary"
            className="ml-auto font-mono font-normal"
            title={t("persona.squad.rulesBadgeTitle")}
          >
            {t("persona.squad.rulesBadgePrefix")} {rulesBytes.toLocaleString()} B
          </Badge>
        </h3>
        <Textarea
          aria-label={t("persona.squad.rulesHeading")}
          className="font-mono"
          value={edit.rules}
          onChange={(e) => onEdit({ ...edit, rules: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">{t("persona.squad.rulesHint")}</p>
        {rulesResult && !rulesResult.ok && (
          <Failure title={t("persona.action.saveFailedTitle")} message={rulesResult.message ?? ""} />
        )}
        <div className="flex items-center justify-end gap-4">
          {rulesResult?.ok && !rulesDirty && (
            <span className="text-sm text-muted-foreground">{t("persona.action.savedNotice")}</span>
          )}
          <Button
            size="sm"
            disabled={rulesPending || !rulesDirty || row.shared}
            onClick={() =>
              startRules(async () => {
                const r = await saveSquadRulesAction(projectId, row.name, edit.rules);
                setRulesResult(r);
                if (r.ok) onEdit({ ...edit, saved: { ...edit.saved, rules: edit.rules } });
              })
            }
          >
            {rulesPending ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </section>

      {/* 본문은 `멤버` 절이다(§5-5 §화면) — textarea·디스패치 정책·스킬·메모리 절이 없다.
          §비주얼 §61 (21) — 절 안이 **리더**(카드 0-1장)와 **멤버**(카드 n장) 묶음 둘로 갈린다.
          체크박스 0개, 넣는 것은 각 묶음 머리의 `추가`, 빼는 것은 카드의 `제거`다. 리더를 정하는
          손잡이는 리더 묶음의 `추가` 하나 — 카드에 리더 지정/해제 슬롯이 없다(계약). */}
      <section className="space-y-2 border-t pt-3">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <span>{t("persona.squad.membersHeading")}</span>
          {/* 스쿼드 블록 상한(§5-5 §개정 · §6 결정 7 넷째 자리) — 집행 자리는 이 화면이다.
              넘어도 색은 안 갈아 끼운다(§61 (13)) — 넘은 것 자체는 위반이 아니고, 저장 자체를
              막지도 않는다. 낱말 `초과`만 는다 */}
          <Badge
            variant="secondary"
            className="ml-auto font-mono font-normal"
            title={t("persona.squad.membersBadgeTitle")}
          >
            {t("persona.squad.membersBadgePrefix")} {blockBytes.toLocaleString()} /{" "}
            {SQUAD_BLOCK_MAX_BYTES.toLocaleString()} B
            {overBudget && ` ${t("persona.squad.overBudgetSuffix")}`}
          </Badge>
        </h3>
        {eligible.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("persona.squad.noEligible")}</p>
        ) : (
          <>
            {/* 리더 묶음 — 카드 0장 또는 1장(§비주얼 §61 (21) §값). 낱말 `리더`가 묶음 머리로
                뜨고 카드에 배지가 없다 — 그 아래에 카드가 뜨는 것이 곧 리더라는 사실이다.
                `border-b pb-1`은 §비주얼 §61 (22) §경계 — 묶음 머리가 자기 그릇의 뚜껑이 된다. */}
            <div className="space-y-1">
              <p className="flex items-center gap-2 border-b pb-1 text-xs font-medium">
                <span id={leaderHeadingId}>{t("persona.squad.leaderBadge")}</span>
                <SquadAddButton
                  triggerId={leaderAddTriggerId}
                  headingId={leaderHeadingId}
                  colors={colors}
                  primaryGroup={{ heading: t("persona.squad.membersHeading"), names: currentMemberNames }}
                  secondaryGroup={{ heading: t("persona.squad.notInSquadHeading"), names: candidates }}
                  onPick={changeLeader}
                />
              </p>
              <ul aria-labelledby={leaderHeadingId} className="space-y-1">
                {leaderMember ? (
                  renderCard(leaderMember, () => changeLeader(null))
                ) : (
                  <li className="px-2 text-xs">{t("persona.squad.noLeader")}</li>
                )}
              </ul>
            </div>

            {/* 멤버 묶음 — 리더가 아닌 나머지 + 프로필 없는 멤버의 꼬리(§비주얼 §61 (21) §꼬리).
                `추가` 목록에 리더 이름이 안 든다 — 리더가 `edit.picked`에 남아 `candidates`에서
                저절로 빠진다. `pt-4`(종전 `pt-2`)는 §비주얼 §61 (22) — 두 묶음 사이 16 -> 24. */}
            <div className="space-y-1 pt-4">
              <p className="flex items-center gap-2 border-b pb-1 text-xs font-medium">
                <span id={memberHeadingId}>{t("persona.squad.membersHeading")}</span>
                <SquadAddButton
                  triggerId={memberAddTriggerId}
                  headingId={memberHeadingId}
                  colors={colors}
                  secondaryGroup={{ names: candidates }}
                  onPick={addMember}
                />
              </p>
              <ul aria-labelledby={memberHeadingId} className="space-y-1">
                {memberSection.length === 0 ? (
                  <li className="px-2 text-xs text-muted-foreground">{t("persona.squad.emptyRoster")}</li>
                ) : (
                  memberSection.map((m) => renderCard(m, () => removeMember(m.name)))
                )}
              </ul>
            </div>
            <p className="text-xs text-muted-foreground">{t("persona.squad.roleHint")}</p>
          </>
        )}
        {/* 이동의 결과 — 절 사이 이동과 스쿼드에서 빠지는 것이 다른 문장이다(계약 §접근성,
            §비주얼 §61 (21) §라이브 리전). 그릇 소속은 `aria-labelledby`가 이미 실었다. */}
        <span role="status" className="sr-only">
          {announce}
        </span>

        {membersResult && !membersResult.ok && (
          <Failure title={t("persona.action.saveFailedTitle")} message={membersResult.message ?? ""} />
        )}
        <div className="flex items-center justify-end gap-4">
          {membersResult?.ok && !isMembersDirty && (
            <span className="text-sm text-muted-foreground">{t("persona.action.savedNotice")}</span>
          )}
          <Button
            size="sm"
            disabled={membersPending || !isMembersDirty || row.shared}
            onClick={() =>
              startMembers(async () => {
                const r = await saveSquadMembersAction(projectId, row.name, orderedMembers);
                setMembersResult(r);
                if (r.ok) onEdit({ ...edit, saved: { ...edit.saved, members: orderedMembers } });
              })
            }
          >
            {membersPending ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </section>

      {/* 마켓 절(§원본에서 보는 기록, 티켓 `1c06035e`) — 멤버 절 바로 뒤. 페르소나 상세와 같은
          위치 규칙이다(정책·프로필 절 뒤). */}
      <MarketHistorySection record={row.market} nowMs={nowMs} />

      {/* 교체 · 리더 카드의 `제거` confirm 한 벌(§비주얼 §61 (22) §confirm) — 리더 절이 차
          있으면 언제나 뜬다. 문장 셋 중 가운데(역할 손실)만 역할 칸에 글자가 있을 때 뜬다.
          취소하면 아무 것도 안 갈리고 `저장 안 됨`도 안 켜진다. */}
      <AlertDialog open={leaderConfirm !== null} onOpenChange={(o) => !o && setLeaderConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("persona.squad.leaderRemoveConfirmTitlePrefix")} {leaderConfirm?.name}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {[
                t("persona.squad.leaderRemoveConfirmBody"),
                leaderConfirm?.hasRole ? t("persona.squad.leaderRemoveConfirmBodyRole") : "",
                t("persona.squad.leaderRemoveConfirmBodyUndo"),
              ]
                .filter(Boolean)
                .join(" ")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                leaderConfirm?.onConfirm();
                setLeaderConfirm(null);
              }}
            >
              {t("persona.action.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 절 머리의 `추가` — `Popover`+`Command`, board-ui.tsx `FilterPopover`·(21) 위 skill 설치
 *  다이얼로그와 같은 관용구다(§비주얼 §61 (21) §닫힌 목록). `primaryGroup`이 있고 비지 않은
 *  경우에만 두 묶음(구분선 하나)이 뜨고, 아니면 `secondaryGroup`만 든 평평한 목록이다 — 항상
 *  켜진 머리는 한 줄을 먹고 아무것도 안 가른다(§25 ③이 같은 자리에서 낸 판정 그대로). */
function SquadAddButton({
  triggerId,
  headingId,
  colors,
  primaryGroup,
  secondaryGroup,
  onPick,
}: {
  triggerId: string;
  headingId: string;
  colors: Record<string, string>;
  primaryGroup?: { heading: string; names: string[] };
  secondaryGroup: { heading?: string; names: string[] };
  onPick: (name: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const grouped = (primaryGroup?.names.length ?? 0) > 0;
  const total = (primaryGroup?.names.length ?? 0) + secondaryGroup.names.length;
  const item = (name: string) => (
    <CommandItem
      key={name}
      value={name}
      onSelect={() => {
        onPick(name);
        setOpen(false);
      }}
    >
      <PersonaDot color={colors[name]} />
      <span className="font-mono text-xs truncate" title={name}>
        {name}
      </span>
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        id={triggerId}
        aria-labelledby={`${headingId} ${triggerId}`}
        render={<Button variant="ghost" size="sm" />}
      >
        {t("common.add")}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command>
          <CommandInput placeholder={t("persona.squad.addSearchPlaceholder")} />
          <CommandList className="max-h-72">
            <CommandEmpty>
              {total === 0 ? t("persona.squad.addSearchEmpty") : t("persona.squad.addSearchZeroMatch")}
            </CommandEmpty>
            {grouped && primaryGroup ? (
              <>
                <CommandGroup heading={primaryGroup.heading}>{primaryGroup.names.map(item)}</CommandGroup>
                <CommandSeparator />
                <CommandGroup heading={secondaryGroup.heading}>{secondaryGroup.names.map(item)}</CommandGroup>
              </>
            ) : (
              secondaryGroup.names.map(item)
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** 되돌릴 수 없다. §5 페르소나 `삭제`와 같은 벌이지만 참조 티켓 경고가 없다 — `squad:`를 읽는
 *  엔진이 아직 없다(§5-5 §크기 — 엔진 승인 왕복은 별도 티켓이라 셀 값이 없다). */
function DeleteSquadButton({
  projectId,
  row,
  onDeleted,
  onError,
}: {
  projectId: string;
  row: SquadRow;
  onDeleted: () => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [pending, start] = useTransition();

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button variant="ghost" size="sm">
            <Trash2 aria-hidden />
            {t("persona.action.delete")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("persona.squadDelete.titlePrefix")} {row.name}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-mono text-xs break-all">squads/{row.name}</span>{" "}
            {t("persona.squadDelete.bodyMiddle")}{" "}
            <span className="font-mono text-xs">squad:</span> {t("persona.squadDelete.bodyAfter")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await deleteSquadAction(projectId, row.name);
                if (r.ok) onDeleted();
                else onError(r.message ?? t("persona.action.deleteFailedMessage"));
              })
            }
          >
            {t("persona.action.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── 디스패치 정책 — 상한 · 엔진 (DESIGN.md §비주얼 §44) ─────────────────────

/** §44 ①이 신설한 절. 스킬·메모리 절과 껍데기(`space-y-2 border-t pt-3`)가 글자 하나까지
 *  같다 — 머리에 버튼·자수가 없는 것만 다르다(값 둘이 각자 자기 트리거를 든다, §44 ②). */
// 본문 textarea가 키마다 부모(`edits`)를 갈아 끼우므로(§비주얼 §44 위 절 - PersonaDetail) 이
// 절도 매 키 재렌더를 받는다 - `memo`로 그 재렌더를 끊는다(DESIGN.md §편집 칸의 입력 지연 §후보
// B). `PersonaDetail`이 콜백을 ref로 고정해 주는 것과 짝이다(그쪽 주석 참조).
const DispatchPolicySection = memo(function DispatchPolicySection({
  projectId,
  name,
  limit,
  engine,
  engines,
  modelPattern,
  engineHint,
  onLimitSaved,
  onEngineSaved,
}: {
  projectId: string;
  name: string;
  limit: number | null;
  engine: PersonaEngineValue;
  engines: EngineCatalog;
  modelPattern: string;
  /** §23 §개정 · §44 ④. 엔진이 지정 없음이고 워커가 1개 이상일 때만 그린다 — `engine`이 있으면
   *  트리거의 값이 곧 사실이라 힌트가 없다(§23 §개정 표). */
  engineHint: string | null;
  onLimitSaved: (limit: number | null) => void;
  onEngineSaved: (engine: { engineId: string; model: string; effort: string } | null) => void;
}) {
  const t = useT();
  return (
    <section className="space-y-2 border-t pt-3">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-medium">{t("persona.policy.heading")}</h3>
      </div>
      {/* `flex-wrap`이 좁은 폭 대응 전부다 — 각 필드가 `라벨 트리거` 한 덩어리라 쌍 안에서는
          안 갈라진다(§44 §좁은 폭 줄바꿈) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <LimitField projectId={projectId} name={name} limit={limit} onSaved={onLimitSaved} />
        <EngineField
          projectId={projectId}
          name={name}
          engine={engine}
          engines={engines}
          modelPattern={modelPattern}
          onSaved={onEngineSaved}
        />
      </div>
      {/* 컨트롤 행 **아래**, 절 안의 전폭 한 줄이다(§44 ④) — 트리거에 매달지 않는다. 상한에는
          이런 줄이 없다: 상한 없음은 위임이 아니라 값이다(§44 ② 어휘 표). */}
      {engine === null && engineHint && (
        <p className="text-xs text-muted-foreground">{engineHint}</p>
      )}
    </section>
  );
});

/** 값이 곧 트리거인 팝오버(§44 ③ — 엔진과 같은 저장 관용구로 통일). **비우면 파일을 지운다**
 *  (= 상한 없음), 판정은 서버가 한다(`type="number"`는 힌트일 뿐).
 *
 *  초안이 이 컴포넌트의 지역 상태인 것은 종전과 같다 — 다른 줄을 고르면 `PersonaDetail`이
 *  `key`로 다시 떠서 파일의 값으로 돌아간다. 팝오버를 닫는 것(`Esc`·바깥 클릭)이 곧 취소다 —
 *  `취소` 버튼을 따로 두지 않는다(§44 ③ 닫기 행). */
function LimitField({
  projectId,
  name,
  limit,
  onSaved,
}: {
  projectId: string;
  name: string;
  /** 파일의 값(`null` = 상한 없음). 입력칸의 빈 문자열이 이 `null`과 같은 뜻이다 */
  limit: number | null;
  onSaved: (limit: number | null) => void;
}) {
  const t = useT();
  const saved = limit === null ? "" : String(limit);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(saved);
  const { error, fixing, run, setError } = useSelfHealRetry();
  const [pending, start] = useTransition();
  const ready = !pending && value.trim() !== saved;
  const labelId = `persona-limit-${name}-label`;
  const triggerId = `persona-limit-${name}-value`;

  const save = () =>
    start(async () => {
      const r = await run(
        () => savePersonaLimitAction(projectId, name, value),
        (res) => (res.ok ? null : (res.message ?? t("persona.limit.saveFailed"))),
        { projectId, surface: "persona.limit.save" },
      );
      if (r.ok) {
        onSaved(r.limit ?? null);
        setValue(r.limit === null || r.limit === undefined ? "" : String(r.limit));
        setOpen(false);
      }
    });

  return (
    <span className="flex items-center gap-2">
      <span id={labelId} className="text-xs text-muted-foreground">
        {t("persona.word.limit")}
      </span>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          // 닫는 것이 곧 취소다 — 저장 전에는 아무것도 안 썼다. 다시 열면 파일 값이다.
          if (!o) {
            setValue(saved);
            setError(null);
          }
        }}
      >
        <PopoverTrigger
          id={triggerId}
          aria-labelledby={`${labelId} ${triggerId}`}
          render={<Button variant="ghost" size="sm" className="font-normal" />}
        >
          {/* 값이 있으면 argv 토큰이라 mono, `없음`은 문장이라 sans(§44 ② 값 서체) */}
          <span className={limit !== null ? "font-mono text-xs" : undefined}>
            {limit === null ? t("persona.limit.none") : limit}
          </span>
          <ChevronDown aria-hidden className="size-3" />
        </PopoverTrigger>
        <PopoverContent align="start">
          <div className="space-y-2">
            <Label htmlFor={`limit-${name}`}>{t("persona.limit.popoverLabel")}</Label>
            <Input
              id={`limit-${name}`}
              type="number"
              min={0}
              step={1}
              placeholder={t("persona.limit.none")}
              className="w-full font-mono"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("persona.limit.popoverHint")}</p>
          <p className="text-xs text-muted-foreground">{t("persona.policy.nextTicketHint")}</p>
          {/* 실패하면 오류 카드가 먼저 뜨고, 그 카드 위에서 §0-25의 A/S가 돈다(결정 7-8) —
              `useSelfHealRetry`가 그 왕복 순서를 쥔다. */}
          {error && (
            <SelfHealAlert
              title={t("persona.limit.saveFailedTitle")}
              error={error}
              fixing={fixing}
              fixingText={t("persona.limit.saveFixing")}
            />
          )}
          {/* 상한에는 왼쪽 보조 버튼이 없다(§44 ③) — `저장`만 `ml-auto`로 오른쪽 끝 */}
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
  );
}

// ── 실행 엔진 (§제약 1 §결정 기록 §열한 번째 · §비주얼 §23 컨트롤 재사용) ───────

/** 서버가 **값으로** 내려주는 카탈로그 = `lib/workers.ts`의 `ENGINES` 그대로다. 그 모듈은
 *  `node:fs`를 물어 클라이언트가 import할 수 없고, 목록을 여기 다시 적으면 화면이 파일에
 *  안 들어가는 이름을 그리게 된다(두 벌은 반드시 갈린다). §23 ①이 워커 행에 쓰던 것과 같은
 *  카탈로그를 이 화면이 옮겨 받는다(대상만 워커 파일 → `personas/<이름>/engine`으로 갈린다). */
export type EngineCatalog = readonly {
  id: string;
  models: readonly string[];
  versions?: ModelVersions;
  efforts?: readonly string[];
}[];

/** 고른 값. `모델 지정 안 함`은 **빈 문자열**이고(`NO_MODEL`) 라벨은 화면이 붙인다(§23 ③).
 *  `custom`이면 `model`은 사람이 친 글자다 — 목록 값과 같은 자리를 쓴다. `engine`이 빈 문자열이면
 *  **지정 없음**이다(엔진 Select가 비어 있는 채로 열린다 — §23 ③ 손으로 쓴 값과 같은 표현). */
type EnginePick = { engine: string; model: string; effort?: string; custom?: boolean };

/** 지금 값으로 만들 수 있는가. 직접 입력만 걸린다 — 빈 값(`+`가 0글자를 안 받는다)과 셸
 *  메타문자가 여기서 막힌다. **즉시 거절일 뿐이고** 진짜 검증은 서버가 다시 한다(§23 ④). */
const enginePickOk = (pick: EnginePick, modelPattern: string) =>
  !pick.custom || new RegExp(modelPattern).test(pick.model);

/** §23 ③의 엔진·모델 필드 한 쌍 — 워커 행 팝오버·생성 폼이 쓰던 것을 그대로 옮겼다. */
function EngineFields({
  engines,
  modelPattern,
  value,
  onChange,
  idPrefix,
}: {
  engines: EngineCatalog;
  /** 서버 `MODEL_RE.source`. 화면이 정규식을 따로 적지 않는다 */
  modelPattern: string;
  value: EnginePick;
  onChange: (v: EnginePick) => void;
  idPrefix: string;
}) {
  const t = useT();
  const locale = useLocale();
  // 목록에 없는 **화면만의 항목**. 값이 곧 라벨이고 모델 이름과 겹칠 수 없다 — 서버의
  // `MODEL_RE`가 한글도 `…`도 안 받는다. 컴포넌트 안에 두는 이유: 로케일이 바뀌면 라벨도
  // 바뀌어야 하는데, 비교 판정(`String(v) === CUSTOM`)과 표시가 같은 렌더 안에서 같은 값을
  // 봐야 한다 — 저장되는 상태는 `custom: true` 플래그뿐이라 이 문자열 자체는 안 남는다.
  const CUSTOM = t("persona.engine.customOption");
  const models = engines.find((e) => e.id === value.engine)?.models ?? [];
  const efforts = engines.find((e) => e.id === value.engine)?.efforts;
  // 저장되는 값은 모델 문자열 하나다. 버전 표의 이름이면 모델 칸과 버전 칸으로 나눠 보인다(P646).
  const versions = engines.find((e) => e.id === value.engine)?.versions;
  const split = value.custom ? null : splitModel(value.model, versions);
  const model = split?.alias ?? value.model;
  // 고른 엔진에 **없는** 기능들(§4-3 · §23 ⑤ 예고 줄). 판정도 이름도 `lib/urls.ts` 한 자리다.
  const missing = engineMissing(value.engine, locale);
  // 빈 칸은 아직 거절이 아니다 — `직접 입력…`을 고르자마자 빨간 줄이 뜨면 사람이 무엇을
  // 잘못했는지 모른다. 못 만든다는 사실은 부르는 쪽의 1차 버튼이 알려 준다(`enginePickOk`).
  const bad = !!value.custom && value.model !== "" && !new RegExp(modelPattern).test(value.model);
  const hintId = `${idPrefix}-model-hint`;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-engine`}>{t("persona.engine.label")}</Label>
        {/* 엔진을 바꾸면 모델은 `모델 지정 안 함`으로 돌아간다 — 목록이 엔진에 딸려 있어서
            `opus`를 든 채 codex로 넘어가면 화면이 없는 조합을 보여준다(§23 ③). */}
        <Select value={value.engine} onValueChange={(v) => onChange({ engine: String(v), model: "", effort: "" })}>
          <SelectTrigger id={`${idPrefix}-engine`} className="w-full font-mono">
            {/* 비는 자리는 **지정 없음**이다 — 그 페르소나는 워커 자신의 엔진을 쓴다 */}
            <SelectValue placeholder={t("persona.engine.unset")} />
          </SelectTrigger>
          <SelectContent>
            {engines.map((e) => (
              <SelectItem key={e.id} value={e.id} className="font-mono">
                {e.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-model`}>{t("persona.engine.modelLabel")}</Label>
        <Select
          value={value.custom ? CUSTOM : model}
          onValueChange={(v) =>
            onChange(
              String(v) === CUSTOM
                ? { engine: value.engine, model: "", effort: value.effort, custom: true }
                : { engine: value.engine, model: String(v), effort: value.effort },
            )
          }
        >
          {/* 모델 이름은 argv에 들어가는 토큰이라 mono다. `모델 지정 안 함`·`직접 입력…`은
              문장이라 sans다(§23 ③). */}
          <SelectTrigger
            id={`${idPrefix}-model`}
            className={cn("w-full", model && !value.custom && "font-mono")}
          >
            {/* **라벨은 화면이 붙인다**(§23 ③). `모델 지정 안 함`의 값은 빈 문자열이라
                Select에 맡기면 트리거에 **빈 줄 하나**가 뜬다(실측 — 항목 라벨은 팝업이
                열린 뒤에야 등록된다). 이 절이 막는 빈칸이 되살아나는 자리다. */}
            <SelectValue>{(v) => (v ? String(v) : t("persona.engine.noModel"))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {models.map((m) => (
              <SelectItem key={m} value={m} className={m ? "font-mono" : undefined}>
                {m || t("persona.engine.noModel")}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM}>{CUSTOM}</SelectItem>
          </SelectContent>
        </Select>
        {value.custom && (
          <>
            {/* 받는 것은 **모델 이름 한 토큰**이다 — argv 전체가 아니다(§23 ④). 라벨은 위
                Select가 갖고 있어서 칸은 `aria-label`로 자기 이름을 댄다. */}
            <Input
              aria-label={t("persona.engine.customModelAriaLabel")}
              aria-describedby={hintId}
              className="font-mono"
              placeholder={t("persona.engine.modelNamePlaceholder")}
              value={value.model}
              onChange={(e) =>
                onChange({ engine: value.engine, model: e.target.value, effort: value.effort, custom: true })
              }
            />
            {bad ? (
              // 원인이 값이 아니라 한 문장이고 다음 행동은 포커스가 놓인 그 칸이다 —
              // `Alert`가 아닌 이유가 이것이다(§22 ③ · §23 ④).
              <p id={hintId} role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                <TriangleAlert className="size-3.5" aria-hidden />
                {t("persona.engine.modelBadHint")}
              </p>
            ) : (
              <p id={hintId} className="text-xs text-muted-foreground">
                {t("persona.engine.modelPassthroughHint")}
              </p>
            )}
          </>
        )}
      </div>

      {split && versions && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-version`}>{t("persona.engine.versionLabel")}</Label>
          <Select
            value={split.version}
            onValueChange={(v) => onChange({ ...value, model: versionedModel(split.alias, String(v)) })}
          >
            <SelectTrigger
              id={`${idPrefix}-version`}
              className={cn("w-full", split.version && "font-mono")}
            >
              <SelectValue>{(v) => (v ? String(v) : t("persona.engine.latestVersion"))}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {["", ...versions[split.alias]].map((x) => (
                <SelectItem key={x} value={x} className={x ? "font-mono" : undefined}>
                  {x || t("persona.engine.latestVersion")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!split.version && (
            <p className="text-xs text-muted-foreground">{t("persona.engine.latestVersionHint")}</p>
          )}
        </div>
      )}

      {/* effort는 모델처럼 따로 고른다. claude에만 있고 엔진을 바꾸면 사라진다(P467). 값은 argv
          토큰이라 mono, `지정 안 함`은 문장이라 sans다. 빈 문자열이 지정 안 함이다. */}
      {efforts && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-effort`}>{t("persona.engine.effortLabel")}</Label>
          <Select
            value={value.effort ?? ""}
            onValueChange={(v) => onChange({ ...value, effort: String(v) })}
          >
            <SelectTrigger
              id={`${idPrefix}-effort`}
              className={cn("w-full", value.effort && "font-mono")}
            >
              <SelectValue>{(v) => (v ? String(v) : t("persona.engine.noEffort"))}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {["", ...efforts].map((x) => (
                <SelectItem key={x} value={x} className={x ? "font-mono" : undefined}>
                  {x || t("persona.engine.noEffort")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* 예고 — 고장이 아니라 기능 집합이 다르다(§23 ⑤). 새 그릇을 만들지 않는다.
          **없는 기능을 세어서 문장을 만든다**(§4-3 개정): codex는 둘 다 없고 grok은 참견만
          없다 — `=== "codex"`로 적으면 grok에서 이 줄이 통째로 안 뜬다. */}
      {engines.some((e) => e.id === value.engine) && missing.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {value.engine} {t("persona.engine.missingMiddle")} {missing.join(t("persona.engine.missingJoiner"))}
          {t("persona.engine.missingSuffix")}
        </p>
      )}
    </>
  );
}

/** 상한 옆 자리(§44 ① 컨트롤 행)의 값이 곧 팝오버 트리거다(§23 ② 그대로 재사용).
 *  **파일이 없으면 "지정 없음"이다** — §23 표시 4종의 `[기본값 가정]`과 같은 원칙(색 없음)이되,
 *  뜻은 다르다: 워커 행은 "그래도 claude가 돈다"지만 여기는 **그 워커 자신의 엔진이 이긴다**. */
function EngineField({
  projectId,
  name,
  engine,
  engines,
  modelPattern,
  onSaved,
}: {
  projectId: string;
  name: string;
  /** 파일의 값. `null` = 지정 없음, `{ raw }` = 카탈로그와 안 맞는 커스텀 인자(`77ca2128`) */
  engine: PersonaEngineValue;
  engines: EngineCatalog;
  modelPattern: string;
  onSaved: (engine: { engineId: string; model: string; effort: string } | null) => void;
}) {
  const t = useT();
  const catalog = engine && "engineId" in engine ? engine : null;
  const custom = engine && "raw" in engine ? engine.raw : null;
  const initial = (): EnginePick => ({
    engine: catalog?.engineId ?? "",
    model: catalog?.model ?? "",
    effort: catalog?.effort ?? "",
  });
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<EnginePick>(initial);
  const [error, setError] = useState<string | null>(null);
  // `null` = 안 뜸. 커스텀 값을 `force` 없이 저장하려다 거절당하면 그 원문을 여기 담아 확인
  // 다이얼로그를 띄운다 — 팝오버 저장이 조용히 그 값을 지우지 않는다(`77ca2128`).
  const [confirmRaw, setConfirmRaw] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ready = pick.engine !== "" && enginePickOk(pick, modelPattern) && !pending;
  const labelId = `persona-engine-${name}-label`;
  const triggerId = `persona-engine-${name}-value`;
  const display = catalog ? engineLabel(catalog, engines) : (custom ?? t("persona.engine.unset"));

  const save = (id: string | null, model: string, effort: string, force = false) =>
    start(async () => {
      const r = await savePersonaEngineAction(projectId, name, id, model, effort, force);
      if (r.ok) {
        onSaved(r.engine ?? null);
        setError(null);
        setConfirmRaw(null);
        setOpen(false);
      } else if (r.custom) {
        setConfirmRaw(r.custom);
      } else {
        setError(r.message ?? t("persona.engine.saveFailed"));
      }
    });

  return (
    <span className="flex items-center gap-2">
      <span id={labelId} className="text-xs text-muted-foreground">
        {t("persona.engine.label")}
      </span>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          // 닫는 것이 곧 취소다 — 저장 전에는 아무것도 안 썼다(§23 ②). 다시 열면 파일 값이다.
          if (!o) {
            setPick(initial());
            setError(null);
          }
        }}
      >
        <PopoverTrigger
          id={triggerId}
          aria-labelledby={`${labelId} ${triggerId}`}
          render={<Button variant="ghost" size="sm" className="font-normal" />}
        >
          {/* 값이 있으면 argv 토큰이라 mono, `지정 없음`은 문장이라 sans(§44 ② 값 서체) ·
              `title`이 잘린 전문 자리다(§44 ⑤ 텍스트 잘림 — 지금까지 이 값이 없었다) */}
          <span className={cn("max-w-[14rem] truncate", engine && "font-mono text-xs")} title={display}>
            {display}
          </span>
          {/* 카탈로그 밖 인자가 있다는 사실 자체가 신호다(§4-3 워커 행의 `custom` 배지와 같은 뜻) —
              팝오버를 열지 않아도 "지정 없음"이 아니라는 것이 보인다. */}
          {custom !== null && (
            <Badge variant="outline" className="self-center">
              custom
            </Badge>
          )}
          <ChevronDown aria-hidden className="size-3" />
        </PopoverTrigger>
        <PopoverContent align="start">
          <EngineFields
            engines={engines}
            modelPattern={modelPattern}
            value={pick}
            onChange={setPick}
            idPrefix={`persona-engine-${name}`}
          />
          <p className="text-xs text-muted-foreground">{t("persona.policy.nextTicketHint")}</p>
          {error && <Failure title={t("persona.engine.saveFailedTitle")} message={error} />}
          <div className="flex items-center justify-between gap-2">
            {engine && (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => save(null, "", "")}
              >
                {t("persona.engine.unsetAction")}
              </Button>
            )}
            <Button
              size="sm"
              className="ml-auto aria-disabled:opacity-50"
              aria-disabled={!ready}
              onClick={() => {
                if (ready) save(pick.engine, pick.model, pick.effort ?? "");
              }}
            >
              {pending ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <AlertDialog open={confirmRaw !== null} onOpenChange={(o) => !o && setConfirmRaw(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("persona.engine.overwriteTitlePrefix")} {name}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("persona.engine.overwriteBodyPrefix")}{" "}
              <span className="font-mono text-xs break-all">{confirmRaw}</span>{" "}
              {t("persona.engine.overwriteBodySuffix")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={pending} onClick={() => save(pick.engine, pick.model, pick.effort ?? "", true)}>
              {t("persona.engine.overwriteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  );
}

// ── 스킬 (DESIGN.md §5-1 · §비주얼 §25) ─────────────────────────────────────

/** 오른쪽 칸 본문의 두 번째 블록. 저장은 **한 경로**다 — `제거`·`끄기`·`켜기`도 다이얼로그의
 *  `저장`도 `savePersonaSkillsAction`(=`writePersonaSkills` + `writePersonaOffSkills`)에 두
 *  목록을 함께 넘긴다. 각 목록이 0개가 되면 그 파일이 사라진다(§비주얼 §25 ⑥).
 *
 *  실패 자리가 둘로 갈리는 이유는 §비주얼 §25 다섯 상태다 — **누른 곳**에 뜬다.
 *  `제거`·`끄기`·`켜기`는 여기 절 아래, 다이얼로그의 `저장`은 그 `DialogFooter` 위다. */
// DispatchPolicySection과 같은 이유의 memo다(위 주석 참조) - 이 절의 목록이 커도(설치된 스킬이
// 많은 머신) 본문 타이핑이 그 목록을 다시 그리지 않는다.
const SkillsSection = memo(function SkillsSection({
  projectId,
  name,
  skills,
  chars,
  offSkills,
  installed,
  onInstalled,
  configDir,
  onSaved,
}: {
  projectId: string;
  name: string;
  skills: Skill[];
  chars: number;
  offSkills: Skill[];
  installed: Skill[];
  onInstalled: (installed: Skill[]) => void;
  configDir: string;
  onSaved: (skills: Skill[], chars: number, offSkills: Skill[]) => void;
}) {
  const t = useT();
  const [removing, setRemoving] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();
  const busy = removing !== null || toggling !== null;

  /** 쓰기의 유일한 창구. **고른 이름만** 보낸다(설명은 서버가 채운다) — 성공하면 서버가
   *  되읽은 두 목록·자수로 화면을 맞춘다. */
  const save = async (picked: string[], offPicked: string[]) => {
    const r = await savePersonaSkillsAction(projectId, name, picked, offPicked);
    if (r.ok) onSaved(r.skills ?? [], r.chars ?? 0, r.offSkills ?? []);
    return r;
  };

  const removeFrom = (skillName: string, fromOff: boolean) =>
    start(async () => {
      setRemoving(skillName);
      setError(null);
      const r = fromOff
        ? await save(
            skills.map((s) => s.name),
            offSkills.filter((s) => s.name !== skillName).map((s) => s.name),
          )
        : await save(
            skills.filter((s) => s.name !== skillName).map((s) => s.name),
            offSkills.map((s) => s.name),
          );
      setRemoving(null);
      if (!r.ok) setError(r.message ?? t("persona.skill.saveFailed"));
    });

  /** `끄기`/`켜기` — 누른 그 순간 두 파일을 쓴다. `저장`을 기다리지 않는다(§비주얼 §25 ⑥). */
  const toggle = (skillName: string, turnOn: boolean) =>
    start(async () => {
      setToggling(skillName);
      setError(null);
      const picked = turnOn
        ? [...skills.map((s) => s.name), skillName]
        : skills.filter((s) => s.name !== skillName).map((s) => s.name);
      const offPicked = turnOn
        ? offSkills.filter((s) => s.name !== skillName).map((s) => s.name)
        : [...offSkills.map((s) => s.name), skillName];
      const r = await save(picked, offPicked);
      setToggling(null);
      if (!r.ok) setError(r.message ?? t("persona.skill.saveFailed"));
    });

  /** 활성·비활성 두 목록이 **같은 벌**이다(§비주얼 §25 ⑥ 껍데기) — 이름·설명·`제거`는 글자
   *  하나까지 같고, 갈리는 것은 `handle`(끄기/켜기) 하나뿐이다. */
  const row = (s: Skill, handle: React.ReactNode, onRemove: () => void) => (
    <li key={s.name} className="flex flex-wrap items-baseline gap-2">
      {/* 이름은 프롬프트에 그대로 실려 지목이 되는 토큰이다 — 안 자른다(§6 식별자).
          `@4xl:shrink` — 사이드바 폭에서 이 코드가 트랙 최소를 밀어 올리지 않도록 줄어들
          여지를 준다(§비주얼 §66 ⑭ 개정, 요구 `7df39918`) */}
      <code className="shrink-0 font-mono text-xs @4xl:shrink">{s.name}</code>
      {/* 1/3 칸에서는 넘치는 자리가 가로가 아니라 행이 된다 — 설명이 2행으로 내려가 칸 폭을
          전부 얻는다(§비주얼 §66 ⑭). `line-clamp-1` — `truncate`(nowrap)의 min-content가
          트랙 최소를 밀어 올리던 것을 막는다(§66 ⑭ 개정, 요구 `7df39918`) */}
      <span
        className="min-w-0 grow line-clamp-1 text-xs text-muted-foreground @4xl:order-last @4xl:basis-full"
        title={s.description}
      >
        {s.description}
      </span>
      {handle}
      {/* 확인 다이얼로그를 안 붙인다 — 되돌리는 비용이 `스킬 추가`(활성 줄)나 `켜기`(비활성 줄)를
          한 번 더 누르는 것이다. 어휘도 가른다: 디렉터리는 `삭제`, 목록 한 줄은 `제거`(§25 ②).
          **`제거`는 여기서 안 바뀐다**(§비주얼 §25 ⑥ — `disabled` 그대로, `aria-disabled`가 아니다) */}
      <Button variant="ghost" size="sm" className="self-center" disabled={busy} onClick={onRemove}>
        {removing === s.name ? t("persona.skill.removingAction") : t("persona.action.remove")}
      </Button>
    </li>
  );

  return (
    <section className="space-y-2 border-t pt-3">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-medium">{t("persona.word.skills")}</h3>
        {/* 0개일 때 `0 B`는 참이지만 아무것도 안 알려 준다 — 바로 아래 한 줄이 이미 적었다.
            상한이 없다 — `editBytes`의 합계 일부일 뿐이라 여기서 발명하지 않는다(결정 11 (3)) */}
        {skills.length > 0 && (
          <span className="text-xs text-muted-foreground">{budgetLabel(chars)}</span>
        )}
        <AddSkillsDialog
          current={skills}
          installed={installed}
          onInstalled={onInstalled}
          configDir={configDir}
          save={(picked) => save(picked, offSkills.map((s) => s.name))}
        />
      </div>

      {skills.length === 0 && offSkills.length === 0 ? (
        // `<EmptyState>`가 아니다 — 화면의 1차 콘텐츠가 아니고 다음 행동은 절 머리에 있다(§25 ②)
        <p className="text-xs text-muted-foreground">{t("persona.skill.emptyNone")}</p>
      ) : skills.length === 0 ? (
        // 활성 0 - 비활성 m(§비주얼 §25 ⑥) — 주어만 갈린다. 다음 행동은 아래 `켜기`다
        <p className="text-xs text-muted-foreground">{t("persona.skill.emptyAllOff")}</p>
      ) : (
        <>
          {/* 어휘는 §비주얼 §23 ⑤의 문형 그대로다(`<무엇>은 claude 엔진에서만 …`). 이건 경고가
              아니라 상시 참인 사실이라 `Alert`가 아니다 — 이 화면에는 엔진 값이 아예 없다 */}
          <p className="text-xs text-muted-foreground">{t("persona.skill.claudeOnlyHint")}</p>
          <ul className="space-y-1">
            {skills.map((s) =>
              row(
                s,
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-center aria-disabled:opacity-50 @4xl:ml-auto"
                  aria-disabled={busy}
                  onClick={() => {
                    if (busy) return; // §58 처방 — 핸들러 첫 줄 가드
                    toggle(s.name, false);
                  }}
                >
                  {toggling === s.name ? t("persona.skill.turningOff") : t("persona.skill.turnOff")}
                </Button>,
                () => removeFrom(s.name, false),
              ),
            )}
          </ul>
        </>
      )}

      {/* 비활성 목록 — 활성 1개 이상일 때만 뜨는 것이 아니라 **비활성이 1개 이상일 때만** 뜬다
          (§비주얼 §25 ⑥). 0개면 머리도 목록도 안 그린다 */}
      {offSkills.length > 0 && (
        <>
          <h4 className="text-xs font-medium text-muted-foreground">{t("persona.skill.offHeading")}</h4>
          <ul className="space-y-1">
            {offSkills.map((s) =>
              row(
                s,
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-center aria-disabled:opacity-50 @4xl:ml-auto"
                  aria-disabled={busy}
                  onClick={() => {
                    if (busy) return;
                    toggle(s.name, true);
                  }}
                >
                  {toggling === s.name ? t("persona.skill.turningOn") : t("persona.skill.turnOn")}
                </Button>,
                () => removeFrom(s.name, true),
              ),
            )}
          </ul>
        </>
      )}

      {error && <Failure title={t("persona.skill.saveFailedTitle")} message={error} />}
    </section>
  );
});

// ── 메모리 (DESIGN.md §5-2 · §비주얼 §32) ───────────────────────────────────

/** 오른쪽 칸 본문의 세 번째 블록. **읽기와 삭제뿐이다** — 쓰는 쪽이 세션이라 절 머리에 버튼이 없고
 *  편집 textarea도 없다(§5-2 §화면).
 *
 *  스킬 절과 껍데기·머리·목록이 같은 값인 것은 의도다(§32 ⓪) — 두 절이 한 칸에 위아래로 서므로
 *  값이 갈리면 그 자체가 "다른 성격"이라는 거짓말이 된다. 갈리는 것은 다섯뿐이고 전부 §32에 있다. */
// DispatchPolicySection과 같은 이유의 memo다(위 주석 참조) - 이 절이 실측에서 드러난 실제
// 비용 자리다: 페르소나마다 쌓이는 `memory/*.md` 전문을 `<Markdown>`으로 블록마다 다 그려서
// (이 큐의 pm 하나가 이미 34장 - 377KB), memo 없이는 본문 한 글자마다 그 전부를 다시 그렸다.
const MemorySection = memo(function MemorySection({
  projectId,
  name,
  dir,
  memories,
  chars,
  onDeleted,
  refs,
}: {
  projectId: string;
  name: string;
  /** `<personas>/<이름>` — 확인 다이얼로그가 지울 파일의 전체 경로를 적는다(§32 ④) */
  dir: string;
  memories: Memory[];
  chars: number;
  onDeleted: (file: string) => void;
  /** 산문 속 해시-P번호 표식의 값(§9) */
  refs?: RefIndex;
}) {
  const t = useT();
  const locale = useLocale();
  const [error, setError] = useState<string | null>(null);
  // 열려 있는 전문 다이얼로그 — `null`은 닫힘, 문자열은 지금 보는 개념 이름(`.md` 뗀 값).
  // `history`는 `[[링크]]`로 들어온 경로다(§32 §개정 E) — 목록에서 막 연 다이얼로그는 비어 있어
  // 뒤로를 안 그린다.
  const [current, setCurrent] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);

  // §10 §위키링크 §자리 표 — vault는 이 페르소나의 memory/뿐이다(다른 페르소나 이름은 안 섞인다).
  const vault: Vault = {};
  for (const m of memories) {
    const name = m.file.replace(/\.md$/, "");
    vault[name] = `#${encodeURIComponent(name)}`;
  }

  function closeDialog() {
    setCurrent(null);
    setHistory([]);
  }

  // `[[링크]]`를 누르면 페이지는 안 떠나고 **같은 다이얼로그의 내용이 대상으로 갈린다**
  // (§32 §개정 §위키링크가 여는 자리) — 닫고 새로 열지 않는다. 댕글링(목록에 없는 이름)은
  // vault에 없어 `<span>`으로 뜨고, 여기서도 조용히 끝난다.
  function openWikilinkInDialog(e: React.MouseEvent<HTMLDivElement>) {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-wikilink]");
    if (!a) return;
    e.preventDefault();
    const name = a.dataset.wikilink ?? "";
    if (!(name in vault) || current === null) return;
    setHistory((prev) => [...prev, current]);
    setCurrent(name);
  }

  function goBack() {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      setCurrent(prev[prev.length - 1]);
      return prev.slice(0, -1);
    });
  }

  const openMemory = current ? memories.find((m) => m.file.replace(/\.md$/, "") === current) : undefined;

  return (
    <section className="space-y-2 border-t pt-3">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-medium">{t("persona.word.memory")}</h3>
        {/* 0장일 때 `0 B`는 참이지만 아무것도 안 알려 준다(§25 ②와 같은 판정). 자기 예산
            (`MEMORY_MAX_BYTES` = `AGENTS.md` §회고 예산)과 비교된다 — 프로필+스킬 합과는
            별개다(§프롬프트 층 결정 11 (4)) */}
        {memories.length > 0 && (
          <span className="text-xs text-muted-foreground">
            {budgetLabel(chars, MEMORY_MAX_BYTES, locale)}
          </span>
        )}
      </div>

      {memories.length === 0 ? (
        // 스킬 절의 빈 상태와 방향이 다르다 — 여기는 다음 행동이 사람에게 없어서 이 한 줄이
        // **누가 채우는가**를 알려 준다. 없으면 버튼 없는 빈 절이 고장으로 읽힌다(§32 ②)
        <p className="text-xs text-muted-foreground">{t("persona.memory.empty")}</p>
      ) : (
        <ul className="space-y-1">
          {memories.map((m) => {
            // 페르소나 이름(prop `name`)을 가리지 않게 파일명은 따로 이름 짓는다 — 삭제 버튼은
            // 여전히 프로필 `name`을 받아야 한다.
            const memName = m.file.replace(/\.md$/, "");
            return (
              <li key={m.file} className="flex items-baseline gap-2">
                {/* 줄 전체가 손잡이다(§32 §개정 §줄이 버튼이 된다) — `삭제`는 이 버튼의
                    형제로 밖에 남는다. `<details>`가 걷히면서 `preventDefault` 함정도 없어졌다.
                    chevron과 발췌 슬롯이 걷혀 손잡이 표식은 호버 면 하나가 든다(§32 §개정 2
                    §designer가 고른 값 넷 — 이 앱에 <다른 면으로 가는 chevron>이 0개였다) */}
                <button
                  type="button"
                  className="grow cursor-pointer rounded px-1 -mx-1 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setCurrent(memName);
                    setHistory([]);
                  }}
                >
                  {/* 파일명이 곧 개념 이름이고 `[[링크]]`가 가리키는 값이다 — 안 자른다(§6 식별자).
                      `.md`를 떼는 것은 계약이다(§5-2). 확장자가 붙는 자리는 삭제 확인 하나다.
                      발췌 슬롯이 죽어 이 칸이 폭을 다 얻는다(§32 §개정 2 값 2) */}
                  <code className="font-mono text-xs">{memName}</code>
                </button>
                <DeleteMemoryButton
                  projectId={projectId}
                  name={name}
                  dir={dir}
                  memory={m}
                  onDone={(message) => {
                    setError(message);
                    if (!message) onDeleted(m.file);
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}

      {/* 전문 다이얼로그(§32 §개정) — 카드-스킬 절과 같은 그릇 벌(`feedback-dialog`
          `epics-ui` `ticket-ui`가 이미 든 세로 상한 + 스크롤 문자열, §개정 A) */}
      <Dialog open={current !== null} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
          onClick={openWikilinkInDialog}
        >
          <DialogHeader>
            <div className="flex items-center gap-2">
              {history.length > 0 && (
                <Button variant="ghost" size="icon" aria-label={t("common.back")} onClick={goBack}>
                  <ChevronLeft aria-hidden />
                </Button>
              )}
              <DialogTitle className="font-mono text-sm">{current}</DialogTitle>
            </div>
            <DialogDescription className="font-mono text-xs break-all">
              {openMemory ? `${dir}/memory/${openMemory.file}` : ""}
            </DialogDescription>
          </DialogHeader>
          {openMemory && <Markdown text={openMemory.text} vault={vault} refs={refs} />}
        </DialogContent>
      </Dialog>

      {/* 실패는 **누른 곳**이다 — 목록 줄의 삭제 버튼 아래가 아니라 절 맨 아래다(§32 다섯 상태) */}
      {error && <Failure title={t("persona.memory.deleteFailedTitle")} message={error} />}
    </section>
  );
});

/** 되돌리는 경로가 화면에 없다(추가도 편집도 이 절에 없고 쓰는 쪽이 세션이다) — 그래서
 *  스킬의 `제거`와 달리 `Trash2` + `alert-dialog`다(§32 ④ · §5 인벤토리의 다섯 번째 자리).
 *
 *  **본문을 다이얼로그에 다시 그리지 않는다** — 읽는 자리는 펼친 전문이고 순서가 그렇게 되어
 *  있다(펴서 읽고 → 지운다). `[[링크]]` 참조 경고도 없다: 화면은 링크를 파싱하지 않는다. */
function DeleteMemoryButton({
  projectId,
  name,
  dir,
  memory,
  onDone,
}: {
  projectId: string;
  name: string;
  dir: string;
  memory: Memory;
  /** 성공하면 `null`, 실패하면 사유 — 자리는 호출자(절 맨 아래)다 */
  onDone: (message: string | null) => void;
}) {
  const t = useT();
  const [pending, start] = useTransition();

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button variant="ghost" size="sm" className="self-center" disabled={pending}>
            <Trash2 aria-hidden />
            {pending ? t("persona.memory.deletingAction") : t("persona.action.delete")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("persona.memory.deleteTitlePrefix")} {memory.file.replace(/\.md$/, "")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-mono text-xs break-all">{`${dir}/memory/${memory.file}`}</span>{" "}
            {t("persona.memory.deleteBodyAfterPath")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await deletePersonaMemoryAction(projectId, name, memory.file);
                onDone(r.ok ? null : (r.message ?? t("persona.memory.deleteFailedMessage")));
              })
            }
          >
            {t("persona.action.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 드롭한 폴더를 재귀해 파일을 모은다(§비주얼 §25 ⑤ - §5-1 §입구 하나). `readEntries()`는 한
 *  번에 최대 100개만 주므로 빈 배열이 나올 때까지 반복한다. 반환하는 `path`는 **폴더 안** 기준
 *  이다(폴더 이름 자신은 없다) — 첫 성분을 애초에 안 붙이면 폴더 모드의 "첫 성분을 뗀다"가
 *  그대로 만족된다. */
async function collectDirectoryFiles(
  dir: FileSystemDirectoryEntry,
  prefix: string,
): Promise<{ file: File; path: string }[]> {
  const reader = dir.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) break;
    entries.push(...batch);
  }
  const items: { file: File; path: string }[] = [];
  for (const entry of entries) {
    const path = `${prefix}${entry.name}`;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      items.push({ file, path });
    } else if (entry.isDirectory) {
      items.push(...(await collectDirectoryFiles(entry as FileSystemDirectoryEntry, `${path}/`)));
    }
  }
  return items;
}

/** `스킬 추가` — `Dialog` + `Command`(§비주얼 §25 ③). `CommandDialog`가 아니다: 그 껍데기는
 *  제목이 `sr-only`이고 액션 행이 없는 명령 팔레트다.
 *
 *  **체크를 끌 수 있다.** 이 그릇이 드는 것은 선택 상태 하나고, 이미 든 스킬을 체크된 채로
 *  보여주기로 한 순간(§5-1) 그 체크를 못 끄게 만들 정직한 방법이 없다. `저장`이 파일을 한 번 쓴다. */
function AddSkillsDialog({
  current,
  installed,
  onInstalled,
  configDir,
  save,
}: {
  current: Skill[];
  installed: Skill[];
  /** 방금 이 머신에 깐 스킬을 반영한 **후보 목록 전체**(§5-1 §import — 서버가 되읽어 돌려준 값
   *  그대로). `PersonasPane`까지 올라가 모든 다이얼로그가 같은 값을 본다. */
  onInstalled: (installed: Skill[]) => void;
  configDir: string;
  save: (picked: string[]) => Promise<PersonaResult>;
}) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  // `저장` 실패와 import 실패가 그릇 하나를 나눠 쓴다(§비주얼 §25 ⑤ — 마지막에 누른 것 하나만
  // 뜬다). title·message가 각각 `AlertTitle`(sans)·`AlertDescription`(mono)이다.
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  // 입구가 파일 하나 - 주소 하나로 갈리면서 "무엇이 도나"가 다시 값을 갖는다(§비주얼 §25 ⑦) —
  // 갈래(파일-폴더-.skill)가 아니라 **입구 둘의 이름**이다. `찾아보기`는 `"file"`일 때만 자기
  // 글자를 "설치 중…"으로 갈고, 둘 다 서로를 잠근다(통로가 하나라 두 벌이 동시에 안 간다).
  const [installing, setInstalling] = useState<"file" | "url" | null>(null);
  // 주소 칸의 값(§비주얼 §25 ⑦) — 실패하면 안 비우고(고칠 글이 거기 있다), 성공하면 비운다.
  const [address, setAddress] = useState("");
  // 드래그가 이 다이얼로그 위에 있는 동안만 참이다(§비주얼 §25 ⑤ §드래그 중 표시) — 새 상태 하나.
  const [dragging, setDragging] = useState(false);
  // `dragleave`가 자식 경계마다 뜨는 함정(⑤ §함정 셋 - 3번)의 처방 — 진입 카운터.
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // **함정 둘째**: 다이얼로그를 놓치면 브라우저가 그 파일로 이동해 화면과 체크 상태를 통째로
  // 잃는다(§비주얼 §25 ⑤). 열려 있는 동안 `window`의 기본 동작을 삼킨다 — 표시는 0이다.
  useEffect(() => {
    if (!open) return;
    const swallow = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, [open]);

  /** 파일 갈래·주소 갈래가 여기서 합류한다 — 서버가 보는 것은 `installSkillAction`의 결과
   *  하나뿐이다(§비주얼 §25 ⑦ - "그 뒤는 파일 갈래와 같은 `installSkill`로 들어간다"). `source`는
   *  화면이 잠글 손잡이를 가리키는 이름이고 갈래가 아니다(§25 ⑦ §읽는 법).
   *
   *  `installSkillAction`이 던질 수 있다(예: 본문 상한 관문이 먼저 자른 네트워크/파싱 예외) —
   *  `try` 없이 두면 throw가 `setInstalling(null)`을 건너뛰어 다이얼로그가 사유 없이
   *  "설치 중…"에 영구 고정된다(§비주얼 §25 ⑤ 위반, 실측 `ec687d52`). */
  const submitInstall = async (formData: FormData, source: "file" | "url") => {
    setFailure(null);
    setInstalling(source);
    try {
      const r = await installSkillAction(formData, locale);
      if (r.ok) {
        onInstalled(r.installed ?? []);
        // §비주얼 §25 ⑦ §성공 — 주소 칸을 비운다(같은 주소를 두 번 깔 일이 없다).
        if (source === "url") setAddress("");
        // §비주얼 §25 ⑤ §성공 — 토스트가 없다. 검색칸에 방금 깐 이름을 채워 목록을 그 한 줄로 좁힌다.
        if (r.name) {
          const name = r.name;
          setPicked((prev) => (prev.includes(name) ? prev : [...prev, name]));
          setQuery(name);
        }
      } else {
        setFailure({ title: r.title ?? t("persona.skill.installFailedTitle"), message: r.message ?? "" });
      }
    } catch {
      setFailure({ title: t("persona.skill.installFailedTitle"), message: "" });
    } finally {
      setInstalling(null);
    }
  };

  /** 파일 갈래 — 서버가 받는 것은 `file` 여러 개 + 같은 순서의 `path` 여러 개다
   *  (§5-1 §import "입구 둘, 통로 하나" - §셋째 입구 - §입구 하나). `.skill`과 파일 한 장은
   *  화면이 보내는 모양이 같아(`path: "SKILL.md"`) 갈래가 필요 없다 — 판정은 서버가 파일 이름의
   *  끝을 보고 한다(`installSkillAction`). 상한 둘은 `installSkill` · `extractSkillArchive`와
   *  같은 함수(`skillUploadError`)를 불러 같은 문장을 쓴다. */
  const runInstall = async (items: { file: File; path: string }[]) => {
    const limitError = skillUploadError(
      items.length,
      items.reduce((n, it) => n + it.file.size, 0),
      locale,
    );
    if (limitError) {
      setFailure(limitError);
      return;
    }
    const formData = new FormData();
    for (const it of items) {
      formData.append("file", it.file);
      formData.append("path", it.path);
    }
    await submitInstall(formData, "file");
  };

  /** 주소 갈래(§5-1 §넷째 입구 - §비주얼 §25 ⑦) — 클라이언트 상한 검사가 없다. 크기를 받기
   *  전에는 잴 수 없어서 §8 `MAX_BYTES` 판정은 받는 도중 서버가 한다(`fetchSkillFromAddress`). */
  const runInstallAddress = async (value: string) => {
    const formData = new FormData();
    formData.append("address", value);
    await submitInstall(formData, "url");
  };

  /** 드롭한 트리를 판정한다 — 그 다음은 폴더 모드와 한 글자도 안 갈린다(§5-1 §입구 하나).
   *  **함정 넷째(순서)**: `DataTransferItemList`는 이 핸들러가 도는 동안만 살아 있다 -
   *  `webkitGetAsEntry()`를 이 함수가 `await`을 만나기 **전에** 동기로 다 꺼내 둔다. */
  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const entries = Array.from(e.dataTransfer.items)
      .filter((it) => it.kind === "file")
      .map((it) => it.webkitGetAsEntry())
      .filter((entry): entry is FileSystemEntry => entry !== null);
    if (entries.length === 0) return;
    // 한 번에 하나만 받는다(§비주얼 §25 ⑤ 표 9 - §5-1) — 서버에 아무것도 안 보낸다.
    if (entries.length > 1) {
      setFailure({
        title: t("persona.skill.multiDropRejected"),
        message: `${entries.length}${t("persona.skill.countSuffix")}`,
      });
      return;
    }
    const entry = entries[0];
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      void runInstall([{ file, path: "SKILL.md" }]);
      return;
    }
    if (entry.isDirectory) {
      const items = await collectDirectoryFiles(entry as FileSystemDirectoryEntry, "");
      // 떼고 나서 SKILL.md가 없으면 거절한다(폴더 바로 아래여야 한다) — 원래 폴더 이름은
      // 화면만 알아서 서버에 못 보낸다(§비주얼 §25 ⑤ 표 «+»).
      if (!items.some((it) => it.path === "SKILL.md")) {
        setFailure({
          title: t("persona.skill.installMissingSkillMd"),
          message: `${entry.name}/`,
        });
        return;
      }
      void runInstall(items);
    }
  };

  // 후보에 없는데 이미 든 스킬. 안 그리면 `저장` 한 번에 조용히 사라진다(§25 ③)
  const orphans = current.filter((c) => !installed.some((i) => i.name === c.name));
  const toggle = (name: string) =>
    setPicked(picked.includes(name) ? picked.filter((x) => x !== name) : [...picked, name]);

  const item = (s: Skill, note?: string) => (
    <CommandItem
      key={s.name}
      value={`${s.name} ${s.description}`}
      className="items-start gap-2 px-2 py-2"
      onSelect={() => toggle(s.name)}
    >
      {/* 앞자리 체크 — deps 팝오버·필터 팝오버와 같은 조립이다. 안 고른 항목도 같은 폭이다 */}
      <span className="w-4 shrink-0 pt-0.5">
        {picked.includes(s.name) && <Check aria-hidden className="size-4" />}
      </span>
      <span className="flex min-w-0 grow flex-col gap-0.5">
        <span className="font-mono text-xs">{s.name}</span>
        {/* 선택(hover·키보드 커서)에서 밑면이 `bg-muted`가 되고 그 위 `--muted-foreground`는
            라이트 4.34로 AA 미달이다 — 항목의 `data-selected:text-foreground`를 자식이 덮으므로
            자식이 같은 변종을 한 번 더 든다(§비주얼 §25 대비 검증) */}
        <span className="line-clamp-2 text-xs text-muted-foreground group-data-selected/command-item:text-foreground">
          {note ?? s.description}
        </span>
      </span>
    </CommandItem>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        // 열 때마다 파일의 현재 목록에서 시작한다 — 닫고 다시 열면 화면이 파일과 같다
        if (o) {
          setPicked(current.map((s) => s.name));
          setQuery("");
          setAddress("");
          setFailure(null);
        } else {
          dragDepthRef.current = 0;
          setDragging(false);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" className="ml-auto self-center" />}>
        {t("persona.skill.addHeading")}
      </DialogTrigger>
      <DialogContent
        className={cn("sm:max-w-lg", dragging && "ring-2 ring-primary")}
        // 드롭을 받는 것은 이 상자 전체다(§비주얼 §25 ⑤ §드롭이 받는 영역) — 새 층·새 과녁이 없다.
        onDragEnter={(e) => {
          if (installing) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setDragging(true);
        }}
        onDragOver={(e) => {
          // `dragover`도 삼켜야 `drop`이 뜬다 — 없으면 브라우저가 기본 동작(거절)을 한다.
          if (installing) return;
          e.preventDefault();
        }}
        onDragLeave={() => {
          // 함정 셋째: 자식 경계마다 뜬다 — 진입 카운터가 0으로 떨어져야 실제로 나간 것이다.
          if (installing) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDragging(false);
        }}
        onDrop={(e) => {
          if (installing) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setDragging(false);
          void handleDrop(e);
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("persona.skill.addHeading")}</DialogTitle>
          <DialogDescription>{t("persona.skill.addDialogDesc")}</DialogDescription>
        </DialogHeader>

        <Command>
          <CommandInput
            placeholder={t("persona.skill.searchPlaceholder")}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {installed.length + orphans.length > 0 && (
              <CommandEmpty>{`"${query}"${t("persona.skill.searchEmptySuffix")}`}</CommandEmpty>
            )}
            {orphans.length > 0 ? (
              <>
                <CommandGroup heading={t("persona.skill.notOnMachineHeading")}>
                  {orphans.map((s) => item(s, t("persona.skill.orphanNote")))}
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup heading={t("persona.skill.installedHeading")}>
                  {installed.map((s) => item(s))}
                </CommandGroup>
              </>
            ) : (
              // 전부 후보 안에 있으면(정상) 머리 없는 평평한 목록이다 — 항상 켜진 머리는
              // 한 줄을 먹고 아무것도 안 가른다(§25 ③)
              installed.map((s) => item(s))
            )}
            {/* 후보 0개는 필터 결과가 아니라 이 머신의 사실이라 **어디를 봤는지** 적는다.
                에러가 아니다 — 스킬을 하나도 안 깐 머신은 정상이다(§25 다섯 상태) */}
            {installed.length === 0 && (
              <div className="space-y-1 px-2 py-6 text-center">
                <p className="text-sm">{t("persona.skill.noneOnMachine")}</p>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {configDir}/skills/*/SKILL.md
                </p>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {configDir}/plugins/marketplaces/*/skills/*/SKILL.md
                </p>
                <p className="text-xs text-muted-foreground">{t("persona.skill.configDirHint")}</p>
                {/* §비주얼 §25 ⑤ — 후보 0개가 이 기능의 첫 독자다. 다음 행동은 바로 아래 44px의
                    `찾아보기` 하나와 드롭이다(경로를 다시 안 적는다 — 위 두 글롭이 이미 그 자리다) */}
                <p className="text-xs text-muted-foreground">{t("persona.skill.installFromBelow")}</p>
              </div>
            )}
          </CommandList>
        </Command>

        {/* import 입구 하나 — `Command`와 실패·`DialogFooter` 사이의 한 행(§비주얼 §25 ⑤ 개정
            `7acf0448`). 숨긴 `<input type="file">` 하나 + 버튼 하나, `AttachmentButton`과 같은
            조립(`display:none`은 focus가 안 먹지만 `.click()`은 먹는다 — `attachment-field.tsx`).
            폴더는 이 행이 안 받는다 — `DialogContent` 전체가 드롭으로 받는다(위). */}
        <div className="flex items-center gap-2">
          <span className="min-w-0 text-xs text-muted-foreground">
            {dragging
              ? t("persona.skill.dropToInstall")
              : installing === "url"
                ? t("persona.skill.fetchingAddress")
                : t("persona.skill.dropHint")}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,.skill"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              // 같은 파일을 두 번 고르면 change가 안 뜬다 — 비워서 다음 선택이 항상 뜨게 한다.
              e.target.value = "";
              if (file) void runInstall([{ file, path: "SKILL.md" }]);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={installing !== null}
            onClick={() => fileInputRef.current?.click()}
          >
            {installing === "file" ? t("persona.skill.installing") : t("persona.skill.browse")}
          </Button>
        </div>

        {/* 넷째 입구 — 주소 한 줄(§5-1 §넷째 입구 - §비주얼 §25 ⑦). 위 행의 형제이고 그 행이
            담는 것은 안 늘린다. `<form>`이 `Enter`를 0줄로 준다(그릇 안에 `type="submit"`이
            이 버튼 하나뿐이고 `찾아보기`-`취소`-`저장`은 이 폼 밖이다). */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!address.trim() || installing !== null) return;
            void runInstallAddress(address.trim());
          }}
        >
          <div className="flex items-center gap-2">
            <Input
              aria-label={t("persona.skill.addressAriaLabel")}
              className="min-w-0 grow font-mono"
              placeholder="https://github.com/owner/repo"
              spellCheck={false}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <Button
              type="submit"
              variant="outline"
              aria-disabled={!address.trim() || installing !== null}
              className="aria-disabled:opacity-50"
            >
              {t("persona.skill.installAction")}
            </Button>
          </div>
        </form>

        {/* 실패하면 다이얼로그가 열린 채로 남고 체크도 남는다 — 사유를 읽고 다시 누른다.
            `저장` 실패와 import 실패가 이 그릇 하나를 나눠 쓴다(마지막에 누른 것 하나만 뜬다) */}
        {failure && <Failure title={failure.title} message={failure.message} />}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
          <Button
            disabled={pending || installing !== null}
            onClick={() =>
              start(async () => {
                setFailure(null);
                const r = await save(picked);
                if (r.ok) setOpen(false);
                else setFailure({ title: t("persona.skill.saveFailedTitle"), message: r.message ?? "" });
              })
            }
          >
            {pending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 머리 줄의 "OS 기본 앱으로 열기" 아이콘 버튼(§10 §자리 다섯) — `PROFILE.md`가 있을 때만
 *  뜬다(호출부의 `edit.saved !== null`). 이미 쓰는 아이콘 버튼 관용에 툴팁 한 줄이다. */
function OpenInAppButton({ action }: { action: () => Promise<{ ok: boolean; message?: string }> }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("common.openInApp")}
              disabled={pending}
              onClick={() => {
                if (pending) return;
                start(async () => {
                  setError(null);
                  const r = await action();
                  if (!r.ok) setError(r.message || t("common.openInApp.failed"));
                });
              }}
            >
              <ExternalLink aria-hidden />
            </Button>
          }
        />
        <TooltipContent>{t("common.openInApp")}</TooltipContent>
      </Tooltip>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </span>
  );
}

/** 삭제 확인. 뽑은 이유는 재사용이 아니라 자리다 — 60줄짜리 다이얼로그가 오른쪽 칸 머리에
 *  그대로 들어가면 그 머리가 뭘 담는지가 안 보인다. 호출부는 하나다. */
function DeleteButton({
  projectId,
  row,
  hide,
  onDeleted,
  onError,
}: {
  projectId: string;
  row: PersonaRow;
  /** 프로필이 없는 줄 - 지울 파일이 없어서 숨기기 액션을 부른다(P465) */
  hide: boolean;
  onDeleted: () => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [pending, start] = useTransition();

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button variant="ghost" size="sm">
            <Trash2 aria-hidden />
            {t("persona.action.delete")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {hide ? t("persona.hide.titlePrefix") : t("persona.delete.titlePrefix")} {row.name}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {hide ? (
              t("persona.hide.body")
            ) : (
              <>
                <span className="font-mono text-xs break-all">
                  {row.file.replace(/\/PROFILE\.md$/, "")}
                </span>{" "}
                {t("persona.delete.bodyAfterPath")}
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* 티켓은 지우지 않는다 — 남은 티켓은 페르소나 없이 디스패치된다(tick.sh 188행) */}
        {row.refs.open + row.refs.wip > 0 && (
          <Alert>
            <TriangleAlert aria-hidden className="text-status-stale" />
            <AlertTitle>
              {t("persona.delete.refsWarnPrefix")} {row.refs.open + row.refs.wip}
              {t("persona.delete.refsWarnSuffix")}
              {row.refs.wip > 0 &&
                ` ${t("persona.delete.refsWipPrefix")} ${row.refs.wip}${t("persona.delete.refsWipSuffix")}`}
            </AlertTitle>
            <AlertDescription>
              {t("persona.delete.refsBody")}{" "}
              <span className="font-mono text-xs">WARN</span>
              {t("persona.warn.engineSuffix")}{" "}
              <strong className="font-medium">{t("persona.wording.withoutPersona")}</strong>{" "}
              {t("persona.delete.dispatchDetail")}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await (hide ? hidePersonaAction : deletePersonaAction)(projectId, row.name);
                if (r.ok) onDeleted();
                else onError(r.message ?? t("persona.action.deleteFailedMessage"));
              })
            }
          >
            {hide ? t("persona.hide.confirm") : t("persona.action.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
