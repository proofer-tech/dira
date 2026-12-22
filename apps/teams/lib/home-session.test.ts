import { recordToEvents } from "./transcript.ts";
import { test } from "node:test";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// 진짜 락 디렉터리(~/.config/dira/run)도 진짜 레지스트리도 밟지 않는다. import 전에 건다.
const LOCAL = mkdtempSync(path.join(tmpdir(), "ha-local-"));
process.env.TICKET_LOCAL = LOCAL;
// **`~`도 옮긴다** — 아래 왕복 테스트가 `findTranscript`(= `$HOME/.claude/projects/*`)를 그대로
// 타야 흐르는 답과 정본이 갈리는 자리를 진짜로 잰다. 사람의 트랜스크립트 864개를 안 밟는다.
const HOME = mkdtempSync(path.join(tmpdir(), "ha-home-"));
process.env.HOME = HOME;
const TRANSCRIPTS = path.join(HOME, ".claude", "projects", "fake-cwd");
mkdirSync(TRANSCRIPTS, { recursive: true });

const {
  renderSnapshot,
  buildPrompt,
  questionOf,
  toTurns,
  ask,
  startAsk,
  readConversation,
  stopAsk,
  sayAsk,
  pollHome,
  pollDone,
  activityFromEvent,
  eatLine,
  isAsking,
  sessionsPath,
  readSessionId,
  readHome,
  newConversation,
  switchConversation,
  closeHomeTab,
  openFileTab,
  openBrowserTab,
  setFileTabUnsaved,
  setHomeLayout,
  createSchedule,
  deleteSchedule,
  workerSessions,
  ticketsOfSession,
  toolFlags,
  homeEnv,
  personaBlock,
  snapshotOf,
  isOnceWhen,
  isValidWhen,
  judgeSchedule,
  nextScheduleDue,
  SCHEDULE_LOOKBACK_MS,
  runSchedules,
  resumeCommand,
  migrateSchedulesToCommands,
  readLastCommandRun,
  FLUENT_KO,
} = await import("./home-session.ts");
type HomeChunk = Awaited<ReturnType<typeof pollHome>>;
const { TAB_LIMIT } = await import("./tabs.ts");
type PaneNode = import("./pane-layout.ts").PaneNode;
const EMPTY_LAYOUT = { root: { kind: "pane", id: "p1", tabs: [], active: null }, focus: "p1" };
const { tailEvents } = await import("./transcript.ts");
type StreamEvent = Awaited<ReturnType<typeof tailEvents>>["events"][number];
const { registryPath, resolveConfig, addProject, setLanguage, setAutonomy, autonomyPath } = await import("./projects.ts");
const { listTickets } = await import("./queue.ts");
const { listWorkers, lockPath } = await import("./workers.ts");
const { engineRepo } = await import("./scaffold.ts");

const p2 = (n: number) => String(n).padStart(2, "0");

const tmps: string[] = [LOCAL, HOME];
process.on("exit", () => tmps.forEach((p) => rmSync(p, { recursive: true, force: true })));

/** 워커 2개 · 티켓 4건짜리 임시 큐. w1은 살아 있는 락을 쥐고 `.wip` 티켓 하나를 물고 있다. */
function fixture() {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-proj-")), ".dira");
  tmps.push(path.dirname(root));
  const workers = path.join(root, "workers");
  const tickets = path.join(root, "tickets");
  mkdirSync(workers, { recursive: true });
  mkdirSync(tickets, { recursive: true });

  // w1은 엔진 대입이 있고(opus), w2는 없다(= tick.sh 기본값 · `기본값 가정`)
  // §27 계약 5: 첫 토큰은 고정 경로 리터럴이다 — 실제 페르소나 파일이 쓰는 값 그대로다.
  writeFileSync(
    path.join(workers, "w1.sh"),
    '#!/bin/bash\nTICKET_ENGINE=("$HOME/.config/dira/bin/dira" -p --session-id "{sid}"' +
      ' --dangerously-skip-permissions --model opus --input-format stream-json' +
      " --output-format stream-json --verbose)\n" +
      `TICKET_CWD=${path.dirname(root)}\n. /nowhere/tick.sh\n`,
  );
  writeFileSync(path.join(workers, "w2.sh"), `#!/bin/bash\nTICKET_CWD=${path.dirname(root)}\n. /nowhere/tick.sh\n`);

  // 살아 있는 락 = running (이 테스트 프로세스의 pid)
  const lock = lockPath(workers, "w1");
  mkdirSync(lock, { recursive: true });
  writeFileSync(path.join(lock, "pid"), String(process.pid));

  const put = (name: string, fm: string, body: string) =>
    writeFileSync(path.join(tickets, name), `---\n${fm}---\n\n${body}\n`);
  put(
    "aaaa0001.wip.md",
    "ticket: aaaa0001\ntitle: 홈 세션 실행층\nkind: work\npersona: developer\nowner: developer / w1-deadbeef\n",
    "본문\n",
  );
  put("aaaa0002.md", "ticket: aaaa0002\ntitle: 열린 티켓\nkind: work\npersona: qa\n", "본문\n");
  put(
    "aaaa0003.md",
    "ticket: aaaa0003\ntitle: 답변 대기\nkind: request\npersona: pm\nawaiting: aaaa0009\ndeps: [aaaa0009]\n",
    "본문\n",
  );
  put("aaaa0004.done.md", "ticket: aaaa0004\ntitle: 끝난 티켓\nkind: work\npersona: developer\n", "본문\n");
  return root;
}

test("renderSnapshot — 임시 큐 픽스처의 워커 이름·상태·엔진·티켓 3수가 그대로 들어간다", async () => {
  const root = fixture();
  const project = { name: "테스트큐", root };
  const config = await resolveConfig(project);
  const tickets = await listTickets(root, config);
  const workers = await listWorkers(root, tickets);

  const s = renderSnapshot({ project, config, tickets, workers, newTicketHash: "deadbeef" });

  // ① 워커 이름 둘
  assert.match(s, /\| w1 \|/);
  assert.match(s, /\| w2 \|/);
  // ② running — 살아 있는 락을 쥔 워커. 이게 뒤집히면 "지금 무슨 일을 하나"에 못 답한다
  assert.match(s, /\| w1 \| running \|/);
  // ③ 엔진 — 대입이 있는 쪽은 값이, 없는 쪽은 실제로 도는 기본값 + `기본값 가정`이 뜬다
  assert.match(s, /\| claude · opus \|/);
  assert.match(s, /\| claude \(기본값 가정\) \|/);
  // ④ 물고 있는 티켓 — 해시와 제목 둘 다
  assert.match(s, /aaaa0001 — 홈 세션 실행층/);
  // ⑤ 티켓 3수 + 파생 2수
  assert.match(s, /열림 2 · 진행중 1 · 완료 1/);
  assert.match(s, /답변 대기 1건/);
  assert.match(s, /## 티켓 4건/);
  // ⑥ 어디를 보라고 짚는다 — 내용을 복사하지 않는다(§7)
  assert.match(s, /docs\/DESIGN\.md/);
  assert.ok(s.includes(path.join(root, "tickets")));
  // ⑦ 새 티켓 해시가 인자 그대로 실린다(§7 §해시는 사람이 손으로 안 민다) — `renderSnapshot`은
  // `crypto`를 안 탄다, 미는 것은 밖(`snapshotOf`)이다
  assert.match(s, /deadbeef/);

  // `idle`은 crontab 등록이 조건이라 픽스처로 못 만든다(남의 crontab을 안 건드린다).
  // 라벨 매핑 자체는 순수 함수의 일이므로 상태만 갈아 끼워 확인한다.
  const idle = renderSnapshot({
    project,
    config,
    tickets,
    workers: workers.map((w) => (w.name === "w2" ? { ...w, status: "idle" as const, cron: true } : w)),
    newTicketHash: "deadbeef",
  });
  assert.match(idle, /\| w2 \| idle \| 등록 \|/);
});

test("renderSnapshot — 워커 0개도 사실이다 (빈 표 대신 한 줄)", () => {
  const s = renderSnapshot({
    project: { name: "빈큐", root: "/tmp/x/.dira" },
    config: {
      personas: "/tmp/x/.dira/personas",
      protocols: "/tmp/x/.dira/protocols",
      inProgress: ".wip",
      done: ".done",
      ontology: "/tmp/x/.dira/ontology",
      cwd: "/tmp/x",
      cwdByWorker: {},
      assumed: [],
      unresolved: [],
      conflicts: [],
    },
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
  });
  assert.match(s, /## 워커 0개/);
  assert.match(s, /워커가 없다/);
  assert.match(s, /열림 0 · 진행중 0 · 완료 0/);
});

// §11-16 — `## 지금 열린 탭` 절. 아래 다섯 테스트가 티켓 f97e0897의 Done when을 한 항목씩 잰다.
const EMPTY_CONFIG = {
  personas: "/tmp/x/.dira/personas",
  protocols: "/tmp/x/.dira/protocols",
  inProgress: ".wip",
  done: ".done",
  ontology: "/tmp/x/.dira/ontology",
  cwd: "/tmp/x",
  cwdByWorker: {},
  assumed: [],
  unresolved: [],
  conflicts: [],
};
const noTabsSnapshot = () =>
  renderSnapshot({
    project: { name: "테스트", root: "/tmp/q/.dira" },
    config: EMPTY_CONFIG,
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
  });

test("renderSnapshot — 탭 0개면 `## 지금 열린 탭` 절에 `열린 탭이 없다.`가 뜬다", () => {
  const s = noTabsSnapshot();
  assert.match(s, /## 지금 열린 탭/);
  assert.match(s, /열린 탭이 없다\./);
});

test("renderSnapshot — 탭 목록을 못 읽으면 사유 한 줄이 뜨고 `열린 탭이 없다.`는 안 뜬다", () => {
  const s = noTabsSnapshot();
  const withError = renderSnapshot({
    project: { name: "테스트", root: "/tmp/q/.dira" },
    config: EMPTY_CONFIG,
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
    tabs: [],
    tabsError: "ENOENT: no such file or directory",
  });
  assert.match(withError, /탭 목록을 못 읽었다: ENOENT/);
  assert.ok(!withError.includes("열린 탭이 없다."));
  // 사유가 없으면 그대로 "탭 0개"다 — 회귀를 막는 기준선.
  assert.match(s, /열린 탭이 없다\./);
});

test("renderSnapshot — 살아 있는 터미널 탭의 마지막 명령과 작업중 여부가 그 줄에 실린다", () => {
  const s = renderSnapshot({
    project: { name: "테스트", root: "/tmp/q/.dira" },
    config: EMPTY_CONFIG,
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
    tabs: [
      {
        kind: "terminal",
        id: "term-1",
        lastViewed: "2026-01-01T00:00:00.000Z",
        cwd: "/terminal-cwd",
        alive: true,
        tail: "echo marker-1116",
        lastCommand: "echo marker-1116",
        working: true,
      },
    ],
  });
  const section = s.slice(s.indexOf("## 지금 열린 탭"));
  assert.match(section, /echo marker-1116/);
  assert.match(section, /작업중/);
});

test("renderSnapshot — 탭 네 종류가 lastViewed 내림차순으로 뜨고 (이 대화)·(저장 안 함) 표시가 붙는다", () => {
  const s = renderSnapshot({
    project: { name: "테스트", root: "/tmp/q/.dira" },
    config: EMPTY_CONFIG,
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
    currentSessionId: "chat-1",
    tabs: [
      { kind: "chat", id: "chat-1", lastViewed: "2026-01-01T00:00:00.000Z", title: "옛 대화", persona: "qa" },
      {
        kind: "terminal",
        id: "term-1",
        lastViewed: "2026-01-03T00:00:00.000Z",
        cwd: "/terminal-cwd",
        alive: true,
        tail: "echo hi",
        lastCommand: "",
        working: false,
      },
      { kind: "file", id: "/file/a.ts", lastViewed: "2026-01-02T00:00:00.000Z", path: "/file/a.ts", unsaved: true },
      {
        kind: "browser",
        id: "c0ffee00",
        lastViewed: "2026-01-04T00:00:00.000Z",
        info: { owner: "home", url: "https://x", title: "X" },
      },
    ],
  });
  const section = s.slice(s.indexOf("## 지금 열린 탭"));
  const order = ["c0ffee00", "/terminal-cwd", "/file/a.ts", "옛 대화"].map((needle) => section.indexOf(needle));
  assert.ok(order.every((i) => i >= 0), "네 줄 중 못 찾은 것이 있다");
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], "lastViewed 내림차순이 아니다");
  assert.match(section, /옛 대화[\s\S]*\(이 대화\)/);
  assert.match(section, /\/file\/a\.ts[\s\S]*\(저장 안 함\)/);
});

test("renderSnapshot — 브라우저 탭 명령 줄은 주인이 home·링크 슬롯(c0ffee00)일 때만 붙는다", () => {
  const base = { config: EMPTY_CONFIG, tickets: [], workers: [], newTicketHash: "deadbeef" };
  const readOnly = noTabsSnapshotWith([
    { kind: "browser" as const, id: "11111111", lastViewed: "t", info: { owner: "worker:w1", url: "https://a", title: "A" } },
  ]);
  assert.ok(!readOnly.includes("browse.sh 11111111")); // P558: 표면 지도가 browse.sh를 말하므로 탭 줄로 좁힌다
  assert.match(readOnly, /읽기 전용/);

  const homeOwned = noTabsSnapshotWith([
    { kind: "browser" as const, id: "22222222", lastViewed: "t", info: { owner: "home", url: "https://b", title: "B" } },
  ]);
  assert.match(homeOwned, /browse\.sh 22222222/);

  const linkSlot = noTabsSnapshotWith([
    { kind: "browser" as const, id: "c0ffee00", lastViewed: "t", info: { owner: "external", url: "https://c", title: "C" } },
  ]);
  assert.match(linkSlot, /browse\.sh c0ffee00/);

  function noTabsSnapshotWith(tabs: Parameters<typeof renderSnapshot>[0]["tabs"]) {
    return renderSnapshot({ ...base, project: { name: "테스트", root: "/tmp/q/.dira" }, tabs });
  }
});

test("renderSnapshot — 브라우저 탭의 슬롯 정보가 없으면 (슬롯 없음)이 뜬다", () => {
  const s = renderSnapshot({
    project: { name: "테스트", root: "/tmp/q/.dira" },
    config: EMPTY_CONFIG,
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
    tabs: [{ kind: "browser", id: "33333333", lastViewed: "t", info: null }],
  });
  assert.match(s, /브라우저 33333333 — \(슬롯 없음\)/);
});

test("snapshotOf — 브라우저 탭의 슬롯이 사라진 상태에서도 CDP 1초 상한을 안 탄다", async () => {
  // 이 머신은 fs·프로세스 호출 자체가 느려(다른 renderSnapshot/snapshotOf 테스트도 수 초씩 든다)
  // 절대 시각으로 "1초 안"을 재면 환경 잡음으로 흔들린다. 그래서 탭 없는 호출을 기준선으로 두고,
  // 탭 하나(슬롯 없는 브라우저)가 그 위에 얹는 추가 시간만 잰다 — CDP `fetch`를 실제로 타면
  // 1초 abort 타이머를 거의 그대로 먹으므로 900ms 문턱으로도 충분히 가른다.
  const root = fixture();
  const project = { id: "tabs-project", name: "테스트큐", root };

  const t0 = Date.now();
  const baseline = await snapshotOf(project);
  const baselineMs = Date.now() - t0;
  assert.ok(!baseline.includes("- 브라우저 deadbeef")); // P558: 표면 지도에도 `브라우저`가 있어 탭 줄로 좁힌다

  await openBrowserTab(project.id, "deadbeef");
  const t1 = Date.now();
  const s = await snapshotOf(project);
  const withTabMs = Date.now() - t1;
  assert.ok(
    withTabMs - baselineMs < 900,
    `브라우저 탭 하나가 기준선보다 ${withTabMs - baselineMs}ms를 더 먹었다 — 슬롯 없는 해시에서 CDP를 두드린 것 같다`,
  );
  assert.match(s, /브라우저 deadbeef — \(슬롯 없음\)/);
});

test("snapshotOf — 새 티켓 해시를 8-hex로 밀고 그 stem은 큐에 없는 값이다. 못 읽으면 그 줄이 없다", async () => {
  const root = fixture(); // 워커 2개 · 티켓 4건짜리 픽스처(위와 같은 것)
  const project = { name: "테스트큐", root };
  const s = await snapshotOf(project);
  const m = s.match(/새 요구사항 티켓 해시[^`]*`([0-9a-f]{8})`/);
  assert.ok(m, `해시 줄을 못 찾았다 — 실제 스냅샷:\n${s}`);
  const stems = new Set((await listTickets(root, await resolveConfig(project))).map((t) => t.stem));
  assert.ok(!stems.has(m![1]), "새로 민 해시가 이미 있는 stem과 겹쳤다 — 충돌 검사가 안 돈다");

  // 큐를 못 읽으면 해시를 안 민다(§7: 못 쓸 값을 실어 주면 에이전트가 그걸 믿는다).
  // `readdir`류는 다 `.catch(() => [])`로 방어돼 있어 "없는 경로"만으로는 안 던진다 —
  // 실제로 던지는 자리(`resolveConfig`의 `path.join(root, …)`)를 강제로 때린다.
  const broken = await snapshotOf({ name: "깨진 큐", root: undefined as unknown as string });
  assert.match(broken, /큐를 읽지 못했다/);
  assert.ok(!/새 요구사항 티켓 해시/.test(broken));
});

test("workerSessions — `.wip` 전부가 먼저, `.done`은 최근 10개. session id 없는·깨진 줄은 없는 것과 같다", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-ws-")), ".dira");
  tmps.push(path.dirname(root));
  const tickets = path.join(root, "tickets");
  mkdirSync(tickets, { recursive: true });
  // mtime을 손으로 넣는다 — 같은 초에 쓰이면 정렬을 판정할 수 없다
  const put = (name: string, fm: string, min: number) => {
    const p = path.join(tickets, name);
    writeFileSync(p, `---\n${fm}---\n\n본문\n`);
    const t = new Date(2026, 7, 1, 12, min);
    utimesSync(p, t, t);
  };
  const sid = (n: number) => `0000000${n.toString(16)}-1111-2222-3333-444444444444`;

  // 도는 것 둘 — 하나는 `session_id`가 없다(디스패치 직전에 사람이 손으로 만든 `.wip`)
  put(
    "wip00001.wip.md",
    `ticket: wip00001\ntitle: 도는 티켓\npersona: developer\nsession_id: ${sid(15)}\nowner: developer / w1-deadbeef\n`,
    30,
  );
  put("wip00002.wip.md", "ticket: wip00002\ntitle: 세션 없는 wip\nowner: developer / w2-deadbeef\n", 40);
  // 끝난 것 12 + 깨진 값 하나. 12개는 분 단위로 갈라 최신 10개가 무엇인지 계산할 수 있게 한다
  for (let i = 0; i < 12; i++) {
    put(`done00${p2(i)}.done.md`, `ticket: done00${p2(i)}\ntitle: 끝난 ${i}\nsession_id: ${sid(i)}\nowner: pm / w3-deadbeef\n`, i);
  }
  put("done00zz.done.md", "ticket: done00zz\ntitle: 손으로 쓴 값\nsession_id: 방금 그 세션\nowner: pm / w3-deadbeef\n", 99);

  const rows = workerSessions(await listTickets(root, await resolveConfig({ root })));

  // ① 상한 10은 `.done`에만 걸린다 — 도는 것은 안 자른다
  assert.strictEqual(rows.length, 11);
  // ② 도는 것이 먼저. `session_id` 없는 `.wip`은 없는 줄이다(도는데도 목록에 못 뜬다)
  assert.deepStrictEqual(
    rows.map((r) => r.running),
    [true, ...Array(10).fill(false)],
  );
  assert.deepStrictEqual(rows[0], {
    id: sid(15),
    worker: "w1",
    title: "도는 티켓",
    stem: "wip00001",
    hash: "wip00001", // 링크는 `stem` · 화면 글자는 `hash`다(§식별자). 이 픽스처에서는 같다
    running: true,
    persona: "developer", // fm `persona:`가 그대로 담긴다(§7-4 결정 5)
    count: 1,
  });
  // ③ `.done`은 mtime 내림차순이고 잘리는 것은 **오래된 쪽**이다 (11 … 2 · 0·1이 빠진다)
  assert.deepStrictEqual(
    rows.slice(1).map((r) => r.stem),
    [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((i) => `done00${p2(i)}`),
  );
  // ④ 손으로 쓴 `session_id`는 mtime이 제일 새것이어도 안 든다 — 관문이 `sessionIdOf` 하나다
  assert.ok(!rows.some((r) => r.stem === "done00zz"));
  // ⑤ 워커 이름은 `owner:`에서 온다(`workerOf`) — 형식이 아니면 빈 문자열이고 여긴 다 형식이다
  assert.deepStrictEqual([...new Set(rows.map((r) => r.worker))], ["w1", "w3"]);
  // ⑥ fm에 `persona:` 줄이 없으면 빈 문자열이다 — 기본값으로 메우지 않는다(`worker`와 같은 선)
  assert.ok(rows.slice(1).every((r) => r.persona === ""));
});

test("buildPrompt — 스냅샷이 질문 앞에 오고 경계 문단 둘이 §7-5로 사라진다", () => {
  // ontologyDir을 비운다 — 이 테스트는 스냅샷·경계 문단의 순서를 재지 온톨로지 블록을 재지 않는다
  // (그건 아래 §7-6 전용 테스트의 몫이다).
  const p = buildPrompt("SNAP", "w1이 지금 무슨 일을 하고 있나?", "");
  assert.ok(p.indexOf("SNAP") < p.indexOf("w1이 지금"));
  // §7-5 결정 4가 지운 경로 나열·셸 제한 문단 — 도구가 더 이상 그 경계를 안 지므로 글도 안 진다
  assert.ok(!p.includes("고칠 수 있는 것은 이것뿐이다"));
  assert.ok(!p.includes("셸로는 읽고 세는 것만 된다"));
  for (const s of ["personas/**", "protocols/**", "workers/*.sh", "worktrees/**"]) {
    assert.ok(!p.includes(s), `프롬프트에 ${s}가 남아 있다 — §7-5가 경로 나열 문단을 지웠다`);
  }
  assert.ok(!p.includes("쓰기 도구는 애초에 막혀"));
  // **고정 지시문이 죽었다**(§7 §페르소나가 실린다) — PROFILE이 누구인지를 말하고, *티켓을
  // 고치지 않는다*는 이 페르소나가 하는 일(본문에 링크를 단다)과 정면으로 부딪쳤다.
  assert.ok(!p.includes("질의응답 에이전트"));
  assert.ok(!p.includes("고치지도 않는다"));
  // 대신 §7-5 결정 4가 넣은 한 문단 — 사람이 시키지 않은 것을 고치지 않는 책임이 글에 있다
  assert.match(p, /경계는\s+도구가\s+아니라\s+이\s+글이\s+진다/);
  assert.ok(!p.match(/Bash\(/), "허용목록을 프롬프트에 전재하지 않는다 — 정본은 플래그다");
  // **`새 티켓을 만들지 않는다`는 §7 §홈 대화에서 요구사항이 접수된다가 뒤집은 문장이다** —
  // 이제 프롬프트에 없어야 한다. 대신 여섯 가지가 뜬다(§7 §`kind`를 지는 것이 글이다 · §본문은 두 층이다).
  assert.ok(!p.includes("새 티켓을 만들지 않는다"));
  assert.match(p, /kind: request/); // ① 만드는 것은 kind: request 하나
  assert.match(p, /사람이 그 턴에 요구사항으로 올려 달라고 했을\s*\n?\s*때만/); // ② 그 턴에만
  assert.match(p, /위 스냅샷이 준 새 티켓 해시를 그대로 쓴다/); // ③ 해시는 스냅샷 값을 쓴다
  assert.match(p, /Glob.*아직 큐에 없는지 한 번 더 본다/); // ④ 쓰기 전에 Glob으로 비었는지 확인
  assert.match(p, /있는 티켓 파일은 `Write`로 덮지\s*\n?\s*않는다/); // ⑤ Write로 안 덮는다(Edit이 본문 고치기)
  assert.match(p, /## 맥락/); // ⑥ 본문 두 층 — 사람의 문장 그대로 + `## 맥락`
  // 페르소나를 안 주면 **한 글자도 안 붙는다** — 스캐폴딩 전 큐에서 홈이 그대로 돈다
  assert.ok(p.startsWith("SNAP"));
});

test("buildPrompt — P474 재조회-.wip 결정 전달-Bash 쓰기 금지 문장이 실린다", () => {
  const p = buildPrompt("", "q", "");
  assert.ok(p.includes("tickets/<해시>*.md"));
  assert.ok(p.includes("## 추가 결정 - 홈 대화"));
  assert.ok(p.includes("O_NONBLOCK"));
  assert.match(p, /`tickets\/` 아래 경로에는 Bash 리다이렉트로 쓰지 않는다/);
});

test("buildPrompt — 참견 명령을 FIFO에 돌리면 한 줄이 읽히고 .human이 움직이며, 읽는 쪽이 없으면 ENXIO로 끝난다", async () => {
  const { execFileSync, spawn, spawnSync } = await import("node:child_process");
  const { mkdtempSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const cmd = /`python3 -c ('.*') INBOX MSG`/.exec(buildPrompt("", "q", ""))![1];
  const code = cmd.slice(1, -1);
  const dir = mkdtempSync(path.join(tmpdir(), "p474-"));
  const fifo = path.join(dir, "inbox");
  execFileSync("mkfifo", [fifo]);
  // 읽는 쪽 없음 - 블록 없이 실패
  const r = spawnSync("python3", ["-c", code, fifo, "m"], { encoding: "utf8", timeout: 5000 });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /Errno 6|ENXIO|No such device/);
  // 읽는 쪽 있음
  const rd = spawn("cat", [fifo]);
  let out = "";
  rd.stdout.on("data", (d) => (out += d));
  await new Promise((r) => setTimeout(r, 300));
  const w = spawnSync("python3", ["-c", code, fifo, "결정 \"x\""], { encoding: "utf8", timeout: 5000 });
  assert.strictEqual(w.status, 0, w.stderr);
  await new Promise((r) => setTimeout(r, 300));
  rd.kill();
  const msg = JSON.parse(out.trim());
  assert.strictEqual(msg.type, "user");
  assert.strictEqual(msg.message.content, '결정 "x"');
  assert.ok(Date.now() - statSync(`${fifo}.human`).mtimeMs < 10000);
});

test("buildPrompt — 페르소나 블록이 스냅샷 앞에 뜬다 (§7 §페르소나가 실린다)", () => {
  const p = buildPrompt("SNAP", "질문", "/Users/x/proj/.dira/ontology", "PERSONA");
  assert.ok(p.startsWith("PERSONA\n\n"));
  assert.ok(p.indexOf("PERSONA") < p.indexOf("SNAP"));
  // 순수 함수의 계약: 인자로 받은 것만 붙인다(fs를 안 탄다 — 읽기는 `personaBlock`이 한다)
  assert.strictEqual(questionOf(p), "질문");
});

test("buildPrompt — ontologyDir을 주면 §7-6 온톨로지 블록이 실리고, 비우면 안 실린다", () => {
  const withDir = buildPrompt("SNAP", "질문", "/tmp/x/ont", "PERSONA");
  assert.ok(withDir.includes("/tmp/x/ont"));
  assert.ok(withDir.includes("_ontology/SCHEMA.md"));
  assert.ok(withDir.includes("grep"));

  const empty = buildPrompt("SNAP", "질문", "", "PERSONA");
  assert.ok(!empty.includes("온톨로지"));

  // 결정 4 — 자리는 페르소나 다음이다: 페르소나 블록 < 온톨로지 블록 < 스냅샷
  assert.ok(withDir.indexOf("PERSONA") < withDir.indexOf("===== 온톨로지"));
  assert.ok(withDir.indexOf("===== 온톨로지") < withDir.indexOf("SNAP"));
});

test("personaBlock — 세 조각이 tick.sh:265와 같은 순서로 · 없으면 빈 문자열", async () => {
  const personas = mkdtempSync(path.join(tmpdir(), "ha-personas-"));
  tmps.push(personas);

  // ① 디렉터리가 통째로 없다 — 빈 문자열이고 WARN도 없다(§7: 이 티켓이 `39ee5ae0` 없이 먼저 든다)
  assert.strictEqual(await personaBlock(personas), "");

  // ② PROFILE만 있다 — 사이드카 블록이 아예 안 뜬다
  const dir = path.join(personas, "archive-manager");
  mkdirSync(path.join(dir, "memory"), { recursive: true });
  writeFileSync(path.join(dir, "PROFILE.md"), "나는 아카이브 담당이다.\n");
  const only = await personaBlock(personas);
  assert.match(only, /===== archive-manager PROFILE \(.*PROFILE\.md\) =====\n나는 아카이브 담당이다\.\n\n===== PROFILE 끝 =====/);
  assert.ok(!only.includes("스킬 끝") && !only.includes("메모리 끝"));

  // ③ 셋 다 — 순서가 PROFILE → skills → memory다. §7-6 결정 3: 메모리는 전문이 아니라
  // 위치 + grep 안내 포인터다 — 파일명·본문 글자는 안 실리고 절대경로만 실린다.
  writeFileSync(path.join(dir, "skills.md"), "## 스킬\n- ontology\n");
  writeFileSync(path.join(dir, "memory", "b-두번째.md"), "둘째 개념\n");
  writeFileSync(path.join(dir, "memory", "a-첫째.md"), "첫째 개념\n");
  writeFileSync(path.join(dir, "memory", "안읽는다.txt"), "md가 아니다\n");
  // 글롭은 **한 단계**다 — 하위 디렉터리는 안 읽는다(tick.sh와 같은 선)
  mkdirSync(path.join(dir, "memory", "sub"), { recursive: true });
  writeFileSync(path.join(dir, "memory", "sub", "깊다.md"), "안 실린다\n");
  const full = await personaBlock(personas);
  assert.ok(full.indexOf("PROFILE 끝") < full.indexOf("스킬 끝"));
  assert.ok(full.indexOf("스킬 끝") < full.indexOf("메모리 끝"));
  const memDir = path.join(dir, "memory");
  assert.ok(full.includes(memDir), "메모리 디렉터리 절대경로가 실려야 한다");
  assert.ok(full.includes("grep"), "grep 검색 안내가 실려야 한다");
  assert.ok(full.indexOf("grep -rl") < full.indexOf("1홉")); // [[링크]]는 grep -rl 1홉
  // 파일명·본문 글자는 하나도 없다 — 있는 것은 위치뿐이다
  for (const gone of ["a-첫째.md", "b-두번째.md", "첫째 개념", "둘째 개념", "md가 아니다", "안 실린다"]) {
    assert.ok(!full.includes(gone), `메모리 본문/파일명 '${gone}'이 실리면 안 된다`);
  }
  // 이름은 프로필 머리 문장에도 뜬다(워커 쪽 문장과 같은 자리 — 누구로 도는지가 첫 줄이다)
  assert.match(full, /^당신은 이 프로젝트의 'archive-manager'입니다\./);

  // 블록이 상수 크기다 — memory/*.md 한 장을 더해도 반환 길이가 안 갈린다(§7-6 결정 3)
  writeFileSync(path.join(dir, "memory", "c-셋째.md"), "셋째 개념, 아주 긴 본문".repeat(50));
  const grown = await personaBlock(personas);
  assert.strictEqual(grown.length, full.length);

  // ④ 이름이 다르면 아무것도 없다 — 고정 페르소나 하나만 읽는다
  assert.strictEqual(await personaBlock(personas, "pm"), "");
});

test("personaBlock — dira-team이 있으면 resolve 디렉터리에서, 없으면 지금 경로에서 PROFILE을 읽고 memory는 지금 자리다", async () => {
  const project = mkdtempSync(path.join(tmpdir(), "ha-team-"));
  tmps.push(project);
  const personas = path.join(project, ".dira", "personas");
  mkdirSync(path.join(personas, "pm", "memory"), { recursive: true });
  writeFileSync(path.join(personas, "pm", "PROFILE.md"), "옛 자리 프로필\n");
  writeFileSync(path.join(personas, "pm", "memory", "a.md"), "기억\n");

  // 없는 경우 - dira-team/apm.yml이 없으면 rc 3이고 지금 경로 그대로다
  const old = await personaBlock(personas, "pm", project);
  assert.ok(old.includes("옛 자리 프로필"));

  // 있는 경우 - 로컬 페르소나 패키지가 이긴다. memory는 여전히 .dira/personas 아래다
  const pkg = path.join(realpathSync(project), ".dira", "team", "personas", "pm");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(project, ".dira", "team", "apm.yml"), "name: t\nversion: 1.0.0\n");
  writeFileSync(path.join(pkg, "apm.yml"), "name: persona-pm\nversion: 1.0.0\n");
  writeFileSync(path.join(pkg, "PROFILE.md"), "패키지 프로필\n");
  writeFileSync(path.join(pkg, "skills.md"), "- `x` - 스킬\n");
  const now = await personaBlock(personas, "pm", project);
  assert.ok(now.includes("패키지 프로필") && !now.includes("옛 자리 프로필"));
  assert.ok(now.includes(path.join(pkg, "PROFILE.md")), "머리 경로가 새 위치를 가리켜야 한다");
  assert.ok(now.includes("- `x` - 스킬"));
  assert.ok(now.includes(path.join(personas, "pm", "memory")), "memory는 지금 자리다");
});

test("toolFlags — §7-5: 경로 스코프가 통째로 없고 --dangerously-skip-permissions가 있다 (요구 `ea5e6f4d`)", () => {
  const flags = toolFlags("/Users/x/proj/.dira", "/Users/x/proj/.dira/ontology");

  // ① `--tools`·`--strict-mcp-config`는 그대로 있다 — 답이 연 것은 쓰기이지 도구 집합이 아니다
  // (§7-5 결정 2 마지막 항).
  for (const flag of ["--tools", "--strict-mcp-config"]) {
    assert.ok(flags.includes(flag), `${flag}가 빠졌다 — §7-5 결정 2가 남긴 것이다`);
  }
  // ② `--tools` 값은 여전히 쉼표 한 토큰이다(variadic 함정 · 머리 주석)
  assert.strictEqual(flags[flags.indexOf("--tools") + 1], "Read,Glob,Grep,Write,Edit,Bash");
  // ③ 경로 스코프·읽기 전용 명령 허용목록의 계약이던 조각이 전부 없다(§7-5 결정 1·2)
  for (const gone of ["--permission-mode", "manual", "--allowed-tools"]) {
    assert.ok(!flags.includes(gone), `${gone}이 남아 있다 — §7-5가 걷어낸 조각이다`);
  }
  for (const token of flags) {
    assert.ok(!token.startsWith("Write("), `${token} — 경로 스코프가 §7-5로 없어졌다`);
    assert.ok(!token.startsWith("Edit("), `${token} — 경로 스코프가 §7-5로 없어졌다`);
    assert.ok(!token.startsWith("Bash("), `${token} — Bash 허용목록이 §7-5로 없어졌다`);
  }
  // ④ `--dangerously-skip-permissions`가 있다 — §7-5 결정 2가 세운 그 자리
  assert.ok(flags.includes("--dangerously-skip-permissions"));
  // ⑤ §7-4 결정 3 — `toolFlags`는 여전히 이름 두 개(`root` · `ontologyDir`)만 받는다. 값을
  // 안 써도 시그니처는 보존한다(호출부·§7-4 계약을 안 건드린다).
  assert.strictEqual(toolFlags.length, 2);
  for (const name of ["pm", "developer", "qa", "archive-manager"]) {
    assert.ok(!flags.some((f) => f.includes(name)), `페르소나 이름 '${name}'이 toolFlags 반환값에 섞였다`);
  }
});

test("toolFlags — root·ontologyDir 값이 달라도 반환값은 안 갈린다(§7-5 이후 스코프에 안 쓰인다)", () => {
  const a = toolFlags("/Users/x/proj/.dira", "/Users/x/proj/.dira/ontology");
  const b = toolFlags("/Users/y/other/.dira", "/Users/x/vault/ontology");
  assert.deepStrictEqual(a, b);
});

test("questionOf — 스냅샷·지시문을 떼고 사람이 쓴 질문만 남는다 (§비주얼 §24 말풍선)", () => {
  const q = "w2가 지금 무슨 일을 하고 있나";
  assert.strictEqual(questionOf(buildPrompt(renderSnapshot0(), q, "/tmp/x/.dira/ontology")), q);
  // 표식이 없는 글(우리가 안 만든 턴 · 사람이 터미널에서 이어 쓴 질문)은 **전문 그대로**다.
  // 여기서 잘라내면 화면이 그 턴을 통째로 삼킨다.
  assert.strictEqual(questionOf("그냥 물어본 말"), "그냥 물어본 말");
  // 질문 안에 같은 표식이 또 있어도 **첫 번째(우리 것)**에서 갈린다 — 뒤에서 자르면 사람 글이 잘린다
  assert.strictEqual(
    questionOf(buildPrompt("SNAP", "## 질문\n\n중첩된 글", "/Users/x/proj/.dira/ontology")),
    "## 질문\n\n중첩된 글",
  );
});

// 계약이 갈렸다(§7 §스레드가 트랜스크립트 전부를 그린다 — 요구 `10714c38`) — 종전 이름
// "toTurns — 트랜스크립트 한 벌에서 대화 줄 두 종만 나온다 (도구·생각 줄 없음)"이 말하던 그
// 판정(도구·생각·서브 줄을 버린다)이 지금은 정반대다: 그 셋이 `line`으로 같이 나온다.
test("toTurns — 도구·생각·서브 줄이 `line`으로 같이 나온다, 종은 사람 질문·에이전트 답 밖에서만 갈린다", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ha-tr-"));
  tmps.push(dir);
  const file = path.join(dir, "session.jsonl");
  const rec = (o: unknown) => JSON.stringify(o);
  writeFileSync(
    file,
    [
      // ① 첫 질문 — 프롬프트 전체(스냅샷 + 지시문 + 질문)가 한 레코드다
      rec({
        type: "user",
        uuid: "u1",
        timestamp: "2026-08-01T05:00:00.000Z",
        message: { role: "user", content: buildPrompt("SNAP\n## 티켓 4건", "w2는 뭘 하나", "/tmp/x/.dira/ontology") },
      }),
      // ② 답 — 한 레코드가 생각 · 도구 · 텍스트를 같이 담는다. 남아야 하는 것은 텍스트뿐이다
      rec({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-08-01T05:00:04.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "" },
            { type: "tool_use", name: "Read", input: { file_path: "/x/y.md" } },
            { type: "text", text: "w2는 `aaaa0001`을 물고 있습니다." },
          ],
        },
      }),
      // ③ 서브에이전트 줄 — 종전엔 버렸다. 지금은 `line`이다(§7 — 화면이 종을 고르지 않는다)
      rec({
        type: "assistant",
        uuid: "a2",
        isSidechain: true,
        timestamp: "2026-08-01T05:00:05.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "서브가 한 말" }] },
      }),
      "",
    ].join("\n"),
  );

  const { events } = await tailEvents(file, 0);
  const turns = toTurns(events);
  assert.deepStrictEqual(
    turns.map((t) => [t.role, t.text]),
    [
      ["question", "w2는 뭘 하나"],
      ["line", "생각"], // thinking, 본문 빈 문자열(`display: "omitted"`) — summary도 비어 label로 떨어진다
      ["line", "/x/y.md"], // tool_use Read — cwd가 없어 `file_path` 원문이 summary다
      ["answer", "w2는 `aaaa0001`을 물고 있습니다."],
      ["line", "서브가 한 말"], // sidechain text — label·summary가 둘 다 비어 `body` 앞머리로 떨어진다
    ],
  );
  // `line`은 원본 사건을 그대로 든다 — §2-1과 같은 그릇으로 펼치는 것은 다음 티켓의 일이지만
  // 데이터는 여기서 이미 온전하다.
  const lines = turns.filter((t) => t.role === "line");
  assert.deepStrictEqual(
    lines.map((t) => t.event?.kind),
    ["thinking", "tool_use", "text"],
  );
  assert.strictEqual(lines[2]?.event?.sidechain, true);
  // 키는 사건 키 그대로 — 두 줄이 같은 키를 받으면 폴링이 붙일 때 React가 한 줄을 덮는다
  assert.strictEqual(new Set(turns.map((t) => t.key)).size, turns.length);
});

