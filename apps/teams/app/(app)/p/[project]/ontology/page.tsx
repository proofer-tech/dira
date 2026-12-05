/** 온톨로지 `/p/<project>/ontology` — 파일트리 + 원문 에디터 (DESIGN.md §5-3 §온톨로지 빌더 §화면).
 *
 *  `protocols/page.tsx`의 판박이다 — 프로토콜 화면이 이미 «기준 디렉터리 + 파일트리 사이드바 +
 *  원문 에디터 + `?file=` URL 상태»라는 완성된 관용구라서다. **기준 디렉터리는 해석된
 *  `TICKET_ONTOLOGY`다**(`resolveConfig`, 기본값 `<큐 루트>/ontology`) — `TICKET_PROTOCOLS`와
 *  같은 재정의 길이 §5-3 §온톨로지 자리를 워커가 재정의한다로 열렸다.
 *
 *  코어 프로토콜(`readCore`)·`AGENTS.md` 인라인 배지 같은 프로토콜 전용 개념은 없다 — 온톨로지가
 *  세션 프롬프트에 싣는 것은 위치 + 검색 방법뿐인 상수 블록이고(§5-2), 본문은 항상 세션이 필요할
 *  때 직접 읽는다. */
import Link from "@/components/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ChevronRight, FileText, Network, PanelLeft, TriangleAlert } from "lucide-react";
import {
  CandidatesFeed,
  CandidatesProvider,
  FixSchemaViolationsButton,
  NewOntologyFileButton,
  OntologyEditor,
  OntologySurveyForm,
} from "@/components/ontology-ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { statusLabel } from "@/components/status-badge";
import { t, type Locale } from "@/lib/i18n";
import { buildVault } from "@/lib/markdown-wikilinks";
import type { FrontmatterCandidates } from "@/lib/markdown-frontmatter-rows";
import { fmScalar, isDiraFormat, needsMigration, nodeViewLink, parseCitations, parseTypeProperties, type OntologyMetrics } from "@/lib/ontology";
import { capGraph } from "@/lib/ontology-graph";
import { publishOntologyClassifyOp } from "@/lib/ops/ontology";
import { readMany, loadMetrics, loadObjectTitles, loadOntologyGraph } from "@/lib/ontology-load";
import { OntologyMigrationStart } from "@/components/projects-ui";
import { OntologyMap } from "@/components/ontology-map";
import { ONTOLOGY_FIX_MARKER, ONTOLOGY_MIGRATION_MARKER, listTickets, openFixTicket, statusOf, type Ticket } from "@/lib/queue";
import {
  listTree,
  nestTree,
  readTextFile,
  type NestedEntry,
  type ProtocolEntry,
  type ProtocolFile,
} from "@/lib/protocols";
import {
  getProject,
  ontologyInWorktree,
  personaNames,
  readLanguage,
  resolveConfig,
  squadNames,
  squadsDir,
  usingDefault,
} from "@/lib/projects";

// 온톨로지도 세션이 GUI 밖에서 고친다 — 프리렌더하면 빌드 시점 내용이 굳는다.
export const dynamic = "force-dynamic";

