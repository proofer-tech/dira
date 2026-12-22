/** P631 결정 1 - 6: 홈 대화 칸 오른쪽의 드로어. 대화 몸통 두 벌(`HomeUI` 스레드와 `PaneChat`)이 이 그릇으로 몸통을 감싼다.
 *  `보드` 탭은 P631-4다: 이 대화가 다룬 티켓을 지금 상태의 세 무리로 놓는다. */
"use client";
import Link from "@/components/link";
import { ListChecks, PanelRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { readBoardCardMeta, readConversationLogAction, refreshRefs } from "@/app/(app)/p/[project]/home/actions";
import { useLocale, useT } from "@/components/language-provider";
import { isTyping } from "@/components/keymap-provider";
import { DRAWER_COMBO, formatCombo } from "@/lib/keymap";
import { BoardCard } from "@/components/board-card";
import { PersonaBadge, SquadBadge } from "@/components/persona-badge";
import { TicketCard } from "@/components/queue-ref";
import { kindLabel } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ConversationLog, LogItem, LogTicket } from "@/lib/conversation-log";
import type { RefIndex } from "@/lib/markdown-refs";
import { cn } from "@/lib/utils";

const DRAWER_W = 340;
const OVERLAY_BELOW = 760;
type Tab = "log" | "board";
const storeKey = (id: string) => `dira-drawer:${id}`;
const EMPTY: ConversationLog = { startedAt: null, questions: 0, context: null, items: [], self: [], plan: {}, tickets: [], order: [] };

/** P638 결정 4: 저장값이 없거나 깨졌으면 열림이다. 겹침 모드(760 px 미만)에서는 닫힘이다. */
function readStore(id: string, narrow: boolean): { open: boolean; tab: Tab } {
  const fresh = { open: !narrow, tab: "log" as Tab };
  try {
    const raw = localStorage.getItem(storeKey(id));
    if (raw === null) return fresh;
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return fresh;
    return { open: v.open === true, tab: v.tab === "board" ? "board" : "log" };
  } catch {
    return fresh;
  }
}

/** 시각 칩 클릭이 가는 곳 - 그 줄이 없으면 앞에 있는 가장 가까운 그려진 줄이다. 1.5초 강조한다. */
export function jumpToTurn(root: HTMLElement | null, order: string[], key: string) {
  if (!root) return;
  const rendered = new Map<string, HTMLElement>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-turn-key]")) rendered.set(el.dataset.turnKey!, el);
  const at = order.indexOf(key);
  let el = rendered.get(key);
  for (let i = at - 1; !el && i >= 0; i--) el = rendered.get(order[i]);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  el.classList.add("bg-primary/15", "rounded-md");
  setTimeout(() => el.classList.remove("bg-primary/15", "rounded-md"), 1500);
}