/** 위 테스트가 실제 스냅샷 모양으로 돌게 하는 최소 픽스처(내용은 상관없다 — 떼어내는 대상이다) */
function renderSnapshot0(): string {
  return renderSnapshot({
    project: { name: "큐", root: "/tmp/x/.dira" },
    config: {
      personas: "/tmp/x/.dira/personas",
      protocols: "/tmp/x/.dira/protocols",
      inProgress: ".wip",
      done: ".done",
      ontology: "/tmp/x/.dira/ontology",
      cwd: "/tmp/x",
      cwdByWorker: {},
      assumed: [],
      unresolved: [],
      conflicts: [],
    },
    tickets: [],
    workers: [],
    newTicketHash: "deadbeef",
  });
}

const uuid = (n: number) => `021f80d9-294c-4bea-948b-3b6f0c4501${String(n).padStart(2, "0")}`;

test("대화 목록 — 새 대화 · 전환 · 경로 관문. UUID가 아닌 줄은 없는 것과 같다", async () => {
  assert.strictEqual(sessionsPath(), path.join(LOCAL, "home-sessions.json"));
  assert.deepStrictEqual(await readHome("p1"), { conversations: [], current: null, schedules: [], commandRuns: {}, tabs: [], layout: EMPTY_LAYOUT }); // 파일이 없다
  assert.strictEqual(await readSessionId("p1"), null);

  // 이미 대화가 하나 있는 프로젝트(= 첫 질문이 끝난 상태)
  const a = uuid(1);
  writeFileSync(
    sessionsPath(),
    JSON.stringify({ p1: { conversations: [{ id: a, title: "옛 대화", created: "2026-07-31T00:00:00.000Z" }], current: a } }),
  );

  // `새 대화`는 **여는 것**이다 — 옛 대화가 목록에 남고 `current`는 새 줄이다(§7)
  const b = await newConversation("p1");
  await newConversation("p2"); // 파일 하나에 프로젝트 전부가 그대로다
  const home = await readHome("p1");
  assert.deepStrictEqual(
    home.conversations.map((c) => c.id),
    [a, b],
  );
  assert.strictEqual(home.current, b);
  assert.strictEqual(await readSessionId("p1"), b);
  // 아직 세션이 안 떴다 = 첫 질문이 `--resume`이 아니라 `--session-id`로 연다
  assert.strictEqual(home.conversations[1]?.fresh, true);
  // 제목이 아직 없는 대화도 목록에 뜬다(첫 질문이 제목을 채운다)
  assert.strictEqual(home.conversations[1]?.title, "");
  // 아무것도 안 물은 대화를 또 열지 않는다 — 두 번 누르면 빈 줄이 둘이고 상한 20이 그걸로 찬다
  assert.strictEqual(await newConversation("p1"), b);
  assert.strictEqual((await readHome("p1")).conversations.length, 2);

  // 전환 = `current` 교체뿐. 목록에 없는 값은 안 받는다 — 이 값은 경로가 된다
  assert.strictEqual(await switchConversation("p1", a), true);
  assert.strictEqual(await readSessionId("p1"), a);
  assert.strictEqual(await switchConversation("p1", uuid(99)), false); // 남의 대화·없는 대화
  assert.strictEqual(await switchConversation("p1", "../../etc/passwd"), false);
  assert.strictEqual(await readSessionId("p1"), a);
  assert.strictEqual((await readHome("p2")).conversations.length, 1); // 다른 프로젝트는 그대로

  // 사람이 손으로 고친 값. 이게 통과하면 `--resume`과 트랜스크립트 글롭에 그대로 흘러간다
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      p3: { conversations: [{ id: "../../etc/passwd" }, { id: 7 }, { id: uuid(3) }], current: "../../etc/passwd" },
    }),
  );
  assert.deepStrictEqual((await readHome("p3")).conversations, [{ id: uuid(3), title: "", created: "" }]);
  assert.strictEqual(await readSessionId("p3"), null); // 목록에 없는 `current`는 없는 것이다

  // 깨진 JSON은 빈 맵이다 — 홈 화면이 500이 되는 것보다 대화 하나를 새로 시작하는 게 낫다
  writeFileSync(sessionsPath(), "{ not json");
  assert.deepStrictEqual(await readHome("p1"), { conversations: [], current: null, schedules: [], commandRuns: {}, tabs: [], layout: EMPTY_LAYOUT });
});

test("탭 줄 — 새 대화·전환이 탭을 열고, closeHomeTab은 탭만 지우고 current는 안 건드린다(§11-10 결정 3)", async () => {
  const p = "tabsproj";
  const a = uuid(1);
  const b = uuid(2);
  const c = uuid(3);
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      [p]: {
        conversations: [
          { id: a, title: "A", created: "2026-01-01T00:00:00.000Z" },
          { id: b, title: "B", created: "2026-01-01T00:00:01.000Z" },
          { id: c, title: "C", created: "2026-01-01T00:00:02.000Z" },
        ],
        current: null,
      },
    }),
  );

  // 전환마다 탭이 열린다 — 이미 열려 있으면 새 줄이 아니라 lastViewed만 올린다(중복 안 생긴다)
  assert.strictEqual(await switchConversation(p, a), true);
  assert.strictEqual(await switchConversation(p, b), true);
  assert.strictEqual(await switchConversation(p, a), true); // a로 되돌아옴 — 중복 안 생긴다
  const afterSwitch = await readHome(p);
  // 목록 순서는 연 순서(a, b) 그대로다 — `openTab`은 이미 열린 탭을 다시 열면 자리를 안 옮기고
  // `lastViewed`만 올린다(정본은 그 값이지 배열 순서가 아니다).
  assert.deepStrictEqual(
    afterSwitch.tabs.map((t) => t.id),
    [a, b],
  );
  assert.strictEqual(afterSwitch.current, a);

  // 활성 탭이 창마다 다르므로(§11-10 결정 2) 서버는 어느 탭이 활성이었는지 모른다 — 닫힌 탭이
  // 지금 이 창의 활성 탭이었으면 이월은 클라이언트 몫이다(`home-ui.tsx`). closeHomeTab은
  // `current`(대화 스레드)도 안 건드린다 — 탭을 닫아도 보던 대화는 그대로다.
  const closed = await closeHomeTab(p, a);
  assert.deepStrictEqual(
    closed.tabs.map((t) => t.id),
    [b],
  );
  assert.strictEqual(closed.current, a);
  // 대화 자체는 안 지워진다 — 탭 목록에서만 빠진다(§11 결정 1 §닫기)
  assert.deepStrictEqual(
    closed.conversations.map((cv) => cv.id),
    [a, b, c],
  );

  // 마지막 탭을 닫아도 current는 그대로다 — 그 칸은 이 함수가 안 쓴다
  const empty = await closeHomeTab(p, b);
  assert.deepStrictEqual(empty.tabs, []);
  assert.strictEqual(empty.current, a);
});