export default async function Ontology({
  params,
  searchParams,
}: {
  params: Promise<{ project: string }>;
  searchParams: Promise<{ file?: string; sidebar?: string; open?: string }>;
}) {
  const { project: id } = await params;
  const { file, sidebar, open } = await searchParams;
  const project = await getProject(id);
  if (!project) notFound();

  // `?sidebar=off`(§6 §파일트리 사이드바 둘이 접힌다) — 없거나 모르는 값이면 펼침(기본값).
  const expanded = sidebar !== "off";
  // 트리 링크가 나르는 값 — 접힌 상태가 파일 고르기를 지나 유지된다(계약).
  const sidebarQuery = expanded ? "" : "&sidebar=off";
  const locale = await readLanguage();
  const toggleLabel = expanded ? t(locale, "ontology.sidebar.collapse") : t(locale, "ontology.sidebar.expand");
  // 지금 URL에서 `sidebar`만 뒤집는다 — `?file=`은 한 개도 안 잃는다(계약).
  const toggleHref = (() => {
    const usp = new URLSearchParams();
    if (file) usp.set("file", file);
    if (expanded) usp.set("sidebar", "off");
    const qs = usp.toString();
    return `/p/${id}/ontology${qs ? `?${qs}` : ""}`;
  })();
  // §비주얼 §53 — §52 ⑦(`epic-sidebar.tsx:74-85`)과 같은 그릇, `title` 대신 툴팁(⑧).
  const toggle = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            nativeButton={false}
            className="ml-auto text-muted-foreground"
            render={<Link href={toggleHref} />}
          >
            <PanelLeft aria-hidden className="size-4" />
            <span className="sr-only">{toggleLabel}</span>
          </Button>
        }
      />
      <TooltipContent side="right">{toggleLabel}</TooltipContent>
    </Tooltip>
  );

  const nodeView = nodeViewLink(id, file, !expanded);
  const nodeViewLabel = t(locale, "ontology.sidebar.nodeView");
  const nodeViewButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            nativeButton={false}
            aria-current={nodeView.current ? "page" : undefined}
            className={`text-muted-foreground ${nodeView.current ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""}`}
            render={<Link href={nodeView.href} />}
          >
            <Network aria-hidden className="size-4" />
            <span className="sr-only">{nodeViewLabel}</span>
          </Button>
        }
      />
      <TooltipContent side="right">{nodeViewLabel}</TooltipContent>
    </Tooltip>
  );

  const config = await resolveConfig(project);
  const base = config.ontology;
  const ontologyAssumed = usingDefault(config, "ontology");
  // §5-3 §편집 표면이 있는 화면 §결정 2 — 사람이 워커 `.sh`를 손으로 고쳐 경계를 어긴 경우만
  // 뜬다(엔진은 검사하지 않는다). 종전에는 워커 화면 온톨로지 행의 캡션이었다(티켓 cd662a73) —
  // 편집 표면을 따라 이 화면으로 옮긴다(티켓 c5d51522).
  const ontologyWarn = ontologyInWorktree(project.root, base) ? t(locale, "ontology.location.inWorktree") : null;
  const tree = await listTree(base);
  const diraFormat = isDiraFormat(tree);
  // 위지윅 면의 `[[이름]]` -> 링크(§비주얼 §10 §위키링크) - 트리 이름만 쓰므로 본문을 안 읽는다.
  const vault = buildVault(tree, (rel) => `/p/${id}/ontology?file=${encodeURIComponent(rel)}`);

  // P603 결정 1 - 첫 화면은 머리 - 트리 - 고른 파일 편집기만 기다린다. 큐 전체 읽기(listTickets)는
  // 뒤따르는 구간 셋(위반 - 가져오기 - 후보)이 같이 쓰므로 한 번만 시작한다.
  let ticketsOnce: Promise<Ticket[]> | null = null;
  const getTickets = () => (ticketsOnce ??= listTickets(project.root, config));

  // `file`은 사용자 입력이다 - 서버에서 기준 디렉터리 안인지 확인한다. 밖이면 404가 아니라
  // 거부 사유를 그대로 보여준다(§6 에러 3요소).
  let selected: ProtocolFile | null = null;
  let rejected: string | null = null;
  if (file) {
    try {
      selected = await readTextFile(base, file);
    } catch (e) {
      rejected = (e as Error).message;
    }
  }

  const mapShows = !file && tree.some((e) => !e.isDir && e.rel.endsWith(".md"));
  const treeProps = { tree, projectId: id, selectedRel: selected?.rel, sidebarQuery, openRel: open };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold">{t(locale, "shell.nav.ontology")}</h1>
          {/* 값을 정하는 자리가 아니라 지금 보는 폴더를 알려 주는 줄이다 — 칸은 설정 > 프로젝트
              노드로 옮겼다(§온톨로지 화면의 설정성 표면 셋이 설정 다이얼로그로 간다 결정 1). */}
          <div className="font-mono text-xs break-all text-muted-foreground">
            {base}
            {ontologyAssumed && <span className="ml-2 font-sans">{t(locale, "ontology.usingDefault")}</span>}
            {ontologyWarn && (
              <span className="ml-2 inline-flex items-center gap-1 font-sans text-status-stale">
                <TriangleAlert aria-hidden className="size-3.5" />
                {ontologyWarn}
              </span>
            )}
          </div>
        </div>
        {tree.length > 0 && <NewOntologyFileButton projectId={id} />}
      </div>

      {tree.length > 0 && diraFormat && (
        <Suspense fallback={null}>
          <ViolationsSection base={base} tree={tree} projectId={id} locale={locale} getTickets={getTickets} />
        </Suspense>
      )}

      {needsMigration(tree) && (
        <Alert>
          <TriangleAlert aria-hidden className="text-status-stale" />
          <AlertTitle>{t(locale, "ontology.notDira.title")}</AlertTitle>
          <AlertDescription>
            <p>{t(locale, "ontology.notDira.body")}</p>
            <div className="mt-2">
              <Suspense fallback={null}>
                <MigrationStart projectId={id} locale={locale} getTickets={getTickets} />
              </Suspense>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {tree.length === 0 && (
        // §5-3 §생성 — 온톨로지 없이 도는 프로젝트가 정상이다: 여기서 디렉터리를 만들지 않는다.
        // 설문은 **선택**이다 — 건너뛰고 `직접 만들기`로 빈 파일을 열 수도 있다.
        <div className="max-w-2xl space-y-6">
          <div className="space-y-1">
            <h2 className="text-sm font-medium">{t(locale, "ontology.empty.heading")}</h2>
            <p className="text-sm text-muted-foreground">
              {t(locale, "ontology.empty.bodyPrefix")} <span className="font-mono text-xs">tick.sh</span>
              {t(locale, "ontology.empty.bodyMiddle")}{" "}
              <span className="font-mono text-xs">ontology/</span>
              {t(locale, "ontology.empty.bodySuffix")}
            </p>
          </div>
          <OntologySurveyForm projectId={id} />
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{t(locale, "ontology.empty.skipHint")}</span>
            <NewOntologyFileButton projectId={id} variant="outline" />
          </div>
        </div>
      )}

      {tree.length > 0 && (
        // §비주얼 §34 ① — 이 행 자신이 `SidebarProvider`다(`Sidebar`가 `collapsible="none"`에서도
        // `useSidebar()`를 무조건 부른다). `min-h-0`이 기본 `min-h-svh`를 덮는다.
        <SidebarProvider className="min-h-0 flex-col gap-6 lg:flex-row">
          <Sidebar
            collapsible="none"
            role="navigation"
            aria-label={t(locale, "ontology.sidebar.ariaLabel")}
            className={`w-full shrink-0 rounded-lg border bg-surface ${expanded ? "lg:w-80" : "lg:w-10"}`}
          >
            <SidebarContent className="py-2">
              <SidebarGroup className="p-0">
                {/* 머리 행 — 접힘·펼침 공통(§비주얼 §53). 낱말은 원래 0개라 접혀도 잃을 게 없다. */}
                <div className={expanded ? "flex h-6 items-center px-2" : "flex flex-col items-end gap-1 pr-2"}>
                  {nodeViewButton}
                  {toggle}
                </div>
                {expanded && (
                  <SidebarMenu className="gap-0.5">
                    <Suspense fallback={<TreeRows {...treeProps} titles={new Map()} />}>
                      <TitledTreeRows {...treeProps} base={base} />
                    </Suspense>
                  </SidebarMenu>
                )}
              </SidebarGroup>
            </SidebarContent>
          </Sidebar>

          <div className="min-w-0 grow">
            {rejected ? (
              <Alert variant="destructive">
                <TriangleAlert aria-hidden />
                <AlertTitle>{t(locale, "ontology.rejected.title")}</AlertTitle>
                <AlertDescription>
                  <span className="font-mono text-xs break-all">{rejected}</span>
                </AlertDescription>
              </Alert>
            ) : !selected && mapShows ? (
              <Suspense fallback={<Skeleton className="h-[28rem] w-full lg:h-[max(24rem,calc(100dvh-11.5rem))]" />}>
                <MapSection base={base} tree={tree} projectId={id} sidebarOff={!expanded} locale={locale} project={project} config={config} />
              </Suspense>
            ) : !selected ? (
              <p className="text-sm text-muted-foreground">
                {expanded ? t(locale, "ontology.picker.expanded") : t(locale, "ontology.picker.collapsed")}
              </p>
            ) : selected.text === null ? (
              <Alert>
                <TriangleAlert aria-hidden className="text-status-stale" />
                <AlertTitle>
                  <span className="font-mono break-all">{selected.rel}</span>
                </AlertTitle>
                <AlertDescription>{selected.reason}</AlertDescription>
              </Alert>
            ) : (
              <CandidatesProvider>
                {selected.rel.startsWith("objects/") && (
                  <ObjectHead
                    rel={selected.rel}
                    text={selected.text}
                    title={fmScalar(selected.text, "title") || undefined}
                    vault={vault}
                    base={base}
                    locale={locale}
                  />
                )}
              <OntologyEditor
                key={selected.rel}
                projectId={id}
                rel={selected.rel}
                initial={selected.text}
                initialMtimeMs={selected.mtimeMs}
                vault={vault}
              />
              <Suspense fallback={null}>
                <CandidatesLoader base={base} tree={tree} vault={vault} project={project} config={config} getTickets={getTickets} />
              </Suspense>
              </CandidatesProvider>
            )}
          </div>
        </SidebarProvider>
      )}
    </div>
  );
}

