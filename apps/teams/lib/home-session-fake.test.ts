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






