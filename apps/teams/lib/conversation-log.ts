/**
 * P631 결정 2-3-4-7 - 홈 대화 드로어가 그릴 기록을 트랜스크립트 사건에서 뽑는 순수 함수.
 * 파일 읽기 - 쓰기가 없고 `StreamEvent[]`만 본다. 화면은 이 파일의 범위가 아니다.
 */
import path from "node:path";
import type { StreamEvent } from "./transcript.ts";
import type { PlanItem } from "./queue.ts";

export type LogKind = "ticket" | "ontology" | "question" | "agent" | "commit" | "error" | "notice" | "plan";
export type LogBadge = "create" | "edit" | "delete" | "status" | "done" | "doing"; // done - doing: plan 항목의 단계 상태
export type TicketState = "todo" | "wip" | "done";

export type LogItem = {
  kind: LogKind;
  ts: string; // 접힌 항목은 마지막 사건의 시각
  key: string; // 접힌 항목은 마지막 사건의 키 - 시각 클릭이 가는 자리
  keys: string[]; // 접힌 사건 전부(오래된 순)
  count: number; // 접힌 횟수. 1이면 접히지 않았다
  summary: string;
  badge?: LogBadge; // ticket - ontology
  hash?: string; // ticket
  state?: TicketState; // badge === "status"일 때 새 상태
  span?: { start: string | null; end: string | null }; // plan: 단계의 시작 - 끝 시각
  path?: string; // ontology: 온톨로지 경로 기준 상대경로
};

export type LogTicket = {
  hash: string;
  lastTs: string; // 생성 - 수정 - 상태를 마지막으로 한 시각
  state: TicketState; // 이 대화가 마지막으로 본 파일명의 상태
  mentions: string[]; // 해시가 나온 질문 - 답 - 도구 입력의 사건 키(오래된 순)
  mentionTs: string[]; // mentions와 같은 순서의 시각
};

export type ConversationLog = {
  startedAt: string | null;
  questions: number;
  context: { used: number; window: number } | null;
  items: LogItem[]; // 최신순
  plan: Record<string, PlanItem[]>; // self 티켓별 계획 전부(진행도 계산용, 키는 hash). self가 없으면 빈 객체
  self: { hash: string; stem: string }[]; // 워커 세션이 수행한 티켓 전부(최신이 앞, P640 결정 8). 홈 대화는 빈 배열
  tickets: LogTicket[]; // 마지막으로 다룬 시각이 최신인 순
  order: string[]; // 모든 사건 키(오래된 순) - 시각 클릭이 앞의 가장 가까운 줄을 찾는 기준
};

export type LogOpts = {
  root: string;
  ontology: string;
  model?: string | null;
  followers?: { hash: string; state: TicketState; ts: string }[]; // P644 결정 4: self의 후속 큐 티켓. 사건이 없어도 `tickets`에만 더한다(`items`에는 안 만든다)
  titles?: { hash: string; title: string }[]; // P644 결정 3(c): 셸 변수 해시를 제목 일치로 푸는 큐 티켓 목록
  self?: { hash: string; stem: string; plan?: PlanItem[] }[]; // P640 결정 8: 이 대화의 티켓 전부와 각 본문의 `## 진행 계획`(planOf)
};