/** 뒤따르는 구간은 첫 화면(shell)이 나간 뒤에 읽기를 시작한다 - 큐 읽기의 동기 구간이 이벤트 루프를 잡으면 shell 전송이
 *  그만큼 늦어진다(팀 프루퍼 실측: 이 한 줄 없이 첫 글자 21초). */
const afterShell = () => new Promise<void>((r) => setTimeout(r, 50));

/** 트리 줄 묶음 - `titles`가 비면 파일 이름이 나온다(P603 결정 1의 기다리는 동안 자리). */
function TreeRows({
  tree,
  projectId,
  selectedRel,
  sidebarQuery,
  openRel,
  titles,
}: {
  tree: ProtocolEntry[];
  projectId: string;
  selectedRel: string | undefined;
  sidebarQuery: string;
  openRel: string | undefined;
  titles: Map<string, string>;
}) {
  return (
    <>
      {nestTree(tree, selectedRel, openRel).map((e) => (
        <TreeRow key={e.rel} entry={e} projectId={projectId} selectedRel={selectedRel} sidebarQuery={sidebarQuery} titles={titles} />
      ))}
    </>
  );
}

async function TitledTreeRows({ base, ...rest }: { base: string; tree: ProtocolEntry[]; projectId: string; selectedRel: string | undefined; sidebarQuery: string; openRel: string | undefined }) {
  await afterShell();
  const titles = await loadObjectTitles(base, rest.tree).catch(() => new Map<string, string>());
  return <TreeRows {...rest} titles={titles} />;
}