test("파일 탭 — relPath가 uuid 관문 밖에서 산다. 다시 열면 안 늘고, unsaved가 상한 계산에서 뺀다", async () => {
  const p = "filetabsproj";
  writeFileSync(sessionsPath(), JSON.stringify({ [p]: { conversations: [], current: null } }));

  await openFileTab(p, "a.ts");
  await openFileTab(p, "b.ts");
  const opened = await readHome(p);
  // relPath는 uuid가 아니다 — `chat`·`terminal`의 uuid 관문(`parseHome`)을 안 탄다는 것이
  // 살아 있는 탭 목록으로 실제로 증명된다(관문을 탔으면 이 둘은 파싱에서 빠져 목록이 비었을 거다).
  assert.deepStrictEqual(
    opened.tabs.map((t) => ({ id: t.id, kind: t.kind })),
    [
      { id: "a.ts", kind: "file" },
      { id: "b.ts", kind: "file" },
    ],
  );
  // `current`(대화 스레드)는 파일 탭이 안 건드린다
  assert.strictEqual(opened.current, null);

  // 같은 relPath를 다시 열면 중복이 아니라 그 탭의 `lastViewed`만 올린다(§11-2 결정 2)
  await openFileTab(p, "a.ts");
  const reopened = await readHome(p);
  assert.strictEqual(reopened.tabs.length, 2);

  // 편집 중(unsaved)으로 실으면 그 탭이 상한 계산에서 빠진다(§11 수용조건 4).
  // TAB_LIMIT(12)을 채우고 하나 더 열면 가장 오래 안 본 탭이 빠지되, `a.ts`가 unsaved면 대신
  // 그다음으로 오래 안 본 탭이 빠진다 — `lib/tabs.ts evictionCandidate`를 실제 파일 탭으로 잰다.
  await setFileTabUnsaved(p, "a.ts", true);
  const marked = await readHome(p);
  const markedA = marked.tabs.find((t) => t.id === "a.ts");
  assert.strictEqual(markedA?.kind, "file");
  assert.strictEqual(markedA?.unsaved, true);
  for (let i = 0; i < 10; i++) await openFileTab(p, `f${i}.ts`); // a, b, f0..f9 = 12장, 상한에 닿는다
  await openFileTab(p, "new.ts"); // 13번째 — 상한을 넘긴다
  const evicted = await readHome(p);
  assert.strictEqual(evicted.tabs.length, TAB_LIMIT);
  assert.ok(evicted.tabs.some((t) => t.id === "a.ts")); // unsaved라 안 빠진다
  assert.ok(!evicted.tabs.some((t) => t.id === "b.ts")); // 다음으로 오래 안 본 탭이 대신 빠진다
  assert.ok(evicted.tabs.some((t) => t.id === "new.ts"));

  // unsaved를 걷으면(저장 완료) 다시 상한 계산에 낀다 — `false`는 키 자체를 지운다.
  await setFileTabUnsaved(p, "a.ts", false);
  assert.ok(!("unsaved" in (await readHome(p)).tabs.find((t) => t.id === "a.ts")!));
});

test("브라우저 탭 — 해시가 uuid 관문 밖에서 산다. 다시 열면 안 늘고, 관문 밖 해시는 물러난다", async () => {
  const p = "browsertabsproj";
  writeFileSync(sessionsPath(), JSON.stringify({ [p]: { conversations: [], current: null } }));

  await openBrowserTab(p, "aabbccdd");
  const opened = await readHome(p);
  assert.deepStrictEqual(
    opened.tabs.map((t) => ({ id: t.id, kind: t.kind })),
    [{ id: "aabbccdd", kind: "browser" }],
  );
  assert.strictEqual(opened.current, null); // 대화 스레드는 안 건드린다

  // 같은 해시를 다시 열면 중복이 아니라 그 탭의 `lastViewed`만 올린다(§11-11 수용조건)
  await openBrowserTab(p, "aabbccdd");
  assert.strictEqual((await readHome(p)).tabs.length, 1);

  // 관문(`^[0-9a-f]{8}$`) 밖 값은 조용히 물러난다 — 탭이 안 늘어난다(신뢰 경계, §11-11 결정 1)
  await openBrowserTab(p, "../etc/passwd");
  assert.strictEqual((await readHome(p)).tabs.length, 1);
});

test("칸 배치(P600) - 옛 파일과 깨진 값은 tabs 순서 그대로 칸 하나, 저장은 왕복하고 열고 닫는 경로가 따라간다", async () => {
  const p = "layoutproj";
  const T = (id: string) => ({ id, kind: "file", lastViewed: "" });
  const panesOf = (h: Awaited<ReturnType<typeof readHome>>) => {
    const out: string[][] = [];
    const walk = (n: PaneNode): void => (n.kind === "pane" ? void out.push(n.tabs) : n.children.forEach(walk));
    walk(h.layout!.root);
    return out;
  };
  // 옛 파일: layout 칸 없음 / 깨진 값 둘 다 한 칸
  for (const layout of [undefined, "zzz", { root: { kind: "pane" }, focus: 1 }]) {
    writeFileSync(sessionsPath(), JSON.stringify({ [p]: { conversations: [], current: null, tabs: [T("c.ts"), T("a.ts"), T("b.ts")], layout } }));
    assert.deepStrictEqual(panesOf(await readHome(p)), [["c.ts", "a.ts", "b.ts"]]);
  }
  // 저장 왕복: 둘로 나눈 배치 + 없는 id는 버리고 어느 칸에도 없는 탭은 초점 칸 끝
  const layout = {
    root: { kind: "split", id: "s1", dir: "row", ratios: [0.3, 0.7], children: [
      { kind: "pane", id: "p1", tabs: ["a.ts", "ghost.ts"], active: "a.ts" },
      { kind: "pane", id: "p2", tabs: ["b.ts"], active: "b.ts" },
    ] },
    focus: "p2",
  };
  writeFileSync(sessionsPath(), JSON.stringify({ [p]: { conversations: [], current: null, tabs: [T("a.ts"), T("b.ts"), T("c.ts")], layout } }));
  const h = await readHome(p);
  assert.deepStrictEqual(panesOf(h), [["a.ts"], ["b.ts", "c.ts"]]);
  assert.strictEqual(h.layout!.focus, "p2");
  assert.deepStrictEqual((h.layout!.root as Extract<PaneNode, { kind: "split" }>).ratios, [0.3, 0.7]);
  // 열기는 초점 칸 끝, 닫기는 칸에서 빠지고 칸이 비면 소멸
  await openFileTab(p, "d.ts");
  assert.deepStrictEqual(panesOf(await readHome(p)), [["a.ts"], ["b.ts", "c.ts", "d.ts"]]);
  await closeHomeTab(p, "a.ts");
  const after = await readHome(p);
  assert.deepStrictEqual(panesOf(after), [["b.ts", "c.ts", "d.ts"]]);
  assert.strictEqual(after.layout!.root.kind, "pane");
  // setHomeLayout은 저장하고 파일에도 남는다
  const saved = await setHomeLayout(p, { ...h.layout!, focus: "p1" });
  assert.ok(saved.layout);
  assert.ok(JSON.parse(readFileSync(sessionsPath(), "utf8"))[p].layout.root);
});

test("옛 형식(문자열 한 줄)은 대화 한 개짜리 목록으로 읽힌다 — 사람 머신에 이미 있는 파일이다", async () => {
  const sid = "11111111-2222-3333-4444-555555555555";
  writeFileSync(sessionsPath(), JSON.stringify({ old: sid, broken: "not-a-uuid" }));

  assert.deepStrictEqual(await readHome("old"), {
    conversations: [{ id: sid, title: "", created: "" }], // 첫 질문도 만든 시각도 그 형식에 없다
    current: sid, // 돌던 대화가 그대로 열린다 — 못 읽으면 그 사람은 그걸 잃는다
    schedules: [],
    commandRuns: {},
    tabs: [],
    layout: EMPTY_LAYOUT,
  });
  assert.strictEqual(await readSessionId("old"), sid);
  assert.deepStrictEqual(await readHome("broken"), { conversations: [], current: null, schedules: [], commandRuns: {}, tabs: [], layout: EMPTY_LAYOUT });

  // 그 위에 `새 대화`를 열면 옛 대화가 목록에 남는다(종전은 지우는 것이었다)
  const next = await newConversation("old");
  assert.deepStrictEqual((await readHome("old")).conversations.map((c) => c.id), [sid, next]);
});

test("상한 20 — 21번째 대화를 열면 가장 오래된 줄이 파일에서 빠진다", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: uuid(i), title: `대화 ${i}`, created: "" }));
  writeFileSync(sessionsPath(), JSON.stringify({ cap: { conversations: rows, current: uuid(19) } }));
  const full = await readHome("cap");
  assert.strictEqual(full.conversations.length, 20);
  const oldest = full.conversations[0]!.id;

  const fresh = await newConversation("cap");
  const after = await readHome("cap");
  assert.strictEqual(after.conversations.length, 20);
  assert.ok(!after.conversations.some((c) => c.id === oldest), "가장 오래된 줄이 빠져야 한다");
  assert.strictEqual(after.conversations.at(-1)?.id, fresh); // 방금 연 대화는 잘리지 않는다
  assert.strictEqual(after.current, fresh);
});

/** 화면이 대화 목록을 **폴링 응답 하나**에서 받는다(§비주얼 §24 — 트리거도 스레드도 그 한 벌이다).
 *  두 가지를 같이 고정한다: 목록이 그 응답에 들어 있다는 것과, **전환한 대화의 트랜스크립트가
 *  그려진다**는 것. 뒤엣것이 `switchConversation` 단독 검증과 갈리는 자리다 — 저건 파일에 무엇을
 *  쓰느냐이고 여기는 **그래서 화면에 무엇이 그려지느냐**다. */
test("폴링이 대화 목록을 데려온다 — 전환하면 그 대화의 트랜스크립트가 그려지고, 21개째여도 20줄이다", async () => {
  const a = uuid(41);
  const b = uuid(42);
  const record = (u: string, role: string, content: string) =>
    JSON.stringify({
      type: role === "user" ? "user" : "assistant",
      uuid: u,
      timestamp: "2026-08-01T05:00:00.000Z",
      message: role === "user" ? { role, content } : { role, content: [{ type: "text", text: content }] },
    }) + "\n";
  writeFileSync(path.join(TRANSCRIPTS, `${a}.jsonl`), record("qa", "user", "옛 질문") + record("aa", "assistant", "옛 답"));
  writeFileSync(path.join(TRANSCRIPTS, `${b}.jsonl`), record("qb", "user", "새 질문") + record("ab", "assistant", "새 답"));
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      list: {
        conversations: [
          { id: a, title: "옛 대화", created: "2026-07-31T00:00:00.000Z" },
          { id: b, title: "새 대화의 첫 질문", created: "2026-08-01T00:00:00.000Z" },
        ],
        current: b,
      },
    }),
  );

  // 화면의 첫 렌더(= `page.tsx`)가 부르는 그 호출. 목록 · `current` · 스레드가 한 응답이다
  const first = await pollHome("list", null, 0);
  assert.deepStrictEqual(first.conversations.map((c) => c.title), ["옛 대화", "새 대화의 첫 질문"]);
  assert.strictEqual(first.sessionId, b); // `current`가 곧 `sessionId`다 — 화면의 체크가 이 값이다
  assert.deepStrictEqual(first.turns.map((t) => t.text), ["새 질문", "새 답"]);

  // 전환 = 서버 액션이 하는 일 두 줄(`switchConversation` → 처음부터 다시 폴링)
  assert.strictEqual(await switchConversation("list", a), true);
  const after = await pollHome("list", null, 0);
  assert.strictEqual(after.sessionId, a);
  assert.deepStrictEqual(after.turns.map((t) => t.text), ["옛 질문", "옛 답"]); // 그 대화가 그려진다
  assert.strictEqual(after.conversations.length, 2); // 목록은 그대로 — 전환은 `current` 교체뿐이다

  // **상한 20은 실행층이 자르고 화면은 받은 줄을 그대로 그린다**(§7). 20줄이 찬 상태에서
  // `새 대화`를 누르면 21번째가 아니라 **여전히 20줄**이고 가장 오래된 줄이 빠진 것이다.
  const full = Array.from({ length: 20 }, (_, i) => ({ id: uuid(i), title: `대화 ${i}`, created: "" }));
  writeFileSync(sessionsPath(), JSON.stringify({ list: { conversations: full, current: uuid(19) } }));
  const opened = await newConversation("list"); // 21개째
  const capped = await pollHome("list", null, 0);
  assert.strictEqual(capped.conversations.length, 20);
  assert.strictEqual(capped.sessionId, opened);
  assert.ok(!capped.conversations.some((c) => c.id === uuid(0)), "가장 오래된 줄이 빠져야 한다");
  assert.strictEqual(capped.turns.length, 0); // 방금 연 대화 — 트랜스크립트가 아직 없다
  assert.strictEqual(capped.failed, null); // 그건 실패 ⑤가 아니다(물은 적이 없다)
  // 제목이 아직 없는 대화도 목록에 뜬다 — 화면이 그 줄을 `새 대화`라고 적는다(`chatRows`)
  assert.strictEqual(capped.conversations.at(-1)?.title, "")
});

/** PATH에 놓는 가짜 `claude`. 진짜 세션을 띄우지 않고도 **파일에 남는 것**과 **넘어간 플래그**가
 *  걸린다 — `--session-id`(연다)와 `--resume`(잇는다)이 갈리는 자리가 이 티켓의 핵심이다. */
function fakeClaude(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  mkdirSync(path.join(LOCAL, "ask"), { recursive: true }); // 자식의 cwd(큐의 부모)는 실재해야 한다
  tmps.push(dir);
  writeFileSync(path.join(dir, "claude"), `#!/bin/sh\nprintf '%s %s\\n' "$1" "$2" >> "$FAKE_LOG"\n${body}\n`, {
    mode: 0o755,
  });
  return dir;
}

test("제목 · 세션을 여는 질문과 잇는 질문 — 첫 줄을 80자에서 자르고, 둘째 질문은 `--resume`이다", async () => {
  const project = { id: "title-test", name: "큐", root: path.join(LOCAL, "ask/.dira") };
  const log = path.join(LOCAL, "fake.log");
  const path0 = process.env.PATH;
  // stream-json은 결과가 마지막 줄이 아니라 `type`으로 갈린다(§7 §답은 흐른다 — 실측)
  process.env.PATH = fakeClaude(`echo '{"type":"result","is_error":false,"result":"답"}'`);
  process.env.FAKE_LOG = log;
  try {
    // 첫 질문은 `새 대화` 없이도 줄을 연다
    const first = await ask(project, "  워커 w2는 지금 뭘 하나\n둘째 줄은 제목이 아니다  ");
    assert.strictEqual(first.ok, true, first.output);
    assert.strictEqual(first.resumed, false);
    const one = await readHome(project.id);
    assert.strictEqual(one.conversations.length, 1);
    assert.strictEqual(one.conversations[0]?.title, "워커 w2는 지금 뭘 하나");
    assert.strictEqual(one.conversations[0]?.fresh, undefined); // 세션이 떴다
    assert.strictEqual(one.current, first.sessionId);

    // 둘째 질문은 같은 대화다 — 제목은 **첫** 질문이지 마지막 질문이 아니다
    const second = await ask(project, "그럼 w1은?");
    assert.strictEqual(second.resumed, true);
    assert.strictEqual(second.sessionId, first.sessionId);
    const two = await readHome(project.id);
    assert.strictEqual(two.conversations.length, 1);
    assert.strictEqual(two.conversations[0]?.title, "워커 w2는 지금 뭘 하나");

    // 80자에서 자른다(`reqTitle` — 요구 접수 모드와 같은 자)
    await newConversation(project.id);
    await ask(project, "가".repeat(200));
    const three = await readHome(project.id);
    assert.strictEqual(three.conversations.length, 2); // `새 대화`가 연 줄이 남아 있다
    assert.strictEqual(three.conversations.at(-1)?.title, "가".repeat(80) + "…");

    // 세션을 여는 질문만 `--session-id`고 나머지는 `--resume`이다
    assert.deepStrictEqual(readFileSync(log, "utf8").trim().split("\n"), [
      "-p --session-id",
      "-p --resume",
      "-p --session-id",
    ]);
  } finally {
    process.env.PATH = path0;
    delete process.env.FAKE_LOG;
  }
});

test("첫 질문이 실패한 대화 — 줄과 제목은 남고 session id만 새것으로 갈린다", async () => {
  const project = { id: "fail-test", name: "큐", root: path.join(LOCAL, "ask/.dira") };
  const path0 = process.env.PATH;
  process.env.PATH = fakeClaude("exit 1"); // 아무것도 출력하지 않고 죽는다(§24 실패 ①)
  process.env.FAKE_LOG = path.join(LOCAL, "fail.log");
  try {
    const opened = await newConversation(project.id);
    const r = await ask(project, "안 열릴 질문");
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.sessionId, opened);

    const home = await readHome(project.id);
    assert.strictEqual(home.conversations.length, 1); // 사람이 연 줄은 안 지운다
    assert.strictEqual(home.conversations[0]?.title, "안 열릴 질문");
    // 안 열린 세션에 `--resume`을 걸면 다음 질문도 실패한다 — 그래서 `fresh`가 남고 id가 갈린다
    assert.strictEqual(home.conversations[0]?.fresh, true);
    assert.notStrictEqual(home.conversations[0]?.id, opened);
    assert.strictEqual(home.current, home.conversations[0]?.id);
  } finally {
    process.env.PATH = path0;
    delete process.env.FAKE_LOG;
  }
});

test("ask — TICKET_ONTOLOGY 재정의 큐에서도 §7-5 인자는 안 갈린다(경로 스코프가 없어졌다)", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-ont-")), ".dira");
  tmps.push(path.dirname(root));
  const workers = path.join(root, "workers");
  mkdirSync(workers, { recursive: true });
  const vault = mkdtempSync(path.join(tmpdir(), "ha-vault-")); // 이 프로젝트의 git 작업 트리 밖
  tmps.push(vault);
  writeFileSync(
    path.join(workers, "w1.sh"),
    `#!/bin/bash\nTICKET_ONTOLOGY="${vault}"\nTICKET_CWD=${path.dirname(root)}\n. /nowhere/tick.sh\n`,
  );

  const bin = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  tmps.push(bin);
  const log = path.join(LOCAL, "ontology-argv.log");
  writeFileSync(
    path.join(bin, "claude"),
    // 프롬프트는 이제 argv가 아니라 stdin 한 줄이다(실측 ①) — `read -r`로 그 한 줄을 같이 받는다
    // (`cat`은 EOF까지 블록해 실행층이 아직 안 닫은 stdin에서 죽는다).
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nread -r p\nprintf '%s\\n' "$p" >> "${log}"\necho '{"type":"result","is_error":false,"result":"답"}'\n`,
    { mode: 0o755 },
  );

  const project = { id: "ontology-test", name: "큐", root };
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0 ?? ""}`;
  try {
    const r = await ask(project, "질문");
    assert.strictEqual(r.ok, true, r.output);
    const argv = readFileSync(log, "utf8").trim();
    // §7-5 이후 온톨로지 재정의는 경로 스코프 토큰(Write()·Edit())에 아무 흔적도 안 남긴다
    assert.ok(!argv.match(/Write\(|Edit\(/));
    assert.ok(argv.includes("--dangerously-skip-permissions"));
    // §7-6 결정 2 — `TICKET_ONTOLOGY`가 값을 준 갈래(`usingDefault`가 거짓)는 존재 검사 없이
    // 그대로 프롬프트에 싣는다. vault가 비어 있어도 블록은 붙는다(존재를 안 재기 때문이다).
    assert.ok(argv.includes(vault));
    assert.ok(argv.includes("_ontology/SCHEMA.md"));
    assert.ok(!argv.includes(`${root}/ontology`)); // 기본값 자리는 안 쓴다 — 재정의 값만 실린다
    // cwd(스냅샷 읽기 근거)는 안 갈린다 — 그대로 큐의 부모다
    assert.match(argv, new RegExp(`작업 디렉터리\\(= 이 세션의 cwd\\): ${path.dirname(root).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  } finally {
    process.env.PATH = path0;
  }
});

test("ask — 워커가 TICKET_ONTOLOGY를 안 준 큐는 <루트>/ontology의 존재를 잰다(§7-6 결정 2)", async () => {
  const bin = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  tmps.push(bin);
  const mkClaude = (log: string) =>
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nread -r p\nprintf '%s\\n' "$p" >> "${log}"\necho '{"type":"result","is_error":false,"result":"답"}'\n`,
      { mode: 0o755 },
    );
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0 ?? ""}`;
  try {
    // 픽스처 큐 ① — 기본 온톨로지 디렉터리가 비어 있다: 블록이 안 붙는다
    const rootEmpty = path.join(mkdtempSync(path.join(tmpdir(), "ha-ont-empty-")), ".dira");
    tmps.push(path.dirname(rootEmpty));
    mkdirSync(path.join(rootEmpty, "workers"), { recursive: true });
    mkdirSync(path.join(rootEmpty, "ontology"), { recursive: true });
    const logEmpty = path.join(LOCAL, "ontology-default-empty.log");
    mkClaude(logEmpty);
    const r1 = await ask({ id: "ont-default-empty", name: "큐", root: rootEmpty }, "질문");
    assert.strictEqual(r1.ok, true, r1.output);
    const argvEmpty = readFileSync(logEmpty, "utf8").trim();
    assert.ok(!argvEmpty.includes("===== 온톨로지"));

    // 픽스처 큐 ② — 기본 온톨로지 디렉터리 안(한 단계 아래)에 *.md가 있다: 블록이 붙는다
    const rootFilled = path.join(mkdtempSync(path.join(tmpdir(), "ha-ont-filled-")), ".dira");
    tmps.push(path.dirname(rootFilled));
    mkdirSync(path.join(rootFilled, "workers"), { recursive: true });
    const ontDir = path.join(rootFilled, "ontology");
    mkdirSync(path.join(ontDir, "_ontology"), { recursive: true });
    writeFileSync(path.join(ontDir, "_ontology", "SCHEMA.md"), "# 스키마\n");
    const logFilled = path.join(LOCAL, "ontology-default-filled.log");
    mkClaude(logFilled);
    const r2 = await ask({ id: "ont-default-filled", name: "큐", root: rootFilled }, "질문");
    assert.strictEqual(r2.ok, true, r2.output);
    const argvFilled = readFileSync(logFilled, "utf8").trim();
    assert.ok(argvFilled.includes(ontDir));
    assert.ok(argvFilled.includes("_ontology/SCHEMA.md"));
  } finally {
    process.env.PATH = path0;
  }
});

test("ask — --append-system-prompt로 언어 안내를 로케일이 고르고, 지침 블록은 ko에서만 실린다 (§0-16 §주입 §개정 3-5)", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-lang-")), ".dira");
  tmps.push(path.dirname(root));
  mkdirSync(path.join(root, "workers"), { recursive: true });

  const bin = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  tmps.push(bin);
  // **로케일마다 log를 가른다** — 값이 여러 줄이라 한 log에 몰면 개행이 호출 경계와 섞인다
  // (echo "$@" | head -1 관용구가 §왕복 픽스처에서 이 문제를 피하는 이유와 같다).
  const logKo = path.join(LOCAL, "lang-argv-ko.log");
  const logEn = path.join(LOCAL, "lang-argv-en.log");
  writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh
log="\${LANG_LOG}"
printf '%s\\n' "$*" >> "$log"
echo '{"type":"result","is_error":false,"result":"답"}'
`,
    { mode: 0o755 },
  );

  const project = { id: "lang-test-ko", name: "큐", root };
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0 ?? ""}`;
  try {
    await setLanguage("ko");
    process.env.LANG_LOG = logKo;
    const ko = await ask(project, "질문 하나");
    assert.strictEqual(ko.ok, true, ko.output);

    await setLanguage("en");
    process.env.LANG_LOG = logEn;
    const en = await ask({ ...project, id: "lang-test-en" }, "질문 둘"); // id를 갈라 새 대화 — resume과 안 섞인다
    assert.strictEqual(en.ok, true, en.output);

    const argvKo = readFileSync(logKo, "utf8");
    const argvEn = readFileSync(logEn, "utf8");
    // ① ko — 한국어 언어 안내
    assert.ok(argvKo.includes("언어 안내: 이번 세션 동안 사용자에게 하는 모든 말을 한국어로"));
    assert.ok(argvKo.includes("`kind: request` 티켓"));
    // ② en — 영어 언어 안내, 산출물도 영어로 지시하고 절 이름은 리터럴이라고 같이 지시한다
    assert.ok(argvEn.includes("Language note: say everything you say to the user in English"));
    assert.ok(argvEn.includes("Write every deliverable in English as well"));
    assert.ok(argvEn.includes("`kind: request` ticket\nbody"));
    assert.ok(argvEn.includes("`## 질문`, `## 결과`, and `## 블록` stay exactly as written"));
    // ③ 한국어 문장 지침 블록은 ko에서만 실린다 (§개정 5) — en은 0바이트다
    assert.ok(argvKo.includes("===== 한국어 문장 지침 (fluent-korean, MIT (c) 2026 snflkd) ====="));
    assert.ok(!argvEn.includes("===== 한국어 문장 지침 (fluent-korean, MIT (c) 2026 snflkd) ====="));
  } finally {
    process.env.PATH = path0;
    delete process.env.LANG_LOG;
    await setLanguage("ko"); // 기본값으로 되돌린다 — 다음 테스트가 이 로케일을 물려받지 않게
  }
});

