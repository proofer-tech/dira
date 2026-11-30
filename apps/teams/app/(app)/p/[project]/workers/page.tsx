/** 워커 `/p/<project>/workers` — 현황 + 생성·중단·삭제 + reap (DESIGN.md §4).
 *
 *  **crontab은 읽기만 한다**(제약 4). 등록·해제 명령어는 만들어서 복사시키고 사람이 실행한다.
 *  락은 프로젝트의 **워커 파일 목록에서 시작해** 찾는다 — 락 디렉터리는 머신 전역이라 모든
 *  프로젝트의 락이 섞여 있고 락 이름에서 프로젝트를 역추적할 수 없다(§워커 상태 판정). */
import { Fragment } from "react";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { CloudOff, Hourglass, TriangleAlert } from "lucide-react";
import { boardRevision } from "@/lib/board-revision";
import { EarlyRefreshPolling } from "@/components/early-refresh";
import { EmptyState } from "@/components/empty-state";
import { ShareCards, ShareWorkerButton } from "@/components/share-ui";
import { StatusBadge } from "@/components/status-badge";
import { CopyCommand } from "@/components/copy-command";
import { Badge } from "@/components/ui/badge";
import {
  CreateWorkerButton,
  ExecBitFix,
  ExpandScope,
  WorkerContextCell,
  WorkerActivityCell,
  WorkerContextRow,
  WorkerNameCell,
  WorkerRowActions,
  WorkerSettingsDialog,
  type WorkerRow,
} from "@/components/workers-ui";
import { AddRemoteWorkerButton, MergeQueue, RemoteWorkerTable } from "@/components/remote-workers-ui";
import { pendingMerges, remoteRows } from "@/lib/remote-workers";
import { t } from "@/lib/i18n";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { listTickets } from "@/lib/queue";
import { formatTokens, listUsage } from "@/lib/usage";
import { dateTimeLabel } from "@/lib/urls";
import { getProject, readLanguage, readProjects, resolveConfig, usingDefault } from "@/lib/projects";
import { sessionCapOf } from "@/app/actions";
import {
  cronUnregisterCmd,
  cronRegisterCmd,
  engineName,
  firstWorkerCmd,
  limitWaitUntil,
  listWorkers,
  nextWorkerName,
  readCommonContext,
} from "@/lib/workers";

// 워커는 GUI 밖에서(cron이) 상태를 바꾼다 — 프리렌더하면 빌드 시점 현황이 굳는다.
export const dynamic = "force-dynamic";

/** 배지 옆 보조 문구 (DESIGN.md §비주얼 디렉션 §2 워커 4상태). */
const NOTE_KEY: Record<WorkerRow["status"], string | null> = {
  running: null,
  idle: null,
  stopped: "workers.status.stoppedNote",
  stale: "workers.status.staleNote",
};