const TICKET_FILE = /^([0-9a-f]{8})(\.wip|\.done)?\.md$/;
const HASH = /\b[0-9a-f]{8}\b/g;
const VAR_FILE = /^\$\{?[A-Za-z_]\w*\}?(\.wip|\.done)?\.md$/; // P644 결정 3: 파일명이 셸 변수인 티켓
const HEREDOC = /(?<!<)<<(?!<)-?\s*(["']?)(\w+)\1/;
const REDIR = /(?<![0-9&>])(>>?)\s*("[^"]*"|'[^']*'|[^\s;|&<>()]+)/g;
const QUESTION_MARK = "\n## 질문\n\n"; // home-session.ts QUESTION_MARK와 같은 값
const GHOST = new Set(["[Request interrupted by user]", "Continue from where you left off.", "No response requested."]);
const ENVELOPE = /^<([a-z][a-z0-9_-]*)>([\s\S]*)<\/\1>$/;

type Hit =
  | { kind: "ticket"; hash: string; state: TicketState }
  | { kind: "ontology"; rel: string }
  | null;

/** 경로 하나를 티켓 파일 - 온톨로지 노트 - 그 밖으로 판정한다. 절대경로와 `.dira/` 상대경로를 둘 다 받는다. */
function classify(p: string, o: LogOpts): Hit {
  const root = o.root.replace(/\/+$/, "");
  let abs = p;
  if (p.startsWith(".dira/")) abs = path.posix.join(root, p.slice(".dira/".length));
  else if (!path.posix.isAbsolute(p)) return null;
  abs = path.posix.normalize(abs);
  const tix = `${root}/tickets/`;
  const k = abs.indexOf("/.dira/tickets/"); // P644 결정 2: 워크트리의 `.dira`는 큐 루트 심링크다
  if (k >= 0) abs = tix + abs.slice(k + "/.dira/tickets/".length);
  if (abs.startsWith(tix)) {
    const name = abs.slice(tix.length);
    const v = VAR_FILE.exec(name);
    if (v) return { kind: "ticket", hash: "", state: v[1] === ".wip" ? "wip" : v[1] === ".done" ? "done" : "todo" };
    const m = TICKET_FILE.exec(name);
    if (!m) return null;
    return { kind: "ticket", hash: m[1], state: m[2] === ".wip" ? "wip" : m[2] === ".done" ? "done" : "todo" };
  }
  const ont = o.ontology.replace(/\/+$/, "");
  if (ont && abs.startsWith(`${ont}/`)) return { kind: "ontology", rel: abs.slice(ont.length + 1) };
  return null;
}

/** 공백으로 자르되 따옴표 안은 한 토큰이다. 셸 전체를 해석하지 않는다. */
function tokens(seg: string): string[] {
  return [...seg.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function parseInput(body: string): Record<string, unknown> {
  try {
    const v = JSON.parse(body);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const clip = (s: string, n: number) => {
  const c = [...s];
  return c.length > n ? `${c.slice(0, n).join("")}...` : s;
};
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";

function commitTitle(cmd: string): string {
  const ship = /push\.sh\s+ship\s+\S+\s+("([^"]*)"|'([^']*)'|(\S+))/.exec(cmd);
  if (ship) return firstLine(ship[2] ?? ship[3] ?? ship[4] ?? "");
  const heredoc = /-m\s+"?\$\(cat <<'?(\w+)'?\n([\s\S]*?)\n\s*\1/.exec(cmd);
  if (heredoc) return firstLine(heredoc[2]);
  const m = /-m\s+(?:"([^"]*)"|'([^']*)')/.exec(cmd);
  return firstLine(m?.[1] ?? m?.[2] ?? "");
}

export function conversationLog(events: StreamEvent[], opts: LogOpts): ConversationLog {
  const chrono: LogItem[] = [];
  const self = opts.self ?? [];
  const isSelf = (h: string) => self.some((s) => h === s.stem || h === s.hash);
  const seen = new Set<string>(); // 티켓은 해시, 온톨로지는 경로 - 이 대화에서 이미 나온 것
  const useById = new Map<string, StreamEvent>();
  const lastTs = new Map<string, string>();
  const lastState = new Map<string, TicketState>();
  let context: ConversationLog["context"] = null;

  const add = (e: StreamEvent, it: Omit<LogItem, "ts" | "key" | "keys" | "count">) => {
    const prev = chrono[chrono.length - 1];
    if (prev && it.hash && prev.kind === it.kind && prev.hash === it.hash && prev.badge === it.badge && prev.state === it.state) {
      prev.ts = e.ts;
      prev.key = e.key;
      prev.keys.push(e.key);
      prev.count++;
      return;
    }
    chrono.push({ ...it, ts: e.ts, key: e.key, keys: [e.key], count: 1 });
  };

  /** 경로 하나가 어떻게 만져졌나를 항목으로 올린다. `created`는 Write가 새 파일을 만든 경우다. */
  const touch = (e: StreamEvent, p: string, how: "write" | "edit" | "delete", title = "") => {
    const hit = classify(p, opts);
    if (!hit) return;
    if (how === "edit" && hit.kind === "ticket" && isSelf(hit.hash)) return; // P640 결정 3
    const id = hit.kind === "ticket" ? hit.hash : hit.rel;
    const badge: LogBadge = how === "delete" ? "delete" : how === "write" && !seen.has(id) ? "create" : "edit";
    seen.add(id);
    if (hit.kind === "ticket") {
      if (badge !== "delete") {
        lastTs.set(hit.hash, e.ts);
        lastState.set(hit.hash, hit.state);
      }
      add(e, { kind: "ticket", badge, hash: hit.hash, summary: title || hit.hash });
    } else {
      add(e, { kind: "ontology", badge, path: hit.rel, summary: hit.rel });
    }
  };

  const bash = (e: StreamEvent, cmd: string) => {
    let cwd = "";
    const vars = new Map<string, string>();
    /** 같은 명령 앞의 `cd`와 리터럴 대입을 반영한 경로 */
    const rp = (p: string) => {
      const s = p.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (m, n) => vars.get(n) ?? m);
      return cwd && !s.startsWith("/") ? path.posix.join(cwd, s) : s;
    };
    /** 리다이렉트 - tee 쓰기 하나. 변수 해시는 대입 - heredoc `ticket:` - 제목 일치 순서로 푼다. */
    const write = (p: string, how: "write" | "edit", body: string) => {
      const full = rp(p);
      const hit = classify(full, opts);
      if (!hit) return;
      const title = /^title:\s*(.+)$/m.exec(body)?.[1]?.trim().replace(/\\([`$\\"])/g, "$1") ?? "";
      if (hit.kind !== "ticket" || hit.hash) return touch(e, full, how, title);
      let h = /^ticket:\s*([0-9a-f]{8})\s*$/m.exec(body)?.[1] ?? "";
      if (!h && title) {
        const m = (opts.titles ?? []).filter((t) => t.title === title);
        if (m.length === 1) h = m[0].hash;
      }
      if (h) touch(e, full.replace(/\$\{?[A-Za-z_]\w*\}?(?=(\.wip|\.done)?\.md$)/, h), how, title);
      else if (how === "write") add(e, { kind: "ticket", badge: "create", summary: title || "티켓" });
    };
    const lines = cmd.split("\n");
    for (let i = 0; i < lines.length; i++) {
      let body = "";
      const hd = HEREDOC.exec(lines[i]);
      const line = lines[i];
      if (hd) { // heredoc 본문은 명령이 아니다
        const buf: string[] = [];
        let j = i + 1;
        while (j < lines.length && lines[j].trim() !== hd[2]) buf.push(lines[j++]);
        body = buf.join("\n");
        i = j;
      }
      for (const seg of line.split(/&&|\|\||;|\|/)) {
        const t = tokens(seg.trim());
        for (const w of t) {
          const m = /^[A-Za-z_]\w*=([0-9a-f]{8})$/.exec(w);
          if (m) vars.set(w.slice(0, w.indexOf("=")), m[1]);
        }
        const verb = t[0];
        const args = t.slice(1).filter((a) => !a.startsWith("-"));
        if (verb === "cd" && args[0]?.startsWith("/")) cwd = args[0];
        else if (verb === "rm") {
          for (const a of args) touch(e, rp(a), "delete");
        } else if (verb === "tee") {
          for (const a of args) write(a, t.includes("-a") ? "edit" : "write", body);
        } else if (verb === "mv" && args.length >= 2) {
          const a1 = rp(args[args.length - 2]);
          const a2 = rp(args[args.length - 1]);
          const src = classify(a1, opts);
          const dst = classify(a2, opts);
          if (src?.kind === "ticket" && dst?.kind === "ticket" && src.hash === dst.hash) {
            seen.add(dst.hash);
            if (src.state !== dst.state) {
              lastTs.set(dst.hash, e.ts);
              lastState.set(dst.hash, dst.state);
              add(e, { kind: "ticket", badge: "status", hash: dst.hash, state: dst.state, summary: dst.hash });
            }
          } else {
            touch(e, a1, "delete");
            touch(e, a2, "write");
          }
        }
        for (const m of seg.matchAll(REDIR)) write(m[2].replace(/^(["'])(.*)\1$/, "$2"), m[1] === ">>" ? "edit" : "write", body);
      }
    }
    if (/git\s+commit|push\.sh\s+ship/.test(cmd)) add(e, { kind: "commit", summary: commitTitle(cmd) });
  };

  for (const e of events) {
    if (!e.sidechain && e.usage) {
      context = { used: e.usage.input + e.usage.cacheCreate + e.usage.cacheRead, window: 0 };
    }
    if (e.kind === "tool_use") {
      if (e.toolId) useById.set(e.toolId, e);
      const inp = parseInput(e.body);
      const name = e.label;
      if (name === "Write" || name === "Edit" || name === "MultiEdit") {
        const title = name === "Write" ? /^title:\s*(.+)$/m.exec(str(inp.content))?.[1]?.trim() ?? "" : "";
        touch(e, str(inp.file_path), name === "Write" ? "write" : "edit", title);
      } else if (name === "Bash") bash(e, str(inp.command));
      else if (name === "Agent" || name === "Task") add(e, { kind: "agent", summary: str(inp.description) || e.summary });
      else if (/ticket_create$/.test(name)) {
        const hash = /\b[0-9a-f]{8}\b/.exec(str(inp.hash))?.[0] ?? "";
        add(e, { kind: "ticket", badge: "create", ...(hash ? { hash } : {}), summary: str(inp.title) || hash });
        if (hash) seen.add(hash);
      }
    } else if (e.kind === "tool_result" && e.error) {
      const use = e.toolId ? useById.get(e.toolId) : undefined;
      add(e, { kind: "error", summary: `${use?.label ?? e.label} ${clip(firstLine(e.body) || e.summary, 80)}`.trim() });
    } else if (!e.sidechain && (e.kind === "prompt" || (e.kind === "interject" && !e.label))) {
      const i = e.body.indexOf(QUESTION_MARK);
      const text = (i < 0 ? e.body : e.body.slice(i + QUESTION_MARK.length)).trim();
      if (!text || GHOST.has(text)) continue;
      const env = e.kind === "prompt" ? ENVELOPE.exec(text) : null;
      if (env) add(e, { kind: "notice", summary: `${env[1]} ${clip(firstLine(env[2].replace(/<[^>]+>/g, " ")), 60)}`.trim() });
      else add(e, { kind: "question", summary: clip(firstLine(text), 60) });
    }
  }

  const win = opts.model && opts.model.includes("[1m]") ? 1_000_000 : 200_000;
  if (context) context.window = win;

  // 언급 위치: 티켓 해시가 질문 - 답 산문 - 도구 입력에 나온 사건
  const live = new Map<string, LogTicket>();
  const hashes = new Set(lastState.keys()); // 삭제만 있는 해시는 lastState에 없다
  for (const h of hashes) live.set(h, { hash: h, lastTs: lastTs.get(h)!, state: lastState.get(h)!, mentions: [], mentionTs: [] });
  for (const f of opts.followers ?? []) {
    if (!live.has(f.hash) && !isSelf(f.hash)) live.set(f.hash, { hash: f.hash, lastTs: f.ts, state: f.state, mentions: [], mentionTs: [] });
  }
  for (const e of events) {
    const prose = !e.sidechain && (e.kind === "prompt" || e.kind === "text" || (e.kind === "interject" && !e.label));
    if (!prose && e.kind !== "tool_use") continue;
    for (const h of new Set(e.body.match(HASH) ?? [])) {
      const lt = live.get(h);
      if (lt) {
        lt.mentions.push(e.key);
        lt.mentionTs.push(e.ts);
      }
    }
  }

  // P640 결정 4: 계획 단계를 시각순으로 섞는다. 사건 키는 ts가 그 시각 이하인 마지막 사건(없으면 첫 사건).
  const ms = (t: string) => Date.parse(t);
  for (const sf of self) {
    for (const p of sf.plan ?? []) {
      if (p.state === "cancelled") continue;
      const ts = p.end ?? p.start;
      if (!ts || Number.isNaN(ms(ts))) continue;
      let key = events[0]?.key ?? "";
      for (const e of events) if (ms(e.ts) <= ms(ts)) key = e.key;
      chrono.push({ kind: "plan", ts, key, keys: [key], count: 1, summary: p.text, badge: p.end ? "done" : "doing", hash: sf.hash, span: { start: p.start, end: p.end } });
    }
  }
  if (self.some((s) => s.plan?.length)) chrono.sort((a, b) => ms(a.ts) - ms(b.ts)); // 안정 정렬: 같은 시각이면 기존 순서

  return {
    self: self.map(({ hash, stem }) => ({ hash, stem })),
    plan: Object.fromEntries(self.map((s) => [s.hash, s.plan ?? []])),
    startedAt: events[0]?.ts ?? null,
    questions: chrono.filter((i) => i.kind === "question").length,
    context,
    items: chrono.reverse(),
    order: events.map((e) => e.key),
    tickets: [...live.values()].filter((t) => !isSelf(t.hash)).sort((a, b) => (a.lastTs < b.lastTs ? 1 : a.lastTs > b.lastTs ? -1 : 0)),
  };
}