test("ask — --append-system-prompt에 주도성 안내가 언어 안내 뒤에 한 번 실리고, 로케일과 설정을 따른다 (P433-3, 수용조건 11)", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-auto-")), ".dira");
  tmps.push(path.dirname(root));
  mkdirSync(path.join(root, "workers"), { recursive: true });

  const bin = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  tmps.push(bin);
  const logDefault = path.join(LOCAL, "auto-argv-default.log");
  const logLevel1 = path.join(LOCAL, "auto-argv-level1.log");
  const logEn = path.join(LOCAL, "auto-argv-en.log");
  writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "\${AUTO_LOG}"
echo '{"type":"result","is_error":false,"result":"답"}'
`,
    { mode: 0o755 },
  );

  const project = { id: "auto-test-1", name: "큐", root };
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0 ?? ""}`;
  try {
    await setLanguage("ko");
    // ① 설정 파일 없음 — 기본값 4/5가 실린다
    process.env.AUTO_LOG = logDefault;
    const def = await ask(project, "질문 하나");
    assert.strictEqual(def.ok, true, def.output);
    const argvDefault = readFileSync(logDefault, "utf8");
    assert.ok(argvDefault.includes("주도성 안내: 4/5. 사람에게 묻는 것: Human calls 넷과 엔진"));
    // 언어 안내 뒤에 온다(끝 위치도 뒤다) — 순서 검증
    assert.ok(
      argvDefault.indexOf("언어 안내: 이번 세션") < argvDefault.indexOf("주도성 안내: 4/5"),
      "주도성 안내가 언어 안내보다 앞에 왔다",
    );
    // 한 번만 실린다
    assert.strictEqual(argvDefault.split("주도성 안내:").length - 1, 1);

    // ② 설정을 바꾸고 다음 턴을 보내면 새 수준이 실린다
    await setAutonomy(1);
    process.env.AUTO_LOG = logLevel1;
    const lvl1 = await ask(project, "둘째 질문");
    assert.strictEqual(lvl1.ok, true, lvl1.output);
    const argvLevel1 = readFileSync(logLevel1, "utf8");
    assert.ok(argvLevel1.includes("주도성 안내: 1/5. 사람에게 묻는 것: `## Done when`"));
    assert.ok(!argvLevel1.includes("주도성 안내: 4/5"));

    // ②-2 §P517 오토파일럿 — 유효(5 + true)면 `5/5 (오토파일럿)` 줄 1회, 4 + true면 0회
    await setAutonomy(5);
    writeFileSync(autonomyPath(), JSON.stringify({ level: 5, autopilot: true }));
    process.env.AUTO_LOG = logLevel1;
    writeFileSync(logLevel1, "");
    assert.strictEqual((await ask(project, "오토 질문")).ok, true);
    const argvAuto = readFileSync(logLevel1, "utf8");
    assert.strictEqual(argvAuto.split("5/5 (오토파일럿)").length - 1, 1);
    assert.ok(!argvAuto.includes("주도성 안내: 5/5. 묻지 않습니다"));
    writeFileSync(autonomyPath(), JSON.stringify({ level: 4, autopilot: true }));
    writeFileSync(logLevel1, "");
    assert.strictEqual((await ask(project, "오토 아님")).ok, true);
    assert.strictEqual(readFileSync(logLevel1, "utf8").split("5/5 (오토파일럿)").length - 1, 0);
    await setAutonomy(1);

    // ③ en 로케일에서는 영어 문구를 따른다
    await setLanguage("en");
    process.env.AUTO_LOG = logEn;
    const en = await ask({ ...project, id: "auto-test-en" }, "질문 셋");
    assert.strictEqual(en.ok, true, en.output);
    const argvEn = readFileSync(logEn, "utf8");
    assert.ok(argvEn.includes("Autonomy note: 1/5. What you ask: every choice not written"));
    assert.ok(!argvEn.includes("주도성 안내:"));
  } finally {
    process.env.PATH = path0;
    delete process.env.AUTO_LOG;
    await setLanguage("ko");
    await setAutonomy(4);
  }
});

test("ask — 대화가 고른 페르소나가 프롬프트에 실리고 대화 단위로 고정된다 (§7-4)", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-persona-")), ".dira");
  tmps.push(path.dirname(root));
  mkdirSync(path.join(root, "workers"), { recursive: true });
  const personas = path.join(root, "personas");
  mkdirSync(path.join(personas, "pm"), { recursive: true });
  writeFileSync(path.join(personas, "pm", "PROFILE.md"), "나는 pm이다.\n");
  mkdirSync(path.join(personas, "archive-manager"), { recursive: true });
  writeFileSync(path.join(personas, "archive-manager", "PROFILE.md"), "나는 아카이브 담당이다.\n");

  const bin = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
  tmps.push(bin);
  const log = path.join(LOCAL, "persona-argv.log");
  writeFileSync(
    path.join(bin, "claude"),
    // 페르소나 블록은 프롬프트 안이고 프롬프트는 이제 stdin 한 줄이다(실측 ①) — 같이 받는다.
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nread -r p\nprintf '%s\\n' "$p" >> "${log}"\necho '{"type":"result","is_error":false,"result":"답"}'\n`,
    { mode: 0o755 },
  );

  const project = { id: "persona-test", name: "큐", root };
  const path0 = process.env.PATH;
  process.env.PATH = `${bin}:${path0 ?? ""}`;
  try {
    // ① `pm`을 고르고 새 대화를 연 뒤 물으면 그 프로필이 실린다 — archive-manager는 안 실린다
    await newConversation(project.id, "pm");
    const first = await ask(project, "첫 질문");
    assert.strictEqual(first.ok, true, first.output);
    const argv1 = readFileSync(log, "utf8");
    assert.match(argv1, /당신은 이 프로젝트의 'pm'입니다/);
    assert.ok(argv1.includes("나는 pm이다."));
    assert.ok(!argv1.includes("나는 아카이브 담당이다."));

    // ② **대화 단위로 고정된다** — 둘째 질문(같은 대화)도 여전히 pm이고, 저장된 줄도 안 갈린다
    writeFileSync(log, "");
    const second = await ask(project, "둘째 질문");
    assert.strictEqual(second.resumed, true);
    const argv2 = readFileSync(log, "utf8");
    assert.match(argv2, /당신은 이 프로젝트의 'pm'입니다/);
    assert.strictEqual((await readHome(project.id)).conversations[0]?.persona, "pm");

    // ③ `새 대화`를 고르지 않고 페르소나도 안 고르면 기본값(`archive-manager`)이다
    writeFileSync(log, "");
    await newConversation(project.id);
    const third = await ask(project, "셋째 질문");
    assert.strictEqual(third.ok, true, third.output);
    const argv3 = readFileSync(log, "utf8");
    assert.match(argv3, /당신은 이 프로젝트의 'archive-manager'입니다/);

    // ④ 페르소나 없이 저장된 옛 줄(형식 이전)도 archive-manager로 돈다 — 던지지 않는다
    const home = await readHome(project.id);
    const raw = JSON.parse(readFileSync(sessionsPath(), "utf8"));
    const oldId = home.conversations[0]!.id;
    delete raw[project.id].conversations.find((c: { id: string }) => c.id === oldId).persona;
    raw[project.id].current = oldId;
    writeFileSync(sessionsPath(), JSON.stringify(raw));
    writeFileSync(log, "");
    const fourth = await ask(project, "넷째 질문");
    assert.strictEqual(fourth.ok, true, fourth.output);
    const argv4 = readFileSync(log, "utf8");
    assert.match(argv4, /당신은 이 프로젝트의 'archive-manager'입니다/);
  } finally {
    process.env.PATH = path0;
  }
});

test("createSchedule — 페르소나를 저장하고 없으면 기본값이다 (§7-4 결정 2)", async () => {
  await newConversation("sched-persona"); // 파일을 만든다
  const withPersona = await createSchedule("sched-persona", "0 9 * * *", "매일 점검", "pm");
  assert.strictEqual(withPersona?.persona, "pm");
  const withDefault = await createSchedule("sched-persona", "0 10 * * *", "매일 점검 둘");
  assert.strictEqual(withDefault?.persona, "archive-manager");
});

test("FLUENT_KO — tick.sh의 FLUENTKO 히어독 본문과 바이트로 같다 (엔진 레포를 못 찾으면 건너뛴다)", (t) => {
  const repo = engineRepo();
  if (!("path" in repo)) {
    t.skip(`엔진 레포를 못 찾았다: ${JSON.stringify(repo)}`);
    return;
  }
  const tickSh = readFileSync(path.join(repo.path, "tick.sh"), "utf8");
  const startMarker = "===== 한국어 문장 지침 (fluent-korean, MIT (c) 2026 snflkd) =====";
  const endMarker = "===== 예시 끝 =====";
  const start = tickSh.indexOf(startMarker);
  const end = tickSh.indexOf(endMarker, start);
  assert.ok(start >= 0 && end >= 0, "tick.sh에서 FLUENTKO 마커를 못 찾았다");
  assert.strictEqual(FLUENT_KO, tickSh.slice(start, end + endMarker.length));
});

test("toTurns — 중지가 남기는 가짜 줄 셋은 대화가 아니다 (§7 §도는 답을 멈춘다 실측 ⑷)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ha-ghost-"));
  tmps.push(dir);
  const file = path.join(dir, "s.jsonl");
  const user = (uuid: string, text: string) =>
    JSON.stringify({
      type: "user",
      uuid,
      timestamp: "2026-08-01T05:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text }] },
    });
  const asst = (uuid: string, text: string) =>
    JSON.stringify({
      type: "assistant",
      uuid,
      timestamp: "2026-08-01T05:00:01.000Z",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  writeFileSync(
    file,
    [
      user("u1", buildPrompt("SNAP", "40문장 써라", "/tmp/x/.dira/ontology")),
      asst("a1", "1. 1은 곱셈의 항등원이라"),
      user("u2", "[Request interrupted by user]"), // 중지가 남긴 것
      user("u3", "Continue from where you left off."), // `--resume`이 넣은 것
      asst("a2", "No response requested."), // 그 답
      user("u4", buildPrompt("SNAP", "어디까지 썼나", "/tmp/x/.dira/ontology")),
      "",
    ].join("\n"),
  );
  const { events } = await tailEvents(file, 0);
  assert.deepStrictEqual(
    toTurns(events).map((t) => t.text),
    ["40문장 써라", "1. 1은 곱셈의 항등원이라", "어디까지 썼나"],
  );
  // **버리기만 하면 사실을 잃는 줄이 하나 있다**(§비주얼 §24 — 새로고침해도 `중지됨`이 남는다).
  // `[Request interrupted by user]`의 존재가 곧 *앞 답이 중지됐다*이고, GUI는 그 사실을
  // 아무 데도 저장하지 않는다. 말풍선으로는 안 그리되 앞 답의 칸에 옮겨 적는다.
  assert.deepStrictEqual(
    toTurns(events).map((t) => t.stopped),
    [undefined, true, undefined],
  );
  // 글자가 한 자도 안 온 채로 멈췄다 — 옮겨 적을 답이 없다. 앞의 질문에 붙이지 않는다
  // (§비주얼 §24는 띠를 답의 산문 블록에 붙이고, 여기는 그 블록 자체가 없다)
  writeFileSync(
    file,
    [user("u6", buildPrompt("SNAP", "묻자마자 멈춤", "/tmp/x/.dira/ontology")), user("u7", "[Request interrupted by user]"), ""].join("\n"),
  );
  assert.deepStrictEqual(
    toTurns((await tailEvents(file, 0)).events).map((t) => [t.text, t.stopped]),
    [["묻자마자 멈춤", undefined]],
  );

  // 전문 일치라 **사람이 인용한 같은 문장은 안 삼킨다** — 이 셋에는 사람 글과 구분되는 플래그가 없다
  writeFileSync(file, user("u5", "왜 `[Request interrupted by user]`가 뜨나") + "\n");
  assert.strictEqual((await tailEvents(file, 0)).events.length, 1);
  assert.strictEqual(toTurns((await tailEvents(file, 0)).events).length, 1);
});

// ── 왕복 (§7 §답은 흐른다 · §도는 답을 멈춘다) ────────────────────────────────
//
// **진짜 `claude` 대신 우리가 쓴 `claude`를 PATH 앞에 세운다.** 실행층이 지키는 것은 자식이
// 무엇을 하느냐가 아니라 **그 stdout에서 무엇을 읽고 누가 핸들을 들고 있느냐**라, 그 계약을
// 그대로 흉내내는 30줄짜리 sh가 5분짜리 진짜 세션보다 정확한 픽스처다(실제 왕복은 티켓 `## 결과`).
// 스트리밍 이벤트 · 결과 객체 · 트랜스크립트 · `SIGTERM` 뒤 rc 143이 전부 실측 원문 모양이다.
const FAKE = mkdtempSync(path.join(tmpdir(), "ha-bin-"));
tmps.push(FAKE);
const ARGV = path.join(FAKE, "argv.log");
writeFileSync(
  path.join(FAKE, "claude"),
  `#!/bin/sh
# 가짜 claude. argv는 \`-p (--session-id|--resume) <uuid> …\`라 sid가 늘 $3이다.
sid="$3"
echo "$@" | head -1 >> "${ARGV}"   # 마지막 인자(프롬프트)가 여러 줄이라 첫 줄만 = 호출 한 번
tr="${TRANSCRIPTS}/$sid.jsonl"
say() { printf '%s\\n' "$1"; }
keep() {  # 중지·성공 양쪽에서 트랜스크립트가 정본이 된다(실측 ⑵)
  printf '{"type":"user","uuid":"u%s","timestamp":"2026-08-01T05:00:00.000Z","message":{"role":"user","content":"물음"}}\\n' "$$" >> "$tr"
  printf '{"type":"assistant","uuid":"a%s","timestamp":"2026-08-01T05:00:09.000Z","message":{"role":"assistant","content":[{"type":"text","text":"%s"}]}}\\n' "$$" "$1" >> "$tr"
}
delta() { say '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"'"$1"'"}},"parent_tool_use_id":null}'; }
case "$FAKE_MODE" in
  auth)   # 실패 ② — stream_event 0건이라 누적분이 비어 있다
    say '{"type":"result","is_error":true,"subtype":"success","api_error_status":401,"result":"Failed to authenticate. API Error: 401 OAuth access token is invalid."}'
    exit 1 ;;
  ratelimit)  # 티켓 87a80b94 실측 — 레이트리밋도 API 에러라 subtype이 success로 온다(401/403은 아니다)
    say '{"type":"result","is_error":true,"subtype":"success","api_error_status":null,"result":"weekly limit hit, resets later"}'
    exit 1 ;;
  hang)   # 중지 대상. SIGTERM을 받아 **스스로** 143으로 나가면서 받은 데까지를 남긴다
    trap 'keep "받은 데까지"; exit 143' TERM
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "받은 데까지"
    # 포그라운드 sleep이면 trap이 그게 끝난 뒤에 돈다. stdout을 떼는 것도 필수 —
    # 안 떼면 죽은 뒤에도 손자가 파이프를 물고 있어 부모의 \`close\`가 안 온다
    sleep 60 >/dev/null 2>&1 & wait ;;
  late)   # QA \`0a284011\` 실측 — **답 줄이 먼저 뜨고 프로세스는 한참 뒤에 죽는다**(5~40초 vs 14초).
          # 도는 중의 폴링이 그 줄을 집어 가므로 마지막 응답의 \`turns\`가 빈다
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "답"
    keep "답"
    sleep 1
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"답"}' ;;
  crash)  # 실패 ③ 재정의 실측(§7 §천장이 없다) — 결과 객체 없이 죽는다. 이 pid에 밖에서 보내는
          # SIGKILL을 재현한다(중지의 SIGTERM이 아니다 — 그건 못 잡는 신호라 트랩도 없다).
    echo "$$" > "$CRASH_PID"
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "쓰다 만 답"
    echo "boom: something broke" >&2
    sleep 60 >/dev/null 2>&1 & wait ;;
  gap)    # 요구 \`c5d287ac\` 재현 - 델타 -> 트랜스크립트에 기록 -> 도구 블록 시작 -> 몇 초 대기.
          # 산문을 쓰고 도구를 부르는 그 갈래다: 텍스트 블록이 끝나 \`keep\`이 정본을 남긴 뒤에도
          # \`message_start\`가 없어 \`live.partial\`은 그대로다 - 도구가 도는 2초 동안 같은 답이
          # \`turns\`와 \`partial\` 양쪽에 있다(§7 §누적기를 비우는 자리 - 고치기 전엔 두 벌로 뜬다)
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "답"
    keep "답"
    say '{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"Read"}},"parent_tool_use_id":null}'
    sleep 2
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"답"}' ;;
  interject)  # 참견 실측 재현(§7 §도는 답에 말을 건다) — stdin에서 최초 프롬프트 한 줄을 읽고,
              # 첫 턴이 끝난 뒤 stdin에 둘째 줄이 있으면(=참견) 그것으로 둘째 턴을 돈다.
    read -r _first
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "첫 답"
    keep "첫 답"
    sleep 1   # 참견 창 — 테스트가 이 사이에 sayAsk를 부른다
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"첫 답"}'
    if read -r _second; then
      say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
      delta "참견 답"
      # keep()은 uuid로 pid($$)를 쓴다 — 같은 스크립트 안에서 두 번 부르면 첫 턴의 줄과
      # uuid가 겹쳐 트랜스크립트가 둘을 하나로 합친다. 둘째 턴은 접미사를 달아 갈라 쓴다
      printf '{"type":"user","uuid":"u2%s","timestamp":"2026-08-01T05:00:10.000Z","message":{"role":"user","content":"참견"}}\n' "$$" >> "$tr"
      printf '{"type":"assistant","uuid":"a2%s","timestamp":"2026-08-01T05:00:19.000Z","message":{"role":"assistant","content":[{"type":"text","text":"참견 답"}]}}\n' "$$" >> "$tr"
      say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"참견 답"}'
    fi ;;
  activity)  # §7 §안심 장치 실측 — 생각 · 도구 · 글자 사이에 잠을 둬 폴링이 셋을 따로 잡을 창을 연다
    say '{"type":"system","subtype":"init","model":"claude-test-model"}'
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    say '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}},"parent_tool_use_id":null}'
    sleep 1
    say '{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"Read"}},"parent_tool_use_id":null}'
    sleep 1
    delta "답"
    sleep 1
    keep "답"
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"답"}' ;;
  *)
    say '{"type":"system","subtype":"init","model":"claude-test-model"}'   # --verbose가 섞는 줄. 결과가 아니다
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    say '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}},"parent_tool_use_id":null}'
    delta "앞부분"
    [ "$FAKE_MODE" = "stream" ] && sleep 2   # 델타 사이의 480ms(실측) 자리 — 도는 중을 재는 창
    delta " 뒷부분"
    keep "앞부분 뒷부분"
    say '{"type":"rate_limit_event"}'        # 결과를 "마지막 줄"로 집으면 여기서 틀린다
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"앞부분 뒷부분"}' ;;
esac
`,
  { mode: 0o755 },
);
chmodSync(path.join(FAKE, "claude"), 0o755);
const withFake = <T>(mode: string, fn: () => Promise<T>): Promise<T> => {
  const path0 = process.env.PATH;
  process.env.PATH = `${FAKE}:${path0 ?? ""}`; // 앞에 뜬다. `sleep`을 쓰므로 원래 PATH도 남긴다
  process.env.FAKE_MODE = mode;
  return fn().finally(() => {
    process.env.PATH = path0;
  });
};

/** 자식의 cwd는 **큐의 부모**다(`ask`) — 없는 디렉터리면 `spawn`이 `ENOENT`다. 실행층이 도는
 *  조건을 픽스처가 지운 채로 재면 세 테스트가 다 실패 ①로 뭉친다. */
const CWD = path.join(mkdtempSync(path.join(tmpdir(), "ha-cwd-")), ".dira");
tmps.push(path.dirname(CWD));

/** 화면이 하는 일과 **같은 폴링**: 세션·offset을 들고 다니고 `reset`이면 갈아 끼운다. */
function poller(projectId: string) {
  let session: string | null = null;
  let offset = 0;
  const turns: string[] = [];
  const next = async (): Promise<HomeChunk> => {
    const c = await pollHome(projectId, session, offset);
    session = c.sessionId;
    offset = c.offset;
    if (c.reset) turns.length = 0;
    turns.push(...c.turns.map((t) => t.text));
    return c;
  };
  const until = async (want: (c: HomeChunk) => boolean): Promise<HomeChunk> => {
    for (let i = 0; i < 600; i++) {
      const c = await next();
      if (want(c)) return c;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`15초 안에 조건이 안 됐다 (turns=${JSON.stringify(turns)})`);
  };
  return { turns, next, until };
}

test("흐르는 답 — 도는 동안은 stdout 누적분, 끝나면 정본이 트랜스크립트로 넘어간다", async () => {
  const project = { id: "stream-test", name: "큐", root: CWD };
  await withFake("stream", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);

    // ① 도는 중에 부분 텍스트가 온다. `thinking_delta`는 안 붙는다(본문이 빈 문자열이다)
    const mid = await poller(project.id).until((c) => c.partial !== "");
    assert.strictEqual(mid.partial, "앞부분");
    assert.strictEqual(mid.running, true);
    assert.strictEqual(mid.turns.length, 0); // 트랜스크립트에는 아직 아무것도 없다

    // ② 끝나는 순간 — 누적분이 비고 같은 응답의 `turns`가 그 답을 진짜 줄로 데려온다.
    //    **한 답이 두 벌로 그려지지 않는 자리가 이 두 줄이다.**
    const p = poller(project.id);
    const end = await p.until((c) => !c.running);
    assert.strictEqual(end.partial, "");
    assert.deepStrictEqual(p.turns, ["물음", "앞부분 뒷부분"]);
    assert.strictEqual(end.failed, null);
    assert.strictEqual(end.stopped, false);
  });
});