const hm = (iso: string, withDay: boolean, loc: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit", hour12: false });
  return withDay ? `${d.toLocaleDateString(loc, { month: "numeric", day: "numeric" })} ${time}` : time;
};
const spanLabel = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function ConversationDrawer({
  project,
  sessionId,
  running,
  hotkey = false,
  children,
}: {
  project: string;
  sessionId: string | null;
  running: boolean;
  /** P638 결정 1: 초점 칸의 드로어만 true로 켠다 - `\` 키가 이 드로어를 여닫는다. */
  hotkey?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const frame = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<{ open: boolean; tab: Tab }>({ open: false, tab: "log" });
  const [narrow, setNarrow] = useState(false);
  const [log, setLog] = useState<ConversationLog>(EMPTY);
  const [refs, setRefs] = useState<RefIndex>({ tickets: {}, epics: {} });
  // 첫 `refreshRefs` 응답 전의 빈 `refs`는 "파일 없음"이 아니다(P640 결정 9)
  const [refsReady, setRefsReady] = useState(false);
  const live = useRef(sessionId);
  useEffect(() => {
    live.current = sessionId;
  }, [sessionId]);
  const [meta, setMeta] = useState<Record<string, { priority: number; kind: string }>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());

  // 대화가 바뀌면 그 대화의 저장값을 읽는다(결정 1). SSR과 맞추려고 마운트 뒤에 읽는다.
  useEffect(() => {
    const w = frame.current?.clientWidth ?? OVERLAY_BELOW;
    setSt(sessionId ? readStore(sessionId, w < OVERLAY_BELOW) : { open: false, tab: "log" });
    setLog(EMPTY);
    setRefs({ tickets: {}, epics: {} });
    setRefsReady(false);
  }, [sessionId]);
  const set = (next: { open: boolean; tab: Tab }) => {
    setSt(next);
    if (sessionId) localStorage.setItem(storeKey(sessionId), JSON.stringify(next));
  };

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < OVERLAY_BELOW));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const load = useCallback(async () => {
    if (!sessionId) return;
    const l = await readConversationLogAction(project, sessionId);
    if (live.current !== sessionId) return;
    setLog(l);
    const hashes = [...new Set([...l.self.map((x) => x.hash), ...l.items.flatMap((i) => (i.hash ? [i.hash] : [])), ...l.tickets.map((x) => x.hash)])];
    const r = hashes.length ? await refreshRefs(project, { tickets: hashes, epics: [] }) : { tickets: {}, epics: {} };
    if (live.current !== sessionId) return;
    setRefs(r);
    setRefsReady(true);
    const mh = [...l.self.map((x) => x.hash), ...l.tickets.map((x) => x.hash)];
    const m = mh.length ? await readBoardCardMeta(project, mh) : {};
    if (live.current === sessionId) setMeta(m);
  }, [project, sessionId]);
  // 도는 중 2초, 멈추면 한 번(결정 2). 닫힌 동안은 읽지 않는다.
  // 워커 세션은 `running`이 항상 false다(앱 프로세스의 답변 항목만 본다) - 티켓 파일의 계획 체크가 늘어나는 것을
  // 따라가야 하므로 `log.self`가 있으면 계속 읽는다(P640-4).
  const polling = running || log.self.length > 0;
  useEffect(() => {
    if (!st.open || !sessionId) return;
    let live = true;
    const go = () => live && void load();
    go();
    if (!polling) return () => void (live = false);
    const timer = setInterval(go, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [st.open, sessionId, polling, load]);
  useEffect(() => {
    if (!st.open || !running) return;
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [st.open, running]);
  useEffect(() => {
    if (!st.open || !narrow) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && set({ ...st, open: false });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- set은 st와 sessionId만 읽는다
  }, [st, narrow, sessionId]);

  // P638 결정 1 - 2: `\`로 여닫는다. 글 쓰는 중, 조합자, 화면 위에 뜬 다이얼로그 - 팔레트가 있으면 듣지 않는다.
  useEffect(() => {
    if (!hotkey || !sessionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== DRAWER_COMBO || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (isTyping(e.target) || document.querySelector('[role="dialog"], [role="alertdialog"], [cmdk-root]')) return;
      e.preventDefault();
      set({ ...st, open: !st.open });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- set은 st와 sessionId만 읽는다
  }, [hotkey, st, sessionId]);

  const loc = locale === "en" ? "en-US" : "ko-KR";
  const jump = (key: string) => jumpToTurn(frame.current, log.order, key);
  const firstDay = log.startedAt ? new Date(log.startedAt).toDateString() : "";
  const ctx = log.context;
  const pct = ctx ? Math.round((ctx.used / ctx.window) * 100) : 0;

  const badgeText = (i: LogItem) => {
    if (i.badge === "status") return t(i.state === "wip" ? "home.drawer.toWip" : i.state === "done" ? "home.drawer.toDone" : "home.drawer.toTodo");
    if (i.badge === "done" || i.badge === "doing") return t(i.badge === "done" ? "home.drawer.plan.done" : "home.drawer.plan.doing");
    const base = t(i.badge === "create" ? "home.drawer.create" : i.badge === "delete" ? "home.drawer.delete" : "home.drawer.edit");
    return i.count > 1 ? `${base} x${i.count}` : base;
  };

  const row = (i: LogItem) => {
    const ref = i.hash ? refs.tickets[i.hash] : undefined;
    const href =
      (i.kind === "ticket" || i.kind === "plan") && ref ? ref.href : i.kind === "ontology" && i.path && i.badge !== "delete" ? `/p/${project}/ontology?file=${encodeURIComponent(i.path)}` : null;
    const label = (
      <>
        {i.kind === "plan" ? <ListChecks aria-hidden className="mr-1 inline size-3.5 align-text-bottom" /> : null}
        {i.badge ? <span className="mr-1 rounded-sm bg-muted px-1 text-xs">{badgeText(i)}</span> : null}
        <span className="break-words">{i.summary}</span>
      </>
    );
    const body = href ? (
      <Link href={href} className="min-w-0 flex-1 text-sm hover:underline">
        {label}
      </Link>
    ) : (
      <button type="button" className="min-w-0 flex-1 text-left text-sm hover:underline" onClick={() => jump(i.key)}>
        {label}
      </button>
    );
    const card =
      i.kind === "ticket" ? (
        ref ? (
          <TicketCard value={ref} locale={locale} />
        ) : (
          <p className="text-sm">
            <span className="font-mono text-xs">{i.hash}</span> {t(refsReady ? "home.drawer.gone" : "home.drawer.loading")}
          </p>
        )
      ) : i.kind === "plan" && i.span ? (
        <>
          <p className="text-xs text-muted-foreground">{t("home.drawer.kind.plan")}</p>
          <p className="text-sm break-words">{i.summary}</p>
          <p className="font-mono text-xs text-muted-foreground">
            {i.span.start ? hm(i.span.start, true, loc) : "-"} - {i.span.end ? hm(i.span.end, true, loc) : "-"}
            {i.span.start && i.span.end ? ` (${spanLabel(new Date(i.span.end).getTime() - new Date(i.span.start).getTime())})` : ""}
          </p>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t(`home.drawer.kind.${i.kind}`)}</p>
          <p className="text-sm break-words">{i.summary}</p>
        </>
      );
    return (
      <li key={i.keys[0]} className="relative flex gap-2 pb-3 pl-4 before:absolute before:bottom-0 before:left-[3px] before:top-2 before:w-px before:bg-border">
        <span aria-hidden className="absolute left-0 top-2 size-[7px] rounded-full bg-muted-foreground" />
        <HoverCard>
          <HoverCardTrigger render={<div className="flex min-w-0 flex-1" />}>{body}</HoverCardTrigger>
          <HoverCardContent className="space-y-1">{card}</HoverCardContent>
        </HoverCard>
        <button
          type="button"
          title={t("home.drawer.jump")}
          className="shrink-0 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => jump(i.key)}
        >
          {hm(i.ts, new Date(i.ts).toDateString() !== firstDay, loc)}
        </button>
      </li>
    );
  };

  /** `보드` 탭 한 장. 무리는 지금 파일 상태(`refs`)가 정하고, 파일이 없으면 카드를 못 그려 뺀다(결정 7). */
  const boardCard = (tk: LogTicket) => {
    const ref = refs.tickets[tk.hash];
    if (!ref) return null;
    const m = meta[tk.hash];
    const open = expanded.has(tk.hash);
    const shown = open ? tk.mentions.length : 5;
    const from = Math.max(0, tk.mentions.length - shown);
    return (
      <li key={tk.hash}>
        <BoardCard
          stem={ref.stem}
          hash={tk.hash}
          href={ref.href}
          title={ref.title}
          titleNode={ref.title}
          priority={m?.priority ?? 3}
          locale={locale}
          draggable={false}
          autopilotFailed={false}
          kindText={m?.kind ? kindLabel(m.kind, locale) : "-"}
          assignee={
            ref.assignee.name ? (
              ref.assignee.squad ? <SquadBadge name={ref.assignee.name} /> : <PersonaBadge name={ref.assignee.name} state={ref.state} />
            ) : (
              "-"
            )
          }
          footer={
            tk.mentions.length ? (
              <div className="relative z-10 -mx-4 -mb-2 flex flex-wrap items-center gap-1 border-t px-4 pt-2">
                <span className="text-xs text-muted-foreground">{t("home.drawer.board.mentions")}</span>
                {from > 0 ? (
                  <button
                    type="button"
                    className="rounded-sm bg-muted px-1 text-xs hover:underline"
                    onClick={() => setExpanded(new Set(expanded).add(tk.hash))}
                  >
                    +{from}
                  </button>
                ) : null}
                {tk.mentions.slice(from).map((key, i) => (
                  <button
                    key={key}
                    type="button"
                    title={t("home.drawer.jump")}
                    className="rounded-sm bg-muted px-1 font-mono text-xs hover:underline"
                    onClick={() => jump(key)}
                  >
                    {hm(tk.mentionTs[from + i], new Date(tk.mentionTs[from + i]).toDateString() !== firstDay, loc)}
                  </button>
                ))}
              </div>
            ) : null
          }
        />
      </li>
    );
  };
  const groups = (["todo", "wip", "done"] as const).map((g) => ({
    g,
    cards: log.tickets.filter((x) => refs.tickets[x.hash] && (refs.tickets[x.hash].state === "open" ? "todo" : refs.tickets[x.hash].state) === g),
  }));

  /** P640 결정 2: 워커 세션이면 탭 줄 위에 이 대화의 티켓 한 장. 파일이 없으면 해시와 `지워짐`만 보인다(결정 6). */
  const selfCardOf = (hash: string) => {
    const plan = log.plan[hash] ?? [];
    const ref = refs.tickets[hash];
    const m = meta[hash];
    // `planProgress`와 같은 판정(취소 제외, 전부 취소면 줄 없음) - queue.ts는 node:fs라 클라이언트에서 못 부른다
    const total = plan.filter((p) => p.state !== "cancelled").length;
    const pr = total ? { done: plan.filter((p) => p.state === "done").length, total } : null;
    const state = ref ? (ref.state === "open" ? "todo" : ref.state) : null;
    return (
      <div key={hash} data-self-ticket>
        {ref ? (
          <BoardCard
            stem={ref.stem}
            hash={hash}
            href={ref.href}
            title={ref.title}
            titleNode={ref.title}
            priority={m?.priority ?? 3}
            locale={locale}
            draggable={false}
            autopilotFailed={false}
            statusBadge={<span className="rounded-sm bg-muted px-1 text-xs">{t(`home.drawer.board.${state}`)}</span>}
            kindText={m?.kind ? kindLabel(m.kind, locale) : "-"}
            assignee={
              ref.assignee.name ? (
                ref.assignee.squad ? <SquadBadge name={ref.assignee.name} /> : <PersonaBadge name={ref.assignee.name} state={ref.state} />
              ) : (
                "-"
              )
            }
            footer={
              pr ? (
                <div className="relative -mx-4 -mb-2 border-t px-4 pt-2">
                  <div className="absolute -top-px left-0 h-px bg-primary" style={{ width: `${(pr.done / pr.total) * 100}%` }} />
                  <div className="h-3.5 text-2xs text-muted-foreground">
                    {t("home.drawer.plan")} {pr.done}/{pr.total}
                  </div>
                </div>
              ) : null
            }
          />
        ) : (
          <p className="text-sm">
            <span className="font-mono text-xs">{hash}</span> {t(refsReady ? "home.drawer.gone" : "home.drawer.loading")}
          </p>
        )}
      </div>
    );
  };
  /** P640 결정 8: 티켓이 여럿이면 카드가 최신순으로 쌓이고 머리글은 하나다. 둘을 넘으면 이 영역 안에서 스크롤한다. */
  const selfCard = log.self.length ? (
    <div className={cn("shrink-0 border-b px-3 py-2", log.self.length > 1 && "max-h-[22rem] overflow-y-auto")}>
      <p className="mb-1 text-xs text-muted-foreground">{t("home.drawer.selfHead")}</p>
      <div className="flex flex-col gap-2">{log.self.map((x) => selfCardOf(x.hash))}</div>
    </div>
  ) : null;

  const drawer = (
    <aside
      data-conversation-drawer
      aria-label={t("home.drawer.tab.log")}
      className={cn(
        "flex min-h-0 shrink-0 flex-col border-l bg-background",
        narrow ? "absolute inset-y-0 right-0 z-30 shadow-lg" : "",
      )}
      style={{ width: DRAWER_W }}
    >
      {selfCard}
      <Tabs value={st.tab} onValueChange={(v) => set({ ...st, tab: v === "board" ? "board" : "log" })} className="min-h-0 flex-1">
        <div className="flex items-center gap-2 px-3 pt-2">
          <TabsList>
            <TabsTrigger value="log">{t("home.drawer.tab.log")}</TabsTrigger>
            <TabsTrigger value="board">{t("home.drawer.tab.board")}</TabsTrigger>
          </TabsList>
          {narrow ? (
            <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label={t("home.drawer.close")} onClick={() => set({ ...st, open: false })}>
              <X />
            </Button>
          ) : null}
        </div>
        <TabsContent value="log" className="min-h-0 overflow-y-auto px-3 pb-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-b py-2 text-sm">
            <dt className="text-muted-foreground">{t("home.drawer.started")}</dt>
            <dd>
              {log.startedAt
                ? new Date(log.startedAt).toLocaleString(loc, { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
                : "-"}
            </dd>
            <dt className="text-muted-foreground">{t("home.drawer.elapsed")}</dt>
            <dd>
              {log.startedAt ? spanLabel(now - new Date(log.startedAt).getTime()) : "-"}
              <span className="ml-2 text-muted-foreground">
                {t("home.drawer.questions")} {log.questions}
              </span>
            </dd>
            <dt className="text-muted-foreground">{t("home.drawer.context")}</dt>
            <dd>
              {ctx ? (
                <>
                  {k(ctx.used)} / {k(ctx.window)} ({pct}%)
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary" style={{ width: `${Math.min(100, pct)}%` }} />
                  </div>
                </>
              ) : (
                "-"
              )}
            </dd>
          </dl>
          {log.items.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">{t("home.drawer.empty")}</p>
          ) : (
            <ul className="pt-3">{log.items.map(row)}</ul>
          )}
        </TabsContent>
        <TabsContent value="board" className="min-h-0 space-y-4 overflow-y-auto px-3 py-3">
          {groups.map(({ g, cards }) => (
            <section key={g} data-board-group={g}>
              <h3 className="mb-2 flex items-center justify-between text-sm font-medium">
                {t(`home.drawer.board.${g}`)}
                <span className="text-xs font-normal text-muted-foreground">{cards.length}</span>
              </h3>
              <ul className="space-y-2">{cards.map(boardCard)}</ul>
            </section>
          ))}
        </TabsContent>
      </Tabs>
    </aside>
  );

  return (
    <div ref={frame} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {sessionId ? (
        <div className="flex shrink-0 justify-end px-2 pt-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t(st.open ? "home.drawer.close" : "home.drawer.open")}
            title={`${t(st.open ? "home.drawer.close" : "home.drawer.open")} (${formatCombo(DRAWER_COMBO)})`}
            aria-expanded={st.open}
            onClick={() => set({ ...st, open: !st.open })}
          >
            <PanelRight />
          </Button>
        </div>
      ) : null}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {sessionId && st.open ? (
          <>
            {narrow ? <div aria-hidden className="absolute inset-0 z-20" onClick={() => set({ ...st, open: false })} /> : null}
            {drawer}
          </>
        ) : null}
      </div>
    </div>
  );
}
