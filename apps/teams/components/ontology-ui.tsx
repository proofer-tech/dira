"use client";

/** 온톨로지 화면(`/p/<project>/ontology`)의 클라이언트 조각 — 편집 · 새 파일 · 이름변경 · 삭제.
 *
 *  `protocols-ui.tsx`의 판박이다(트리는 서버가 `<Link href="?file=…">`으로 그리고 선택 상태는
 *  URL이 담는다는 규약도 같다). 온톨로지에는 인라인 프롬프트 배지·`AGENTS.md` 특수 케이스가
 *  없다 — 세션 프롬프트에는 목차만 실리고(§5-2) 이 화면이 여는 것은 그 목차가 가리키는 본문이다. */
import { createContext, useContext, useEffect, useState, useTransition } from "react";
import Link from "@/components/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTrackedRouter } from "@/lib/route-pending";
import { ExternalLink, FilePlus2, PencilLine, Trash2, TriangleAlert } from "lucide-react";
import {
  createOntologyAction,
  deleteOntologyAction,
  fixOntologySchemaAction,
  openOntologyFileAction,
  publishOntologyImportAction,
  renameOntologyAction,
  saveOntologyAction,
  submitOntologySurveyAction,
  type OntologyResult,
} from "@/app/(app)/p/[project]/ontology/actions";
import { useT } from "@/components/language-provider";
// `saveOntologyAction`은 위 것(파일 원문 저장)과 이름이 겹친다 — 워커 화면에서 온 자리
// 편집(`TICKET_ONTOLOGY`)이라 별칭으로 들여온다(티켓 c5d51522, 이름 충돌은 종전 cd662a73의
// `saveOntologyAction`과 이 파일이 이미 들고 있던 동명 함수 사이였다).
import { saveOntologyAction as saveOntologyLocationAction } from "@/app/(app)/p/[project]/workers/actions";
import { MarkdownEditor } from "@/components/markdown-editor";
import { PickPath } from "@/components/path-picker";
import { SelfHealAlert, useSelfHealRetry } from "@/components/self-heal";
import type { Vault } from "@/lib/markdown-wikilinks";
import type { FrontmatterCandidates } from "@/lib/markdown-frontmatter-rows";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Locale } from "@/lib/i18n";
import {
  Q1_OPTIONS,
  Q2_CHIPS,
  Q3_OPTIONS,
  Q4_OPTIONS,
  QUESTIONS,
  type OntologySurveyAnswers,
} from "@/lib/ontology-seed";

/** §6 에러 3요소 중 1·2번. 사유는 원문 그대로 — 서버가 거부한 이유가 여기 적혀 온다. */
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

/** `TICKET_ONTOLOGY` 편집 — 온톨로지 화면 제목 밑 경로 줄이 이 편집 표면이다(§5-3 §편집
 *  표면이 있는 화면, 티켓 c5d51522). 워커 화면(`workers-ui.tsx`)의 `OntologyEditor`를 그대로
 *  옮긴 것 — 저장 액션(`saveOntologyLocationAction`)·검증·쓰기 경로는 한 글자도 안 고쳤다.
 *  비우고 저장하면 그 줄이 워커 파일에서 지워져 기본값 가정으로 되돌아간다 — 별도의
 *  되돌리기 버튼을 안 둔다.
 *
 *  성공하면 `revalidatePath`가 이 화면도 다시 그려 아래 캡션(현재 값·기본값 가정·워크트리
 *  경고)에 반영한다. 실패 사유는 서버 문장 그대로다(§6 에러 3요소). */