test("겹침 판정 — 도구가 도는 동안 트랜스크립트가 같은 답을 이미 들여도 partial은 빈 문자열이다 (요구 `c5d287ac`)", async () => {
  const project = { id: "gap-test", name: "큐", root: CWD };
  await withFake("gap", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);

    // 트랜스크립트가 답을 들인 바로 그 응답 — 도구는 아직 돈다(픽스처의 `sleep 2` 안).
    // 고치기 전 코드(`live.partial`을 `message_start`에서만 비움 + 겹침 판정 없음)에서는
    // 이 응답의 `partial`이 "답"이라 이 단언이 실패했다 — 실측은 `## 결과`에 있다.
    const p = poller(project.id);
    // 물음-답이 서로 다른 응답으로 갈라져 올 수 있다 — 델타(`c.turns`)가 아니라 누적분
    // (`p.turns`)이 두 줄 다 찰 때까지 기다린다. 델타 기준이면 "물음"만 들어온 응답에서
    // 조건이 풀려 바로 아래 단언이 ["물음"]과 맞부딪힌다(흔들림의 원인, 요구 `0edfbea5`).
    const mid = await p.until(() => p.turns.length > 1);
    assert.strictEqual(mid.running, true); // 도구가 아직 돈다 — 답은 끝난 게 아니다
    assert.deepStrictEqual(p.turns, ["물음", "답"]); // 같은 답이 turns에 한 벌
    assert.strictEqual(mid.partial, ""); // 겹침 판정 — 같은 답을 두 벌로 안 그린다

    // **다음 폴링도 비어 있다.** 답 줄은 앞 응답이 이미 집어 가 `turns`가 비므로, 겹침 판정이
    // 이 응답을 가리는 것으로 끝났다면 누적분이 다시 올라온다 — 신고된 겹침 화면이 그 창이다.
    const after = await p.next();
    assert.strictEqual(after.running, true); // 아직 도구가 돈다(픽스처의 `sleep 2` 안)
    assert.deepStrictEqual(after.turns, []); // 새 줄은 없다 = 겹침 판정이 다시 안 걸리는 자리
    assert.strictEqual(after.partial, "");
  });
});

test("`중지` — SIGTERM 하나로 끝나고, 받은 글은 남고, 다음 질문이 `--resume`으로 이어진다", async () => {
  const project = { id: "stop-test", name: "큐", root: CWD };
  await withFake("hang", async () => {
    const p = poller(project.id);
    assert.strictEqual(await startAsk(project, "긴 질문"), null);
    await p.until((c) => c.partial !== "");

    // **`중지`는 그 대화의 자식 하나다** — 인자가 project id가 아니라 session id다(§7)
    const live = await readSessionId(project.id);
    assert.ok(live);
    assert.strictEqual(stopAsk(live), true);
    assert.strictEqual(stopAsk(live), false); // 두 번 눌러도 신호는 하나다

    const end = await p.until((c) => !c.running);
    // **실패가 아니다**(§7: 실패 5종에 여섯 번째를 만들지 않는다). 받은 글은 트랜스크립트에 남는다
    assert.strictEqual(end.stopped, true);
    assert.strictEqual(end.failed, null);
    assert.strictEqual(end.partial, "");
    assert.deepStrictEqual(p.turns, ["물음", "받은 데까지"]);
    // 입력칸이 곧바로 열린다 — 서버가 아는 "도는 질문"이 없다
    assert.strictEqual(isAsking(project.id), false);
  });

  // 다음 질문은 **같은 대화**다. 중지가 세션 한 줄을 지우지 않았고, argv가 `--resume`이다
  const sid = await readSessionId(project.id);
  assert.ok(sid);
  await withFake("", async () => {
    assert.strictEqual(await startAsk(project, "다음 질문"), null);
    await poller(project.id).until((c) => !c.running);
  });
  const argv = readFileSync(ARGV, "utf8").trim().split("\n");
  assert.match(argv.at(-1) ?? "", new RegExp(`^-p --resume ${sid} `));
  assert.match(argv.at(-2) ?? "", new RegExp(`^-p --session-id ${sid} `)); // 첫 질문이 연 세션
  // 새 형식이 도구 표면을 안 넓혔다 — 늘어난 것은 출력 형식 셋뿐이다
  assert.match(
    argv.at(-1) ?? "",
    /--tools Read,Glob,Grep,Write,Edit,Bash .*--output-format stream-json --include-partial-messages --verbose/,
  );
});

test("§7-7 결정 4 - `중지`가 걸어 둔 참견도 같이 걷는다, 디스크에 안 남는다", async () => {
  const project = { id: "stop-interject-test", name: "큐", root: CWD };
  await withFake("hang", async () => {
    const p = poller(project.id);
    assert.strictEqual(await startAsk(project, "긴 질문"), null);
    await p.until((c) => c.partial !== "");

    const sid = await readSessionId(project.id);
    assert.ok(sid);
    assert.strictEqual(sayAsk(sid, "참견"), true);
    const mid = await p.until((c) => c.pendingInterject !== null);
    assert.strictEqual(mid.pendingInterject, "참견");

    assert.strictEqual(stopAsk(sid), true);
    const end = await p.until((c) => !c.running);
    // 말풍선(트랜스크립트)이 아니라 **서버가 붙든 대기 표시**만 걷힌다 - `runs`가 인메모리라
    // 이 값은 파일 어디에도 안 쓰인다(§Done when - 앱을 껐다 켜면 없다)
    assert.strictEqual(end.pendingInterject, null);
  });
});

test("실패 ③ 재정의 — 자식이 결과 객체 없이 죽으면 종료 코드(신호) · stderr 꼬리가 뜬다 (kill -9 실측)", async () => {
  const project = { id: "crash-test", name: "큐", root: CWD };
  const pidFile = path.join(mkdtempSync(path.join(tmpdir(), "ha-pid-")), "pid");
  tmps.push(path.dirname(pidFile));
  process.env.CRASH_PID = pidFile;
  try {
    await withFake("crash", async () => {
      const p = poller(project.id);
      assert.strictEqual(await startAsk(project, "죽을 질문"), null);
      // 이 시점엔 스크립트가 이미 pid 파일을 쓰고 지났다(같은 프로세스의 순차 실행 — 델타가
      // pid 기록보다 뒤 줄이다) — 그래서 폴링으로 기다린 뒤 곧장 읽어도 된다.
      await p.until((c) => c.partial !== "");

      // **밖에서 오는 `SIGKILL`**이다 — `stopAsk`의 `SIGTERM`이 아니다. 못 잡는 신호라 트랩이 없다.
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      process.kill(pid, "SIGKILL");

      const end = await p.until((c) => !c.running);
      assert.strictEqual(end.failed?.ok, false);
      // 이름은 낡았다 — 시계가 걷힌 뒤로 이 사유는 "죽음"이다(§7 §천장이 없다, `AnswerReason` 주석)
      assert.strictEqual(end.failed?.reason, "timeout");
      assert.match(end.failed?.output ?? "", /^signal SIGKILL/);
      assert.match(end.failed?.output ?? "", /boom: something broke/);
      // 부분 텍스트는 원인 원문이 아니다(§24 표 — exit/신호 · stderr 꼬리뿐) — 새다 나온 글자는
      // `output`이 아니라 이미 `partial`로 화면에 붙어 있었다
      assert.ok(!end.failed?.output.includes("쓰다 만 답"));
    });
  } finally {
    delete process.env.CRASH_PID;
  }
});

test("sayAsk — 도는 자식에게만 가고 다음 턴으로 선다, 참견 1개 = result 2개, runs 항목은 안 는다", async () => {
  const project = { id: "interject-test", name: "큐", root: CWD };
  await withFake("interject", async () => {
    const p = poller(project.id);
    assert.strictEqual(await startAsk(project, "질문"), null);

    const sid = await readSessionId(project.id);
    assert.ok(sid);

    // 첫 턴의 답은 이미 트랜스크립트에 있어도 **자식은 아직 산다**(픽스처의 `sleep 1` 안 —
    // `result`가 아직 안 왔다). 참견을 그 창에 민다 — 도는 턴 안으로 닿지 않는다는 것은
    // 아래 `result 2개`로 확인한다(닿았으면 result 하나에 두 답이 섞였을 것이다).
    const mid = await p.until((c) => c.turns.some((t) => t.text === "첫 답"));
    assert.strictEqual(mid.running, true);
    assert.deepStrictEqual(mid.runningSessions, [sid]);
    assert.strictEqual(sayAsk(sid, "참견"), true);
    // 새 `runs` 항목이 안 생겼다 — 도는 세션은 여전히 그 하나다(§안 갈리는 것 — 큐잉 층 0줄)
    const after = await p.next();
    assert.deepStrictEqual(after.runningSessions, [sid]);
    // §7-7 결정 4 - 밀자마자 그 글을 서버가 붙든다(`pollHome`이 이 값을 화면에 내려 준다)
    assert.strictEqual(after.pendingInterject, "참견");

    // **참견 1개 = result 2개** — 첫 턴이 끝나도 stdin이 안 닫혀 둘째 턴이 돌고, 둘 다 실린다
    const end = await p.until((c) => !c.running);
    assert.deepStrictEqual(p.turns, ["물음", "첫 답", "참견", "참견 답"]);
    assert.strictEqual(end.failed, null);
    // 다음 result가 그 참견의 처분을 정본에 넘겼다 - 붙든 값도 같이 걷힌다
    assert.strictEqual(end.pendingInterject, null);
    // 왕복 전체가 **한 프로세스**다(§안 갈리는 것) — 다음 질문도 같은 대화(--resume)로 잇는다
    assert.strictEqual(isAsking(project.id), false);
  });
});

test("sayAsk — 도는 자식이 없거나 이미 끝난 대화에는 false다", async () => {
  // 아무 것도 안 도는 임의 session id — 자식이 없다
  assert.strictEqual(sayAsk(randomUUID(), "아무 말"), false);

  const project = { id: "interject-done-test", name: "큐", root: CWD };
  await withFake("", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);
    await poller(project.id).until((c) => !c.running); // 끝날 때까지 기다린다
  });
  const sid = await readSessionId(project.id);
  assert.ok(sid);
  // 끝난 대화 — `runs`에서 이미 걷혔다(폴링이 집어 갔다)
  assert.strictEqual(sayAsk(sid, "이미 끝났다"), false);
});

test("§7 §안심 장치 — 생각 · 도구 · 글자가 흐르는 동안 활동 값이 각각 다르게 잡힌다", async () => {
  const project = { id: "activity-test", name: "큐", root: CWD };
  await withFake("activity", async () => {
    const p = poller(project.id);
    assert.strictEqual(await startAsk(project, "질문"), null);

    const thinking = await p.until((c) => c.activity !== null);
    assert.deepStrictEqual(thinking.activity, { kind: "thinking" });

    // **후보 구현이다 — 실측 대기**(위 픽스처 주석·머리 주석 `## 블록`). 틀렸으면 이 단계가
    // 그냥 안 걸리고 다음 상태로 못 넘어가 아래 `answering` 대기가 타임아웃으로 죽는다.
    const tool = await p.until((c) => c.activity?.kind === "tool");
    assert.deepStrictEqual(tool.activity, { kind: "tool", tool: "Read" });

    const answering = await p.until((c) => c.activity?.kind === "answering");
    assert.deepStrictEqual(answering.activity, { kind: "answering" });

    const end = await p.until((c) => !c.running);
    // 끝나면 볼 활동이 없다 — `partial`과 같은 근거(§7)
    assert.strictEqual(end.activity, null);
  });
});

test("activityFromEvent — 마지막 사건 하나를 활동 3종으로 옮긴다 (§7 §도는 워커 세션은 스레드에서도 돈다)", () => {
  const ev = (kind: StreamEvent["kind"], label = ""): StreamEvent => ({
    key: "k",
    ts: "2026-08-01T00:00:00.000Z",
    kind,
    label,
    summary: "",
    summaryMono: false,
    body: "",
    sidechain: false,
  });
  assert.deepStrictEqual(activityFromEvent(ev("thinking")), { kind: "thinking" });
  assert.deepStrictEqual(activityFromEvent(ev("tool_use", "Read")), { kind: "tool", tool: "Read" });
  // 나머지 전부(text · tool_result · prompt · interject)가 한 값으로 뭉친다
  for (const kind of ["text", "tool_result", "prompt", "interject"] as const) {
    assert.deepStrictEqual(activityFromEvent(ev(kind)), { kind: "answering" });
  }
  assert.strictEqual(activityFromEvent(null), null);
});

test("§7 §세션 정보 한 줄 — 모델은 `system`/`init` 레코드에서 와 대화 줄에 한 번 적힌다", async () => {
  const project = { id: "model-test", name: "큐", root: CWD };
  await withFake("", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);
    await poller(project.id).until((c) => !c.running);
  });
  const home = await readHome(project.id);
  assert.strictEqual(home.conversations[0]?.model, "claude-test-model");
});

test("실패 ② 인증 — 새 형식에서도 판정은 `api_error_status` 401이다", async () => {
  const project = { id: "auth-test", name: "큐", root: CWD };
  await withFake("auth", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);
    const end = await poller(project.id).until((c) => !c.running);
    assert.strictEqual(end.failed?.reason, "auth");
    assert.match(end.failed?.output ?? "", /401 OAuth access token is invalid/);
    assert.strictEqual(end.partial, ""); // 흐르다 만 글과 안 흐른 글이 구분된다
    assert.strictEqual(end.stopped, false);
  });
  // 세션을 못 연 채로 끝났으므로 그 줄은 **여전히 `fresh`다** — 다음 질문은 `--session-id`로
  // 다시 연다(안 열린 세션에 `--resume`을 걸면 그 화면은 영영 안 통한다)
  assert.strictEqual((await readHome(project.id)).conversations.at(-1)?.fresh, true);
});

test("실패 ⑤ 기타(레이트리밋 등) — subtype이 항상 success라 그 원문이 배너에 새면 안 된다(87a80b94)", async () => {
  const project = { id: "ratelimit-test", name: "큐", root: CWD };
  await withFake("ratelimit", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);
    const end = await poller(project.id).until((c) => !c.running);
    assert.strictEqual(end.failed?.reason, "other");
    assert.match(end.failed?.output ?? "", /weekly limit hit/);
    assert.doesNotMatch(end.failed?.output ?? "", /success/);
  });
});

test("한 대화에 한 질문 — 둘째는 기다리지 않고 거절되고, 폴링 한 번이 답을 집어 간다", async () => {
  // `claude`를 못 찾게 만들어 질문 하나를 **즉시** 끝낸다(§24 실패 ① spawn). 진짜 세션을
  // 띄우지 않고도 이 파일이 지키는 것(맵의 수명 · 실패 코드 · 다시 열림)이 전부 걸린다.
  const project = { id: "busy-test", name: "큐", root: path.join(LOCAL, "nowhere/.dira") };
  const path0 = process.env.PATH;
  process.env.PATH = "";
  try {
    assert.strictEqual(await startAsk(project, "질문 하나"), null); // 시작했다
    // 이 질문은 **이미 끝났다**(spawn이 즉시 실패한다) — 그래서 `도는 중`은 아니다.
    assert.strictEqual(isAsking(project.id), false);

    // 같은 대화의 둘째 — 큐잉이 아니라 **거절**이다(§7: 동시 실행 제한 층을 만들지 않는다).
    // 끝났어도 **아무도 안 집어 간 결과 객체가 그 줄에 있으면** 거절이다: 덮으면 그 실패가
    // 사람에게 한 번도 안 보인다(§7 §끝난 답을 아무도 안 집어 가는 창).
    const second = await startAsk(project, "질문 둘");
    assert.strictEqual(second?.reason, "busy");
    assert.strictEqual(second?.ok, false);

    // 폴링이 끝난 답을 집어 가면서 지운다 — 그래야 다음 질문이 열린다
    const chunk = await pollHome(project.id, null, 0);
    assert.strictEqual(chunk.running, false);
    assert.strictEqual(chunk.failed?.reason, "spawn");
    assert.match(chunk.failed?.output ?? "", /PATH에서 claude를 찾지 못했습니다/);
    assert.strictEqual(isAsking(project.id), false);

    // 같은 실패를 두 번 그리지 않는다 — 집어 간 뒤의 폴링에는 실패가 없다
    assert.strictEqual((await pollHome(project.id, null, 0)).failed, null);
    assert.strictEqual(await startAsk(project, "질문 셋"), null); // 다시 열렸다
    await pollHome(project.id, null, 0); // 뒷정리
  } finally {
    process.env.PATH = path0;
  }
});

/** **대화마다 따로 돈다**(§7 §대화마다 따로 돈다 — 요구 `4e9e54c5`, 답 `16601d5c` = (b)).
 *
 *  다섯을 한 픽스처에 건다. 다섯이 한 테스트인 이유는 전부 **맵의 키 하나**가 프로젝트에서
 *  세션으로 갈린 결과여서다 — 따로 재면 A가 도는 동안이라는 조건을 다섯 번 다시 만들어야 한다.
 *
 *  1. A가 도는 동안 **B의 질문이 받아들여진다**(종전에는 `busy`였다).
 *  2. **같은 대화의** 둘째 질문은 이제 실패가 아니라 참견이다(§7 §도는 답에 말을 건다 —
 *     이 티켓이 종전 실패 ④를 걷었다. 도는 자식의 stdin에 그대로 민다).
 *  3. `runningSessions`에 **둘 다** 든다. `running`은 보고 있는 대화(B)의 것이다.
 *  4. `중지`가 **그 대화의 자식만** 죽인다 — B는 그대로 돈다.
 *  5. **끝난 A의 결과 객체가 그 대화를 여는 폴링까지 남고**, `running`은 그 사이 false다. */
test("대화마다 따로 돈다 — A가 도는 중 B가 받아들여지고, 같은 대화 둘째는 참견이다", async () => {
  const id = "concurrent";
  const project = { id, name: "큐", root: CWD };
  await withFake("hang", async () => {
    const a = await newConversation(id);
    assert.strictEqual(await startAsk(project, "A 질문"), null);
    await poller(id).until((c) => c.partial !== ""); // A가 실제로 떴다

    // ② 같은 대화의 둘째 — **거절이 아니라 참견**이다(§7 §도는 답에 말을 건다)
    assert.strictEqual(await startAsk(project, "A 둘째"), null);

    // ① 다른 대화는 받는다 — 잠긴 단위가 프로젝트가 아니라 대화다
    const b = await newConversation(id);
    assert.notStrictEqual(b, a);
    assert.strictEqual(await startAsk(project, "B 질문"), null);

    // ③ 도는 목록에 둘 다 든다. `running`은 보고 있는 대화(= `current` = B)의 것이다
    const both = await poller(id).until((c) => c.runningSessions.length === 2);
    assert.deepStrictEqual([...both.runningSessions].sort(), [a, b].sort());
    assert.strictEqual(both.sessionId, b);
    assert.strictEqual(both.running, true);

    // ④ `중지`는 A의 자식 하나만 죽인다 — B를 멈추는 경로가 없다
    assert.strictEqual(stopAsk(a), true);
    const onlyB = await poller(id).until((c) => c.runningSessions.length === 1);
    assert.deepStrictEqual(onlyB.runningSessions, [b]);
    assert.strictEqual(onlyB.running, true); // 보고 있는 B는 그대로 돈다

    // ⑤ 끝난 A를 집어 갈 폴링이 여태 없었다. **그래도 결과가 남아 있다** — 안 남기면 A에서 난
    //    실패 5종이 사람에게 한 번도 안 보인다. 그리고 남아 있는 동안 A는 `도는 중`이 아니다
    assert.strictEqual(await switchConversation(id, a), true);
    const seenA = await pollHome(id, null, 0);
    assert.strictEqual(seenA.sessionId, a);
    assert.strictEqual(seenA.running, false); // 맵에 있어도 `result`가 찼으면 안 돈다
    assert.strictEqual(seenA.answered, true); // 이 폴링이 집어 갔다
    assert.strictEqual(seenA.stopped, true);
    assert.deepStrictEqual(seenA.runningSessions, [b]); // B는 여전히 돈다
    // 집어 간 뒤에는 없다 — 같은 것을 두 번 그리지 않는다(종전과 같은 선)
    assert.strictEqual((await pollHome(id, null, 0)).answered, false);

    stopAsk(b);
    await poller(id).until((c) => c.runningSessions.length === 0);
  });
});

/** 좌측 패널의 워커 세션 그룹 — **큐에서 파생되고 저장되지 않는다**(§7 좌측 패널 · `e85e8186`).
 *
 *  네 판정을 한 픽스처에 걸어 둔다. 넷이 한 테스트인 이유는 셋이 **같은 한 칸**(`current`)의
 *  갈래여서다: 무엇을 가리키느냐에 따라 화면이 대화 · 워커 세션 · 온보딩으로 갈린다.
 *
 *  1. **`current`가 큐에서 사라진 세션이면 대화 0건과 같다** — 500도 실패 ⑤도 아니다.
 *  2. **고르면 그 세션의 트랜스크립트가 그려지고 `conversations`에 줄이 안 생긴다**(답 2(c)).
 *  3. **끝난 워커 세션에 이어 묻기는 `--resume <워커 sid>` + 홈 플래그 한 벌이다**(답 1(b)).
 *  4. **도는 워커 세션에는 이어 묻지 못한다** — 화면의 잠금과 별개로 서버가 거절한다. */