export default async function Workers({ params }: { params: Promise<{ project: string }> }) {
  const { project: id } = await params;
  const project = await getProject(id);
  if (!project) notFound();

  const locale = await readLanguage();
  /** 설정 키 라벨. 경고와 표가 같은 단어를 쓰게 한 자리에 둔다. */
  const LABEL: Record<string, string> = {
    personas: `${t(locale, "resolve.key.personas")} (TICKET_PERSONAS)`,
    protocols: `${t(locale, "resolve.key.protocols")} (TICKET_PROTOCOLS)`,
    inProgress: `${t(locale, "resolve.key.inProgress")} (TICKET_INPROGRESS)`,
    done: `${t(locale, "resolve.key.done")} (TICKET_DONE)`,
    ontology: `${t(locale, "shell.nav.ontology")} (TICKET_ONTOLOGY)`,
  };
  // §4 표의 결함 이름 + "실제로 무슨 일이 일어나나". 판정은 `lib/workers.ts`가 하고 그 워커의
  // 실제 경로는 `detail`로 온다. `no-exec`만 종전부터 이 사전을 썼다(§0-21 결정 2, 티켓 b60520ea).
  const defect: Record<WorkerRow["defects"][number]["kind"], { title: string; why: string }> = {
    "missing-cwd": {
      title: t(locale, "workers.defect.missingCwd.title"),
      why: t(locale, "workers.defect.missingCwd.why"),
    },
    "missing-link": {
      title: t(locale, "workers.defect.missingLink.title"),
      why: t(locale, "workers.defect.missingLink.why"),
    },
    "shared-cwd": {
      title: t(locale, "workers.defect.sharedCwd.title"),
      why: t(locale, "workers.defect.sharedCwd.why"),
    },
    "no-ticket-cwd": {
      title: t(locale, "workers.defect.noTicketCwd.title"),
      why: t(locale, "workers.defect.noTicketCwd.why"),
    },
    "no-exec": {
      title: t(locale, "worker.defect.noExec.title"),
      why: t(locale, "worker.defect.noExec.why"),
    },
  };

  const config = await resolveConfig(project);
  // 물고 있는 티켓은 `.wip` 티켓의 `owner:`로 역추적한다 — 큐를 한 번만 읽고 넘긴다.
  const tickets = await listTickets(project.root, config);
  const workers = await listWorkers(project.root, tickets, locale);
  // 파일이 없으면 항목 0개다 — 오류가 아니다(§4-1). 카드는 빈 상태 + `공통 항목 추가`로 뜬다.
  const common = await readCommonContext(project.root);
  const commonItems = common.ok ? common.items : [];
  // 창 안(기본 5시간)에 끝난 세션들의 워커별 토큰 (§0-8 판정 1). 창 밖 로그는 열지도 않는다.
  const usage = await listUsage(project.root);
  // `tokens.json` 파일 읽기 1회, 워커 수와 무관하다(§비주얼 §57 §로딩). `null`이면 `리밋 대기`가
  // 행 전체에 안 뜬다 — eligible이 1장이라도 있거나 tokens.json이 없다.
  // 엔진마다 하나다(claude · codex) — 파일 읽기는 엔진 수만큼이고 워커 수와 무관하다.
  const limitUntil: Record<string, number | null> = {
    claude: await limitWaitUntil("claude"),
    codex: await limitWaitUntil("codex"),
  };
  // 만들기 다이얼로그의 두 줄(수 + 뜻) — 새 셈을 안 만든다, P357-3이 낸 `sessionCapOf` 그대로
  // 부른다(정본 절 결정 1). 큐 하나가 상한을 독점하지 않는다는 것을 보여주려면 이 프로젝트 하나가
  // 아니라 등록된 큐 전부를 훑어야 한다.
  const sessionCap = await sessionCapOf(await readProjects(locale));
  // 소비의 키는 로그 파일명에서 온 **실효 `TICKET_NAME`**이고 표의 행은 파일 stem이다 — 그 둘이
  // 갈린 워커만 조용히 `0`으로 뜨지 않게 여기서 한 번 옮긴다. NFC로 맞추는 것은 `parseLogName`이
  // readdir이 준 NFD를 정규화하기 때문이다(같은 이유로 `queue.ts`도 정규화한다).
  const tokens: Record<string, number> = Object.fromEntries(
    workers.map((w) => [w.name, usage.byWorker[w.effName.normalize("NFC")] ?? 0]),
  );

  // P585-5 원격 워커 행과 병합 대기 - 쥔 티켓은 `.wip`의 owner, 병합 대기는 `.done` 본문의 `## 결과 (공유 워커)` 절에서 읽는다.
  const remote = remoteRows(
    id,
    tickets.filter((x) => x.state === "wip").map((x) => ({ stem: x.stem, hash: x.hash, owner: x.fm.owner ?? "" })),
  );
  const merges = pendingMerges(
    id,
    tickets.filter((x) => x.state === "done").map((x) => ({ hash: x.hash, body: x.body })),
  );

  const rows: WorkerRow[] = workers.map((w) => ({
    ...w,
    // 세션 스트림·참견이 이 값 하나로 갈린다(§4-3). 클라이언트가 `engineName`을 못 부르므로
    // (그 파일이 `node:fs`를 탄다) 서버가 여기서 한 번 적용한다 — 판정식은 여전히 하나다.
    engineName: engineName(w.engine),
    registerCmd: cronRegisterCmd(w),
    unregisterCmd: cronUnregisterCmd(w),
  }));

  // 표시만 하는 값들(편집은 범위 밖 — 4e2850eb). 해석은 resolveConfig 하나가 한다.
  const settings = [
    { key: LABEL.personas, value: config.personas, assumed: usingDefault(config, "personas") },
    { key: LABEL.protocols, value: config.protocols, assumed: usingDefault(config, "protocols") },
    { key: LABEL.inProgress, value: config.inProgress, assumed: usingDefault(config, "inProgress") },
    { key: LABEL.done, value: config.done, assumed: usingDefault(config, "done") },
    // 온톨로지도 이제 나머지 넷과 같은 표시 전용 행이다 — 편집 표면과 워크트리 경고 캡션은
    // 온톨로지 화면으로 옮겼다(§5-3 §편집 표면이 있는 화면, 티켓 c5d51522).
    { key: LABEL.ontology, value: config.ontology, assumed: usingDefault(config, "ontology") },
  ];
  // cwd는 resolveConfig가 애초에 conflicts에 넣지 않는다(갈리는 게 정상 — edc5e1a7).
  const divergent = config.conflicts;

  return (
    <div className="space-y-4">
      {/* 이른 갱신 폴(DESIGN.md §이른 갱신이 붙는 화면 §개정 3, 요구 `de0b759d`) - 5초 바닥은
          안 붙인다(§개정 2): watch 대상은 티켓 디렉터리 하나 그대로라 워커 자신의 상태(도는
          중 - 유휴 - 멈춤 - 유실)는 안 붙는다 - 다시 그려지는 계기는 물고 있는 티켓이 갈릴 때다. */}
      <EarlyRefreshPolling project={id} rev={boardRevision(project.root)} />

      <ShareCards />

      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h1 className="text-lg font-semibold">{t(locale, "shell.nav.workers")}</h1>
          {/* 상단 합계 = 아래 열의 합(§0-8 그릇). 새 컴포넌트를 만들지 않는다 — 한 줄이다.
              뒤에 붙는 수는 이 판정의 천장을 알려 준다: 토큰은 세션이 끝날 때 한 번 쓰이고
              신호로 죽은 세션은 아예 안 쓰므로 그만큼 합계가 실제보다 적다. 침묵하면 사람이
              "덜 썼다"로 읽는다(§0-8). **`끝난 뒤 반영됩니다`라고 약속하지 않는다** — 실측
              13건 중 8건이 rc 143/137로 죽어 토큰이 영영 안 온다(`4a884d8d`). */}
          {rows.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t(locale, "workers.tokenSummary.label")}{" "}
              <span className="font-mono tabular-nums text-foreground">
                {formatTokens(usage.total)}
              </span>
              {usage.unaccounted > 0 &&
                ` ${t(locale, "workers.tokenSummary.unaccountedPrefix")} ${usage.unaccounted}${t(locale, "workers.tokenSummary.unaccountedSuffix")}`}
            </p>
          )}
        </div>
        {/* CreateWorkerButton은 rows.length가 갈려도 이 자리 하나에서만 산다(요구 8803c3ba) —
            워커 0개용/1개 이상용을 따로 두면 첫 워커 생성이 성공한 순간 이 조건부 렌더링 갈래가
            바뀌어 React가 다이얼로그의 result 상태를 그대로 폐기한다. */}
        <div className="flex items-center gap-2 shrink-0">
          <ShareWorkerButton />
          {rows.length > 0 && (
            <WorkerSettingsDialog
              projectId={id}
              filePath={`${project.root}/context.sh`}
              context={common}
              cwds={rows.map((w) => w.cwd).filter((c): c is string => !!c)}
              settings={settings}
              divergent={divergent.map((c) => ({
                key: LABEL[c.key] ?? c.key,
                text: Object.entries(c.byWorker)
                  .map(([w, v]) => `${w}=${v}`)
                  .join(" · "),
              }))}
              firstWorkerName={rows[0].name}
            />
          )}
          <AddRemoteWorkerButton projectId={id} />
          <CreateWorkerButton
            projectId={id}
            firstCmd={firstWorkerCmd(project.root, undefined, locale)}
            defaultName={nextWorkerName(workers.map((w) => w.name))}
            sessionCap={sessionCap}
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="max-w-3xl space-y-4">
          <EmptyState text={t(locale, "workers.empty.text")} />
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {t(locale, "workers.empty.noWorkerBodyPrefix")} <span className="font-mono text-xs">reap</span>
              {t(locale, "workers.empty.noWorkerBodyMid")} <span className="font-mono text-xs">unassign</span>
              {t(locale, "workers.empty.noWorkerBodySuffix")}
            </p>
          </div>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="h-9">
              <TableHead className="h-9 px-3 text-xs">{t(locale, "project.list.nameHeader")}</TableHead>
              <TableHead className="h-9 px-3 text-xs">{t(locale, "boardPage.column.status")}</TableHead>
              <TableHead className="h-9 px-3 text-xs">{t(locale, "workers.table.holdingHeader")}</TableHead>
              <TableHead className="h-9 px-3 text-xs">{t(locale, "workers.table.contextHeader")}</TableHead>
              <TableHead className="h-9 px-3 text-xs">{t(locale, "workers.table.activityHeader")}</TableHead>
              <TableHead className="h-9 px-3 text-right text-xs">pid</TableHead>
              {/* pid 옆이다 — 둘 다 오른쪽 정렬 숫자라 눈이 한 번에 훑는다 */}
              <TableHead className="h-9 px-3 text-right text-xs">{t(locale, "workers.table.tokensHeader")}</TableHead>
              <TableHead className="h-9 px-3 text-right text-xs">{t(locale, "project.list.actionsHeader")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* 펼침 상태 하나를 이 본문 전체가 나눠 쓴다 — **한 번에 한 행만** 펼친다(§35 #2).
                DOM을 안 그리는 컴포넌트라 `tbody`의 자식 규칙을 깨지 않는다 */}
            <ExpandScope>
            {rows.map((w) => (
              <Fragment key={w.name}>
              <TableRow className="h-9">
                {/* §비주얼 §58 — 복구 버튼 넷의 성공이 이 셀로 초점을 옮기고 sr-only 문장 하나를
                    낭독한다. `tabIndex={-1}`이라 Tab 순서에는 새 정거장이 없다. */}
                <WorkerNameCell row={w} />
                <TableCell className="px-3 py-0">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={w.status} locale={locale} />
                    {/* `status` 배지를 대체하지 않고 나란히 뜬다(§비주얼 §57 §2) — claude가
                        eligible 0장이고 이 워커가 실제로 `idle`(락 없음)일 때만 뜬다. */}
                    {w.status === "idle" && limitUntil[w.engineName] != null && (
                      <Badge
                        variant="outline"
                        className="text-status-blocked bg-status-blocked/10 border-status-blocked/30"
                        title={t(locale, "workers.limitBadge.title")}
                      >
                        <Hourglass aria-hidden />
                        {t(locale, "workers.limitBadge.labelPrefix")} {dateTimeLabel(limitUntil[w.engineName]! * 1000)}
                      </Badge>
                    )}
                    {NOTE_KEY[w.status] && (
                      <span className="text-xs text-muted-foreground">{t(locale, NOTE_KEY[w.status]!)}</span>
                    )}
                  </div>
                </TableCell>
                {/* 해시는 자르지 않는다(§6 텍스트 잘림) */}
                <TableCell className="px-3 py-0 font-mono text-xs">
                  {w.holding ? (
                    // 해시가 파일명에서 올 수 있어 한글·공백이 섞인다 — 보드와 같이 인코딩한다
                    <Link
                      href={`/p/${id}/tickets/${encodeURIComponent(w.holding)}`}
                      className="hover:underline"
                    >
                      {w.holding}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                {/* **이 표의 첫 컨트롤 셀**(§비주얼 §35 #3) — 값이 곧 토글이고 그 아래 둘째
                    행이 이 워커의 컨텍스트 편집이다(§9, `text-foreground` 대비 처방) */}
                <TableCell className="w-px px-3 py-0">
                  <WorkerContextCell row={w} />
                </TableCell>
                {/* **이 표의 셋째 컨트롤 셀**(§4-7) — 값(마지막 한 줄)이 곧 토글이고 펼치면 같은
                    둘째 행이 이 워커의 최근 20줄을 잘림 없이 받는다. 셀에 뜨는 값은 무수정이다 */}
                <TableCell className="w-px px-3 py-0">
                  <WorkerActivityCell row={w} />
                </TableCell>
                <TableCell className="px-3 py-0 text-right font-mono text-xs tabular-nums">
                  {w.lockPid ?? <span className="text-muted-foreground">—</span>}
                </TableCell>
                {/* `stopped`·`idle`도 창 안에 쓴 것이 있으면 값이 뜬다 — 소비는 지금 상태가
                    아니라 과거의 사실이다(§0-8 그릇). **없으면 `—`가 아니라 `0`이다**: 이 창에
                    안 썼다는 것은 확인된 사실이고, `—`는 모른다는 뜻으로 읽힌다 */}
                <TableCell className="px-3 py-0 text-right font-mono text-xs tabular-nums">
                  {formatTokens(tokens[w.name] ?? 0)}
                </TableCell>
                <TableCell className="px-3 py-0">
                  <WorkerRowActions projectId={id} row={w} />
                </TableCell>
              </TableRow>
              {/* 이 워커의 둘째 행 — 경고 다섯과 펼친 컨텍스트가 한 셀에 있다(§비주얼 §35 #4).
                  경고가 하나도 없고 접혀 있으면 행 자체가 없다 — 정상 상태에 켜져 있는 경고를
                  만들지 않는다. 여기서 넘기는 둘은 서버가 그린다:

                  결함은 락을 만들지 않으므로 위 배지로는 안 보인다(§4) — 이 워커는 화면에 정상으로
                  뜨면서 티켓을 처리하지 못한다. 모양은 §4-1 `source` 줄 경고와 같은 Alert다.
                  외부 요인 실패(§0-5)도 **같은 행 같은 셀**이다(§4-4) — `TableRow`를 하나 더
                  만들면 행 경계선이 둘 사이에 그어져 같은 워커 것으로 안 읽힌다. 순서는
                  결함이 위·실패가 아래다: 사람이 할 일이 있는 쪽이 위고, 신선도 10분 창이라
                  자주 켜졌다 꺼지는 쪽을 아래 두어야 위 블록의 `CopyCommand`가 자리를 안 옮긴다. */}
              <WorkerContextRow
                projectId={id}
                row={w}
                others={rows.filter((o) => o.name !== w.name).map((o) => o.name)}
                common={commonItems}
                warnings={
                  w.defects.length > 0 || w.lastFailure ? (
                    <>
                      {w.defects.length > 0 && (
                        // role은 status다 — 이른 갱신 폴이 이 표를 다시 그리므로 alert면 재낭독 위험이다(§4-4)
                        <Alert role="status">
                          <TriangleAlert aria-hidden className="text-status-stale" />
                          <AlertTitle>
                            {w.name} — {w.defects.map((d) => defect[d.kind].title).join(" · ")}
                          </AlertTitle>
                          <AlertDescription>
                            <div className="space-y-2">
                              {w.defects.map((d) => (
                                <p key={d.kind}>
                                  <span className="font-mono text-xs break-all">{d.detail}</span>{" "}
                                  {defect[d.kind].why}
                                </p>
                              ))}
                              {/* `w.worktree`는 `missing-cwd`·`missing-link`·`shared-cwd` 중 하나라도
                                  있을 때만 온다 — `no-exec`·`no-ticket-cwd`뿐인 워커에는 워크트리와
                                  무관한 이 문단이 안 뜬다(§0-21 결정 2·3, §977419d7 결정 3 — 세 축은
                                  함께 있어도 서로 안 가린다). */}
                              {w.worktree && (
                                <p>
                                  {t(locale, "workers.defectAlert.worktreeHintPrefix")}{" "}
                                  <span className="font-mono text-xs break-all">
                                    {project.root}/worktrees/{w.name}
                                  </span>{" "}
                                  {t(locale, "workers.defectAlert.worktreeHintMid")}{" "}
                                  <span className="font-mono text-xs">TICKET_CWD</span>
                                  {t(locale, "workers.defectAlert.worktreeHintSuffix")}
                                </p>
                              )}
                              {w.worktree?.map((cmd) => (
                                <CopyCommand key={cmd} cmd={cmd} />
                              ))}
                              {/* `no-ticket-cwd`의 준비 명령(§977419d7 결정 3) — 워크트리 3단계가
                                  아니라 워커 파일에 그 한 줄만 더한다. 트리 자체는 다음 tick에
                                  게이트가 만든다(§4-14 §없는 워크트리를 게이트가 만든다). */}
                              {w.cwdFix && (
                                <>
                                  <p>
                                    {t(locale, "workers.defectAlert.cwdFixPrefix")}{" "}
                                    <span className="font-mono text-xs break-all">
                                      {`TICKET_CWD="${project.root}/worktrees/${w.name}"`}
                                    </span>{" "}
                                    {t(locale, "workers.defectAlert.cwdFixSuffix")}
                                  </p>
                                  <CopyCommand cmd={w.cwdFix} />
                                </>
                              )}
                              {/* `no-exec` 복구 버튼(§0-21 결정 3, §비주얼 §57 §1) — 사실은 위
                                  (defects map) · 조작은 아래(이 버튼)가 같은 순서다. 성공하면
                                  결함이 0개가 돼 이 `Alert` 자체가 사라진다. 나머지 결함들은
                                  버튼이 없다 — 판정 대상이 워커 파일 자신이라 추측이 0인 이
                                  결함 하나만의 예외다(§0-21 결정 3). */}
                              {w.execFix && (
                                <ExecBitFix projectId={id} name={w.name} cmd={w.execFix} />
                              )}
                            </div>
                          </AlertDescription>
                        </Alert>
                      )}
                      {w.lastFailure && (
                        // 위 결함과 아이콘·색 둘 다로 갈린다(CloudOff/blocked ↔ TriangleAlert/stale).
                        // `<CopyCommand>`를 붙이지 않는다 — 파일명은 원본을 찾을 단서지 실행할
                        // 명령이 아니고, 조작 0개가 §0-5의 결정이다(`Q2=(a)`).
                        <Alert role="status">
                          <CloudOff aria-hidden className="text-status-blocked" />
                          <AlertTitle>
                            {w.name} — {t(locale, "workers.lastFailure.title")}
                          </AlertTitle>
                          <AlertDescription>
                            {/* `<p>`가 아니라 `<div>`인 이유: `AlertDescription`이 마지막이 아닌
                                `<p>`에 `mb-4`를 건다. 이 둘은 같은 사실의 세 좌표라 붙어 있어야
                                위계가 순서·서체로 읽힌다(§4-4) */}
                            <div className="space-y-1">
                              {/* 엔진이 준 문자열 그대로. 배너와 같은 문자열·같은 서체다 */}
                              <div className="font-mono text-xs break-words">
                                {w.lastFailure.reason}
                              </div>
                              {/* 시각이 먼저인 것은 사유 안의 `resets 7:40pm`과 비교할 값이라서고,
                                  파일명이 나중인 것은 `ls`에 칠 값이라서다. 날짜는 안 붙인다 —
                                  신선도 창이 10분이라 항상 오늘이고 파일명 앞 8자가 날짜다(§4-4) */}
                              <div className="font-mono text-xs tabular-nums">
                                {w.lastFailure.at.slice(11)} · {w.lastFailure.log}
                              </div>
                            </div>
                          </AlertDescription>
                        </Alert>
                      )}
                    </>
                  ) : null
                }
              />
              </Fragment>
            ))}
            </ExpandScope>
          </TableBody>
        </Table>
      )}
      <RemoteWorkerTable projectId={id} rows={remote} />
      {(remote.length > 0 || merges.length > 0) && <MergeQueue projectId={id} items={merges} />}
    </div>
  );
}