export function OntologyLocationEditor({
  projectId,
  initialValue,
  locale,
  placeholder,
  saveLabel,
  failureTitle,
  browseLabel,
}: {
  projectId: string;
  initialValue: string;
  locale: Locale;
  placeholder: string;
  saveLabel: string;
  failureTitle: string;
  browseLabel: string;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div>
      <div className="flex items-center gap-2">
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          className="h-7 font-mono text-xs"
        />
        {/* 환산 코드 0줄 — 고른 절대경로를 그대로 채운다. 작업 트리 안이면 저장이 서버에서
            거부된다(§데스크톱 앱 N3 §온톨로지 자리 — 클라이언트가 미리 막지 않는다). */}
        <PickPath mode="directory" label={browseLabel} onPick={setValue} />
        <Button
          size="sm"
          variant="outline"
          aria-disabled={pending}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (pending) return; // §58 §못 누르는 실효 — aria-disabled에는 pointer-events-none이 없다
            start(async () => {
              const r = await saveOntologyLocationAction(projectId, value, locale);
              setError(r.ok ? null : (r.message ?? null));
            });
          }}
        >
          {saveLabel}
        </Button>
      </div>
      {error && <Failure title={failureTitle} message={error} />}
    </div>
  );
}

// 접힌 상태가 파일 고르기를 지나 유지된다(§6 계약) — 저장·생성·삭제·이름변경 뒤 리다이렉트도
// 지금 `?sidebar=off`를 그대로 나른다.
const fileHref = (projectId: string, rel: string, sidebarOff: boolean) =>
  `/p/${projectId}/ontology?file=${encodeURIComponent(rel)}${sidebarOff ? "&sidebar=off" : ""}`;

// ── import (§5-3 §import · §비주얼 §56) ──────────────────────────────────────

/** 폼 한 벌 — 설정 다이얼로그(`projects-ui.tsx`)와 이 화면(지표 판 아래) 두 자리가 함께 쓴다.
 *  껍데기는 부르는 쪽이 준다(`className` prop을 안 받는다) — 두 자리의 여백 차이가 감싸는
 *  `div` 하나로 줄어든다(§56 ①). 진행·결과·실패 그릇은 개정(`08d26cec`)으로 없어졌다 —
 *  발행은 큐 파일 한 장 쓰는 왕복 하나고, 성공하면 그 티켓 상세로 이동한다(§56 ⑤).
 *
 *  `tickets`는 이 마커(`ontology-import:<폴더>`)를 든 열린 티켓 전부다 — 폴더당 한 장이라
 *  첫 그림에 판정할 폴더가 없어 부르는 쪽(서버)이 미리 훑어 내려준다(§56 §새 것). 버튼은
 *  이 목록과 무관하게 항상 뜬다 — 다른 폴더를 막지 않는다(§5-3). `status`·`folder`는 서버가
 *  이미 옮긴 문자열이다 — `statusOf`·`importFolderOf`는 `lib/queue.ts` runtime이라 클라이언트
 *  번들에 못 들어간다(`node:fs/promises` 의존). */
export function OntologyImport({
  projectId,
  tickets,
}: {
  projectId: string;
  tickets: { stem: string; hash: string; status: string; folder: string }[];
}) {
  const t = useT();
  const router = useTrackedRouter();
  const [folder, setFolder] = useState("");
  const [pending, setPending] = useState(false);
  const { error, fixing, run } = useSelfHealRetry();

  const helpId = `import-help-${projectId}`;

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!folder.trim() || pending) return;
        setPending(true);
        void run(
          () => publishOntologyImportAction(projectId, folder),
          (res) => (res.ok ? null : res.message),
          { projectId, surface: "ontology.import" },
        ).then((r) => {
          setPending(false);
          if (r.ok) router.push(`/p/${projectId}/tickets/${r.stem}`);
        });
      }}
    >
      <Label htmlFor={`import-dir-${projectId}`}>{t("ontology.import.folderLabel")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={`import-dir-${projectId}`}
          className="min-w-0 grow font-mono"
          placeholder="~/Notes"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          aria-describedby={helpId}
        />
        <PickPath mode="directory" label={t("ontology.import.folderLabel")} onPick={setFolder} />
        <Button
          type="submit"
          variant="outline"
          aria-disabled={!folder.trim() || pending}
          aria-describedby={helpId}
          className="aria-disabled:opacity-50"
        >
          {pending ? t("ontology.publishing") : t("ontology.import.title")}
        </Button>
      </div>
      <p id={helpId} className="text-xs text-muted-foreground">
        {t("ontology.import.hint")}
      </p>

      {/* 실패하면 오류 카드가 먼저 뜨고, 그 카드 위에서 §0-25의 A/S가 돈다(결정 7-8) —
          `useSelfHealRetry`가 그 왕복 순서를 쥔다. */}
      {error && (
        <SelfHealAlert
          title={t("ontology.import.failTitle")}
          error={error}
          fixing={fixing}
          fixingText={t("ontology.import.fixing")}
        />
      )}

      {tickets.map((ticket) => (
        <p key={ticket.stem} className="text-xs text-muted-foreground">
          <Link
            href={`/p/${projectId}/tickets/${encodeURIComponent(ticket.stem)}`}
            className="rounded-sm underline hover:text-foreground"
          >
            {t("ontology.import.title")} <span className="font-mono">{ticket.hash}</span> {ticket.folder}{" "}
            {ticket.status}
          </Link>
        </p>
      ))}
    </form>
  );
}

