/** P631 결정 1 - 6: 홈 대화 칸 오른쪽의 드로어. 대화 몸통 두 벌(`HomeUI` 스레드와 `PaneChat`)이 이 그릇으로 몸통을 감싼다.
 *  `보드` 탭은 자리만 두고 P631-4가 채운다. */
"use client";
import Link from "@/components/link";
import { PanelRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { readConversationLogAction, refreshRefs } from "@/app/(app)/p/[project]/home/actions";
import { useLocale, useT } from "@/components/language-provider";
import { TicketCard } from "@/components/queue-ref";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ConversationLog, LogItem } from "@/lib/conversation-log";
import type { RefIndex } from "@/lib/markdown-refs";
import { cn } from "@/lib/utils";

const DRAWER_W = 340;
const OVERLAY_BELOW = 760;
type Tab = "log" | "board";
const storeKey = (id: string) => `dira-drawer:${id}`;
const EMPTY: ConversationLog = { startedAt: null, questions: 0, context: null, items: [], tickets: [], order: [] };

function readStore(id: string): { open: boolean; tab: Tab } {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(id)) ?? "null");
    return { open: v?.open === true, tab: v?.tab === "board" ? "board" : "log" };
  } catch {
    return { open: false, tab: "log" };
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
  children,
}: {
  project: string;
  sessionId: string | null;
  running: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const frame = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<{ open: boolean; tab: Tab }>({ open: false, tab: "log" });
  const [narrow, setNarrow] = useState(false);
  const [log, setLog] = useState<ConversationLog>(EMPTY);
  const [refs, setRefs] = useState<RefIndex>({ tickets: {}, epics: {} });
  const [now, setNow] = useState(() => Date.now());

  // 대화가 바뀌면 그 대화의 저장값을 읽는다(결정 1). SSR과 맞추려고 마운트 뒤에 읽는다.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage는 마운트 뒤에만 읽을 수 있다
    setSt(sessionId ? readStore(sessionId) : { open: false, tab: "log" });
    setLog(EMPTY);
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
    setLog(l);
    const hashes = [...new Set(l.items.flatMap((i) => (i.hash ? [i.hash] : [])))];
    setRefs(hashes.length ? await refreshRefs(project, { tickets: hashes, epics: [] }) : { tickets: {}, epics: {} });
  }, [project, sessionId]);
  // 도는 중 2초, 멈추면 한 번(결정 2). 닫힌 동안은 읽지 않는다.
  useEffect(() => {
    if (!st.open || !sessionId) return;
    let live = true;
    const go = () => live && void load();
    go();
    if (!running) return () => void (live = false);
    const timer = setInterval(go, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [st.open, sessionId, running, load]);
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

  const loc = locale === "en" ? "en-US" : "ko-KR";
  const jump = (key: string) => jumpToTurn(frame.current, log.order, key);
  const firstDay = log.startedAt ? new Date(log.startedAt).toDateString() : "";
  const ctx = log.context;
  const pct = ctx ? Math.round((ctx.used / ctx.window) * 100) : 0;

  const badgeText = (i: LogItem) => {
    if (i.badge === "status") return t(i.state === "wip" ? "home.drawer.toWip" : i.state === "done" ? "home.drawer.toDone" : "home.drawer.toTodo");
    const base = t(i.badge === "create" ? "home.drawer.create" : i.badge === "delete" ? "home.drawer.delete" : "home.drawer.edit");
    return i.count > 1 ? `${base} x${i.count}` : base;
  };

  const row = (i: LogItem) => {
    const ref = i.hash ? refs.tickets[i.hash] : undefined;
    const href =
      i.kind === "ticket" && ref ? ref.href : i.kind === "ontology" && i.path && i.badge !== "delete" ? `/p/${project}/ontology?file=${encodeURIComponent(i.path)}` : null;
    const label = (
      <>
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
            <span className="font-mono text-xs">{i.hash}</span> {t("home.drawer.gone")}
          </p>
        )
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
        <TabsContent value="board" className="px-3 py-4 text-sm text-muted-foreground">
          {t("home.drawer.board.soon")}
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