test("워커 세션 — 사라진 `current`는 대화 0건과 같고, 고르면 그 트랜스크립트가 그려지고, 이어 묻기는 `--resume`이다", async () => {
  const id = "worker-sessions";
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-ws2-")), ".dira");
  tmps.push(path.dirname(root));
  mkdirSync(path.join(root, "tickets"), { recursive: true });
  // 자식의 cwd는 큐의 부모다 — `mkdtemp`가 만든 그 디렉터리라 이미 실재한다
  writeFileSync(registryPath(), JSON.stringify({ version: 1, projects: [{ id, name: "큐", root }] }));

  const run = uuid(51); // 도는 워커 세션(`.wip`)
  const done = uuid(52); // 끝난 워커 세션(`.done`)
  const ghost = uuid(53); // 큐에 없는 세션 — 티켓이 사라진 뒤의 `current`
  const put = (name: string, fm: string) =>
    writeFileSync(path.join(root, "tickets", name), `---\n${fm}---\n\n본문\n`);
  put("aaaa1111.wip.md", `ticket: aaaa1111\ntitle: 도는 티켓\nsession_id: ${run}\nowner: developer / w1-deadbeef\n`);
  put("aaaa2222.done.md", `ticket: aaaa2222\ntitle: 끝난 티켓\nsession_id: ${done}\nowner: pm / w3-deadbeef\n`);
  // 워커 세션의 트랜스크립트는 **워크트리 cwd 슬러그** 아래 있다 — `findTranscript`가 cwd와
  // 무관하게 찾는다는 것이 이 티켓이 뜨는 근거다(§7 실측, `b96e7996`)
  writeFileSync(
    path.join(TRANSCRIPTS, `${done}.jsonl`),
    JSON.stringify({
      type: "user",
      uuid: "wq",
      timestamp: "2026-08-01T05:00:00.000Z",
      message: { role: "user", content: "워커가 받은 지시" },
    }) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        uuid: "wa",
        timestamp: "2026-08-01T05:00:09.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "워커가 한 말" }] },
      }) +
      "\n",
  );

  // ① 사라진 세션을 가리키는 `current`. 파일에는 그 값이 그대로 있다(관문은 `sessionIdOf`뿐)
  writeFileSync(sessionsPath(), JSON.stringify({ [id]: { conversations: [], current: ghost } }));
  assert.strictEqual((await readHome(id)).current, ghost);
  const gone = await pollHome(id, null, 0);
  assert.strictEqual(gone.sessionId, null); // **대화 0건과 같다** — 체크가 갈 자리가 없다
  assert.deepStrictEqual(gone.turns, []);
  assert.strictEqual(gone.failed, null); // 실패 ⑤가 아니다(줄 자체가 없다)
  // 목록은 그대로 뜬다 — 도는 것이 먼저고 워커 이름·제목·해시가 큐에서 온다
  assert.deepStrictEqual(
    gone.workers.map((w) => [w.id, w.worker, w.title, w.hash, w.running]),
    [
      [run, "w1", "도는 티켓", "aaaa1111", true],
      [done, "w3", "끝난 티켓", "aaaa2222", false],
    ],
  );
  assert.strictEqual(await switchConversation(id, ghost), false); // 실재하지 않는 줄은 안 받는다

  // ② 고르면 그 세션이 홈 스레드에 열린다. **`conversations`에 줄이 안 생긴다**
  assert.strictEqual(await switchConversation(id, done), true);
  const opened = await pollHome(id, null, 0);
  assert.strictEqual(opened.sessionId, done);
  assert.deepStrictEqual(opened.turns.map((t) => t.text), ["워커가 받은 지시", "워커가 한 말"]);
  assert.deepStrictEqual(opened.conversations, []); // 바뀐 것은 `current` 한 칸이다
  assert.deepStrictEqual((await readHome(id)).conversations, []);

  // ③ 끝난 워커 세션에 이어 묻기 — 홈 플래그 한 벌 · `--resume <워커 sid>`
  const project = { id, name: "큐", root };
  await withFake("", async () => {
    assert.strictEqual(await startAsk(project, "이 세션에서 무엇을 했나"), null);
    await poller(id).until((c) => !c.running);
  });
  const argv = readFileSync(ARGV, "utf8").trim().split("\n");
  assert.match(argv.at(-1) ?? "", new RegExp(`^-p --resume ${done} `));
  assert.match(argv.at(-1) ?? "", /--tools Read,Glob,Grep,Write,Edit,Bash --strict-mcp-config --dangerously-skip-permissions/);
  // §7-5 이후 경로 스코프가 통째로 없다 — `Write(`·`Edit(` 토큰이 argv 어디에도 없다
  assert.ok(!(argv.at(-1) ?? "").match(/Write\(|Edit\(/));
  // **`--verbose` 바로 뒤는 이제 언어 층 둘이다**(§0-16 §주입 §개정 3-4 — `--append-system-prompt`).
  // 그 값이 여러 줄이라 `head -1`이 지침 블록의 머리에서 끊는다 — 이 큐에 `personas/`가 없어도
  // 프롬프트가 스냅샷으로 시작하는 것 자체는 argv로는 더 안 보인다(`buildPrompt` 단위 테스트가
  // 이미 그 사실을 지킨다 — 페르소나가 없으면 스냅샷이 맨 앞이다).
  assert.match(
    argv.at(-1) ?? "",
    / --verbose --append-system-prompt ===== 한국어 문장 지침 \(fluent-korean, MIT \(c\) 2026 snflkd\) =====$/,
  );

  // ③-b 페르소나 파일이 생기면 **다음 질문부터** 프롬프트 맨 앞에 뜬다 — `resolveConfig` →
  //     `personaBlock` → `buildPrompt` → spawn으로 이어졌음의 증거인데, `--append-system-prompt`가
  //     `--verbose` 바로 뒤에 낀 뒤로는 `head -1`이 그 지침 블록 머리에서 끊어 argv로는 더 안
  //     보인다(위 §-1394 주석과 같은 이유) — `personaBlock`·`buildPrompt` 단위 테스트가 이 사실을
  //     대신 지킨다. 여기서는 스폰 자체가 됐다는 것만 argv 줄 수로 확인한다.
  const before = readFileSync(ARGV, "utf8").trim().split("\n").length;
  const profileDir = path.join(root, "personas", "archive-manager");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(path.join(profileDir, "PROFILE.md"), "나는 이 큐의 아카이브 담당이다.\n");
  await withFake("", async () => {
    assert.strictEqual(await startAsk(project, "이제 누구냐"), null);
    await poller(id).until((c) => !c.running);
  });
  assert.strictEqual(readFileSync(ARGV, "utf8").trim().split("\n").length, before + 1);
  // 이어 물어도 대화 목록은 0건이다 — 사람 대화 20을 워커 세션이 밀어내지 않는다
  assert.deepStrictEqual((await readHome(id)).conversations, []);
  assert.strictEqual((await readHome(id)).current, done);

  // ④ 도는 워커 세션 — 서버가 거절한다(화면의 `보내기` 잠금은 폼 상태라 새로고침에 풀린다)
  assert.strictEqual(await switchConversation(id, run), true); // 보는 것까지는 뜬다
  const refused = await startAsk(project, "지금 무엇을 하고 있나");
  assert.strictEqual(refused?.ok, false);
  assert.strictEqual(refused?.reason, "other"); // 여섯 번째 실패 코드를 안 만든다
  assert.match(refused?.output ?? "", /도는 워커 세션에는 여기서 말을 걸 수 없습니다 · 참견은 aaaa1111 상세에서/);
  assert.strictEqual(isAsking(id), false); // 세션을 아예 안 띄웠다
});

test("워커 세션 - 완료된 codex 기록이 뜬다. 워커 할당이 없어도, 전환·새로고침 뒤에도 같고, 다른 프로젝트나 모호한 연결은 빈 상태다 (요구 `756ebb05`)", async () => {
  const mk = (tag: string) => {
    const root = path.join(mkdtempSync(path.join(tmpdir(), `ha-cx-${tag}-`)), ".dira");
    tmps.push(path.dirname(root));
    mkdirSync(path.join(root, "tickets"), { recursive: true });
    return root;
  };
  const rootA = mk("a");
  const rootB = mk("b");
  writeFileSync(
    registryPath(),
    JSON.stringify({ version: 1, projects: [{ id: "cxa", name: "A", root: rootA }, { id: "cxb", name: "B", root: rootB }] }),
  );
  const sidOk = uuid(61);
  const sidAmb = uuid(62);
  const sidMiss = uuid(63);
  const put = (root: string, hash: string, sid: string) =>
    writeFileSync(path.join(root, "tickets", `${hash}.done.md`), `---\nticket: ${hash}\ntitle: t${hash}\nsession_id: ${sid}\n---\n\n본문\n`);
  put(rootA, "cc000001", sidOk);
  put(rootA, "cc000002", sidAmb);
  put(rootA, "cc000003", sidMiss);
  put(rootB, "cc000001", sidOk); // 다른 프로젝트에 같은 쌍의 티켓이 있어도 자기 cwd 밖 기록은 안 읽는다

  const prevHome = process.env.CODEX_HOME;
  const cxHome = mkdtempSync(path.join(tmpdir(), "ha-cxhome-"));
  tmps.push(cxHome);
  process.env.CODEX_HOME = cxHome;
  try {
    const dir = path.join(cxHome, "sessions", "2026", "10", "10");
    mkdirSync(dir, { recursive: true });
    const rec = (o: object) => JSON.stringify(o) + "\n";
    let n = 0;
    const rollout = (cwd: string, hash: string, sid: string, answer: string) => {
      const out = JSON.stringify({ output: `---\nticket: ${hash}\ntitle: t\nsession_id: ${sid}\n---\n\n## Goal\nx` });
      const f = path.join(dir, `rollout-2026-10-10T00-00-0${n++}-fx.jsonl`);
      writeFileSync(
        f,
        rec({ timestamp: "2026-10-10T01:00:00.000Z", type: "session_meta", payload: { cwd } }) +
          rec({ timestamp: "2026-10-10T01:00:01.000Z", type: "response_item", payload: { type: "custom_tool_call_output", id: "o1", call_id: "c", output: [{ type: "input_text", text: out }] } }) +
          rec({ timestamp: "2026-10-10T01:00:02.000Z", type: "response_item", payload: { type: "message", id: "m1", role: "assistant", content: [{ type: "output_text", text: answer }] } }),
      );
    };
    rollout(path.join(path.dirname(rootA), ".dira", "worktrees", "w1"), "cc000001", sidOk, "코덱스가 한 말");
    rollout(path.join(path.dirname(rootA), ".dira", "worktrees", "w1"), "cc000002", sidAmb, "모호 하나");
    rollout(path.join(path.dirname(rootA), ".dira", "worktrees", "w2"), "cc000002", sidAmb, "모호 둘");

    // 워커 할당은 없다(`.done`이고 어떤 워커도 안 쥐고 있다). 고르면 저장된 기록이 뜬다
    assert.strictEqual(await switchConversation("cxa", sidOk), true);
    const first = await pollHome("cxa", null, 0);
    assert.strictEqual(first.sessionId, sidOk);
    assert.ok(first.turns.some((t) => t.text === "코덱스가 한 말"));
    // 다른 세션(대화 0건이라 비운다)으로 갔다 돌아와도, 새로고침(offset 0)해도 같다
    assert.strictEqual(await switchConversation("cxa", sidMiss), true);
    assert.strictEqual(await switchConversation("cxa", sidOk), true);
    const again = await pollHome("cxa", null, 0);
    assert.deepStrictEqual(again.turns.map((t) => t.text), first.turns.map((t) => t.text));
    // 이어 읽기는 새 사건이 없으면 비어 있다
    assert.deepStrictEqual((await pollHome("cxa", sidOk, first.offset)).turns, []);

    // 다른 프로젝트: 같은 쌍의 티켓이 있어도 그 프로젝트 cwd 안의 기록이 아니라 빈 상태다
    assert.strictEqual(await switchConversation("cxb", sidOk), true);
    const other = await pollHome("cxb", null, 0);
    assert.deepStrictEqual(other.turns, []);
    // 파일이 없다 / 같은 쌍을 읽은 파일이 둘이다 = 모호: 다른 파일로 대체하지 않고 빈 상태다
    for (const sid of [sidMiss, sidAmb]) {
      assert.strictEqual(await switchConversation("cxa", sid), true);
      const c = await pollHome("cxa", null, 0);
      assert.deepStrictEqual(c.turns, []);
      assert.strictEqual(c.sessionId, sid);
    }
  } finally {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
  }
});

test("도는 워커 세션은 스레드에서도 돈다 — 활동은 트랜스크립트의 마지막 사건에서, 그 판정이 폴링을 안 끊는다 (§7 · 요구 `161a881e`)", async () => {
  const id = "worker-live-activity";
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-wla-")), ".dira");
  tmps.push(path.dirname(root));
  mkdirSync(path.join(root, "tickets"), { recursive: true });
  writeFileSync(registryPath(), JSON.stringify({ version: 1, projects: [{ id, name: "큐", root }] }));

  const run = uuid(61);
  const ticketPath = path.join(root, "tickets", "wla00001.wip.md");
  writeFileSync(
    ticketPath,
    `---\nticket: wla00001\ntitle: 도는 티켓\nsession_id: ${run}\nowner: developer / w1-deadbeef\n---\n\n본문\n`,
  );
  writeFileSync(
    path.join(TRANSCRIPTS, `${run}.jsonl`),
    JSON.stringify({
      type: "user",
      uuid: "u1",
      timestamp: "2026-08-01T05:00:00.000Z",
      message: { role: "user", content: "티켓 배정" },
    }) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-08-01T05:00:05.000Z",
        message: { role: "assistant", content: [{ type: "tool_use", name: "Read", input: { file_path: "x" } }] },
      }) +
      "\n",
  );
  writeFileSync(sessionsPath(), JSON.stringify({ [id]: { conversations: [], current: run } }));

  // ① `.wip`인 동안 — 활동이 마지막 사건(`tool_use` · Read)에서 온다. `running`(우리 자식)은
  //    이 세션에 대해 영영 false다 — 남의 프로세스라 `runs` 맵에 없다.
  const wip = await pollHome(id, null, 0);
  assert.strictEqual(wip.sessionId, run);
  assert.strictEqual(wip.running, false);
  assert.deepStrictEqual(wip.activity, { kind: "tool", tool: "Read" });
  // **`turns.length > 0`인데도 안 끊긴다** — `pollDone`이 `turns`가 아니라 `workers` 목록의
  // `.wip`을 보기 때문이다(안 그러면 활동이 뜨는 바로 그 폴링이 마지막 폴링이 된다).
  assert.ok(wip.turns.length > 0);
  assert.strictEqual(wip.done, false);

  // ② 티켓이 끝난다(`.wip` → `.done`) — **트랜스크립트에는 새 줄이 안 붙는다**(이 전환은 큐
  //    파일 쪽 사실이지 트랜스크립트 쪽 사실이 아니다 — `offset`을 그대로 넘겨 그것을 재현한다).
  //    그런데도 다음 폴링에서 활동이 사라지고 끊어도 되는 근거가 뜬다: `workers` 목록 자체가
  //    매 폴링 큐를 다시 읽어 그 전환을 안다(`turns`가 0건이어도 편지 온다).
  const donePath = path.join(root, "tickets", "wla00001.done.md");
  writeFileSync(donePath, readFileSync(ticketPath, "utf8"));
  rmSync(ticketPath);
  const after = await pollHome(id, run, wip.offset);
  assert.deepStrictEqual(after.turns, []); // 새로 읽을 줄이 없다는 것이 이 재현의 핵심이다
  assert.strictEqual(after.activity, null);
  assert.strictEqual(after.done, true);
});

test("폴링을 끊는 근거는 `running`이 아니라 **답이 왔다**다 (§7 §폴링은 서버가 잊어도 안 끊긴다)", () => {
  const answer = { key: "1", role: "answer" as const, text: "답" };
  const workerRow = (running: boolean) => [
    { id: "w", worker: "w1", title: "제목", stem: "s", hash: "h", running, persona: "", count: 1 },
  ];
  const chunk = (c: Partial<Parameters<typeof pollDone>[0]>) =>
    pollDone({ running: false, turns: [], answered: false, sessionId: null, workers: [], ...c });

  // ① **정상 종료 — `turns`가 비어도 끝이다.** 이 한 줄이 QA `0a284011`이 잡은 자리다:
  //    답 줄은 프로세스가 죽기 한참 전에 트랜스크립트에 뜨고 도는 중의 폴링이 그것을 이미
  //    집어 갔다(`offset`이 밀렸다). 실행층이 결과 객체를 넘긴 것(`answered`)이 근거다.
  assert.strictEqual(chunk({ answered: true }), true);
  // ② 빈 종료 — `running: false`인데 아무 증거도 없다. `runs`가 휘발한 자리다(dev recompile).
  //    **안 끊는다** — 종전에는 여기서 끊어서 화면이 질문만 든 채 얼었다.
  assert.strictEqual(chunk({}), false);
  // ③ 도는 중 — 예나 지금이나 안 끊는다.
  assert.strictEqual(chunk({ running: true }), false);
  // ④ 휘발한 뒤의 복구 경로. 맵이 없어 `answered`는 영영 false이고, 늦게 끝낸 자식이 쓴 답
  //    줄을 집어 가는 이 폴링이 끊는 자리다.
  assert.strictEqual(chunk({ turns: [answer] }), true);
  // ⑤ 실패·`중지됨`은 따로 안 본다 — 둘 다 결과 객체가 있어야 채워지므로 ①에 이미 든다.
  //    글자 한 자 오기 전에 누른 `중지`(새 줄도 실패도 없다)가 그 경계다.
  assert.strictEqual(chunk({ answered: true, turns: [] }), true);
  // ⑥ **워커 세션이 `.wip`인 동안은 `turns`를 아예 안 본다**(§7 §도는 워커 세션은 스레드에서도
  //    돈다 — 요구 `161a881e`). `workers`가 없으면 이 한 줄이 `turns.length > 0` 하나로
  //    참이 되어, 활동이 뜨는 바로 그 첫 폴링이 마지막 폴링이 된다.
  assert.strictEqual(chunk({ turns: [answer], sessionId: "w", workers: workerRow(true) }), false);
  // ⑦ **`.done`으로 갈리면 `turns`가 0건이어도 끊는다** — 그 전환은 큐 파일 쪽 사실이라
  //    트랜스크립트에 새 줄이 없어도(`turns: []`) `workers` 목록만으로 이미 안다.
  assert.strictEqual(chunk({ turns: [], sessionId: "w", workers: workerRow(false) }), true);
});

/** **답이 뜬 그 폴링에서 잠금을 푼다**(`ef6cfc76` — QA `0a284011` 실측 재현).
 *
 *  위 단위 판정을 실행층 왕복에 걸어 둔다: 눈으로는 `pollDone`의 두 항이 다 그럴듯해서
 *  (`turns`도 끝의 증거이긴 하다) **어느 응답에 무엇이 들어 있는지**를 재야 갈린다. */
test("답 줄을 도는 중에 집어 가도 프로세스가 죽는 폴링에서 끊는다 (`turns`가 빈 종료)", async () => {
  const project = { id: "late-exit", name: "큐", root: CWD };
  await withFake("late", async () => {
    assert.strictEqual(await startAsk(project, "질문"), null);
    const p = poller(project.id);

    // ① 답 줄이 **도는 중에** 온다 — 여기서 `offset`이 밀린다. 아직 끝이 아니다
    const mid = await p.until((c) => c.turns.length > 0);
    assert.strictEqual(mid.running, true);
    assert.strictEqual(mid.answered, false);
    assert.strictEqual(mid.done, false);

    // ② 프로세스가 죽는 폴링 — **`turns`는 비어 있는데 끝이다.** 종전에는 여기가 false라
    //    화면이 천장 5분까지 `보내기`·패널 줄·`새 대화`를 잠갔다(실측 295~300초)
    const end = await p.until((c) => !c.running);
    assert.deepStrictEqual(end.turns, []);
    assert.strictEqual(end.answered, true);
    assert.strictEqual(end.done, true);
    assert.deepStrictEqual(p.turns, ["물음", "답"]); // 답은 이미 화면에 있다
  });
});

/** `pollHome`의 계약 — 넘긴 `sessionId`는 offset 리셋 판단에만 쓰이고, 실제로 도는 대화는
 *  항상 서버의 지금 `current`다(§1159~1163). **화면의 유령 진행 표식 가드(`18bce04e`)가
 *  딛는 전제가 이것이다**: 대화 A를 향해 쐈던 왕복이 그 사이 `current`가 B로 넘어간 뒤에
 *  도착하면, 응답은 A가 아니라 B의 것으로 온다 — 화면은 `r.sessionId !== target`으로 그
 *  응답을 버려야 한다(`components/home-ui.tsx`의 `poll()`). 이 계약이 조용히 바뀌면(예:
 *  넘긴 sessionId로 데이터를 고르게 바뀌면) 그 가드는 죽은 코드가 되고 아무도 모른다 —
 *  여기서 고정한다. */
test("pollHome — 왕복 사이 current가 다른 대화로 넘어가면 옛 target으로 물어도 새 대화가 온다", async () => {
  const project = { id: "stale-poll-test", name: "큐", root: CWD };
  await withFake("hang", async () => {
    assert.strictEqual(await startAsk(project, "A"), null);
    const p = poller(project.id);
    await p.until((c) => c.partial !== ""); // A가 도는 중
    const sidA = await readSessionId(project.id);
    assert.ok(sidA);

    // A는 그대로 두고(안 죽인다) 새 대화 B를 연다 — `current`가 B로 넘어간다(§7 §대화가 여럿이다)
    const sidB = await newConversation(project.id);
    assert.notStrictEqual(sidB, sidA);

    // 화면이 A를 향해 이미 쐈던 왕복(target=sidA)이 지금 도착한다고 가정 — 서버는 넘긴 값을
    // 데이터 선택에 안 쓴다. 응답은 B고, `reset`이 떠서 옛 offset을 못 이어붙인다.
    const stale = await pollHome(project.id, sidA, 999);
    assert.strictEqual(stale.sessionId, sidB);
    assert.strictEqual(stale.reset, true);

    assert.strictEqual(stopAsk(sidA), true); // 정리 — 도는 A를 죽인다
  });
});

// ── 스케줄 (§7-2) ────────────────────────────────────────────────────────────

/** cron 판정은 머신 로컬 시각(`Date` getter)으로 도므로, 테스트도 로컬 컴포넌트로 시각을
 *  짓는다 — ISO+오프셋 문자열을 파싱하면 이 프로세스가 도는 시간대에 따라 기대값이 갈린다. */
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

test("§7-2 판정 — 단발은 창 안에서 한 번, last가 있으면 다시 안 돈다, 31일보다 오래면 안 돈다", () => {
  const when = "2026-08-20T09:00:00+09:00";
  const at = Date.parse(when);
  const created = at - 60_000;

  assert.strictEqual(judgeSchedule({ when, lastDueMs: null, createdMs: created, nowMs: at - 1000 }), null);
  assert.strictEqual(judgeSchedule({ when, lastDueMs: null, createdMs: created, nowMs: at + 1000 }), at);
  // 이미 돌았다 — `last`가 있으면 다시 안 돈다(켜고 끄는 칸이 없다)
  assert.strictEqual(judgeSchedule({ when, lastDueMs: at, createdMs: created, nowMs: at + 10_000_000 }), null);
  // 31일보다 오래 지난 단발은 앱을 켜도 안 돈다(§7-2 수용조건) — 창의 시작이 그 전으로 안 밀린다
  assert.strictEqual(
    judgeSchedule({ when, lastDueMs: null, createdMs: created, nowMs: at + SCHEDULE_LOOKBACK_MS + 60_000 }),
    null,
  );
});

test("§7-2 판정 — 매일 cron은 창 안에 낀 여러 9시 중 마지막 것 하나만 회차가 된다(몰아 돌리지 않는다)", () => {
  const createdMs = local(2026, 8, 17, 0, 0);
  const nowMs = local(2026, 8, 19, 10, 0); // 이틀치(18일·19일) 9시가 창 안에 다 든다
  const due = judgeSchedule({ when: "0 9 * * *", lastDueMs: null, createdMs, nowMs });
  assert.strictEqual(due, local(2026, 8, 19, 9, 0));
  // 그 due를 last로 다시 재면 다음 9시 전까지는 안 돈다
  assert.strictEqual(judgeSchedule({ when: "0 9 * * *", lastDueMs: due, createdMs, nowMs: due! + 3_600_000 }), null);
});

test("§7-2 판정 — 매주(요일 하나)·매월(일 하나) cron도 로컬 시각 필드로 맞는다", () => {
  const dow = new Date(2026, 7, 24).getDay(); // 2026-08-24의 요일 번호(값 자체는 안 가정한다)
  const weekly = judgeSchedule({
    when: `0 9 * * ${dow}`,
    lastDueMs: null,
    createdMs: local(2026, 8, 17, 0, 0),
    nowMs: local(2026, 8, 24, 9, 30),
  });
  assert.strictEqual(weekly, local(2026, 8, 24, 9, 0));

  const monthly = judgeSchedule({
    when: "0 9 1 * *",
    lastDueMs: null,
    createdMs: local(2026, 8, 1, 0, 0),
    nowMs: local(2026, 9, 1, 9, 30),
  });
  assert.strictEqual(monthly, local(2026, 9, 1, 9, 0));
});

test("§7-2 §관문 — 못 읽는 when(필드 수 틀림 · 파싱 불가)은 없는 것으로 친다", () => {
  assert.strictEqual(judgeSchedule({ when: "0 9 * *", lastDueMs: null, createdMs: 0, nowMs: 10 ** 12 }), null);
  assert.strictEqual(judgeSchedule({ when: "not-a-date", lastDueMs: null, createdMs: 0, nowMs: 10 ** 12 }), null);
  assert.strictEqual(isOnceWhen("2026-08-20T09:00:00+09:00"), true);
  assert.strictEqual(isOnceWhen("0 9 * * *"), false);
  assert.strictEqual(isValidWhen("0 9 1 * *"), true); // 매월
  assert.strictEqual(isValidWhen("0 9 * * 1"), true); // 매주
  assert.strictEqual(isValidWhen("2026-08-20T09:00:00+09:00"), true); // 단발
  assert.strictEqual(isValidWhen("* * * *"), false); // 필드 4개
  assert.strictEqual(isValidWhen("0 9 mon * *"), false); // 정수·`*` 아닌 자리
});