// ── 새 파일 ─────────────────────────────────────────────────────────────────

export function NewOntologyFileButton({
  projectId,
  variant,
}: {
  projectId: string;
  variant?: "default" | "outline";
}) {
  const t = useT();
  const router = useTrackedRouter();
  const sidebarOff = useSearchParams().get("sidebar") === "off";
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [result, setResult] = useState<OntologyResult | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setName("");
          setResult(null);
        }
      }}
    >
      <DialogTrigger render={<Button size="sm" variant={variant} />}>
        <FilePlus2 aria-hidden />
        {t("ontology.new.trigger")}
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("ontology.new.trigger")}</DialogTitle>
          <DialogDescription>
            {t("ontology.new.descPrefix")} <span className="font-mono text-xs">/</span>
            {t("ontology.new.descSuffix")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="new-ontology">{t("ontology.new.pathLabel")}</Label>
          <Input
            id="new-ontology"
            className="font-mono"
            placeholder="SCHEMA.md"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("ontology.new.pathHintPrefix")}
            <span className="font-mono">../</span> {t("ontology.new.pathHintSuffix")}
          </p>
          {result && !result.ok && (
            <Failure title={t("ontology.new.failTitle")} message={result.message ?? ""} />
          )}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
          <Button
            disabled={pending || !name.trim()}
            onClick={() =>
              start(async () => {
                const r = await createOntologyAction(projectId, name);
                setResult(r);
                if (r.ok && r.rel) {
                  setOpen(false);
                  router.replace(fileHref(projectId, r.rel, sidebarOff));
                }
              })
            }
          >
            {pending ? t("common.creating") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── 위반 카드 `문제해결` (§P230) ─────────────────────────────────────────────

/** 위반 카드가 버튼 상태일 때만 뜬다 — 링크 상태는 `page.tsx`가 직접 그린다(정리 티켓이 이미
 *  있으면 클라이언트 상태가 필요 없다). 발행되면 그 티켓 상세로 이동한다 — `NewOntologyFileButton`이
 *  새 파일 만들고 그 파일로 이동하는 것과 같은 결이다. */
export function FixSchemaViolationsButton({ projectId }: { projectId: string }) {
  const t = useT();
  const router = useTrackedRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mt-2 space-y-1">
      {error && <Failure title={t("ontology.fix.failTitle")} message={error} />}
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await fixOntologySchemaAction(projectId);
            if (r.ok) router.push(`/p/${projectId}/tickets/${r.stem}`);
            else setError(r.message);
          })
        }
      >
        {pending ? t("ontology.publishing") : t("ontology.fix.trigger")}
      </Button>
    </div>
  );
}

// ── 편집기 ──────────────────────────────────────────────────────────────────

/** P603 결정 1 - 후보(`candidates`)는 편집기가 선 뒤에 도착한다. 편집기는 후보 없이 바로 열리고, 도착하면
 *  이 문맥으로 붙는다(편집기 state는 그대로라 친 글자는 안 지워진다). */
