/** 커맨드 실행 파일(`<프로젝트>/.dira/commands/<id>.sh`)의 읽기 쓰기 (DESIGN.md §P535 결정 2-3).
 *
 *  파일 하나가 정본이다. 앱은 `# dira-command: 1` 머리와 `# step:` 표지만 해석하고, 그 밖의 줄은
 *  보존한다. 환경변수 값은 파일에 적지 않는다(이름만). `dir` 인자는 `<프로젝트>/.dira/commands`다. */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import type { Locale } from "./i18n.ts";
import { judgeSchedule } from "./urls.ts";

/** 트리거 설정. 종류마다 모양이 다르다. `raw`가 있으면 읽지 못한 줄(모르는 종류 등)이라 그대로 다시 쓴다. */
export type Trigger = { kind: string; raw?: string; [k: string]: unknown };
export type CommandStep = { kind: string; body: string };
export type CommandSpec = { name: string; steps: CommandStep[]; env: string[]; trigger?: Trigger };
/** `extra`는 머리와 첫 단계 사이에서 앱이 만들지 않은 줄(손편집)이다. */
export type CommandEntry =
  | { id: string; editable: true; spec: CommandSpec; extra: string }
  | { id: string; editable: false };

/** 박동이 `due`에 주는 값. `armedMs`는 이 트리거를 처음 본 시각, `cursor`는 마지막으로 발화한 이벤트의 커서다. */
export type DueCtx = { trigger: Trigger; nowMs: number; armedMs: number; cursor: string | undefined; queueRoot: string };
/** 발화할 이벤트 하나. `env`는 결정 5의 값, `context`는 `DIRA_TRIGGER_CONTEXT`, `label`은 몸통의 트리거 카드 값이다.
 *  `dropIfBusy`면 커맨드가 돌고 있을 때 버리고 커서만 올린다(스케줄), 아니면 커서를 안 올려 다음 박동이 잇는다. */
export type TriggerEvent = { due: string; cursor: string; env: Record<string, string>; context: string; label: string; dropIfBusy?: boolean };

/** 트리거 모듈 - 종류 하나가 파일 해석, 파일 쓰기, 요약을 맡는다(DESIGN.md §P623 결정 4).
 *  ponytail: 설정 칸 컴포넌트와 `due`는 P623-2 - P623-3이 이 인터페이스에 더한다. */
export type TriggerModule = {
  kind: string;
  /** `# trigger: <kind> <arg>`의 arg -> 설정. 못 읽으면 `null`(줄은 `raw`로 보존) */
  parse(arg: string): Trigger | null;
  /** 설정 -> arg. 잘못된 설정이면 던진다. 빈 문자열이고 `omitLine`이면 줄을 쓰지 않는다 */
  render(t: Trigger): string;
  omitLine?: boolean;
  summary(t: Trigger, locale: Locale): string;
  /** 박동이 부른다. 발화할 이벤트를 오래된 순으로 돌려준다. 없으면 이 종류는 박동이 발화하지 않는다. */
  due?(ctx: DueCtx): Promise<TriggerEvent[]>;
};
/** 액션 모듈. `render`는 표지 다음 줄들, `parse`는 블록 줄들 -> 본문이고 못 읽으면 `null`(shell로 보존). */
export type ActionModule = {
  kind: string;
  render(body: string): string[];
  parse(block: string[]): string | null;
  summary(body: string, locale: Locale): string;
};

export const TRIGGERS = new Map<string, TriggerModule>();
export const ACTIONS = new Map<string, ActionModule>();
export const registerTrigger = (m: TriggerModule) => void TRIGGERS.set(m.kind, m);
export const registerAction = (m: ActionModule) => void ACTIONS.set(m.kind, m);

const L = (l: Locale, ko: string, en: string) => (l === "ko" ? ko : en);
const firstLine = (s: string) => s.trim().split("\n")[0]!.slice(0, 80);