test("§7-2 §손으로 쓰는 cron 칸 — 리스트·범위·스텝을 받고, 이름·매크로·6필드·범위 밖 값은 문다", () => {
  assert.strictEqual(isValidWhen("*/10 9-18 * * 1-5"), true);
  assert.strictEqual(isValidWhen("0,30 9 * * *"), true); // 목록
  assert.strictEqual(isValidWhen("0 9 1-5,10 * *"), true); // 범위+목록 섞임
  assert.strictEqual(isValidWhen("0 */2 * * *"), true); // 시 스텝
  assert.strictEqual(isValidWhen("*/5 * * * *"), true); // §매 N분

  assert.strictEqual(isValidWhen("0 9 * * MON"), false); // 요일 이름
  assert.strictEqual(isValidWhen("0 9 * JAN *"), false); // 월 이름
  assert.strictEqual(isValidWhen("@daily"), false); // 매크로
  assert.strictEqual(isValidWhen("0 0 * * * *"), false); // 6필드(초)
  assert.strictEqual(isValidWhen("60 9 * * *"), false); // 분 범위 밖(0-59)
  assert.strictEqual(isValidWhen("0 24 * * *"), false); // 시 범위 밖(0-23)
  assert.strictEqual(isValidWhen("0 9 0 * *"), false); // 일 범위 밖(1-31)
  assert.strictEqual(isValidWhen("0 9 * 13 *"), false); // 월 범위 밖(1-12)
  assert.strictEqual(isValidWhen("0 9 * * 7"), false); // 요일 범위 밖(0-6, 7 안 받는다)
  assert.strictEqual(isValidWhen("0 9 30 2 *"), true); // 문법은 유효 — 실제 회차 없음은 nextScheduleDue의 몫
});

test("§7-2 §일과 요일이 둘 다 `*`가 아니면 AND — vixie의 OR을 안 들인다", () => {
  const dow = new Date(2026, 7, 24).getDay(); // 2026-08-24의 실제 요일
  const otherDow = (dow + 1) % 7;
  // dom=24 AND dow=otherDow(24일의 실제 요일이 아님) → OR이면 dom=24라 맞지만 AND라 안 맞아야 한다
  const due = judgeSchedule({
    when: `0 9 24 * ${otherDow}`,
    lastDueMs: null,
    createdMs: local(2026, 8, 1, 0, 0),
    nowMs: local(2026, 8, 24, 9, 30),
  });
  assert.strictEqual(due, null);
  const dueBoth = judgeSchedule({
    when: `0 9 24 * ${dow}`,
    lastDueMs: null,
    createdMs: local(2026, 8, 1, 0, 0),
    nowMs: local(2026, 8, 24, 9, 30),
  });
  assert.strictEqual(dueBoth, local(2026, 8, 24, 9, 0));
});

test("§7-2 §스텝 — `*/10 9-18 * * 1-5`가 평일 09:00·09:10을 맞고 09:15는 스텝 밖이다", () => {
  const when = "*/10 9-18 * * 1-5";
  const due1 = judgeSchedule({
    when,
    lastDueMs: null,
    createdMs: local(2026, 8, 24, 0, 0),
    nowMs: local(2026, 8, 24, 9, 10),
  });
  assert.strictEqual(due1, local(2026, 8, 24, 9, 10));
  const dueMiss = judgeSchedule({
    when,
    lastDueMs: local(2026, 8, 24, 9, 10),
    createdMs: local(2026, 8, 24, 0, 0),
    nowMs: local(2026, 8, 24, 9, 15),
  });
  assert.strictEqual(dueMiss, null); // 09:15는 스텝(0,10,20,...)에 안 낀다
});

test("nextScheduleDue — 31일 안에 맞는 분이 없으면 null이다(방어값 없음, §7-2)", () => {
  // 2월엔 30일이 없다 — dom=30 AND month=2는 31일 캡 안에서 영영 안 맞는다
  const r = nextScheduleDue(
    { when: "0 0 30 2 *", created: new Date(local(2026, 8, 17, 0, 0)).toISOString() },
    local(2026, 8, 17, 0, 0),
  );
  assert.strictEqual(r, null);
});

/** §비주얼 §62 (3) §다음 예정 시각 — `judgeSchedule`과 짝인 순수 함수. 저건 "지금 돌아야
 *  하나"(트리거)를 묻고 이건 "다음엔 언제 돌 것 같나"(화면 값)를 묻는다 — 같은 `windowStart`
 *  셈이 `overdue`의 경계가 된다는 것이 이 절이 지키는 계약이다. */
test("nextScheduleDue — 단발: last 있으면 overdue, 31일 넘게 지나도 overdue, 미래는 아니다", () => {
  const when = "2026-08-20T09:00:00+09:00";
  const at = Date.parse(when);
  const created = at - 60_000;

  // 아직 안 온 미래 — overdue 아니다
  assert.deepStrictEqual(nextScheduleDue({ when, created: new Date(created).toISOString() }, at - 1000), {
    at,
    overdue: false,
  });
  // 이미 돌았다 — `last`가 있으면 무조건 overdue(재판정 없이 즉시 안다)
  assert.deepStrictEqual(
    nextScheduleDue(
      { when, created: new Date(created).toISOString(), last: { due: when, at: when } },
      at + 10_000_000,
    ),
    { at, overdue: true },
  );
  // 안 돌았지만 31일보다 오래 지났다 — `judgeSchedule`이 다시 못 돌릴 만큼 지나 overdue다
  assert.deepStrictEqual(
    nextScheduleDue({ when, created: new Date(created).toISOString() }, at + SCHEDULE_LOOKBACK_MS + 60_000),
    { at, overdue: true },
  );
});

test("nextScheduleDue — 반복(매일)은 다음 맞는 미래 분을 내고 overdue가 절대 안 뜬다", () => {
  const nowMs = local(2026, 8, 19, 10, 0);
  const r = nextScheduleDue({ when: "0 9 * * *", created: new Date(local(2026, 8, 17, 0, 0)).toISOString() }, nowMs);
  assert.deepStrictEqual(r, { at: local(2026, 8, 20, 9, 0), overdue: false }); // 오늘 9시는 지났다 — 내일 9시다
});

test("스케줄 저장 — home-sessions.json의 schedules 칸이 readHome-writeHome을 그대로 탄다. 못 읽는 줄은 없는 것이다", async () => {
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      schedtest: {
        conversations: [],
        current: null,
        schedules: [
          { id: "s1", created: "2026-08-19T16:20:00+09:00", when: "0 9 * * 1", prompt: "월요일 9시", session_id: "" },
          { id: "s2", when: "0 9 * *", prompt: "필드 4개" }, // 못 읽는 when — 없는 줄
          { when: "0 9 * * *", prompt: "id 없음" }, // id 없음 — 없는 줄
          { id: "s3", when: "not-a-date", prompt: "단발 파싱 불가" }, // 못 읽는 when
        ],
      },
    }),
  );
  const home = await readHome("schedtest");
  assert.deepStrictEqual(
    home.schedules.map((s) => s.id),
    ["s1"],
  );
  assert.strictEqual(home.schedules[0]?.when, "0 9 * * 1");
  assert.strictEqual(home.schedules[0]?.session_id, ""); // 관문 통과 못 함 — 형만 정규화된다

  // `새 대화`가 schedules를 안 지운다(대화 목록과 다른 칸이다 — §7-2 §저장)
  await newConversation("schedtest");
  assert.deepStrictEqual(
    (await readHome("schedtest")).schedules.map((s) => s.id),
    ["s1"],
  );
});

/** `새 스케줄`(§비주얼 §62 (5)) — **신뢰 경계 값이라 여기서 다시 검증한다**(클라이언트의
 *  `disabled`는 검증이 아니다). 빈 문장·못 읽는 `when`은 줄을 안 만든다. */
test("createSchedule — 빈 문장·못 읽는 when은 거절, 정상 값은 줄이 뜨고 session_id가 빈 문자열이다", async () => {
  assert.strictEqual(await createSchedule("cstest", "0 9 * * *", "   "), null); // 빈 문장
  assert.strictEqual(await createSchedule("cstest", "0 9 * *", "매일 9시"), null); // 필드 4개
  assert.deepStrictEqual((await readHome("cstest")).schedules, []); // 거절된 시도는 파일에 안 남는다

  const row = await createSchedule("cstest", "0 9 * * *", "  매일 9시  ");
  assert.ok(row);
  assert.strictEqual(row!.prompt, "매일 9시"); // 앞뒤 공백을 trim한다
  assert.strictEqual(row!.session_id, ""); // 첫 회차가 아직 안 밀었다
  assert.deepStrictEqual(
    (await readHome("cstest")).schedules.map((s) => s.id),
    [row!.id],
  );
});

/** `스케줄 삭제`(§비주얼 §62 (4)) — 그 줄만 빠지고 나머지는 그대로다. 트랜스크립트 삭제가
 *  없다는 것은 이 함수가 `schedules` 배열 밖을 건드리지 않는다는 것으로 이미 보장된다. */
test("deleteSchedule — 그 줄만 빠지고 나머지는 그대로다", async () => {
  const a = await createSchedule("deltest", "0 9 * * *", "A");
  const b = await createSchedule("deltest", "0 10 * * *", "B");
  await deleteSchedule("deltest", a!.id);
  assert.deepStrictEqual(
    (await readHome("deltest")).schedules.map((s) => s.id),
    [b!.id],
  );
});

/** f27f7ef9 — `readHome` → 고치기 → `writeHome`이 겹치면 나중 쓰기가 앞선 쓰기를 통째로
 *  지운다(실측: 사람의 `새 스케줄`과 스케줄 하트비트가 같은 프로세스 안에서 이 창을 나눠
 *  썼다). `Promise.all`로 같은 프로젝트에 다섯 줄을 동시에 만들어 겹치는 창을 강제로 만든다 —
 *  락이 없으면 일부가 사라진다. */
test("createSchedule 동시 호출 — 겹쳐 쓴 줄이 하나도 안 사라진다 (f27f7ef9 lost update)", async () => {
  const rows = await Promise.all(
    Array.from({ length: 5 }, (_, i) => createSchedule("racetest", "0 9 * * *", `회차 ${i}`)),
  );
  assert.strictEqual(
    rows.every((r) => r !== null),
    true,
  );
  assert.deepStrictEqual(
    (await readHome("racetest")).schedules.map((s) => s.id).sort(),
    rows.map((r) => r!.id).sort(),
  );
});

/** §7-2 §고르면 무엇이 서나 — 회차가 있는 스케줄은 **워커 세션 줄과 같은 자다**: `current`가
 *  그 `session_id`가 되고(`switchConversation`), 폴링의 `sid` 판정도 그 값을 안다(`pollHome`).
 *  회차 0건(`session_id` 빈 문자열)은 이 관문에 안 걸린다 — 화면이 로컬로 처리하는 자리다
 *  (`home-ui.tsx`의 `pendingSchedule`). */
test("switchConversation·pollHome — 회차가 있는 스케줄의 session_id로도 current를 옮길 수 있다", async () => {
  const sid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      pickschedtest: {
        conversations: [],
        current: null,
        schedules: [{ id: "s1", created: "2026-08-19T16:20:00+09:00", when: "0 9 * * *", prompt: "p", session_id: sid }],
      },
    }),
  );
  assert.strictEqual(await switchConversation("pickschedtest", sid), true);
  assert.strictEqual((await readHome("pickschedtest")).current, sid);

  const chunk = await pollHome("pickschedtest", null, 0);
  assert.strictEqual(chunk.sessionId, sid); // 대화도 워커 세션도 아니지만 온보딩으로 안 떨어진다
  assert.strictEqual(chunk.schedules[0]?.id, "s1");

  // 아직 회차가 없는 스케줄(session_id 빈 문자열)은 거절된다 — 화면이 로컬로 처리하는 자리다
  assert.strictEqual(await switchConversation("pickschedtest", ""), false);
});

test("runSchedules — 하트비트가 부르는 디스패치. 트랜스크립트 없는 옛 session_id는 새 세션으로 밀리고, 단발은 두 번 안 돈다", async () => {
  const root = fixture();
  const project = await addProject("스케줄 큐", root, "sched-run");

  const dueAt = Date.now() - 1000; // 창 안 — 이미 지난 단발 시각
  const when = new Date(dueAt).toISOString();
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      [project.id]: {
        conversations: [],
        current: null,
        schedules: [
          {
            id: "s1",
            created: new Date(dueAt - 60_000).toISOString(),
            when,
            prompt: "회차 프롬프트",
            session_id: "11111111-2222-3333-4444-555555555555", // 다른 머신 값 — 트랜스크립트가 없다
          },
        ],
      },
    }),
  );

  // **ARGV는 이 파일 전체가 공유하는 누적 로그다**(첫 줄 뿐이라 프롬프트 끝의 한 줄은 여기서
  // 못 본다 — `echo "$@" | head -1`가 여러 줄짜리 프롬프트의 첫 줄만 남긴다, 위 §왕복 머리 주석).
  // 그래서 절대 줄 수가 아니라 **이 호출이 늘린 줄 수**(델타)로 스폰 여부를 잰다.
  const linesOf = () => readFileSync(ARGV, "utf8").trim().split("\n");

  await withFake("", async () => {
    const before = linesOf().length;
    await runSchedules(Date.now());
    for (let i = 0; i < 400 && isAsking(project.id); i++) await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(isAsking(project.id), false);

    const s = (await readHome(project.id)).schedules[0]!;
    assert.notStrictEqual(s.session_id, "11111111-2222-3333-4444-555555555555"); // 새 세션으로 밀었다
    assert.match(s.session_id, /^[0-9a-f-]{36}$/);
    assert.strictEqual(s.last?.due, when);

    // **`current`를 안 본다** — 스케줄 회차는 사람 대화 목록에 안 든다
    assert.deepStrictEqual((await readHome(project.id)).conversations, []);

    const after = linesOf();
    assert.strictEqual(after.length, before + 1); // 정확히 한 번 스폰했다
    assert.match(after.at(-1) ?? "", /^-p --session-id /); // 트랜스크립트가 없었다 — 새 세션이다

    // 단발이라 다시 안 돈다 — 두 번째 틱은 새 줄을 안 쓴다
    await runSchedules(Date.now());
    assert.strictEqual(linesOf().length, before + 1);
  });
});

test("runSchedules — 이미 도는 회차는 버리고 last만 올라간다(밀려 쌓이지 않는다, 세션도 안 갈린다)", async () => {
  const root = fixture();
  const project = await addProject("스케줄 busy", root, "sched-busy");

  const base = Date.now() - 5 * 60_000;
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      [project.id]: {
        conversations: [],
        current: null,
        schedules: [
          { id: "b1", created: new Date(base).toISOString(), when: "* * * * *", prompt: "매분", session_id: "" },
        ],
      },
    }),
  );

  // ARGV는 파일 전체가 공유하는 누적 로그다(위 §runSchedules 첫 테스트 주석과 같은 이유) — 델타로 잰다.
  const linesOf = () => readFileSync(ARGV, "utf8").trim().split("\n").length;

  await withFake("hang", async () => {
    const before = linesOf();
    const t0 = base + 60_000;
    await runSchedules(t0);
    // 스폰됐는지는 서버의 활동으로 확인한다 — `hang` 모드는 끝나지 않으므로 `isAsking`이 참인 채로 남는다
    assert.strictEqual(isAsking(project.id), true);
    const first = (await readHome(project.id)).schedules[0]!;
    assert.ok(first.session_id);
    // `ask()`는 스냅샷·페르소나를 fs에서 읽은 뒤에야 spawn한다(`runSchedules`는 그 전에 이미
    // 돌아온다 — 띄우고 바로 돌아온다, §7-2) — ARGV 줄이 늘 때까지 기다린다
    for (let i = 0; i < 400 && linesOf() === before; i++) await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(linesOf(), before + 1);

    const t1 = t0 + 60_000; // 다음 맞는 분 — 앞 회차가 아직 도는 중
    await runSchedules(t1);
    const second = (await readHome(project.id)).schedules[0]!;
    assert.strictEqual(second.session_id, first.session_id); // 세션은 안 갈렸다 — 버렸다
    assert.notStrictEqual(second.last?.due, first.last?.due); // last는 그래도 올라갔다
    assert.strictEqual(linesOf(), before + 1); // 새 스폰 없다

    assert.strictEqual(stopAsk(first.session_id), true); // 정리 — 도는 회차를 죽인다
    for (let i = 0; i < 400 && isAsking(project.id); i++) await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(isAsking(project.id), false);
  });
});

test("buildPrompt - envBlock을 주면 페르소나 뒤 스냅샷 앞에 실리고, 안 주면 종전 그대로다 (요구 04daa929)", () => {
  const base = buildPrompt("SNAP", "질문", "", "PERSONA");
  const withEnv = buildPrompt("SNAP", "질문", "", "PERSONA", "ENVBLOCK\n");
  assert.ok(withEnv.indexOf("PERSONA") < withEnv.indexOf("ENVBLOCK") && withEnv.indexOf("ENVBLOCK") < withEnv.indexOf("SNAP"));
  assert.strictEqual(withEnv.replace("ENVBLOCK\n\n", ""), base);
  assert.strictEqual(questionOf(withEnv), "질문");
});

test("envBlockOf - 설치된 클라이언트가 없으면 빈 문자열이다 (연결 설정이 없는 엔진은 종전 그대로)", async () => {
  const { envBlockOf } = await import("./home-session.ts");
  const prev = process.env.HOME;
  process.env.HOME = "/nonexistent-home-for-test";
  try {
    assert.strictEqual(await envBlockOf("/tmp/x/.dira"), "");
  } finally {
    process.env.HOME = prev;
  }
});

test("toTurns — 하니스 봉투는 notice 줄이고 봉투 밖 글·이름 불일치는 question이다 (§P523)", () => {
  const ev = (key: string, body: string) =>
    ({ key, kind: "prompt", body, summary: "", label: "", sidechain: false }) as unknown as Parameters<typeof toTurns>[0][number];
  const env =
    "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/tmp/o</output-file>\n" +
    "<status>completed</status>\n<summary>Background command \"ls 2&gt;/dev/null\" completed (exit code 0)</summary>\n</task-notification>";
  const turns = toTurns([
    ev("a", "질문"),
    ev("b", env),
    ev("c", "앞글 " + env),
    ev("d", "<a>x</b>"),
    ev("e", "<foo>한 줄</foo>"),
  ]);
  assert.deepStrictEqual(turns.map((t) => t.role), ["question", "notice", "question", "question", "notice"]);
  const n = turns[1].notice!;
  assert.strictEqual(n.tag, "task-notification");
  assert.deepStrictEqual(n.fields.map((f) => f.name), ["task-id", "tool-use-id", "output-file", "status", "summary"]);
  assert.ok(n.fields[4].value.includes("2>/dev/null") && !n.fields[4].value.includes("&gt;"));
  assert.deepStrictEqual(turns[4].notice!.fields, []);
  assert.strictEqual(turns[4].notice!.raw, "한 줄");
  // 결정 3 — 중지 표식은 notice를 건너뛰고 앞 답에 닿는다
  const stopped = toTurns([
    ev("q", "질문"),
    { ...ev("r", "답"), kind: "text" } as never,
    ev("n", env),
    ev("i", "[Request interrupted by user]"),
  ]);
  assert.strictEqual(stopped[1].stopped, true);
});

test("parseEnvelope — 같은 이름 봉투를 이어 붙인 입력은 null이고 단일 봉투는 그대로다", async () => {
  const { parseEnvelope } = await import("./home-session.ts");
  assert.strictEqual(parseEnvelope("<a>1</a><a>2</a>"), null);
  const n = parseEnvelope("<foo><status>failed</status><summary>sum</summary></foo>");
  assert.deepStrictEqual(n?.fields.map((f) => f.name), ["status", "summary"]);
});

test("예약 커맨드 - 때가 되면 파일을 돌려 로그와 last를 남기고, 옛 스케줄 이전은 두 번 떠도 안 는다", async () => {
  const root = fixture();
  const project = await addProject("커맨드 큐", root, "cmd-run");
  const { createCommand, listCommands } = await import("./commands.ts");
  const dir = path.join(root, "commands");
  const id = await createCommand(dir, { name: "예약", env: [], trigger: { kind: "schedule", when: "* * * * *" }, steps: [{ kind: "shell", body: "echo hello; exit 3" }] });
  const before = readFileSync(path.join(dir, `${id}.sh`), "utf8");
  writeFileSync(
    sessionsPath(),
    JSON.stringify({
      [project.id]: {
        conversations: [], current: null, tabs: [],
        schedules: [{ id: "old1", created: new Date().toISOString(), when: "*/5 * * * *", prompt: "옛 질문\n둘째 줄", session_id: "" }],
      },
    }),
  );

  assert.strictEqual(await migrateSchedulesToCommands(), 1);
  assert.strictEqual(await migrateSchedulesToCommands(), 0); // 두 번 떠도 늘지 않는다
  assert.deepStrictEqual((await readHome(project.id)).schedules, []);
  const all = await listCommands(dir);
  assert.strictEqual(all.length, 2);
  const moved = all.find((e) => e.id !== id)!;
  assert.ok(moved.editable && moved.spec.trigger?.when === "*/5 * * * *" && moved.spec.name === "옛 질문");
  assert.deepStrictEqual(moved.editable && moved.spec.steps, [{ kind: "prompt", body: "옛 질문\n둘째 줄" }]);

  const t0 = Date.now();
  await runSchedules(t0); // 처음 본 박동은 armed만 기록하고 돌리지 않는다
  assert.strictEqual((await readHome(project.id)).commandRuns[id]?.armed?.when, "* * * * *");
  assert.strictEqual((await readHome(project.id)).commandRuns[id]?.due, undefined);
  await runSchedules(t0 + 120_000);
  let last = await readLastCommandRun(project.id, id);
  for (let i = 0; i < 200 && last?.code == null; i++) {
    await new Promise((r) => setTimeout(r, 25));
    last = await readLastCommandRun(project.id, id);
  }
  assert.strictEqual(last?.code, 3);
  assert.strictEqual(last?.log, "hello");
  assert.strictEqual(readFileSync(path.join(dir, `${id}.sh`), "utf8"), before); // 파일은 안 바뀐다
});

test("예약 커맨드 - 10일 전 birthtime에 월요일 9시 스케줄을 붙여도 지난 회차를 돌지 않고, 값이 바뀌면 옛 last를 버린다", async () => {
  const root = fixture();
  const project = await addProject("armed 큐", root, "cmd-armed");
  const { createCommand } = await import("./commands.ts");
  const id = await createCommand(path.join(root, "commands"), { name: "오래됨", env: [], trigger: { kind: "schedule", when: "0 9 * * 1" }, steps: [{ kind: "shell", body: "echo x" }] });
  const monday = local(2026, 9, 26, 9, 0); // 2026-10-26 월요일 9시
  const now = monday + 3 * 86_400_000; // 목요일 - 파일은 방금 만들었어도 birthtime은 이 시계보다 10일 앞선다고 본다
  await runSchedules(now); // 첫 판정: armed 기록만
  const r1 = (await readHome(project.id)).commandRuns[id]!;
  assert.deepStrictEqual(r1.armed, { when: "0 9 * * 1", at: new Date(now).toISOString() });
  await runSchedules(now + 15_000); // 그 뒤 판정도 지난 월요일을 돌지 않는다
  assert.strictEqual((await readHome(project.id)).commandRuns[id]?.due, undefined);
  // armed 이전의 last는 값이 바뀐 뒤 창의 시작이 아니다
  const home = await readHome(project.id);
  writeFileSync(sessionsPath(), JSON.stringify({ [project.id]: { ...home, commandRuns: { [id]: { armed: { when: "0 8 * * 1", at: new Date(now).toISOString() }, due: new Date(monday - 7 * 86_400_000).toISOString(), at: new Date(monday).toISOString() } } } }));
  await runSchedules(now + 30_000); // 파일의 값(0 9 * * 1)이 기록(0 8 * * 1)과 달라 다시 기록하고 돌리지 않는다
  assert.strictEqual((await readHome(project.id)).commandRuns[id]?.armed?.when, "0 9 * * 1");
  assert.strictEqual((await readHome(project.id)).commandRuns[id]?.due, new Date(monday - 7 * 86_400_000).toISOString()); // 안 돌았다
});