const CandidatesCtx = createContext<[FrontmatterCandidates | null, (c: FrontmatterCandidates | null) => void]>([null, () => {}]);

export function CandidatesProvider({ children }: { children: React.ReactNode }) {
  const state = useState<FrontmatterCandidates | null>(null);
  return <CandidatesCtx.Provider value={state}>{children}</CandidatesCtx.Provider>;
}

export function CandidatesFeed({ candidates }: { candidates: FrontmatterCandidates }) {
  const [, set] = useContext(CandidatesCtx);
  useEffect(() => set(candidates), [candidates, set]);
  return null;
}

/** 원문 편집만. `// ponytail: 마크다운 렌더는 넣지 않는다 — 렌더가 실제로 필요해지면 그때 의존성`.
 *  파일을 바꿔도 이 컴포넌트가 재사용되면 textarea에 앞 파일 내용이 남으므로 부모가 `key={rel}`을 준다. */
export function OntologyEditor({
  projectId,
  rel,
  initial,
  initialMtimeMs,
  vault,
  candidates: candidatesProp,
}: {
  projectId: string;
  rel: string;
  initial: string;
  /** 이 파일을 읽었을 때의 mtime(§10 저장 충돌) — 저장이 그대로 되돌려 준다. `router.refresh()`
   *  뒤에는 새로 읽은 값이 prop으로 다시 들어오므로 state로 들고 있지 않는다 */
  initialMtimeMs?: number;
  /** 이름 -> href 벌(§비주얼 §10 §위키링크) — 서버가 이 온톨로지 트리에서 한 번 빌드해 내려준다 */
  vault?: Vault;
  /** 프론트매터 행 편집기의 후보 원천 여섯(티켓 `7e02b1ac`) — `vault`와 같이 서버가 한 번 읽어
   *  내려준다 */
  candidates?: FrontmatterCandidates | null;
}) {
  const t = useT();
  const router = useRouter();
  const candidates = useContext(CandidatesCtx)[0] ?? candidatesProp;
  const [text, setText] = useState(initial);
  const [result, setResult] = useState<OntologyResult | null>(null);
  const [pending, start] = useTransition();
  // 아래 버튼은 값을 안 밀어 넣는다(`<MarkdownEditor>`는 uncontrolled다) — `key`를 바꿔 다시
  // 마운트시켜 `defaultValue`(=initial)로 돌아가게 한다.
  const [resetNonce, setResetNonce] = useState(0);
  const dirty = text !== initial;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-mono text-sm break-all">{rel}</span>
        <div className="flex items-center gap-1">
          <OpenInAppButton action={() => openOntologyFileAction(projectId, rel)} />
          <RenameOntologyButton projectId={projectId} rel={rel} />
          <DeleteOntologyButton projectId={projectId} rel={rel} />
        </div>
      </div>

      <MarkdownEditor
        key={resetNonce}
        name="body"
        defaultValue={initial}
        rows={28}
        className="font-mono"
        onChange={setText}
        vault={vault}
        candidates={candidates}
      />

      {result && !result.ok && <Failure title={t("ontology.editor.saveFailTitle")} message={result.message ?? ""} />}

      {/* 부가 정보 → 보조 → 1차 순으로 오른쪽 정렬(§비주얼 §4-3) */}
      <div className="flex items-center justify-end gap-3">
        <span className="text-xs text-muted-foreground tabular-nums">
          {[...text].length.toLocaleString()}
          {t("ontology.charSuffix")}
        </span>
        {dirty ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => {
              setText(initial);
              setResetNonce((n) => n + 1);
            }}
          >
            {t("ontology.editor.revert")}
          </Button>
        ) : (
          result?.ok && <span className="text-sm text-muted-foreground">{t("ontology.editor.saved")}</span>
        )}
        <Button
          size="sm"
          disabled={pending || !dirty}
          onClick={() =>
            start(async () => {
              const r = await saveOntologyAction(projectId, rel, text, initialMtimeMs);
              setResult(r);
              if (r.ok) router.refresh();
            })
          }
        >
          {pending ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}

