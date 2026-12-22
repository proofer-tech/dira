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




















// 계약이 갈렸다(§7 §스레드가 트랜스크립트 전부를 그린다 — 요구 `10714c38`) — 종전 이름
// "toTurns — 트랜스크립트 한 벌에서 대화 줄 두 종만 나온다 (도구·생각 줄 없음)"이 말하던 그
// 판정(도구·생각·서브 줄을 버린다)이 지금은 정반대다: 그 셋이 `line`으로 같이 나온다.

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








/** 화면이 대화 목록을 **폴링 응답 하나**에서 받는다(§비주얼 §24 — 트리거도 스레드도 그 한 벌이다).
 *  두 가지를 같이 고정한다: 목록이 그 응답에 들어 있다는 것과, **전환한 대화의 트랜스크립트가
 *  그려진다**는 것. 뒤엣것이 `switchConversation` 단독 검증과 갈리는 자리다 — 저건 파일에 무엇을
 *  쓰느냐이고 여기는 **그래서 화면에 무엇이 그려지느냐**다. */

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
    sleep 0.4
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
    sleep 0.8
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"답"}' ;;
  interject)  # 참견 실측 재현(§7 §도는 답에 말을 건다) — stdin에서 최초 프롬프트 한 줄을 읽고,
              # 첫 턴이 끝난 뒤 stdin에 둘째 줄이 있으면(=참견) 그것으로 둘째 턴을 돈다.
    read -r _first
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    delta "첫 답"
    keep "첫 답"
    sleep 0.4   # 참견 창 — 테스트가 이 사이에 sayAsk를 부른다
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
    sleep 0.4
    say '{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"Read"}},"parent_tool_use_id":null}'
    sleep 0.4
    delta "답"
    sleep 0.4
    keep "답"
    say '{"type":"result","is_error":false,"subtype":"success","api_error_status":null,"result":"답"}' ;;
  *)
    say '{"type":"system","subtype":"init","model":"claude-test-model"}'   # --verbose가 섞는 줄. 결과가 아니다
    say '{"type":"stream_event","event":{"type":"message_start"},"parent_tool_use_id":null}'
    say '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}},"parent_tool_use_id":null}'
    delta "앞부분"
    [ "$FAKE_MODE" = "stream" ] && sleep 0.8   # 델타 사이의 480ms(실측) 자리 — 도는 중을 재는 창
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

/** 좌측 패널의 워커 세션 그룹 — **큐에서 파생되고 저장되지 않는다**(§7 좌측 패널 · `e85e8186`).
 *
 *  네 판정을 한 픽스처에 걸어 둔다. 넷이 한 테스트인 이유는 셋이 **같은 한 칸**(`current`)의
 *  갈래여서다: 무엇을 가리키느냐에 따라 화면이 대화 · 워커 세션 · 온보딩으로 갈린다.
 *
 *  1. **`current`가 큐에서 사라진 세션이면 대화 0건과 같다** — 500도 실패 ⑤도 아니다.
 *  2. **고르면 그 세션의 트랜스크립트가 그려지고 `conversations`에 줄이 안 생긴다**(답 2(c)).
 *  3. **끝난 워커 세션에 이어 묻기는 `--resume <워커 sid>` + 홈 플래그 한 벌이다**(답 1(b)).
 *  4. **도는 워커 세션에는 이어 묻지 못한다** — 화면의 잠금과 별개로 서버가 거절한다. */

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



/** **답이 뜬 그 폴링에서 잠금을 푼다**(`ef6cfc76` — QA `0a284011` 실측 재현).
 *
 *  위 단위 판정을 실행층 왕복에 걸어 둔다: 눈으로는 `pollDone`의 두 항이 다 그럴듯해서
 *  (`turns`도 끝의 증거이긴 하다) **어느 응답에 무엇이 들어 있는지**를 재야 갈린다. */