registerTrigger({
  kind: "manual",
  omitLine: true,
  parse: (arg) => (arg.trim() ? null : { kind: "manual" }),
  render: () => "",
  summary: (_t, l) => L(l, "손으로 실행", "Manual"),
});
registerTrigger({
  kind: "schedule",
  parse: (arg) => (arg.trim() ? { kind: "schedule", when: arg.trim() } : null),
  render: (t) => {
    if (typeof t.when !== "string" || !t.when.trim() || /[\r\n]/.test(t.when)) throw new Error("스케줄이 잘못되었습니다");
    return t.when.trim();
  },
  summary: (t, l) => `${L(l, "스케줄", "Schedule")} ${String(t.when)}`,
  async due({ trigger, nowMs, armedMs, cursor }) {
    const last = cursor ? Date.parse(cursor) : NaN;
    // armed 이전의 last는 값이 바뀌기 전 것이라 창의 시작으로 쓰지 않는다
    const at = judgeSchedule({
      when: String(trigger.when),
      createdMs: armedMs,
      lastDueMs: Number.isFinite(last) && last > armedMs ? last : null,
      nowMs,
    });
    if (at === null) return [];
    const iso = new Date(at).toISOString();
    return [{ due: iso, cursor: iso, env: { DIRA_TRIGGER: "schedule", DIRA_TRIGGER_DUE: iso }, context: "", label: iso, dropIfBusy: true }];
  },
});
const TICKET_EVENTS = ["created", "done"];
const fmField = (text: string, key: string) => {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  return new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(head)?.[1]!.trim().replace(/^(["'])(.*)\1$/, "$2") ?? "";
};
/** 큐 `tickets/`를 읽어 이벤트를 만든다(결정 6). 시각은 파일 mtime이고, `created`는 birthtime이 더 이르면 그것이다
 *  (본문을 고쳐 mtime이 올라가도 다시 생성됨으로 안 세려고). 커서는 `<ms 15자리>:<해시>:<이벤트>`로 정렬된다.
 *  ponytail: 매 박동 전체 readdir + 후보 stat. 티켓 수천 건이 되면 mtime 캐시. */
async function ticketEvents({ trigger, armedMs, cursor: rawCursor, queueRoot }: DueCtx): Promise<TriggerEvent[]> {
  // 스케줄 트리거가 남긴 ISO `due`나 `cursor`는 티켓 키와 문자열 순서가 달라 모든 이벤트를 거르므로 티켓 키 모양만 커서로 쓴다
  const cursor = rawCursor !== undefined && /^\d{15}:[0-9a-f]{8}:/.test(rawCursor) ? rawCursor : undefined;
  const dir = path.join(queueRoot, "tickets");
  const want = String(trigger.event);
  const out: (TriggerEvent & { key: string })[] = [];
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const m = /^([0-9a-f]{8})(\.wip|\.done)?\.md$/.exec(name);
    if (!m || (want === "done" && m[2] !== ".done")) continue;
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (!st) continue;
    const ms = Math.floor(want === "created" ? Math.min(st.mtimeMs, st.birthtimeMs) : st.mtimeMs);
    const key = `${String(ms).padStart(15, "0")}:${m[1]}:${want}`;
    if (ms < armedMs || (cursor !== undefined && key <= cursor)) continue;
    const text = await fs.readFile(path.join(dir, name), "utf8").catch(() => "");
    const persona = fmField(text, "persona");
    if (trigger.persona && persona !== trigger.persona) continue;
    const title = fmField(text, "title");
    const ko = want === "done" ? "완료됨" : "생성됨";
    out.push({
      key, cursor: key, due: new Date(ms).toISOString(), label: `${m[1]} - ${title}`,
      env: { DIRA_TRIGGER: "ticket", DIRA_TICKET: m[1]!, DIRA_TICKET_EVENT: want, DIRA_TICKET_TITLE: title, DIRA_TICKET_PERSONA: persona },
      context: `트리거: 티켓 ${m[1]} ${ko} - ${title}\n\n`,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}
const PERSONA_RE = /^[^\s=]+$/;
registerTrigger({
  kind: "ticket",
  parse: (arg) => {
    const m = /^(created|done)(?: persona=(\S+))?$/.exec(arg);
    return m ? { kind: "ticket", event: m[1]!, ...(m[2] ? { persona: m[2] } : {}) } : null;
  },
  render: (t) => {
    if (typeof t.event !== "string" || !TICKET_EVENTS.includes(t.event)) throw new Error("티켓 이벤트가 잘못되었습니다");
    if (t.persona !== undefined && (typeof t.persona !== "string" || !PERSONA_RE.test(t.persona)))
      throw new Error("페르소나가 잘못되었습니다");
    return t.persona ? `${t.event} persona=${t.persona}` : t.event;
  },
  summary: (t, l) =>
    `${L(l, "티켓 이벤트", "Ticket event")} ${t.event === "done" ? L(l, "완료됨", "done") : L(l, "생성됨", "created")}` +
    (t.persona ? ` (${String(t.persona)})` : ""),
  due: ticketEvents,
});

const PROMPT_OPEN = /^claude -p "(?:\$\{DIRA_TRIGGER_CONTEXT:-\})?\$\(cat <<'(DIRA_PROMPT\d*)'$/;
registerAction({
  kind: "shell",
  render: (body) => [body],
  parse: (block) => block.join("\n"),
  summary: (b, l) => `${L(l, "명령어", "Command")}: ${firstLine(b)}`,
});
registerAction({
  kind: "prompt",
  render: (body) => {
    const lines = body.split("\n");
    let delim = "DIRA_PROMPT";
    for (let n = 1; lines.includes(delim); n++) delim = `DIRA_PROMPT${n}`;
    return [`claude -p "\${DIRA_TRIGGER_CONTEXT:-}$(cat <<'${delim}'`, body, delim, `)"`];
  },
  parse: (block) => {
    const open = PROMPT_OPEN.exec(block[0] ?? "");
    return open && block.length >= 3 && block[block.length - 2] === open[1] && block[block.length - 1] === ')"'
      ? block.slice(1, -2).join("\n")
      : null;
  },
  summary: (b, l) => `${L(l, "프롬프트", "Prompt")}: ${firstLine(b)}`,
});

export const COMMAND_ID_RE = /^[0-9a-f]{8}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAGIC = "# dira-command: 1";
const PRELUDE = ['set -euo pipefail', 'cd "$(dirname "$0")/../.."'];
const stepMark = (line: string): string | null => {
  const m = /^# step: (\S+)$/.exec(line);
  return m && ACTIONS.has(m[1]!) ? m[1]! : null;
};
const stepLogLine = (n: number) => `[ -z "\${DIRA_STEP_LOG:-}" ] || echo ${n} >>"$DIRA_STEP_LOG"`;
const STEP_LOG_RE = /^\[ -z "\$\{DIRA_STEP_LOG:-\}" \] \|\| echo \d+ >>"\$DIRA_STEP_LOG"$/;
const TRIGGER_LINE = /^# trigger: (\S+)(?: (.*))?$/;

const trimEnd = (s: string) => s.replace(/\n+$/, "");

/** 트리거 -> 파일 줄. 쓰지 않을 트리거(manual)는 `null`. 잘못이면 던진다. */
function triggerLine(t: Trigger): string | null {
  if (typeof t.raw === "string") {
    if (/[\r\n]/.test(t.raw) || !/^\S+$/.test(t.kind)) throw new Error("트리거가 잘못되었습니다");
    return `# trigger: ${t.kind}${t.raw ? ` ${t.raw}` : ""}`;
  }
  const m = TRIGGERS.get(t.kind);
  if (!m) throw new Error(`알 수 없는 트리거 종류입니다: ${t.kind}`);
  const arg = m.render(t);
  if (/[\r\n]/.test(arg)) throw new Error("트리거가 잘못되었습니다");
  return m.omitLine && !arg ? null : `# trigger: ${t.kind}${arg ? ` ${arg}` : ""}`;
}

/** 입력 검증 - 잘못이면 사유를 던진다. */
function validate(spec: CommandSpec): void {
  if (!spec.name.trim() || /[\r\n]/.test(spec.name)) throw new Error("이름이 비었거나 여러 줄입니다");
  if (!spec.steps.length) throw new Error("단계가 하나 이상 필요합니다");
  for (const s of spec.steps) {
    if (!trimEnd(s.body).trim()) throw new Error("비어 있는 단계가 있습니다");
    if (!ACTIONS.has(s.kind)) throw new Error("단계 종류가 잘못되었습니다");
    if (/^# step: /m.test(s.body)) throw new Error("본문에 단계 표지 줄을 넣을 수 없습니다");
    if (s.body.includes("\r")) throw new Error("본문에 CR을 넣을 수 없습니다");
  }
  for (const e of spec.env) if (!ENV_NAME_RE.test(e)) throw new Error(`환경변수 이름이 잘못되었습니다: ${e}`);
  if (spec.trigger) triggerLine(spec.trigger);
}

export function renderCommand(spec: CommandSpec, extra = ""): string {
  validate(spec);
  const out = ["#!/usr/bin/env bash", MAGIC, `# name: ${spec.name.trim()}`];
  if (spec.env.length) out.push(`# env: ${spec.env.join(",")}`);
  const tl = spec.trigger ? triggerLine(spec.trigger) : null;
  if (tl) out.push(tl);
  out.push(...PRELUDE);
  if (extra) out.push(trimEnd(extra));
  spec.steps.forEach((s, i) => {
    out.push(`# step: ${s.kind}`, stepLogLine(i + 1), ...ACTIONS.get(s.kind)!.render(trimEnd(s.body)));
  });
  return out.join("\n") + "\n";
}

/** 머리가 없으면 `null`(편집 불가). 모양이 안 맞는 블록은 shell 단계로 읽어 줄을 보존한다. */
export function parseCommand(text: string): { spec: CommandSpec; extra: string } | null {
  const lines = text.split("\n");
  if (lines[0] !== "#!/usr/bin/env bash" || lines[1] !== MAGIC) return null;
  let i = 2;
  const head: Record<string, string> = {};
  for (; i < lines.length; i++) {
    const m = /^# (name|env|schedule|trigger): (.*)$/.exec(lines[i]!);
    if (!m) break;
    head[m[1]!] = m[2]!;
  }
  if (!head.name) return null;
  const extra: string[] = [];
  const pre = [...PRELUDE];
  for (; i < lines.length && !stepMark(lines[i]!); i++) {
    if (lines[i] === pre[0]) pre.shift();
    else extra.push(lines[i]!);
  }
  const steps: CommandStep[] = [];
  while (i < lines.length) {
    const kind = stepMark(lines[i]!)!;
    const block: string[] = [];
    for (i++; i < lines.length && !stepMark(lines[i]!); i++) block.push(lines[i]!);
    while (block.length && block[block.length - 1] === "") block.pop();
    if (block.length && STEP_LOG_RE.test(block[0]!)) block.shift();
    const body = ACTIONS.get(kind)!.parse(block);
    steps.push(body !== null ? { kind, body } : { kind: "shell", body: block.join("\n") });
  }
  let trigger: Trigger | undefined;
  const tm = head.trigger !== undefined ? TRIGGER_LINE.exec(`# trigger: ${head.trigger}`) : null;
  if (tm) {
    const arg = tm[2] ?? "";
    trigger = TRIGGERS.get(tm[1]!)?.parse(arg) ?? { kind: tm[1]!, raw: arg };
  } else if (head.schedule) {
    trigger = TRIGGERS.get("schedule")!.parse(head.schedule) ?? undefined;
  }
  const spec: CommandSpec = {
    name: head.name,
    steps,
    env: head.env ? head.env.split(",") : [],
    ...(trigger ? { trigger } : {}),
  };
  return { spec, extra: trimEnd(extra.join("\n")) };
}

function fileOf(dir: string, id: string): string {
  if (!COMMAND_ID_RE.test(id)) throw new Error("커맨드 id가 잘못되었습니다");
  return path.join(dir, `${id}.sh`);
}

/** 디렉터리 자체가 심링크면 밖으로 나가므로 거부한다. */
async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  if ((await fs.lstat(dir)).isSymbolicLink()) throw new Error("commands 디렉터리가 심링크입니다");
}

async function readEntry(dir: string, id: string): Promise<CommandEntry | null> {
  const f = fileOf(dir, id);
  let st;
  try {
    st = await fs.lstat(f);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const parsed = parseCommand(await fs.readFile(f, "utf8"));
  return parsed ? { id, editable: true, ...parsed } : { id, editable: false };
}

export async function listCommands(dir: string): Promise<CommandEntry[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const ids = names.flatMap((n) => (n.endsWith(".sh") && COMMAND_ID_RE.test(n.slice(0, -3)) ? [n.slice(0, -3)] : []));
  const entries = await Promise.all(ids.sort().map((id) => readEntry(dir, id)));
  return entries.filter((e): e is CommandEntry => e !== null);
}

export async function createCommand(dir: string, spec: CommandSpec): Promise<string> {
  const text = renderCommand(spec);
  await ensureDir(dir);
  for (let tries = 0; tries < 5; tries++) {
    const id = randomBytes(4).toString("hex");
    try {
      const fh = await fs.open(fileOf(dir, id), "wx", 0o755); // O_EXCL
      try {
        await fh.writeFile(text);
        await fh.chmod(0o755); // umask가 깎은 비트를 되돌린다
      } finally {
        await fh.close();
      }
      return id;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error("id를 만들지 못했습니다");
}

/** 편집 불가 파일은 거부한다. 손편집 줄(`extra`)과 단계 본문은 그대로 다시 쓴다. */
export async function updateCommand(dir: string, id: string, spec: CommandSpec): Promise<void> {
  const cur = await readEntry(dir, id);
  if (!cur) throw new Error("커맨드가 없습니다");
  if (!cur.editable) throw new Error("편집할 수 없는 커맨드입니다");
  const f = fileOf(dir, id);
  await fs.writeFile(f, renderCommand(spec, cur.extra));
  await fs.chmod(f, 0o755);
}

export async function deleteCommand(dir: string, id: string): Promise<void> {
  const f = fileOf(dir, id);
  await fs.rm(f, { force: true });
  await fs.rm(f.replace(/\.sh$/, ".log"), { force: true });
}