// ── 기본 앱으로 열기 ───────────────────────────────────────────────────────────

/** 파일 이름 줄의 아이콘 버튼(§10 §자리 다섯, `protocols-ui.tsx`의 판박이) — 이미 쓰는 아이콘
 *  버튼 관용에 툴팁 한 줄이다. 0이 아닌 코드로 끝나면 그 사유를 그대로 보여준다. */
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

// ── 이름변경 ────────────────────────────────────────────────────────────────

function RenameOntologyButton({ projectId, rel }: { projectId: string; rel: string }) {
  const t = useT();
  const router = useTrackedRouter();
  const sidebarOff = useSearchParams().get("sidebar") === "off";
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(rel);
  const [result, setResult] = useState<OntologyResult | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setTo(rel);
          setResult(null);
        }
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <PencilLine aria-hidden />
        {t("ontology.rename.trigger")}
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("ontology.rename.trigger")} — {rel}
          </DialogTitle>
          <DialogDescription>{t("ontology.rename.desc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="rename-ontology">{t("ontology.rename.newPathLabel")}</Label>
          <Input
            id="rename-ontology"
            className="font-mono"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          {result && !result.ok && (
            <Failure title={t("ontology.rename.failTitle")} message={result.message ?? ""} />
          )}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
          <Button
            disabled={pending || !to.trim() || to.trim() === rel}
            onClick={() =>
              start(async () => {
                const r = await renameOntologyAction(projectId, rel, to);
                setResult(r);
                if (r.ok && r.rel) {
                  setOpen(false);
                  router.replace(fileHref(projectId, r.rel, sidebarOff));
                }
              })
            }
          >
            {pending ? t("ontology.rename.working") : t("ontology.rename.trigger")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── 삭제 ────────────────────────────────────────────────────────────────────

function DeleteOntologyButton({ projectId, rel }: { projectId: string; rel: string }) {
  const t = useT();
  const router = useTrackedRouter();
  const sidebarOff = useSearchParams().get("sidebar") === "off";
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<OntologyResult | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setResult(null);
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <Trash2 aria-hidden />
        {t("ontology.delete.trigger")}
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("ontology.delete.dialogTitle")}</DialogTitle>
          <DialogDescription>
            <span className="font-mono break-all">{rel}</span>
            {t("ontology.delete.descSuffix")}
          </DialogDescription>
        </DialogHeader>
        {result && !result.ok && <Failure title={t("ontology.delete.failTitle")} message={result.message ?? ""} />}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" autoFocus />}>{t("common.cancel")}</DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await deleteOntologyAction(projectId, rel);
                setResult(r);
                if (r.ok) {
                  setOpen(false);
                  router.replace(`/p/${projectId}/ontology${sidebarOff ? "?sidebar=off" : ""}`);
                }
              })
            }
          >
            {pending ? t("ontology.delete.working") : t("ontology.delete.trigger")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── 생성 — 설문 4문항 (§5-3 §생성) ───────────────────────────────────────────

/** 체크박스 한 줄 — 네 문항 다 같은 모양이라 여기 하나로 묶는다. */
function CheckRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" className="size-4" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

/** 생성 직후 온보딩 화면의 본문(§5-3 §생성 — 설문 4문항). **폼은 LLM을 안 기다린다** —
 *  제출은 `submitOntologySurveyAction`을 한 번 부르고 끝나고(그 액션 자체가 응답을 즉시
 *  돌려준다), 실제 `_ontology/SCHEMA.md` 등 시드 파일 전부가 뜨는 것은 그 뒤다. 제출 후에는 파일이 나타날 때까지 잠깐
 *  새로고침한다 — 파일이 생기면 부모(`page.tsx`)가 이 컴포넌트 대신 파일트리를 그려서
 *  폴링이 스스로 끝난다(언마운트). **문항 4개에 «객체»·«타입»·«관계»·«온톨로지»가 없다** —
 *  값은 `lib/ontology-seed.ts`의 상수 그대로다.
 *
 *  시드 다음 첫 채움(§5-3 §첫 채움)은 큐 티켓 한 장으로 돈다(`submitOntologySurveyAction`이
 *  시드를 쓰고 `publishOntologyMigrationAction`을 부른다) — 그 티켓은 시드보다 늦게 생겨서
 *  제출 시점엔 stem을 모른다. 그래서 이 화면은 보드로 가리키는 줄 하나만 보여준다(폴링이
 *  지켜보는 것은 여전히 시드 파일뿐이다). */
export function OntologySurveyForm({ projectId }: { projectId: string }) {
  const t = useT();
  const router = useRouter();
  const [q1, setQ1] = useState("");
  const [q2Checked, setQ2Checked] = useState<string[]>([]);
  const [q2Custom, setQ2Custom] = useState("");
  const [q3, setQ3] = useState<string[]>([]);
  const [q4, setQ4] = useState<string[]>([Q4_OPTIONS[0].value]);
  const [pending, start] = useTransition();
  const [submitted, setSubmitted] = useState(false);
  const [result, setResult] = useState<OntologyResult | null>(null);

  useEffect(() => {
    if (!submitted) return;
    const id = setInterval(() => router.refresh(), 600);
    const stop = setTimeout(() => clearInterval(id), 8000);
    return () => {
      clearInterval(id);
      clearTimeout(stop);
    };
  }, [submitted, router]);

  if (submitted) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("ontology.survey.pendingPrefix")}{" "}
        <Link href={`/p/${projectId}/board`} className="underline">
          {t("shell.nav.board")}
        </Link>
        {t("ontology.survey.pendingSuffix")}
      </p>
    );
  }

  const toggle = (list: string[], set: (v: string[]) => void, value: string) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  return (
    <div className="space-y-6">
      <fieldset className="space-y-2">
        <Label>{t(QUESTIONS.q1)}</Label>
        <div className="space-y-1">
          {Q1_OPTIONS.map((opt) => (
            <label key={opt.value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="q1"
                className="size-4"
                checked={q1 === opt.value}
                onChange={() => setQ1(opt.value)}
              />
              {t(opt.labelKey)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <Label>{t(QUESTIONS.q2)}</Label>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {Q2_CHIPS.map((chip) => (
            <CheckRow
              key={chip.value}
              label={t(chip.labelKey)}
              checked={q2Checked.includes(chip.value)}
              onChange={() => toggle(q2Checked, setQ2Checked, chip.value)}
            />
          ))}
        </div>
        <Input
          placeholder={t("ontology.survey.q2.customPlaceholder")}
          value={q2Custom}
          onChange={(e) => setQ2Custom(e.target.value)}
        />
      </fieldset>

      <fieldset className="space-y-2">
        <Label>{t(QUESTIONS.q3)}</Label>
        <div className="space-y-1">
          {Q3_OPTIONS.map((opt) => (
            <CheckRow
              key={opt.relation}
              label={t(opt.labelKey)}
              checked={q3.includes(opt.relation)}
              onChange={() => toggle(q3, setQ3, opt.relation)}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <Label>{t(QUESTIONS.q4)}</Label>
        <div className="space-y-1">
          {Q4_OPTIONS.map((opt) => (
            <CheckRow
              key={opt.value}
              label={t(opt.labelKey)}
              checked={q4.includes(opt.value)}
              onChange={() => toggle(q4, setQ4, opt.value)}
            />
          ))}
        </div>
      </fieldset>

      {result && !result.ok && <Failure title={t("ontology.survey.failTitle")} message={result.message ?? ""} />}

      <Button
        disabled={pending || !q1}
        onClick={() => {
          const answers: OntologySurveyAnswers = {
            q1,
            q2: [...q2Custom.split(",").map((s) => s.trim()).filter(Boolean), ...q2Checked],
            q3,
            q4,
          };
          start(async () => {
            const r = await submitOntologySurveyAction(projectId, answers);
            setResult(r);
            if (r.ok) setSubmitted(true);
          });
        }}
      >
        {pending ? t("common.creating") : t("common.create")}
      </Button>
    </div>
  );
}