/** 스키마 위반 경보(P603 결정 1) - 위반이 없으면 아무것도 안 그린다. */
async function ViolationsSection({
  base,
  tree,
  projectId,
  locale,
  getTickets,
}: {
  base: string;
  tree: ProtocolEntry[];
  projectId: string;
  locale: Locale;
  getTickets: () => Promise<Ticket[]>;
}) {
  await afterShell();
  const metrics = await loadMetrics(base, tree, locale);
  if (metrics.schemaViolations.length === 0) return null;
  // 판정(openFixTicket)은 `문제해결` 액션과 같은 함수다 - 갈리면 화면이 거짓말을 한다(§P230).
  const fixTicket = openFixTicket(await getTickets(), ONTOLOGY_FIX_MARKER);
  return <OntologyViolationsAlert metrics={metrics} projectId={projectId} fixTicket={fixTicket} locale={locale} />;
}

async function MigrationStart({ projectId, locale, getTickets }: { projectId: string; locale: Locale; getTickets: () => Promise<Ticket[]> }) {
  const migrationTicket = openFixTicket(await getTickets(), ONTOLOGY_MIGRATION_MARKER);
  return (
    <OntologyMigrationStart
      projectId={projectId}
      ticket={
        migrationTicket
          ? { stem: migrationTicket.stem, hash: migrationTicket.hash, status: statusLabel(statusOf(migrationTicket), locale) }
          : null
      }
    />
  );
}