/** `pollHome`의 계약 — 넘긴 `sessionId`는 offset 리셋 판단에만 쓰이고, 실제로 도는 대화는
 *  항상 서버의 지금 `current`다(§1159~1163). **화면의 유령 진행 표식 가드(`18bce04e`)가
 *  딛는 전제가 이것이다**: 대화 A를 향해 쐈던 왕복이 그 사이 `current`가 B로 넘어간 뒤에
 *  도착하면, 응답은 A가 아니라 B의 것으로 온다 — 화면은 `r.sessionId !== target`으로 그
 *  응답을 버려야 한다(`components/home-ui.tsx`의 `poll()`). 이 계약이 조용히 바뀌면(예:
 *  넘긴 sessionId로 데이터를 고르게 바뀌면) 그 가드는 죽은 코드가 되고 아무도 모른다 —
 *  여기서 고정한다. */

// ── 스케줄 (§7-2) ────────────────────────────────────────────────────────────

/** cron 판정은 머신 로컬 시각(`Date` getter)으로 도므로, 테스트도 로컬 컴포넌트로 시각을
 *  짓는다 — ISO+오프셋 문자열을 파싱하면 이 프로세스가 도는 시간대에 따라 기대값이 갈린다. */
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();









/** §비주얼 §62 (3) §다음 예정 시각 — `judgeSchedule`과 짝인 순수 함수. 저건 "지금 돌아야
 *  하나"(트리거)를 묻고 이건 "다음엔 언제 돌 것 같나"(화면 값)를 묻는다 — 같은 `windowStart`
 *  셈이 `overdue`의 경계가 된다는 것이 이 절이 지키는 계약이다. */



/** `새 스케줄`(§비주얼 §62 (5)) — **신뢰 경계 값이라 여기서 다시 검증한다**(클라이언트의
 *  `disabled`는 검증이 아니다). 빈 문장·못 읽는 `when`은 줄을 안 만든다. */

/** `스케줄 삭제`(§비주얼 §62 (4)) — 그 줄만 빠지고 나머지는 그대로다. 트랜스크립트 삭제가
 *  없다는 것은 이 함수가 `schedules` 배열 밖을 건드리지 않는다는 것으로 이미 보장된다. */

/** f27f7ef9 — `readHome` → 고치기 → `writeHome`이 겹치면 나중 쓰기가 앞선 쓰기를 통째로
 *  지운다(실측: 사람의 `새 스케줄`과 스케줄 하트비트가 같은 프로세스 안에서 이 창을 나눠
 *  썼다). `Promise.all`로 같은 프로젝트에 다섯 줄을 동시에 만들어 겹치는 창을 강제로 만든다 —
 *  락이 없으면 일부가 사라진다. */

/** §7-2 §고르면 무엇이 서나 — 회차가 있는 스케줄은 **워커 세션 줄과 같은 자다**: `current`가
 *  그 `session_id`가 되고(`switchConversation`), 폴링의 `sid` 판정도 그 값을 안다(`pollHome`).
 *  회차 0건(`session_id` 빈 문자열)은 이 관문에 안 걸린다 — 화면이 로컬로 처리하는 자리다
 *  (`home-ui.tsx`의 `pendingSchedule`). */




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





// P561 - 도는 턴이 집어 간 참견은 user 레코드가 없다. 큐 줄(enqueue)이 질문 말풍선으로 선다.
const queuedEv = (key: string, kind: "interject" | "prompt" | "text" | "tool_use", body: string) =>
  ({ key, kind, body, summary: "", label: "", sidechain: false }) as unknown as Parameters<typeof toTurns>[0][number];



// P583 - claude 2.1.321 실측 순서: enqueue(본문 없음) -> remove(본문) -> attachment queued_command(prompt 배열)
const qrec = (op: string, ts: string, content?: string) => ({ type: "queue-operation", operation: op, timestamp: ts, ...(content ? { content } : {}) });
const qcmd = (prompt: unknown, ts: string) => ({ type: "attachment", uuid: `u${ts}`, timestamp: ts, attachment: { type: "queued_command", prompt } });
const questionsOf = (recs: unknown[]) =>
  toTurns(recs.flatMap((r) => recordToEvents(r))).filter((t) => t.role === "question").map((t) => t.text);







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