// ── P558 - 왼쪽 표면 지도 · 커맨드 목록 · 새 커맨드 id · 지금 표면 ──────────────────────
import { createCommand, parseCommand, type CommandEntry } from "./commands.ts";
import { COMMAND_TEMPLATE, SURFACE_NAMES, parseSurface } from "./home-session.ts";

async function p558Base() {
  const root = fixture();
  const project = { name: "테스트큐", root };
  const config = await resolveConfig(project);
  const tickets = await listTickets(root, config);
  const workers = await listWorkers(root, tickets);
  return { root, base: { project, config, tickets, workers, newTicketHash: "deadbeef" } };
}
const cmd = (id: string, name: string, schedule?: string): CommandEntry => ({
  id,
  editable: true,
  spec: { name, steps: [{ kind: "shell", body: "true" }], env: [], ...(schedule ? { trigger: { kind: "schedule", when: schedule } } : {}) },
  extra: "",
});

test("P558 결정 1 - `## 왼쪽 표면`이 `## 지금 열린 탭` 앞에 있고 화면 이름 여섯과 commands/ 경로가 든다", async () => {
  const { root, base } = await p558Base();
  const s = renderSnapshot(base);
  assert.ok(s.indexOf("## 왼쪽 표면") > 0 && s.indexOf("## 왼쪽 표면") < s.indexOf("## 지금 열린 탭"));
  for (const n of ["세션", "커맨드", "터미널", "소스 컨트롤", "탐색기", "브라우저"]) assert.ok(s.includes(`- ${n} \``), n);
  assert.deepEqual(Object.values(SURFACE_NAMES), ["세션", "커맨드", "터미널", "소스 컨트롤", "탐색기", "브라우저"]);
  assert.ok(s.includes(`${path.join(root, "commands")}/<id>.sh`));
});

test("P558 결정 2 - 커맨드 3개 - 25개 - 0개 - 못 읽음", async () => {
  const { base } = await p558Base();
  const three = renderSnapshot({
    ...base,
    commands: [cmd("aaaaaaa1", "하나"), cmd("aaaaaaa2", "둘", "매일 09:00"), { id: "aaaaaaa3", editable: false }],
  });
  assert.match(three, /  - aaaaaaa1 - 하나\n/);
  assert.match(three, /  - aaaaaaa2 - 둘 - 스케줄 매일 09:00\n/);
  assert.match(three, /  - aaaaaaa3 - \(편집 불가\)\n/);
  assert.ok(!three.includes("외 "));

  const many = Array.from({ length: 25 }, (_, i) => cmd(i.toString(16).padStart(8, "0"), `c${i}`));
  const s25 = renderSnapshot({ ...base, commands: many });
  assert.equal(s25.split("\n").filter((l) => /^ {2}- [0-9a-f]{8} - c\d+$/.test(l)).length, 20);
  assert.ok(s25.includes("  외 5개"));

  assert.ok(renderSnapshot({ ...base, commands: [] }).includes("  커맨드 없음"));
  const bad = renderSnapshot({ ...base, commandsError: "EACCES" });
  assert.ok(bad.includes("커맨드 목록을 못 읽었다: EACCES") && !bad.includes("커맨드 없음"));
});

test("P558 결정 3 - 새 커맨드 id는 8-hex이고 commands/에 없으며 템플릿을 채우면 parseCommand가 읽는다", async () => {
  const { root } = await p558Base();
  const dir = path.join(root, "commands");
  const existing = await createCommand(dir, { name: "있는 것", steps: [{ kind: "shell", body: "true" }], env: [] });
  const snap = await snapshotOf({ name: "테스트큐", root });
  const id = /새 커맨드 id\(.*\): `([^`]+)`/.exec(snap)?.[1];
  assert.match(id ?? "", /^[0-9a-f]{8}$/);
  assert.notEqual(id, existing);
  assert.ok(snap.includes(`${existing} - 있는 것`));

  const prompt = buildPrompt(snap, "커맨드 만들어줘", "");
  assert.ok(prompt.includes(COMMAND_TEMPLATE));
  const filled = COMMAND_TEMPLATE.replace("<이름>", "두 앱 올리기").replace("<셸 명령>", "echo hi");
  const parsed = parseCommand(filled + "\n");
  assert.notEqual(parsed, null);
  assert.equal(parsed?.spec.name, "두 앱 올리기");
  assert.deepEqual(parsed?.spec.steps, [{ kind: "shell", body: "echo hi" }]);
});

test("P558 결정 4 - 표면을 넘기면 `지금 왼쪽 표면: 커맨드`가 프롬프트에 있고 안 넘기면 없다", async () => {
  const { root } = await p558Base();
  const project = { name: "테스트큐", root };
  const withS = buildPrompt(await snapshotOf(project, "", "schedules"), "q", "");
  assert.ok(withS.includes("지금 왼쪽 표면: 커맨드"));
  assert.ok(!buildPrompt(await snapshotOf(project), "q", "").includes("지금 왼쪽 표면"));
  assert.equal(parseSurface("schedules"), "schedules");
  assert.equal(parseSurface("../x"), undefined);
  assert.equal(parseSurface("toString"), undefined);
});

// P561 - 도는 턴이 집어 간 참견은 user 레코드가 없다. 큐 줄(enqueue)이 질문 말풍선으로 선다.
const queuedEv = (key: string, kind: "interject" | "prompt" | "text" | "tool_use", body: string) =>
  ({ key, kind, body, summary: "", label: "", sidechain: false }) as unknown as Parameters<typeof toTurns>[0][number];

test("toTurns - 턴 안에서 흡수된 참견은 질문 말풍선 하나로 선다 (P561)", () => {
  const turns = toTurns([
    queuedEv("a", "prompt", "긴 작업"),
    queuedEv("b", "tool_use", "Read"),
    queuedEv("c", "interject", "참견합니다"), // enqueue만 있고 user 레코드는 끝내 없다
    queuedEv("d", "text", "답"),
  ]);
  assert.deepStrictEqual(turns.map((t) => [t.role, t.text]), [["question", "긴 작업"], ["line", "Read"], ["question", "참견합니다"], ["answer", "답"]]);
});

test("toTurns - 다음 턴으로 들어간 참견은 enqueue와 user 레코드가 한 벌이다, 폴링 배치를 이어 붙여도 같다 (P561)", async () => {
  const { dedupeQueued } = await import("./urls.ts");
  const first = toTurns([queuedEv("a", "prompt", "긴 작업"), queuedEv("c", "interject", "참견합니다"), queuedEv("d", "text", "답")]);
  const second = toTurns([queuedEv("e", "prompt", "참견합니다"), queuedEv("f", "text", "참견 답")]);
  assert.deepStrictEqual(second.map((t) => t.role), ["question", "answer"]); // 배치 하나만 보면 판정 못 한다
  const merged = dedupeQueued([...first, ...second]);
  assert.deepStrictEqual(merged.map((t) => [t.role, t.text]), [["question", "긴 작업"], ["question", "참견합니다"], ["answer", "답"], ["answer", "참견 답"]]);
  // 한 배치 안에서도 같다
  assert.strictEqual(toTurns([queuedEv("c", "interject", "x"), queuedEv("e", "prompt", "x")]).length, 1);
});

// P583 - claude 2.1.321 실측 순서: enqueue(본문 없음) -> remove(본문) -> attachment queued_command(prompt 배열)
const qrec = (op: string, ts: string, content?: string) => ({ type: "queue-operation", operation: op, timestamp: ts, ...(content ? { content } : {}) });
const qcmd = (prompt: unknown, ts: string) => ({ type: "attachment", uuid: `u${ts}`, timestamp: ts, attachment: { type: "queued_command", prompt } });
const questionsOf = (recs: unknown[]) =>
  toTurns(recs.flatMap((r) => recordToEvents(r))).filter((t) => t.role === "question").map((t) => t.text);

test("toTurns - 본문 없는 enqueue 뒤 queued_command 배열이 질문 하나로 선다 (P583)", () => {
  const recs = [
    qrec("enqueue", "2026-11-19T04:11:09.582Z"),
    qrec("remove", "2026-11-19T04:11:11.154Z", "핸들 글"),
    qcmd([{ type: "text", text: "핸들 글" }], "2026-11-19T04:11:09.580Z"),
  ];
  assert.deepStrictEqual(questionsOf(recs), ["핸들 글"]);
});

test("toTurns - 본문 있는 enqueue 뒤 queued_command는 같은 글이라 하나, task-notification은 0개 (P583)", () => {
  const body = "참견 글";
  assert.deepStrictEqual(
    questionsOf([qrec("enqueue", "2026-11-19T04:11:09.000Z", body), qcmd(body, "2026-11-19T04:11:09.100Z")]),
    [body],
  );
  const envelope = "<task-notification>\n<x>1</x>\n</task-notification>";
  assert.deepStrictEqual(questionsOf([qcmd(envelope, "2026-11-19T04:11:09.200Z"), qcmd([{ type: "text", text: envelope }], "2026-11-19T04:11:09.300Z")]), []);
});

test("eatLine - result 줄은 background 활동을 두고 text_delta가 answering으로 덮는다 (§P569 결정 3)", () => {
  const live = { partial: "", activity: null, model: null, lastAnswer: null } as unknown as Parameters<typeof eatLine>[1];
  eatLine('{"type":"result","is_error":false}', live);
  assert.equal(live.activity?.kind, "background");
  assert.equal(typeof (live.activity as { since: number }).since, "number");
  eatLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}}', live);
  assert.equal(live.activity?.kind, "answering");
});

test("homeEnv — P573: 사람 셸의 CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=0도 1로 덮는다", () => {
  const env = homeEnv({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" });
  assert.strictEqual(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, "1");
  assert.strictEqual(env.DIRA_SESSION_KIND, "home");
});

test("buildPrompt: 큐 git 금지 문단이 tickets 쓰기 규칙 뒤, 질문 표지 앞에 있다", () => {
  const p = buildPrompt("", "q", "");
  const i = p.indexOf("`git add`");
  assert.ok(i > p.indexOf("Bash 리다이렉트로 쓰지 않는다"));
  assert.ok(i < p.indexOf("\n## 질문\n\n"));
  const para = p.slice(p.lastIndexOf("\n\n", i), p.indexOf("\n## 질문\n\n"));
  assert.ok(para.includes(".dira/") && para.includes("안내하지 않고"));
  assert.equal(questionOf(p), "q");
});

test("P601 - 대화 id를 주면 그 대화로만 가고 current는 안 바뀐다, 없는 id는 시작하지 않는다", async () => {
  const project = { id: "p601-target", name: "큐", root: CWD };
  await withFake("stream", async () => {
    // 빈 대화는 재사용되므로 각 대화를 `startAsk`로 열어 구분한다. a, b는 끝난 대화, cur는 빈 초점 대화다.
    const finish = async (id: string) => {
      for (let i = 0; i < 400 && (await readConversation(project.id, id)).running; i++) await new Promise((r) => setTimeout(r, 25));
    };
    await newConversation(project.id);
    assert.strictEqual(await startAsk(project, "a"), null);
    const a = (await readHome(project.id)).current!;
    await finish(a);
    await newConversation(project.id);
    assert.strictEqual(await startAsk(project, "b0"), null);
    const b = (await readHome(project.id)).current!;
    await finish(b);
    await newConversation(project.id);
    const cur = (await readHome(project.id)).current!;
    assert.strictEqual(new Set([a, b, cur]).size, 3);
    const bad = await startAsk(project, "질문", undefined, undefined, undefined, "no-such-id");
    assert.strictEqual(bad?.ok, false);
    assert.strictEqual(await startAsk(project, "질문", undefined, undefined, undefined, b), null);
    assert.strictEqual((await readHome(project.id)).current, cur); // 초점 대화는 그대로
    await finish(b);
    const before = (await readConversation(project.id, a)).turns.length;
    assert.ok((await readConversation(project.id, b)).turns.length > before); // b에만 붙었다
    assert.strictEqual((await readConversation(project.id, a)).turns.length, before);
    assert.strictEqual((await readConversation(project.id, cur)).turns.length, 0);
    // 끝난 결과를 칸 읽기가 집어 가서 다음 질문이 busy로 안 막힌다
    assert.strictEqual(await startAsk(project, "또", undefined, undefined, undefined, b), null);
  });
});

// ── P623-2 - 박동이 트리거 등록부로 발화한다 ──────────────────────────────────────────
async function ticketFixture(name: string, trigger: string, extraEnv: string[] = []) {
  const root = fixture();
  const project = await addProject(name, root, `p623-${name}`);
  const out = path.join(root, "out.txt");
  const id = await createCommand(path.join(root, "commands"), {
    name: "티켓", env: extraEnv,
    trigger: parseCommand(`#!/usr/bin/env bash\n# dira-command: 1\n# name: x\n# trigger: ${trigger}\n# step: shell\ntrue\n`)!.spec.trigger,
    steps: [{ kind: "shell", body: `echo "$DIRA_TICKET $DIRA_TICKET_EVENT $DIRA_TRIGGER $DIRA_TICKET_PERSONA" >> ${out}` }],
  });
  const t0 = Date.now(); // fixture가 만든 티켓은 이보다 앞선다
  const ticket = (hash: string, state: ".done" | ".wip" | "", persona: string, atMs: number) => {
    mkdirSync(path.join(root, "tickets"), { recursive: true });
    const f = path.join(root, "tickets", `${hash}${state}.md`);
    writeFileSync(f, `---\nticket: ${hash}\ntitle: 제목 ${hash}\npersona: ${persona}\n---\n`);
    utimesSync(f, atMs / 1000, atMs / 1000);
  };
  const lines = () => (existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean) : []);
  /** 박동을 거듭해 `n`줄이 찍힐 때까지 돈다(돌고 있으면 이벤트가 다음 박동으로 이어진다) */
  const beatsUntil = async (n: number, from: number) => {
    let now = from;
    for (let i = 0; i < 400 && lines().length < n; i++) {
      await runSchedules((now += 15_000));
      await new Promise((r) => setTimeout(r, 15));
    }
    await new Promise((r) => setTimeout(r, 150));
    return now;
  };
  return { root, project, id, t0, ticket, lines, beatsUntil };
}

test("ticket done 트리거 - armed 이후 .done 셋을 박동마다 하나씩 한 번씩 발화하고 이전 것과 .wip은 안 센다", async () => {
  const f = await ticketFixture("td", "ticket done");
  await runSchedules(f.t0); // armed만
  assert.strictEqual((await readHome(f.project.id)).commandRuns[f.id]?.armed?.when, "ticket done");
  f.ticket("aaaaaaa0", ".done", "developer", f.t0 - 5_000); // armed 이전
  f.ticket("aaaaaaa1", ".done", "developer", f.t0 + 1_000);
  f.ticket("aaaaaaa2", ".done", "qa", f.t0 + 2_000);
  f.ticket("aaaaaaa3", ".done", "qa", f.t0 + 3_000);
  f.ticket("aaaaaaa4", ".wip", "qa", f.t0 + 4_000); // 아직 안 끝났다
  await runSchedules(f.t0 + 15_000); // 박동 하나에 하나
  await new Promise((r) => setTimeout(r, 400));
  assert.deepStrictEqual(f.lines(), ["aaaaaaa1 done ticket developer"]);
  await f.beatsUntil(3, f.t0 + 15_000);
  for (let i = 0; i < 4; i++) await runSchedules(f.t0 + 600_000 + i * 15_000); // 더 돌려도 늘지 않는다
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(f.lines(), ["aaaaaaa1 done ticket developer", "aaaaaaa2 done ticket qa", "aaaaaaa3 done ticket qa"]);
  const last = await readLastCommandRun(f.project.id, f.id);
  assert.strictEqual(last?.label, "aaaaaaa3 - 제목 aaaaaaa3");
  assert.deepStrictEqual(last?.cards, ["success"]);
});

test("ticket done persona=qa 필터는 developer 티켓을 거르고, created는 상태와 무관하게 센다", async () => {
  const f = await ticketFixture("tq", "ticket done persona=qa");
  await runSchedules(f.t0);
  f.ticket("bbbbbbb1", ".done", "developer", f.t0 + 1_000);
  f.ticket("bbbbbbb2", ".done", "qa", f.t0 + 2_000);
  await f.beatsUntil(1, f.t0);
  for (let i = 0; i < 4; i++) await runSchedules(f.t0 + 300_000 + i * 15_000);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(f.lines(), ["bbbbbbb2 done ticket qa"]);

  const c = await ticketFixture("tc", "ticket created");
  await runSchedules(c.t0);
  c.ticket("ccccccc1", ".wip", "developer", c.t0 + 1_000);
  await c.beatsUntil(1, c.t0);
  assert.deepStrictEqual(c.lines(), ["ccccccc1 created ticket developer"]);
});

test("ticket 트리거 폭주 방지 - 31번째가 halted로 막히고 다시 켜면 그 뒤 이벤트부터 돈다", async () => {
  const f = await ticketFixture("th", "ticket done");
  const now = f.t0 + 1_000_000;
  await runSchedules(now); // armed
  const home = await readHome(f.project.id);
  const run = home.commandRuns[f.id]!;
  const fires = Array.from({ length: 30 }, (_, i) => new Date(now - 60_000 + i).toISOString()); // 최근 1시간에 이미 30번
  writeFileSync(sessionsPath(), JSON.stringify({ [f.project.id]: { ...home, commandRuns: { [f.id]: { ...run, fires } } } }));
  f.ticket("ddddddd1", ".done", "qa", now + 1_000);
  await runSchedules(now + 15_000);
  const halted = (await readHome(f.project.id)).commandRuns[f.id]?.halted;
  assert.match(halted?.reason ?? "", /30회/);
  assert.strictEqual((await readLastCommandRun(f.project.id, f.id))?.halted?.reason, halted?.reason);
  await runSchedules(now + 30_000);
  assert.deepStrictEqual(f.lines(), []); // 멈춘 동안 안 돈다
  await resumeCommand(f.project.id, f.id);
  const re = now + 100_000;
  await runSchedules(re); // 다시 armed - 멈춘 사이 티켓(ddddddd1)은 따라잡지 않는다
  f.ticket("ddddddd2", ".done", "qa", re + 1_000);
  await f.beatsUntil(1, re);
  assert.deepStrictEqual(f.lines(), ["ddddddd2 done ticket qa"]);
});

test("ticket 트리거 - 발화 뒤 halted -> 다시 켜기 뒤 새 티켓이 발화하고, 스케줄 ISO due는 커서로 안 쓴다", async () => {
  const f = await ticketFixture("tr", "ticket done");
  const now = f.t0 + 1_000_000;
  await runSchedules(now); // armed
  f.ticket("eeeeee01", ".done", "qa", now + 1_000);
  await f.beatsUntil(1, now);
  const home = await readHome(f.project.id);
  const run = home.commandRuns[f.id]!;
  assert.match(run.cursor ?? "", /^\d{15}:eeeeee01:done$/);
  writeFileSync(sessionsPath(), JSON.stringify({ [f.project.id]: { ...home, commandRuns: { [f.id]: { ...run, halted: { at: new Date(now).toISOString(), reason: "30회" } } } } }));
  await resumeCommand(f.project.id, f.id);
  const after = (await readHome(f.project.id)).commandRuns[f.id]!;
  assert.ok(after.due && !after.cursor); // 재현 조건: ISO due만 남는다
  const re = now + 200_000;
  await runSchedules(re);
  f.ticket("eeeeee02", ".done", "qa", re + 1_000);
  await f.beatsUntil(2, re);
  assert.deepStrictEqual(f.lines(), ["eeeeee01 done ticket qa", "eeeeee02 done ticket qa"]);

  // 스케줄로 발화한 기록(ISO cursor와 due)을 가진 커맨드를 티켓 트리거로 바꾼 경우
  const g = await ticketFixture("ts", "ticket done");
  const n2 = g.t0 + 1_000_000;
  await runSchedules(n2);
  const h = await readHome(g.project.id);
  const iso = new Date(n2 + 500).toISOString();
  writeFileSync(sessionsPath(), JSON.stringify({ [g.project.id]: { ...h, commandRuns: { [g.id]: { ...h.commandRuns[g.id]!, due: iso, cursor: iso } } } }));
  g.ticket("eeeeee03", ".done", "qa", n2 + 1_000);
  await g.beatsUntil(1, n2);
  assert.deepStrictEqual(g.lines(), ["eeeeee03 done ticket qa"]);
});

test("옛 # schedule: 파일도 박동에서 발화하고 cards는 종료 코드로 정해진다", async () => {
  const root = fixture();
  const project = await addProject("옛 줄", root, "p623-old");
  const dir = path.join(root, "commands");
  mkdirSync(dir, { recursive: true });
  const id = "eeeeeeee";
  writeFileSync(
    path.join(dir, `${id}.sh`),
    '#!/usr/bin/env bash\n# dira-command: 1\n# name: 옛\n# schedule: * * * * *\nset -euo pipefail\ncd "$(dirname "$0")/../.."\n# step: shell\n[ -z "${DIRA_STEP_LOG:-}" ] || echo 1 >>"$DIRA_STEP_LOG"\ntrue\n# step: shell\n[ -z "${DIRA_STEP_LOG:-}" ] || echo 2 >>"$DIRA_STEP_LOG"\nfalse\n# step: shell\n[ -z "${DIRA_STEP_LOG:-}" ] || echo 3 >>"$DIRA_STEP_LOG"\ntrue\n',
    { mode: 0o755 },
  );
  const t0 = Date.now();
  await runSchedules(t0);
  await runSchedules(t0 + 120_000);
  let last = await readLastCommandRun(project.id, id);
  for (let i = 0; i < 200 && last?.code == null; i++) {
    await new Promise((r) => setTimeout(r, 25));
    last = await readLastCommandRun(project.id, id);
  }
  assert.strictEqual(last?.code, 1);
  assert.deepStrictEqual(last?.cards, ["success", "fail", "skip"]);
});

test("workerSessions - 같은 session_id의 .done 둘은 한 줄이고 가장 최근 티켓에 티켓 수 2가 실린다", async () => {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "ha-ws2-")), ".dira");
  tmps.push(path.dirname(root));
  const tickets = path.join(root, "tickets");
  mkdirSync(tickets, { recursive: true });
  const sid = "3b4906a3-1111-2222-3333-444444444444";
  const put = (hash: string, title: string, min: number) => {
    const p = path.join(tickets, `${hash}.done.md`);
    writeFileSync(p, `---\nticket: ${hash}\ntitle: ${title}\nsession_id: ${sid}\nowner: developer / w1-deadbeef\n---\n\n본문\n`);
    const t = new Date(2026, 7, 1, 12, min);
    utimesSync(p, t, t);
  };
  put("0073379c", "앞 티켓", 1);
  put("e7d30d7a", "뒤 티켓", 2);
  const all = await listTickets(root, await resolveConfig({ root }));
  const rows = workerSessions(all);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].hash, "e7d30d7a");
  assert.strictEqual(rows[0].title, "뒤 티켓");
  assert.strictEqual(rows[0].count, 2);
  assert.deepStrictEqual(ticketsOfSession(all, sid).map((t) => t.hash), ["e7d30d7a", "0073379c"]);
});