/** 프론트매터 행 편집기 후보(DESIGN.md §프론트매터 행 편집기 결정 8) - 편집기가 선 뒤에 붙는다(P603). */
async function CandidatesLoader({
  base,
  tree,
  vault,
  project,
  config,
  getTickets,
}: {
  base: string;
  tree: ProtocolEntry[];
  vault: Record<string, string>;
  project: NonNullable<Awaited<ReturnType<typeof getProject>>>;
  config: Awaited<ReturnType<typeof resolveConfig>>;
  getTickets: () => Promise<Ticket[]>;
}) {
  await afterShell();
  const basename = (rel: string) => rel.split("/").at(-1) ?? rel;
  const typeFileEntries = tree.filter((e) => !e.isDir && e.rel.startsWith("_ontology/object-types/") && e.rel.endsWith(".md"));
  const linkTypeEntries = tree.filter((e) => !e.isDir && e.rel.startsWith("_ontology/link-types/") && e.rel.endsWith(".md"));
  const [tickets, { texts }] = await Promise.all([getTickets(), readMany(typeFileEntries.map((e) => e.rel), async (rel) => (await readTextFile(base, rel)).text ?? "")]);
  const [personas, squads] = await Promise.all([personaNames(config.personas, tickets), squadNames(squadsDir(project))]);
  const candidates: FrontmatterCandidates = {
    objectTypes: typeFileEntries.map((e) => basename(e.rel).replace(/\.md$/, "")),
    linkTypes: linkTypeEntries.map((e) => basename(e.rel).replace(/\.md$/, "")),
    objectNames: Object.keys(vault),
    personas,
    squads,
    ticketHashes: tickets.map((t) => t.hash),
    typeProps: parseTypeProperties(typeFileEntries.map((e) => ({ rel: e.rel, text: texts.get(e.rel) ?? "" }))),
  };
  return <CandidatesFeed candidates={candidates} />;
}

/** 지식 지도(P473) - 읽기에 예산 10초(P603 결정 3). 다 못 읽었으면 지도 위에 안내 한 줄을 둔다. */
async function MapSection({
  base,
  tree,
  projectId,
  sidebarOff,
  locale,
  project,
  config,
}: {
  base: string;
  tree: ProtocolEntry[];
  projectId: string;
  sidebarOff: boolean;
  locale: Locale;
  project: NonNullable<Awaited<ReturnType<typeof getProject>>>;
  config: Awaited<ReturnType<typeof resolveConfig>>;
}) {
  await afterShell();
  // 조립이 실패하면 종전 한 줄로 돌아간다.
  const loaded = await loadOntologyGraph(base, tree).catch(() => null);
  if (!loaded) {
    return <p className="text-sm text-muted-foreground">{sidebarOff ? t(locale, "ontology.picker.collapsed") : t(locale, "ontology.picker.expanded")}</p>;
  }
  // 미분류 노트가 있으면 분류 티켓을 한 장 낸다(§P612 결정 3). 다 못 읽은 지도로는 판정하지 않는다.
  if (loaded.read === loaded.total) {
    const uncategorized = loaded.graph.nodes.filter((n) => n.kind === "note" && n.category === undefined).map((n) => n.file);
    await publishOntologyClassifyOp({ project, config, locale }, tree, uncategorized);
  }
  const capped = capGraph(loaded.graph);
  return (
    <div className="space-y-2">
      {loaded.read < loaded.total && (
        <p className="text-xs text-muted-foreground">
          {t(locale, "ontology.map.partial").replace("{n}", String(loaded.total)).replace("{m}", String(loaded.read))}
        </p>
      )}
      <OntologyMap graph={capped.graph} total={capped.total} projectId={projectId} sidebarOff={sidebarOff} />
    </div>
  );
}

/** 객체 화면 머리(O6-O7) - `title`(없으면 이름)과, `property`가 붙은 `인용한다` 대상의 그 속성 값. */
async function ObjectHead({
  rel,
  text,
  title,
  vault,
  base,
  locale,
}: {
  rel: string;
  text: string;
  title: string | undefined;
  vault: Record<string, string>;
  base: string;
  locale: Locale;
}) {
  const name = rel.split("/").pop()!.replace(/\.md$/, "");
  const cites = await Promise.all(
    parseCitations(text).map(async ({ target, property }) => {
      const href = vault[target.replace(/\.md$/, "")];
      const targetRel = href ? decodeURIComponent(href.split("file=")[1] ?? "") : "";
      const targetText = targetRel ? ((await readTextFile(base, targetRel).catch(() => null))?.text ?? "") : "";
      return { target, property, value: fmScalar(targetText, property) };
    }),
  );
  return (
    <div className="mb-3 space-y-1">
      <h2 className="text-base font-semibold">{title ?? name}</h2>
      {title && <div className="font-mono text-xs text-muted-foreground">{name}</div>}
      {cites.length > 0 && (
        <ul className="text-xs text-muted-foreground" aria-label={t(locale, "ontology.object.cites")}>
          {cites.map((c, i) => (
            <li key={i}>
              {c.target} . {c.property}: {c.value ?? t(locale, "ontology.object.noValue")}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 트리 줄 클래스 — `protocols/page.tsx`의 `ROW`와 같은 값. 근거는 그 파일 주석에 있다
 *  (§34 판정표의 `안 바꾸는 값`들: `h-auto min-h-8` · `py-1` · `gap-1.5` · 아이콘 `size-3.5` ·
 *  파일명 줄바꿈). 두 화면이 같은 트리 관용구를 쓰므로 값도 같다. */
const LAZY_ROWS = 300;
const countRows = (e: NestedEntry): number => e.children.reduce((n, c) => n + 1 + countRows(c), 0);

const ROW = "h-auto min-h-8 gap-1.5 py-1 [&_svg]:size-3.5 [&>span:last-child]:whitespace-normal";

/** 트리 줄 하나(디렉터리는 자기 아래를 재귀 - §비주얼 §54 §조립). 상태는 `<details>` 자신이
 *  든다 - 새 클라이언트 상태 0. `nestTree`가 `open`을 이미 정해 놨으니 여기는 그리기만 한다. */
function TreeRow({
  entry: e,
  projectId,
  selectedRel,
  sidebarQuery,
  titles,
}: {
  titles: Map<string, string>;
  entry: NestedEntry;
  projectId: string;
  selectedRel: string | undefined;
  sidebarQuery: string;
}) {
  const style = { paddingLeft: `${e.depth * 0.75 + 0.5}rem` };

  if (!e.isDir) {
    return (
      <SidebarMenuItem key={e.rel}>
        <SidebarMenuButton
          size="sm"
          className={ROW}
          isActive={e.rel === selectedRel}
          aria-current={e.rel === selectedRel ? "page" : undefined}
          render={<Link href={`/p/${projectId}/ontology?file=${encodeURIComponent(e.rel)}${sidebarQuery}`} />}
          style={style}
        >
          <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-mono break-all">{titles.get(e.rel) ?? e.name}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  // P603: 접힌 큰 디렉터리는 자식을 그리지 않는다(팀 프루퍼 5만 줄 트리가 첫 글자를 17초 늦췄다).
  // 링크를 누르면 그 디렉터리만 열린 채 다시 그린다. ponytail: 한 디렉터리씩만 연다 - 여러 개면 `open` 배열.
  const size = countRows(e);
  if (!e.open && size > LAZY_ROWS) {
    const qs = `${selectedRel ? `file=${encodeURIComponent(selectedRel)}&` : ""}open=${encodeURIComponent(e.rel)}${sidebarQuery}`;
    return (
      <SidebarMenuItem key={e.rel}>
        <SidebarMenuButton
          size="sm"
          className={`${ROW} text-muted-foreground`}
          style={style}
          render={<Link href={`/p/${projectId}/ontology?${qs}`} />}
        >
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
          <span className="font-mono break-all">{e.name}</span>
          <span className="ml-auto text-xs tabular-nums">{size.toLocaleString()}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem key={e.rel}>
      <details open={e.open} className="open:[&>summary>svg:first-child]:rotate-90">
        <SidebarMenuButton
          size="sm"
          className={`${ROW} cursor-pointer list-none [&::-webkit-details-marker]:hidden text-muted-foreground`}
          style={style}
          render={<summary />}
        >
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
          <span className="font-mono break-all">{e.name}</span>
        </SidebarMenuButton>
        <SidebarMenu className="gap-0.5">
          {e.children.map((c) => (
            <TreeRow key={c.rel} entry={c} projectId={projectId} selectedRel={selectedRel} sidebarQuery={sidebarQuery} titles={titles} />
          ))}
        </SidebarMenu>
      </details>
    </SidebarMenuItem>
  );
}

/** DESIGN.md §온톨로지 화면의 설정성 표면 셋이 설정 다이얼로그로 간다 결정 1 — 지표 12칸
 *  그리드는 설정 > 프로젝트 노드로 옮겨 갔다(`components/projects-ui.tsx`의
 *  `OntologyMetricsField`). 이 화면에 남는 것은 통계가 아니라 경보인 이 카드 하나뿐이다 —
 *  판정은 여전히 `lib/ontology.ts`가 다 하고 여기는 표시만 한다. */
function OntologyViolationsAlert({
  metrics: m,
  projectId,
  fixTicket,
  locale,
}: {
  metrics: OntologyMetrics;
  projectId: string;
  fixTicket: Ticket | null;
  locale: Locale;
}) {
  const count = t(locale, "ontology.unit.count");
  return (
    <Alert variant="destructive">
      <TriangleAlert aria-hidden />
      <AlertTitle>
        {t(locale, "ontology.metrics.violationsPrefix")} {m.schemaViolations.length}
        {count}
      </AlertTitle>
      <AlertDescription>
        <ul className="mt-1 space-y-1 font-mono text-xs">
          {m.schemaViolations.slice(0, 10).map((v, i) => (
            <li key={i} className="break-all">
              {v}
            </li>
          ))}
        </ul>
        {m.schemaViolations.length > 10 && (
          <p className="mt-1 text-xs">
            {t(locale, "ontology.metrics.moreCountPrefix")} {m.schemaViolations.length - 10}
            {count}
          </p>
        )}
        {fixTicket ? (
          <p className="mt-2 text-xs">
            <Link href={`/p/${projectId}/tickets/${fixTicket.stem}`} className="underline underline-offset-2">
              {t(locale, "ontology.metrics.fixTicketPrefix")} {fixTicket.stem} {statusLabel(statusOf(fixTicket), locale)}
            </Link>
          </p>
        ) : (
          <FixSchemaViolationsButton projectId={projectId} />
        )}
      </AlertDescription>
    </Alert>
  );
}
