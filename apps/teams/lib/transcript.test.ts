import { test } from "node:test";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  findCodexTranscript,
  findGrokTranscript,
  findStream,
  findTranscript,
  grokCwd,
  lastActivity,
  nthInitOffset,
  openableSession,
  roundStartOffset,
  recordToEvents,
  sessionIdOf,
  tailEvents,
} from "./transcript.ts";
import { expandable } from "./urls.ts";

/** 픽스처는 전부 임시 디렉터리다 — **`~/.claude/projects`를 건드리지 않는다**(§수용조건).
 *  `findTranscript`의 `root` 인자가 그것 하나를 위해 있다. */
const tmp = mkdtempSync(path.join(tmpdir(), "fst-transcript-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

const projects = path.join(tmp, "projects");
const UUID = "645a7c59-5d99-4c48-8fbb-2486bb297203";
const UUID2 = "aaaabbbb-cccc-dddd-eeee-ffff00001111";
mkdirSync(path.join(projects, "-Users-hsol-a"), { recursive: true });
mkdirSync(path.join(projects, "-Users-hsol-b"), { recursive: true });
writeFileSync(path.join(projects, "-Users-hsol-a", `${UUID}.jsonl`), "");
writeFileSync(path.join(projects, "-Users-hsol-a", `${UUID2}.jsonl`), "");
writeFileSync(path.join(projects, "-Users-hsol-b", `${UUID2}.jsonl`), ""); // 중복 = 빈 상태

const rec = (o: object) => JSON.stringify(o) + "\n";
/** 레포 루트. **절대경로여야 한다** — `toolSummary`가 `path.isAbsolute(file_path)`일 때만
 *  cwd 기준으로 접으므로, 상대 문자열을 넣으면 227행 `Read` 요약 테스트가 무의미해진다. */
const CWD = path.resolve(import.meta.dirname, "../../..");
/** 이 앱의 레포 기준 상대경로와 그 절대경로. 앱이 옮겨가면 코드에서 고칠 곳은 여기 하나다. */
const APP_DIR = "apps/teams";
const APP_CWD = `${CWD}/${APP_DIR}`;
const assistant = (blocks: unknown[], extra: object = {}) =>
  rec({
    type: "assistant",
    uuid: "u-a",
    timestamp: "2026-07-30T13:55:10.000Z",
    cwd: CWD,
    isSidechain: false,
    message: { role: "assistant", content: blocks },
    ...extra,
  });

// ---------- findTranscript ----------

test("findTranscript — 매치 1개면 경로, 0개·2개 이상이면 null", async () => {
  assert.equal(await findTranscript(UUID, projects), path.join(projects, "-Users-hsol-a", `${UUID}.jsonl`));
  assert.equal(await findTranscript(UUID2, projects), null); // 2개
  assert.equal(await findTranscript("00000000-0000-0000-0000-000000000000", projects), null); // 0개
  assert.equal(await findTranscript(UUID, path.join(tmp, "없는디렉터리")), null);
});

// 회귀 — `08a94bc3`/`80460d52`: 양성 캐시(`globCache`)가 음성까지 굳히면 안 된다 — 도는 세션은
// 트랜스크립트 파일이 막 생기는 중일 수 있다. 못 찾은 뒤 파일이 생기면 다음 호출이 바로 찾아야
// 한다(음성은 캐시에 안 남는다는 뜻).
test("findTranscript — 못 찾은 결과는 캐시에 안 남는다, 파일이 생기면 다음 호출이 바로 찾는다 (08a94bc3)", async () => {
  const freshRoot = path.join(tmp, "found-later");
  const dir = path.join(freshRoot, "-Users-hsol-c");
  mkdirSync(dir, { recursive: true });
  const sid = "11112222-3333-4444-5555-666677778888";
  assert.equal(await findTranscript(sid, freshRoot), null); // 아직 없다
  writeFileSync(path.join(dir, `${sid}.jsonl`), "");
  assert.equal(await findTranscript(sid, freshRoot), path.join(dir, `${sid}.jsonl`)); // 이제 찾는다
});

test("findTranscript — UUID 정규식을 통과 못 하면 글롭하기 전에 null (§경로 방어)", async () => {
  for (const bad of [
    "",
    "*",
    "../../../etc/passwd",
    `../-Users-hsol-a/${UUID}`,
    `${UUID}.jsonl`,
    UUID.toUpperCase(),
    `${UUID} `,
    "645a7c59-5d99-4c48-8fbb-2486bb29720", // 한 글자 짧다
  ]) {
    assert.equal(await findTranscript(bad, projects), null, bad);
  }
});

test("sessionIdOf — 따옴표를 벗기고 UUID만 통과시킨다 (§9 빈 상태 갈림길)", () => {
  assert.equal(sessionIdOf({ session_id: UUID }), UUID);
  assert.equal(sessionIdOf({ session_id: `"${UUID}"` }), UUID); // tickets.py의 strip("\"'")과 같다
  assert.equal(sessionIdOf({ session_id: `  '${UUID}'  ` }), UUID);
  assert.equal(sessionIdOf({}), null); // 키 없음 = 세션이 붙은 적 없다 → 절 자체를 감춘다
  for (const bad of ["", "  ", "없음", UUID.toUpperCase(), `../${UUID}`, `${UUID}.jsonl`]) {
    assert.equal(sessionIdOf({ session_id: bad }), null, bad);
  }
});

// ---------- 오프셋 테일 ----------

test("tailEvents — 불완전한 마지막 줄을 버리고 offset을 마지막 개행까지 되돌린다", async () => {
  const f = path.join(tmp, "partial.jsonl");
  const whole = assistant([{ type: "text", text: "두 번째 줄" }]);
  writeFileSync(f, assistant([{ type: "text", text: "첫 줄" }]) + whole.slice(0, 40)); // 중간에서 끊긴다

  const a = await tailEvents(f, 0);
  assert.deepEqual(a.events.map((e) => e.body), ["첫 줄"]); // 잘린 줄은 없다
  assert.equal(a.offset, Buffer.byteLength(assistant([{ type: "text", text: "첫 줄" }])));

  appendFileSync(f, whole.slice(40)); // 나머지가 append된다
  const b = await tailEvents(f, a.offset);
  assert.deepEqual(b.events.map((e) => e.body), ["두 번째 줄"]); // 온전히 한 번 나온다
  assert.equal(b.offset, Buffer.byteLength(assistant([{ type: "text", text: "첫 줄" }]) + whole));

  const c = await tailEvents(f, b.offset);
  assert.deepEqual(c.events, []); // 다시 읽어도 중복되지 않는다
});

test("tailEvents — 온전한 줄이 하나도 없으면 offset이 그대로다", async () => {
  const f = path.join(tmp, "no-newline.jsonl");
  writeFileSync(f, '{"type":"assist');
  assert.deepEqual(await tailEvents(f, 0), { events: [], offset: 0 });
});

test("tailEvents — offset이 파일 크기보다 크면 0부터 다시 읽는다", async () => {
  const f = path.join(tmp, "shrunk.jsonl");
  const line = assistant([{ type: "text", text: "처음부터" }]);
  writeFileSync(f, line);
  const r = await tailEvents(f, 999999);
  assert.deepEqual(r.events.map((e) => e.body), ["처음부터"]);
  assert.equal(r.offset, Buffer.byteLength(line));
});

test("tailEvents — 흘릴 수 없는 레코드를 조용히 건너뛴다. 던지지 않는다", async () => {
  const f = path.join(tmp, "junk.jsonl");
  writeFileSync(
    f,
    // 이 `enqueue`는 **첫 줄이라서** 안 나온다(§2-1 · 아래 참견 절). 종류가 안 흘려서가 아니다
    rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-07-30T13:00:00Z", content: "x" }) +
      rec({ type: "attachment", timestamp: "2026-07-30T13:00:01Z", attachment: { type: "hook_success" } }) +
      rec({ type: "last-prompt", timestamp: "2026-07-30T13:00:02Z" }) +
      rec({ type: "assistant", uuid: "no-ts", message: { role: "assistant", content: [{ type: "text", text: "타임스탬프 없음" }] } }) +
      "{ 파싱 불가능한 줄\n" +
      "\n" +
      rec({ type: "unknown-future-type", timestamp: "2026-07-30T13:00:03Z" }) +
      assistant([{ type: "text", text: "살아남는다" }]),
  );
  const r = await tailEvents(f, 0);
  assert.deepEqual(r.events.map((e) => e.body), ["살아남는다"]);
});

// ---------- 재활용 세션 구간 (§2-3 개정, 요구 22fd4fda) ----------

test("nthInitOffset — n번째 system init 레코드의 바이트 오프셋. n개보다 적으면 지금 파일 끝", async () => {
  const f = path.join(tmp, "reused-session.jsonl");
  const init1 = rec({ type: "system", subtype: "init" });
  const body1 = assistant([{ type: "text", text: "1회차" }]);
  const result = rec({ type: "result" });
  const init2 = rec({ type: "system", subtype: "init" });
  const body2 = assistant([{ type: "text", text: "2회차" }]);
  writeFileSync(f, init1 + body1 + result + init2 + body2);

  assert.equal(await nthInitOffset(f, 1), 0); // 첫 init은 파일 맨 앞
  const off2 = Buffer.byteLength(init1 + body1 + result);
  assert.equal(await nthInitOffset(f, 2), off2);

  // 그 오프셋부터 흘리면 1회차 사건이 하나도 안 온다(§2-3 개정 표)
  const tail = await tailEvents(f, off2);
  assert.deepEqual(tail.events.map((e) => e.body), ["2회차"]);

  // init이 2개뿐인데 3번째를 물으면 — 무관한 구간(1·2회차) 대신 지금 파일 끝이다
  const end = Buffer.byteLength(init1 + body1 + result + init2 + body2);
  assert.equal(await nthInitOffset(f, 3), end);
  const empty = await tailEvents(f, end);
  assert.deepEqual(empty.events, []);
});

test("tailEvents — end로 구간을 캡한다: [start, end) 밖의 다음 회차 사건이 안 섞인다 (§2-3 개정 2, 요구 2aa9bdf0)", async () => {
  const f = path.join(tmp, "round-card.jsonl");
  const init1 = rec({ type: "system", subtype: "init" });
  const body1 = assistant([{ type: "text", text: "1회차" }]);
  const result = rec({ type: "result" });
  const init2 = rec({ type: "system", subtype: "init" });
  const body2 = assistant([{ type: "text", text: "2회차" }]);
  writeFileSync(f, init1 + body1 + result + init2 + body2);
  const off2 = Buffer.byteLength(init1 + body1 + result);

  // end 없이 회차 1을 읽으면(종전 그대로) 회차 2 사건까지 다 온다 — 폴링이 계속 흐르는 자리다.
  const noEnd = await tailEvents(f, 0);
  assert.deepEqual(noEnd.events.map((e) => e.body), ["1회차", "2회차"]);

  // 회차 1 카드는 end=off2로 캡한다 — 회차 2의 "2회차" 사건이 안 섞인다.
  const capped = await tailEvents(f, 0, false, undefined, off2);
  assert.deepEqual(capped.events.map((e) => e.body), ["1회차"]);

  // 회차 2는 off2부터 파일 끝까지(카드 표 "없으면 파일 끝") — end가 파일 크기를 넘으면 무시된다.
  const end2 = Buffer.byteLength(init1 + body1 + result + init2 + body2);
  const round2 = await tailEvents(f, off2, false, undefined, end2 + 999);
  assert.deepEqual(round2.events.map((e) => e.body), ["2회차"]);
});

test("nthInitOffset — 파일이 없으면 0 (부르는 쪽이 이미 findStream으로 있음을 확인했다)", async () => {
  assert.equal(await nthInitOffset(path.join(tmp, "없는파일.jsonl"), 2), 0);
});

// ---------- 방금 한 일 (§1-1 · lastActivity) ----------

test("lastActivity — 마지막이 tool_result·thinking이어도 그 앞의 tool_use를 준다", async () => {
  const f = path.join(tmp, "last-tool-use.jsonl");
  writeFileSync(
    f,
    assistant([{ type: "text", text: "먼저 읽어 본다" }]) +
      assistant([{ type: "tool_use", name: "Read", input: { file_path: `${APP_CWD}/lib/queue.ts` } }]) +
      rec({
        type: "user",
        uuid: "u-r",
        timestamp: "2026-07-30T13:55:11.000Z",
        message: { role: "user", content: [{ type: "tool_result", content: "300줄" }] },
      }) +
      assistant([{ type: "thinking", thinking: "생각 중" }]),
  );
  const e = await lastActivity(f);
  assert.equal(e?.kind, "tool_use");
  assert.equal(e?.label, "Read");
  assert.equal(e?.summary, `${APP_DIR}/lib/queue.ts`); // §9 서체 판정도 그대로 실려 온다
  assert.equal(e?.summaryMono, true);
});

test("lastActivity — 같은 레코드 안에서는 뒤 블록이 이긴다. 사용자 프롬프트는 히트가 아니다", async () => {
  const f = path.join(tmp, "last-in-record.jsonl");
  writeFileSync(
    f,
    assistant([
      { type: "thinking", thinking: "먼저 생각" },
      { type: "text", text: "이제 고친다" },
      { type: "tool_use", name: "Bash", input: { description: "테스트를 돌린다" } },
    ]) + rec({ type: "user", uuid: "u-p", timestamp: "2026-07-30T13:56:00.000Z", message: { role: "user", content: "사람이 말했다" } }),
  );
  const e = await lastActivity(f);
  assert.equal(e?.kind, "tool_use");
  assert.equal(e?.label, "Bash");
  assert.equal(e?.summary, "테스트를 돌린다");
  assert.equal(e?.summaryMono, false); // `description`은 읽는 문장이라 sans
});

test("lastActivity — 히트 0이면 null (읽을 파일이 없어도 null)", async () => {
  const only = path.join(tmp, "no-hit.jsonl");
  // 거르는 넷만 있는 파일: thinking · tool_result · 참견 · 사용자 프롬프트
  writeFileSync(
    only,
    assistant([{ type: "thinking", thinking: "생각만 했다" }]) +
      rec({
        type: "user",
        uuid: "u-r2",
        timestamp: "2026-07-30T13:57:00.000Z",
        message: { role: "user", content: [{ type: "tool_result", content: "결과만 있다" }] },
      }) +
      ENQ,
  );
  assert.equal(await lastActivity(only), null);
  assert.equal(await lastActivity(path.join(tmp, "없는파일.jsonl")), null); // 읽기 실패도 빈 상태다
  writeFileSync(path.join(tmp, "empty.jsonl"), "");
  assert.equal(await lastActivity(path.join(tmp, "empty.jsonl")), null);
});

test("lastActivity — 요약이 빈 tool_use는 건너뛰고 그 앞의 히트를 준다 (§1-1 §개정)", async () => {
  const f = path.join(tmp, "last-empty-summary.jsonl");
  writeFileSync(
    f,
    assistant([{ type: "tool_use", name: "Read", input: { file_path: `${APP_CWD}/lib/queue.ts` } }]) +
      // `Bash`의 `description`은 옵션이라 자주 없고, `Grep`·`Glob`은 아예 요약을 안 받는다
      assistant([{ type: "tool_use", name: "Bash", input: { command: "ls" } }]) +
      assistant([{ type: "tool_use", name: "Grep", input: { pattern: "x" } }]),
  );
  const e = await lastActivity(f);
  assert.equal(e?.label, "Read"); // 도구 목록이 아니라 *세울 글자가 없다*로 갈린다
  assert.equal(e?.summary, `${APP_DIR}/lib/queue.ts`);
});

test("lastActivity — 한 레코드 안에서 text가 요약 빈 tool_use를 이긴다 (§1-1 §개정)", async () => {
  const f = path.join(tmp, "last-text-wins.jsonl");
  writeFileSync(
    f,
    assistant([
      { type: "text", text: "테스트를 돌려 본다" },
      { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
    ]),
  );
  const e = await lastActivity(f);
  assert.equal(e?.kind, "text");
  assert.equal(e?.body, "테스트를 돌려 본다");
});

test("lastActivity — 깨진 줄·반쪽 줄을 만나도 멈추지 않고 계속 올라간다", async () => {
  const f = path.join(tmp, "last-broken.jsonl");
  const whole = assistant([{ type: "tool_use", name: "Write", input: { file_path: `${APP_CWD}/x.ts` } }]);
  writeFileSync(
    f,
    whole +
      "{ 파싱 불가능한 줄\n" +
      "\n" +
      rec({ type: "unknown-future-type", timestamp: "2026-07-30T13:58:00.000Z" }) +
      // append 중인 반쪽 줄. 개행이 없어서 마지막 배열 원소가 된다
      assistant([{ type: "tool_use", name: "Edit", input: { file_path: `${APP_CWD}/y.ts` } }]).slice(0, 40),
  );
  const e = await lastActivity(f);
  assert.equal(e?.label, "Write"); // 반쪽 `Edit`을 건너뛰고 온전한 그 앞 줄을 준다
  assert.equal(e?.summary, `${APP_DIR}/x.ts`);
});

// ---------- 참견 (§2-2 · §2-1 queue-operation) ----------

/** 실측된 레코드 그대로다 — 세션 `c656ddd2`(§2-2 표 2). `enqueue` = 큐에 들어갔다 /
 *  `remove` = 세션이 집어 갔다. 둘 다 `message`가 없고 `content`·`timestamp`를 자기가 든다. */
const ENQ =
  '{"type":"queue-operation","operation":"enqueue","timestamp":"2026-07-31T14:15:12.860Z","sessionId":"c656ddd2-1e55-4c71-b0a7-7fb6519c6512","content":"참견입니다. 지금 하던 것 멈추고 INTERJECT-OK 라고만 답해."}\n';
const RM =
  '{"type":"queue-operation","operation":"remove","timestamp":"2026-07-31T14:15:17.846Z","sessionId":"c656ddd2-1e55-4c71-b0a7-7fb6519c6512","content":"참견입니다. 지금 하던 것 멈추고 INTERJECT-OK 라고만 답해."}\n';
const INTERJECT = "참견입니다. 지금 하던 것 멈추고 INTERJECT-OK 라고만 답해.";

test("참견 — 첫 enqueue는 안 나오고, 둘째 enqueue만 한 줄, remove는 안 나온다", async () => {
  const f = path.join(tmp, "interject.jsonl");
  // 실측 순서 그대로: 첫 `enqueue`(세션 프롬프트와 같은 글) → 사용자 프롬프트 → 참견 → remove
  const first = rec({
    type: "queue-operation",
    operation: "enqueue",
    timestamp: "2026-07-31T14:14:41.000Z",
    content: "Bash로 `sleep 30` 을 실행하고, 끝나면 SLEPT 라고만 말해.",
  });
  writeFileSync(
    f,
    first +
      rec({
        type: "user",
        uuid: "p1",
        timestamp: "2026-07-31T14:14:41.100Z",
        message: { role: "user", content: "Bash로 `sleep 30` 을 실행하고, 끝나면 SLEPT 라고만 말해." },
      }) +
      ENQ +
      RM +
      assistant([{ type: "text", text: "INTERJECT-OK" }]),
  );

  const r = await tailEvents(f, 0);
  assert.deepEqual(
    r.events.map((e) => [e.kind, e.body]),
    [
      ["prompt", "Bash로 `sleep 30` 을 실행하고, 끝나면 SLEPT 라고만 말해."], // 접힌 세션 프롬프트
      ["interject", INTERJECT], // 둘째 enqueue 하나뿐 — remove는 같은 문장이 두 번 뜬다
      ["text", "INTERJECT-OK"],
    ],
  );
  // 전문 줄이다(§2-1 표: 펼치면 —). label이 비어 있어야 `<FullText>`로 간다
  const [, ij] = r.events;
  assert.deepEqual([ij.label, ij.summary, ij.sidechain], ["", "", false]);
});

test("참견 — 모르는 operation과 content 없는 queue-operation은 조용히 건너뛴다", () => {
  const q = (o: object) => recordToEvents(JSON.parse(rec({ type: "queue-operation", timestamp: "2026-07-31T14:15:12.860Z", ...o }).trim()));
  assert.deepEqual(q({ operation: "dequeue" }), []); // 실측 2443건 — content가 없다
  assert.deepEqual(q({ operation: "enqueue" }), []); // content 없는 enqueue도 실측 있다
  assert.deepEqual(q({ operation: "enqueue", content: "" }), []);
  assert.deepEqual(q({ operation: "enqueue", content: " \n\t" }), []); // 공백뿐인 것도 본문 없는 참견 줄이다
  assert.deepEqual(q({ operation: "enqueue", content: 42 }), []);
  assert.deepEqual(q({ operation: "미래에 생길 값", content: "x" }), []);
  assert.deepEqual(q({ content: "x" }), []); // operation 자체가 없다
  assert.deepEqual(recordToEvents(JSON.parse(ENQ.trim())).length, 1); // 레코드 단위로는 흘린다
});

test("참견 — content 없는 첫 enqueue가 뒤의 진짜 참견을 대신 삼키지 않는다", async () => {
  const f = path.join(tmp, "interject-empty-first.jsonl");
  writeFileSync(
    f,
    rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-07-31T14:14:41.000Z" }) + ENQ,
  );
  const r = await tailEvents(f, 0);
  assert.deepEqual(r.events.map((e) => e.body), [INTERJECT]);
});

test("참견 — 하니스가 스스로 밀어 넣은 봉투는 참견이 아니다", () => {
  const enq = (content: string) =>
    recordToEvents(
      JSON.parse(rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-07-31T14:15:12.860Z", content }).trim()),
    );
  // 실측: 이 레포의 워커 세션 `e0d418fd`에 4건(백그라운드 Bash 완료). 사람은 아무 말도 안 했다
  assert.deepEqual(enq("<task-notification>\n<task-id>b1nf18pf5</task-id>\n</task-notification>"), []);
  assert.deepEqual(enq("<observed_from_primary_session>\n  <what_happened>Bash</what_happened>\n"), []);
  // 사람 글은 그대로 흐른다 — 꺾쇠로 시작해도 첫 줄이 여는 태그 하나가 아니면 참견이다
  assert.equal(enq("<div>이 태그 왜 이래요?")[0]?.body, "<div>이 태그 왜 이래요?");
  assert.equal(enq(INTERJECT)[0]?.kind, "interject");
});

test("참견 — 이어 읽기(offset>0)에서는 첫 enqueue 규칙이 다시 걸리지 않는다", async () => {
  const f = path.join(tmp, "interject-tail.jsonl");
  const head = assistant([{ type: "text", text: "먼저" }]);
  writeFileSync(f, head + ENQ);
  const r = await tailEvents(f, Buffer.byteLength(head)); // 머리는 이미 지나갔다
  assert.deepEqual(r.events.map((e) => [e.kind, e.body]), [["interject", INTERJECT]]);
});

// ---------- 엔진 배정 문구는 말풍선이 아니다 (§2-9 ②) ----------

/** `tick.sh`의 `TICKET_PROMPT_FMT` 값을 **여기서도 베끼지 않는다** — `transcript.ts`와 같은
 *  파일을 직접 읽는다(`scaffold.test.ts:145`의 수법). `TICKET_PROMPT_FMT`을 바꾸면 이 값도
 *  같이 갈리므로, 이 테스트가 문구를 하드코딩했을 때는 못 잡는 회귀(문구 변경)를 잡는다. */
const TICK_SH = readFileSync(path.join(CWD, "tick.sh"), "utf8");
const PROMPT_FMT_MATCH = TICK_SH.match(/^TICKET_PROMPT_FMT="\$\{TICKET_PROMPT_FMT:-(.*)\}"\s*$/m);
if (!PROMPT_FMT_MATCH) throw new Error("tick.sh에서 TICKET_PROMPT_FMT을 못 읽었다 — 판정 회귀 테스트가 무의미해진다");
const assignedText = (hash: string) => PROMPT_FMT_MATCH[1].replace("%s", hash);

const enqueueOf = (content: string) =>
  recordToEvents(
    JSON.parse(rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-08-10T00:00:00.000Z", content }).trim()),
  )[0];

test("참견 — tick.sh의 TICKET_PROMPT_FMT으로 만든 배정 문구는 접힌다. 사람 참견은 그대로 말풍선이다", () => {
  const assigned = enqueueOf(assignedText("8a6a9a98"));
  assert.notEqual(assigned.label, ""); // 기록(접힌 줄) — 말풍선이 아니다
  assert.equal(assigned.kind, "interject"); // 종류는 그대로다. 갈리는 것은 문법(label)뿐이다
  assert.equal(assigned.body, assignedText("8a6a9a98")); // 글자는 안 잃는다

  const human = enqueueOf(INTERJECT);
  assert.equal(human.label, ""); // 사람이 쓴 참견은 여전히 말풍선이다
});

test("참견 — 배정 문구 뒤에 참조 컨텍스트·언어 문장이 더 붙어도 배정으로 판정한다(tick.sh가 꼬리를 붙인다)", () => {
  const withTail = `${assignedText("deadbeef")}\n\n참조 컨텍스트(필요하면 읽어보세요):\n- /x — 설명\n\n언어 안내: 한국어로.`;
  assert.notEqual(enqueueOf(withTail).label, "");
});

// ---------- 계획 재촉 문구도 말풍선이 아니다 (§2-9 §개정) ----------

/** `tick.sh`가 fd 9에 보내는 재촉 리터럴 셋을 **여기서도 베끼지 않는다**(§2-9 §개정, P431-1) —
 *  배정 문구 테스트와 같은 수법으로 `tick.sh`를 직접 읽는다. 갈래는 `PN_KIND=section`일 때의
 *  `PN_MSG` 대입, 그 `else`(통상 경로)일 때의 `PN_MSG` 대입, 밀린 백그라운드 작업을 미는 별도
 *  리터럴(`PN_MSG`를 안 거친다) 셋이다. `tick.sh`의 리터럴 중 하나라도 바뀌면 이 값들도 같이
 *  갈리므로, 문구를 하드코딩했을 때는 못 잡는 회귀를 잡는다. */
const PN_MSG_MATCHES = [...TICK_SH.matchAll(/PN_MSG="([^"$]+)"/g)];
if (PN_MSG_MATCHES.length !== 2) throw new Error("tick.sh에서 PN_MSG 리터럴 두 갈래를 못 읽었다 — 판정 회귀 테스트가 무의미해진다");
const sectionNudgeText = PN_MSG_MATCHES[0][1];
const nudgeText = PN_MSG_MATCHES[1][1];
const BG_MSG_MATCHES = [...TICK_SH.matchAll(/BG_MSG="([^"$]+)"/g)];
if (BG_MSG_MATCHES.length !== 2) throw new Error("tick.sh에서 BG_MSG 리터럴 두 갈래를 못 읽었다 — 판정 회귀 테스트가 무의미해진다");
const bgStoppedNudgeText = BG_MSG_MATCHES[0][1];
const bgNudgeText = BG_MSG_MATCHES[1][1];

/** 위 세 상수는 tick.sh를 실행 시점에 다시 읽어 만든 값이라, 문구를 한 글자 고쳐도
 *  `planNudgePattern()`과 여기가 같이 갈려 자기 자신과는 항상 일치한다(P431-2 QA 발견,
 *  §수용조건 5 부분 실패). 그래서 문구가 아니라 **문구의 해시**를 이 파일에 고정값으로
 *  박는다 — `tick.sh`의 세 리터럴 중 하나라도 한 글자 바뀌면 이 해시 비교가 깨진다. */
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
test("회귀 방어 — tick.sh 재촉 리터럴 셋의 해시가 고정값과 일치한다(문구가 바뀌면 여기서 빨개진다)", () => {
  assert.equal(sha256(sectionNudgeText), "864575717f36bcbc3f8d5936223688c66cb6e0e9772cff04cd8bec01f2efefb9");
  assert.equal(sha256(nudgeText), "f6e67850df86c10658d8e4ff0e27d0674bc53621f3ad7f3971ae8237eb7d5c86");
  assert.equal(sha256(bgNudgeText), "73a1ee9b1f9aba7934ac160bcff162496a2feee0c890e30d2692069b0d5ec90d");
  assert.equal(sha256(bgStoppedNudgeText), "a9014fe3f80c34655242bd97812cf76fc4fbcdab215a6d6c837c405cbb155a60");
});

test("참견 — tick.sh의 계획 재촉 문구(else 갈래)는 접힌다. 사람 참견은 그대로 말풍선이다", () => {
  const nudge = enqueueOf(nudgeText);
  assert.notEqual(nudge.label, ""); // 기록(접힌 줄) — 말풍선이 아니다
  assert.equal(nudge.kind, "interject"); // 종류는 그대로다. 갈리는 것은 문법(label)뿐이다
  assert.equal(nudge.body, nudgeText); // 글자는 안 잃는다

  const human = enqueueOf(INTERJECT);
  assert.equal(human.label, ""); // 사람이 쓴 참견은 여전히 말풍선이다
});

test("참견 — tick.sh의 계획 재촉 문구(PN_KIND=section 갈래)도 접힌다", () => {
  const sectionNudge = enqueueOf(sectionNudgeText);
  assert.notEqual(sectionNudge.label, "");
  assert.equal(sectionNudge.kind, "interject");
  assert.equal(sectionNudge.body, sectionNudgeText);
});

test("참견 — 밀린 백그라운드 작업을 미는 재촉 문구도 접힌다", () => {
  const bgNudge = enqueueOf(bgNudgeText);
  assert.notEqual(bgNudge.label, "");
  assert.equal(bgNudge.kind, "interject");
  assert.equal(bgNudge.body, bgNudgeText);
});

test("참견 — 이미 stopped라 바로 미는 백그라운드 재촉 문구(P435-1)도 접힌다", () => {
  const bgNudge = enqueueOf(bgStoppedNudgeText);
  assert.notEqual(bgNudge.label, "");
  assert.equal(bgNudge.kind, "interject");
  assert.equal(bgNudge.body, bgStoppedNudgeText);
});

test("참견 — 재촉 문구를 본문 안에 인용한 사람 글은 여전히 말풍선이다(과잉 필터 방어)", () => {
  const quoting = enqueueOf(`이거 왜 자꾸 뜨나요: "${nudgeText}"`);
  assert.equal(quoting.label, ""); // 재촉 문구로 "여는" 것에만 걸린다 — 인용은 사람 글이다
});

test("tailEvents — 트랜스크립트가 없으면 빈 상태다", async () => {
  assert.deepEqual(await tailEvents(path.join(tmp, "없는파일.jsonl"), 12), { events: [], offset: 12 });
});

// ---------- 사건 매핑 (§2-1 표) ----------

test("사건 매핑 — Bash는 description, 파일 도구는 상대경로, 모르는 도구는 도구명만", () => {
  const [bash, read, glob] = recordToEvents(
    JSON.parse(
      assistant([
        { type: "tool_use", name: "Bash", input: { command: "ls -l", description: "티켓 파일 찾기" } },
        { type: "tool_use", name: "Read", input: { file_path: `${APP_CWD}/lib/queue.ts` } },
        { type: "tool_use", name: "Glob", input: { pattern: "**/*.ts" } },
      ]).trim(),
    ),
  );
  assert.deepEqual([bash.label, bash.summary], ["Bash", "티켓 파일 찾기"]);
  assert.equal(bash.body, '{\n  "command": "ls -l",\n  "description": "티켓 파일 찾기"\n}');
  assert.deepEqual([read.label, read.summary], ["Read", `${APP_DIR}/lib/queue.ts`]);
  assert.deepEqual([glob.label, glob.summary], ["Glob", ""]); // 인자를 추측해 넣지 않는다
  // §9 서체: 경로는 리터럴(mono), `description`은 읽는 문장(sans)
  assert.deepEqual([bash.summaryMono, read.summaryMono, glob.summaryMono], [false, true, false]);
});

test("사건 매핑 — cwd 밖 파일은 전체 경로가 남는다", () => {
  const [e] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", name: "Edit", input: { file_path: "/etc/hosts" } }]).trim()),
  );
  assert.equal(e.summary, "/etc/hosts");
});

test("사건 매핑 — Edit 모양(old_string·new_string 둘 다 문자열)이면 diff가 뜨고, 아니면 없다", () => {
  const [edit] = recordToEvents(
    JSON.parse(
      assistant([
        { type: "tool_use", name: "Edit", input: { file_path: `${APP_CWD}/x.ts`, old_string: "가\n나", new_string: "가\n다", replace_all: true } },
      ]).trim(),
    ),
  );
  assert.deepEqual(edit.diff, [
    { kind: " ", text: "가" },
    { kind: "-", text: "나" },
    { kind: "+", text: "다" },
  ]);
  assert.equal(edit.replaceAll, true);

  // 판정은 도구 이름이 아니라 모양이다 — 이름이 Edit가 아니어도 old_string·new_string 둘 다
  // 문자열이면 뜬다(§2-1: codex의 Edit형 tool_call이 같은 모양으로 오면 공짜로 덮인다)
  const [shaped] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", name: "apply_patch", input: { old_string: "a", new_string: "b" } }]).trim()),
  );
  assert.deepEqual(shaped.diff, [{ kind: "-", text: "a" }, { kind: "+", text: "b" }]);

  // 모양이 어긋나면(old_string만 있다) 키 자체가 없다 — `body`가 종전 JSON 전문으로 물러난다
  const [glob] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", name: "Glob", input: { pattern: "**/*.ts" } }]).trim()),
  );
  assert.equal(glob.diff, undefined);
  assert.equal(glob.replaceAll, undefined);

  const [partial] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", name: "Edit", input: { file_path: "x", old_string: "a" } }]).trim()),
  );
  assert.equal(partial.diff, undefined);
});

test("사건 매핑 — thinking·tool_result는 크기가 있고 원문이 함께 온다", () => {
  const [think] = recordToEvents(
    JSON.parse(assistant([{ type: "thinking", thinking: "가나다라마", signature: "x" }]).trim()),
  );
  assert.deepEqual([think.kind, think.label, think.summary, think.body], [
    "thinking",
    "생각",
    "5자",
    "가나다라마",
  ]);

  // 본문이 빈 thinking(`display: "omitted"`, 실측 91개 중 86개)도 줄은 흘린다 — 크기만 감춘다.
  // 암호화되는 건 `signature` 필드뿐이고, `thinking` 본문은 이 디스패치 옵션이 비우는 것이다.
  const [blank] = recordToEvents(
    JSON.parse(assistant([{ type: "thinking", thinking: "", signature: "CAIS…" }]).trim()),
  );
  assert.deepEqual([blank.kind, blank.label, blank.summary, blank.body], ["thinking", "생각", "", ""]);

  const [result] = recordToEvents(
    JSON.parse(
      rec({
        type: "user",
        uuid: "u-r",
        timestamp: "2026-07-30T13:55:11.000Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "a\nb\nc\n" }],
        },
      }).trim(),
    ),
  );
  assert.deepEqual([result.kind, result.label, result.summary, result.body], [
    "tool_result",
    "결과",
    "3줄",
    "a\nb\nc\n",
  ]);
});

test("어포던스 — 빈 본문 줄은 펼칠 수 없고, 있는 쪽은 그대로다", () => {
  const think = (t: string) =>
    recordToEvents(JSON.parse(assistant([{ type: "thinking", thinking: t, signature: "x" }]).trim()))[0];

  // 있는 본문: §2-1 표 그대로 `생각 n자` + 펼치면 원문
  const full = think("가나다라마");
  assert.deepEqual([full.label, full.summary, full.body], ["생각", "5자", "가나다라마"]);
  assert.equal(expandable(full), true);

  // 빈 본문(`display: "omitted"`가 비운 thinking — 실측 75/75, 플래그 없는 세션): 줄은 흐르되
  // 셰브런·<details>가 없다.
  // 이게 참으로 뒤집히면 화면에 **열리는 빈 상자**가 돌아온다(20f3d308).
  const blank = think("");
  assert.equal(blank.label, "생각"); // 줄 자체는 계속 흐른다
  assert.equal(expandable(blank), false);
});

test("사건 매핑 — tool_result의 블록 배열도 접힌다 (실측: text·image·tool_reference)", () => {
  const [e] = recordToEvents(
    JSON.parse(
      rec({
        type: "user",
        uuid: "u-b",
        timestamp: "2026-07-30T13:55:12.000Z",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              content: [
                { type: "text", text: "본문" },
                { type: "image", source: { type: "base64", data: "iVBOR" } },
                { type: "tool_reference", tool_name: "mcp__x__y" },
              ],
            },
          ],
        },
      }).trim(),
    ),
  );
  assert.equal(e.body, "본문\n[image]\n[mcp__x__y]"); // base64를 스트림에 붓지 않는다
  assert.equal(e.summary, "3줄");
});

test("사건 매핑 — is_error가 오류 판정의 유일한 근거다 (§2-12 ② ⑨-1)", () => {
  const result = (is_error?: unknown, content: unknown = "출력") =>
    recordToEvents(
      JSON.parse(
        rec({
          type: "user",
          uuid: "u-e",
          timestamp: "2026-08-19T00:00:00.000Z",
          message: {
            role: "user",
            content: [
              { type: "tool_result", content, ...(is_error === undefined ? {} : { is_error }) },
            ],
          },
        }).trim(),
      ),
    )[0];

  assert.equal(result(true).error, true); // is_error: true면 오류다
  assert.equal(result(false).error, undefined); // is_error: false면 아니다
  assert.equal(result(undefined).error, undefined); // 키가 없으면 아니다
  assert.equal(result(true, [{ type: "text", text: "본문" }]).error, true); // content가 블록 배열인 오류도 오류다
  // 문자열을 안 읽는다는 판정의 회귀 가드 — `Exit code 1`이 첫 줄이어도 is_error가 없으면 아니다
  assert.equal(result(undefined, "Exit code 1\n실패").error, undefined);
});

test("사건 매핑 — 오류는 tool_result 사건에만 뜨고 짝인 tool_use에는 안 뜬다 (§2-12 ⑨-2)", () => {
  const [toolUse] = recordToEvents(
    JSON.parse(
      assistant([
        { type: "tool_use", name: "Bash", input: { command: "false", description: "실패하는 명령" } },
      ]).trim(),
    ),
  );
  const [toolResult] = recordToEvents(
    JSON.parse(
      rec({
        type: "user",
        uuid: "u-e2",
        timestamp: "2026-08-19T00:00:01.000Z",
        message: { role: "user", content: [{ type: "tool_result", content: "실패", is_error: true }] },
      }).trim(),
    ),
  );
  assert.equal(toolUse.error, undefined);
  assert.equal(toolResult.error, true);
});

test("사건 매핑 — toolId가 tool_use·tool_result의 짝을 잇는다 (§2-15 ③)", () => {
  const [toolUse] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }]).trim()),
  );
  assert.equal(toolUse.toolId, "toolu_1");

  const [toolResult] = recordToEvents(
    JSON.parse(
      rec({
        type: "user",
        uuid: "u-tid",
        timestamp: "2026-08-20T00:00:00.000Z",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "출력" }] },
      }).trim(),
    ),
  );
  assert.equal(toolResult.toolId, "toolu_1");

  // id가 없으면 키 자체가 없다 — `undefined`로 채우면 골든의 deepEqual이 키 유무로 갈린다
  const [noId] = recordToEvents(
    JSON.parse(assistant([{ type: "tool_use", name: "Bash", input: { command: "ls" } }]).trim()),
  );
  assert.equal("toolId" in noId, false);
  const [noIdResult] = recordToEvents(
    JSON.parse(
      rec({
        type: "user",
        uuid: "u-noid",
        timestamp: "2026-08-20T00:00:01.000Z",
        message: { role: "user", content: [{ type: "tool_result", content: "출력" }] },
      }).trim(),
    ),
  );
  assert.equal("toolId" in noIdResult, false);
});

test("사건 매핑 — assistant text는 접히지 않는다(label이 비어 있다)", () => {
  const [e] = recordToEvents(JSON.parse(assistant([{ type: "text", text: "I'll start." }]).trim()));
  assert.deepEqual([e.kind, e.label, e.summary, e.body], ["text", "", "", "I'll start."]);
});

test("사건 매핑 — 사용자 프롬프트는 전부 접힌다. 첫째만 라벨이 다르다(§2-9 ②)", async () => {
  const f = path.join(tmp, "prompt.jsonl");
  const prompt = (uuid: string, text: string) =>
    rec({ type: "user", uuid, timestamp: "2026-07-30T13:55:00.000Z", message: { role: "user", content: text } });
  writeFileSync(f, prompt("p1", "가나다") + assistant([{ type: "text", text: "네" }]) + prompt("p2", "그 다음"));

  const r = await tailEvents(f, 0);
  const [first, , second] = r.events;
  assert.deepEqual([first.kind, first.label, first.summary, first.body], [
    "prompt",
    "세션 프롬프트",
    "3자",
    "가나다",
  ]);
  // 첫 아닌 프롬프트도 접힌다 — 말풍선이 아니다. 문구를 목록으로 걸러 골라내지 않는다(§2-9 §버린 안)
  assert.deepEqual([second.kind, second.label, second.summary, second.body], [
    "prompt",
    "프롬프트",
    "4자",
    "그 다음",
  ]);

  // offset > 0으로 이어 읽으면 세션 프롬프트는 이미 지나갔으므로 "세션 프롬프트" 라벨은 안 붙지만,
  // 여전히 접힌다 — 말풍선으로 돌아가지 않는다
  const mid = Buffer.byteLength(prompt("p1", "가나다") + assistant([{ type: "text", text: "네" }]));
  const cont = await tailEvents(f, mid);
  assert.deepEqual([cont.events[0].label, cont.events[0].body], ["프롬프트", "그 다음"]);
});

test("사건 매핑 — 하니스 문구도 목록 없이 접힌다(자리 하나가 판정, 내용 목록이 아니다)", async () => {
  const f = path.join(tmp, "prompt-harness.jsonl");
  const prompt = (uuid: string, text: string) =>
    rec({ type: "user", uuid, timestamp: "2026-07-30T13:55:00.000Z", message: { role: "user", content: text } });
  // `[Image: original ...]`은 접히지 않고 사건에서 빠진다(P539) - transcript-image.test.ts가 본다
  const harnessLines = [
    "Base directory for this skill: /some/path",
    "[Request interrupted by user]",
  ];
  writeFileSync(f, prompt("p0", "첫 프롬프트") + harnessLines.map((t, i) => prompt(`p${i + 1}`, t)).join(""));

  const r = await tailEvents(f, 0);
  const rest = r.events.slice(1);
  assert.deepEqual(rest.map((e) => e.label), harnessLines.map(() => "프롬프트")); // 전부 접힌다
  assert.deepEqual(rest.map((e) => e.body), harnessLines); // 글자는 안 잃는다 — 펼치면 전문
});

test("사건 매핑 — isSidechain에 표시가 붙는다", () => {
  const [sub] = recordToEvents(
    JSON.parse(assistant([{ type: "text", text: "서브다" }], { isSidechain: true }).trim()),
  );
  assert.equal(sub.sidechain, true);
  const [main] = recordToEvents(JSON.parse(assistant([{ type: "text", text: "본류다" }]).trim()));
  assert.equal(main.sidechain, false);
});

test("사건 매핑 — 한 assistant 레코드의 블록들이 순서대로 사건이 된다", () => {
  const evs = recordToEvents(
    JSON.parse(
      assistant([
        { type: "thinking", thinking: "음" },
        { type: "text", text: "합니다" },
        { type: "tool_use", name: "Bash", input: { command: "ls", description: "목록" } },
      ]).trim(),
    ),
  );
  assert.deepEqual(evs.map((e) => e.kind), ["thinking", "text", "tool_use"]);
  assert.deepEqual(evs.map((e) => e.key), ["u-a:0", "u-a:1", "u-a:2"]); // 키가 겹치지 않는다
  assert.deepEqual(new Set(evs.map((e) => e.ts)), new Set(["2026-07-30T13:55:10.000Z"])); // UTC 그대로
});

test("사건 매핑 — 깨진 입력에도 던지지 않는다", () => {
  for (const bad of [null, undefined, 42, "문자열", {}, { message: null }, { timestamp: "t" }]) {
    assert.deepEqual(recordToEvents(bad), []);
  }
  assert.deepEqual(
    recordToEvents({ type: "assistant", timestamp: "t", message: { role: "assistant", content: [null, 7, {}] } }),
    [],
  );
});

// ---------- grok — 출처 하나가 는다 (§4-3 §grok §세션 스트림 · 티켓 30ce9d73) ----------

/** `~/.grok/sessions/<pct-enc cwd>/<sid>/updates.jsonl`. 픽스처도 **같은 이름 규칙**이라
 *  `grokCwd`가 되돌리는 값이 실제 cwd가 된다(도구 요약의 상대경로가 여기서 나온다). */
const GROK_ROOT = path.join(tmp, "grok-sessions");
const GROK_CWD = "/private/tmp/grok-w";
const GROK_SID = "019fcf77-682d-7853-9fa1-21cfae87637e"; // grok이 스스로 만드는 id는 UUIDv7이다
mkdirSync(path.join(GROK_ROOT, encodeURIComponent(GROK_CWD), GROK_SID), { recursive: true });
mkdirSync(path.join(GROK_ROOT, encodeURIComponent("/private/tmp"), UUID), { recursive: true });
const GROK_FILE = path.join(GROK_ROOT, encodeURIComponent(GROK_CWD), GROK_SID, "updates.jsonl");
writeFileSync(GROK_FILE, "");
writeFileSync(path.join(GROK_ROOT, encodeURIComponent("/private/tmp"), UUID, "updates.jsonl"), "");

/** grok 업데이트 한 줄. `timestamp`는 unix **초**이고 키는 `params._meta.eventId`다 */
const gup = (sec: number, eventId: string, update: object, method = "session/update") =>
  rec({ timestamp: sec, method, params: { sessionId: GROK_SID, update, _meta: { eventId } } });

test("grokCwd — 규칙은 퍼센트 인코딩이다. claude의 `-` 규칙과 한 함수가 아니다 (§4-3 §grok)", () => {
  assert.equal(encodeURIComponent("/private/tmp/x"), "%2Fprivate%2Ftmp%2Fx"); // 티켓이 적은 그 예
  assert.equal(grokCwd("%2Fprivate%2Ftmp%2Fx"), "/private/tmp/x"); // 우리가 쓰는 방향
  // claude 규칙(`usage.ts:166` — 비영숫자 전부 `-`)은 같은 cwd에 **다른 이름**을 주고 되돌릴 수
  // 없다. 두 규칙이 한 함수가 아니라는 것이 이 한 줄이다.
  assert.equal("/private/tmp/x".replace(/[^a-zA-Z0-9]/g, "-"), "-private-tmp-x");
  assert.equal(grokCwd("%"), undefined); // 홀로 선 `%` — 던지지 않는다
});

test("findGrokTranscript — updates.jsonl 하나일 때만 경로다. UUID 방어는 claude와 같다", async () => {
  assert.equal(await findGrokTranscript(GROK_SID, GROK_ROOT), GROK_FILE);
  assert.equal(await findGrokTranscript("00000000-0000-0000-0000-000000000000", GROK_ROOT), null);
  assert.equal(await findGrokTranscript(GROK_SID, path.join(tmp, "없는디렉터리")), null);
  for (const bad of ["", "*", "../../../etc/passwd", `${GROK_SID}/..`, GROK_SID.toUpperCase()]) {
    assert.equal(await findGrokTranscript(bad, GROK_ROOT), null, bad);
  }
});

test("findStream — 파일이 어느 트리에 있나가 곧 형식이다 (엔진 이름을 안 묻는다)", async () => {
  // 실제 `~`를 보는 함수라 여기서는 **판정 규칙만** 본다: claude 쪽이 잡히면 grok을 안 열고
  // (`grok: false`), 어느 쪽도 없으면 `null`이다. 두 root를 갈아 끼우는 인자가 없는 것이 계약이다
  // (`session_id` 하나만 경로가 된다 — §경로 방어).
  assert.equal(await findStream("00000000-0000-0000-0000-000000000000"), null);
});

test("sessionIdOf — grok의 두 id가 다 통과한다. UUID_RE를 안 고쳤다 (§4-3 §grok)", () => {
  // `tick.sh`가 `uuid.uuid4()`로 만들어 `--session-id`로 주는 값과, grok이 스스로 만드는 UUIDv7.
  // **고칠 필요가 없다**는 것을 단언으로 남긴다 — 못 고치는 것이 아니다.
  assert.equal(sessionIdOf({ session_id: "9e18d96d-e8e0-414a-acf3-ffc3ec33ae8f" }), "9e18d96d-e8e0-414a-acf3-ffc3ec33ae8f");
  assert.equal(sessionIdOf({ session_id: GROK_SID }), GROK_SID); // 019f… = v7
});

test("grok — ACP 청크 다섯이 §2-1의 kind로 접히고 나머지는 건너뛴다", async () => {
  // **실제 자리에 쓴다** — 요약의 상대경로가 디렉터리 이름을 되돌린 cwd에서 나오므로
  // 파일을 아무 데나 두면 그 한 줄이 안 걸린다(`%2Fprivate%2Ftmp%2Fgrok-w/<sid>/updates.jsonl`).
  const f = GROK_FILE;
  writeFileSync(
    f,
    // 대응물 없는 줄 셋이 먼저 온다 — 하나도 사건이 되지 않는다
    gup(1785892150, "e-1", { sessionUpdate: "hook_execution", event_name: "session_start" }, "_x.ai/session/update") +
      gup(1785892151, "e-2", { sessionUpdate: "turn_completed" }, "_x.ai/session/update") +
      gup(1785892152, "e-3", { sessionUpdate: "plan", entries: [] }) +
      gup(1785892158, "e-4", { sessionUpdate: "user_message_chunk", content: { type: "text", text: "가나다" } }) +
      gup(1785892159, "e-5", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "생각한다" } }) +
      gup(1785892159, "e-6", {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "write",
        rawInput: { file_path: `${GROK_CWD}/target.txt`, content: "done\n" },
        _meta: { "x.ai/tool": { name: "write", label: "Write" } },
      }) +
      gup(1785892160, "e-7", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        content: [
          { type: "content", content: { type: "text", text: "한 줄\n두 줄" } },
          { type: "diff", path: `${GROK_CWD}/target.txt`, oldText: "", newText: "done\n" },
        ],
      }) +
      gup(1785892163, "e-8", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE" } }),
  );
  const { events } = await tailEvents(f, 0, true);
  assert.deepEqual(events.map((e) => e.kind), [
    "prompt",
    "thinking",
    "tool_use",
    "tool_result",
    "text",
  ]);
  // 키가 `eventId`다 — `timestamp`가 초라서 e-5·e-6이 같은 초에 있다(그것으로는 못 가른다)
  assert.deepEqual(events.map((e) => e.key), ["e-4:0", "e-5:0", "e-6:0", "e-7:0", "e-8:0"]);
  // 첫 프롬프트는 claude와 같은 규칙으로 접힌다
  assert.deepEqual([events[0].label, events[0].summary, events[0].body], ["세션 프롬프트", "3자", "가나다"]);
  assert.deepEqual([events[1].label, events[1].summary], ["생각", "4자"]);
  // 도구 이름표는 `_meta["x.ai/tool"].label`이고, 요약의 상대경로는 **디렉터리 이름을 되돌린 cwd**다
  assert.deepEqual([events[2].label, events[2].summary, events[2].summaryMono], ["Write", "target.txt", true]);
  assert.equal(events[2].body, JSON.stringify({ file_path: `${GROK_CWD}/target.txt`, content: "done\n" }, null, 2));
  assert.deepEqual([events[3].label, events[3].body], ["결과", `한 줄\n두 줄\n${GROK_CWD}/target.txt`]);
  assert.deepEqual([events[4].label, events[4].body], ["", "DONE"]);
});

test("grok — toolCallId가 claude 모양 id·tool_use_id로 접혀 짝을 잇는다 (§2-15 ③)", async () => {
  const f = path.join(tmp, "grok-toolid.jsonl");
  writeFileSync(
    f,
    gup(1785892170, "gt-1", {
      sessionUpdate: "tool_call",
      toolCallId: "call-tid",
      rawInput: { command: "ls" },
      _meta: { "x.ai/tool": { label: "Bash" } },
    }) +
      gup(1785892171, "gt-2", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-tid",
        content: [{ type: "content", content: { type: "text", text: "출력" } }],
      }),
  );
  const { events } = await tailEvents(f, 0, true);
  assert.deepEqual(events.map((e) => e.kind), ["tool_use", "tool_result"]);
  assert.equal(events[0].toolId, "call-tid");
  assert.equal(events[1].toolId, "call-tid");
});

test("grok — timestamp가 unix 초다. StreamEvent.ts는 종전대로 UTC ISO다", async () => {
  const f = path.join(tmp, "grok-ts.jsonl");
  writeFileSync(
    f,
    gup(1785892158, "t-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "초" } }) +
      // 숫자가 아닌·말이 안 되는 `timestamp`는 건너뛴다(claude의 `timestamp` 없음과 같은 자리)
      gup(Number.NaN, "t-2", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NaN" } }) +
      rec({ timestamp: "2026-08-05T01:00:00Z", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "문자열" } } } }),
  );
  const { events } = await tailEvents(f, 0, true);
  assert.deepEqual(events.map((e) => e.body), ["초"]);
  assert.equal(events[0].ts, "2026-08-05T01:09:18.000Z"); // 1785892158초의 UTC ISO
});

test("grok — 깨진 꼬리 줄을 버리고 offset을 되돌린다 (계약이 grok 경로에서도 참이다)", async () => {
  const f = path.join(tmp, "grok-partial.jsonl");
  const head = gup(1785892158, "p-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "첫 줄" } });
  const whole = gup(1785892159, "p-2", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "두 번째 줄" } });
  writeFileSync(f, head + whole.slice(0, 60)); // 중간에서 끊긴다

  const a = await tailEvents(f, 0, true);
  assert.deepEqual(a.events.map((e) => e.body), ["첫 줄"]);
  assert.equal(a.offset, Buffer.byteLength(head)); // 잘린 줄 앞으로 되돌아왔다

  appendFileSync(f, whole.slice(60));
  const b = await tailEvents(f, a.offset, true);
  assert.deepEqual(b.events.map((e) => e.body), ["두 번째 줄"]); // 온전히 한 번 나온다
  assert.deepEqual((await tailEvents(f, b.offset, true)).events, []); // 중복되지 않는다
});

// ---------- claude 스트림 무회귀 (개정 전후로 배열이 같다) ----------

/** 개정 **전** 코드가 이 픽스처에서 낸 `tailEvents` 결과 전문이다(사건 7 · offset 1148).
 *  손으로 적은 기댓값이 아니라 **개정 직전 커밋이 실제로 낸 출력**이라, 여기 한 글자가 갈리면
 *  grok을 붙이면서 claude 줄을 밟았다는 뜻이다. cwd가 실제로 없는 절대경로인 것은 의도다 —
 *  `toolSummary`는 `path.isAbsolute`만 보고 fs를 안 만지므로 이 골든이 머신에 안 매인다. */
const CLAUDE_CWD = "/Users/hsol/Projects/dira";
const CLAUDE_FIXTURE =
  rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-08-05T01:00:00.000Z", content: "세션 프롬프트다" }) +
  rec({ type: "user", uuid: "u0", timestamp: "2026-08-05T01:00:01.000Z", cwd: CLAUDE_CWD, message: { role: "user", content: "세션 프롬프트다" } }) +
  rec({ type: "assistant", uuid: "u1", timestamp: "2026-08-05T01:00:02.000Z", cwd: CLAUDE_CWD, isSidechain: true, message: { role: "assistant", content: [
    { type: "thinking", thinking: "생각한다" },
    { type: "text", text: "말한다" },
    { type: "tool_use", name: "Bash", input: { command: "ls", description: "목록을 본다" } },
    { type: "tool_use", name: "Read", input: { file_path: `${CLAUDE_CWD}/apps/teams/lib/transcript.ts` } },
  ] } }) +
  rec({ type: "user", uuid: "u2", timestamp: "2026-08-05T01:00:03.000Z", cwd: CLAUDE_CWD, message: { role: "user", content: [
    { type: "tool_result", content: [{ type: "text", text: "a\nb" }, { type: "image" }] },
  ] } }) +
  rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-08-05T01:00:04.000Z", content: "사람이 참견한다" }) +
  rec({ type: "unknown-future", timestamp: "2026-08-05T01:00:05.000Z" });

const CLAUDE_GOLDEN = [
  { key: "u0:0", ts: "2026-08-05T01:00:01.000Z", sidechain: false, kind: "prompt", label: "세션 프롬프트", summary: "8자", body: "세션 프롬프트다", summaryMono: false },
  { key: "u1:0", ts: "2026-08-05T01:00:02.000Z", sidechain: true, kind: "thinking", label: "생각", summary: "4자", body: "생각한다", summaryMono: false },
  { key: "u1:1", ts: "2026-08-05T01:00:02.000Z", sidechain: true, kind: "text", label: "", summary: "", body: "말한다", summaryMono: false },
  { key: "u1:2", ts: "2026-08-05T01:00:02.000Z", sidechain: true, kind: "tool_use", label: "Bash", summary: "목록을 본다", summaryMono: false, body: '{\n  "command": "ls",\n  "description": "목록을 본다"\n}' },
  { key: "u1:3", ts: "2026-08-05T01:00:02.000Z", sidechain: true, kind: "tool_use", label: "Read", summary: "apps/teams/lib/transcript.ts", summaryMono: true, body: `{\n  "file_path": "${CLAUDE_CWD}/apps/teams/lib/transcript.ts"\n}` },
  { key: "u2:0", ts: "2026-08-05T01:00:03.000Z", sidechain: false, kind: "tool_result", label: "결과", summary: "3줄", body: "a\nb\n[image]", summaryMono: false },
  { key: "2026-08-05T01:00:04.000Z:q", ts: "2026-08-05T01:00:04.000Z", kind: "interject", label: "", summary: "", summaryMono: false, body: "사람이 참견한다", sidechain: false },
];

test("claude 스트림 무회귀 — 개정 전 골든과 사건 배열·offset이 한 글자도 안 갈린다", async () => {
  const f = path.join(tmp, "claude-golden.jsonl");
  writeFileSync(f, CLAUDE_FIXTURE);
  const r = await tailEvents(f, 0);
  assert.deepEqual(r.events, CLAUDE_GOLDEN);
  assert.equal(r.offset, Buffer.byteLength(CLAUDE_FIXTURE));
  assert.equal(r.offset, 1148); // 개정 전 실측값
  // 세 번째 인자를 안 주면 claude다 — `grok: false`가 기본값인 것이 무회귀의 근거다
  assert.deepEqual((await tailEvents(f, 0, false)).events, CLAUDE_GOLDEN);
});

test("grok — 본문 없는 tool_call_update는 안 흘린다 (`결과 · 0줄`이 스트림을 덮는다)", async () => {
  const f = path.join(tmp, "grok-empty-update.jsonl");
  writeFileSync(
    f,
    // 실측 모양: 한 호출에 갱신이 여러 번 오고 상태만 바뀐 줄은 `content`가 없다
    gup(1785892159, "s-1", { sessionUpdate: "tool_call_update", toolCallId: "c1" }) +
      gup(1785892159, "s-2", { sessionUpdate: "tool_call_update", toolCallId: "c1", content: [] }) +
      gup(1785892160, "s-3", { sessionUpdate: "tool_call_update", toolCallId: "c1", content: [{ type: "content", content: { type: "text", text: "  " } }] }) +
      gup(1785892161, "s-4", { sessionUpdate: "tool_call_update", toolCallId: "c1", content: [{ type: "content", content: { type: "text", text: "진짜 출력" } }] }),
  );
  const { events } = await tailEvents(f, 0, true);
  assert.deepEqual(events.map((e) => [e.key, e.summary, e.body]), [["s-4:0", "1줄", "진짜 출력"]]);
});

// ---------- lastActivity — grok 확장 (§1-1 §grok 확장 · 지적 `0f948b35`) ----------

test("lastActivity — grok이면 ACP 청크를 §4-3 §grok의 같은 규칙으로 접어 마지막 히트를 고른다", async () => {
  const f = GROK_FILE;
  writeFileSync(
    f,
    gup(1785892158, "g-1", { sessionUpdate: "user_message_chunk", content: { type: "text", text: "가나다" } }) +
      gup(1785892159, "g-2", {
        sessionUpdate: "tool_call",
        rawInput: { file_path: `${GROK_CWD}/target.txt`, content: "done\n" },
        _meta: { "x.ai/tool": { label: "Write" } },
      }) +
      gup(1785892160, "g-3", { sessionUpdate: "tool_call_update", content: [{ type: "content", content: { type: "text", text: "결과" } }] }),
  );
  const e = await lastActivity(f, true);
  assert.equal(e?.kind, "tool_use");
  assert.equal(e?.label, "Write");
  assert.equal(e?.summary, "target.txt"); // 디렉터리 이름을 되돌린 cwd로 접힌다(claude와 같은 규칙)
  assert.equal(e?.summaryMono, true);
});

test("lastActivity — grok을 안 주면(기본 false) claude 레코드 모양을 그대로 기대한다 — 회귀 없음", async () => {
  const f = path.join(tmp, "last-claude-default.jsonl");
  writeFileSync(f, assistant([{ type: "tool_use", name: "Read", input: { file_path: `${APP_CWD}/lib/queue.ts` } }]));
  const withDefault = await lastActivity(f);
  const withExplicitFalse = await lastActivity(f, false);
  assert.deepEqual(withDefault, withExplicitFalse);
  assert.equal(withDefault?.label, "Read");
});

// ---------- codex - rollout 연결과 변환 (요구 `c490f58f`, 티켓 5ec520e7) ----------

const CX_ROOT = path.join(tmp, "codex", "sessions");
const CX_PROJECT = "/p/proj";
const CX_SID_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const CX_SID_B = "bbbbbbbb-0000-4000-8000-00000000000b";
mkdirSync(path.join(CX_ROOT, "2026", "10", "09"), { recursive: true });
let cxN = 0;
/** rollout 파일 한 벌. `reads`는 도구 결과로 읽힌 `[해시, sid]` 목록이다 */
const cxFile = (cwd: string, reads: [string, string][], quoted = "") => {
  const f = path.join(CX_ROOT, "2026", "10", "09", `rollout-2026-10-09T00-00-0${cxN++}-fixture.jsonl`);
  const out = (text: string) =>
    rec({
      timestamp: "2026-10-09T13:00:01.000Z",
      type: "response_item",
      payload: { type: "custom_tool_call_output", id: `o${cxN}${text.length}`, call_id: "c", output: [{ type: "input_text", text }] },
    });
  writeFileSync(
    f,
    rec({ timestamp: "2026-10-09T13:00:00.000Z", type: "session_meta", payload: { cwd } }) +
      // 첫 프롬프트에 인용된 UUID는 근거가 아니다
      rec({ timestamp: "2026-10-09T13:00:00.500Z", type: "response_item", payload: { type: "message", id: "m0", role: "user", content: [{ type: "input_text", text: `session_id: ${quoted}` }] } }) +
      reads.map(([h, s]) => out(JSON.stringify({ output: `---\nticket: ${h}\ntitle: t\nsession_id: ${s}\n---\n\n## Goal\nx` }))).join(""),
  );
  return f;
};
const cxA = cxFile(`${CX_PROJECT}/.dira/worktrees/w1`, [["11111111", CX_SID_A]], CX_SID_B);
const cxB = cxFile(`${CX_PROJECT}/.dira/worktrees/w2`, [["22222222", CX_SID_B]], CX_SID_A);
cxFile(`${CX_PROJECT}/.dira/worktrees/w3`, [["33333333", CX_SID_A]]); // 해시가 다른 티켓

test("findCodexTranscript - 티켓 읽기 결과의 fm 쌍만 근거다. 인용 UUID는 자기 파일이 아니다", async () => {
  assert.equal(await findCodexTranscript(CX_SID_A, "11111111", CX_PROJECT, CX_ROOT), cxA);
  assert.equal(await findCodexTranscript(CX_SID_B, "22222222", CX_PROJECT, CX_ROOT), cxB);
  assert.equal(await findCodexTranscript(CX_SID_A, "22222222", CX_PROJECT, CX_ROOT), null); // 해시와 sid가 안 맞는 쌍
});

test("findCodexTranscript - 다른 프로젝트의 cwd, 잘못된 UUID와 해시, 없는 저장소는 null", async () => {
  assert.equal(await findCodexTranscript(CX_SID_A, "11111111", "/p/other", CX_ROOT), null);
  assert.equal(await findCodexTranscript("../x", "11111111", CX_PROJECT, CX_ROOT), null);
  assert.equal(await findCodexTranscript(CX_SID_A, "../../etc", CX_PROJECT, CX_ROOT), null);
  assert.equal(await findCodexTranscript(CX_SID_A, "11111111", CX_PROJECT, path.join(tmp, "없음")), null);
});

test("findCodexTranscript - 나중에 생긴 파일도 찾고, 같은 쌍을 읽은 파일이 둘이면 고르지 않는다", async () => {
  const sid = "cccccccc-0000-4000-8000-00000000000c";
  assert.equal(await findCodexTranscript(sid, "44444444", CX_PROJECT, CX_ROOT), null); // 아직 없다
  const f1 = cxFile(`${CX_PROJECT}/.dira/worktrees/w1`, [["44444444", sid]]);
  assert.equal(await findCodexTranscript(sid, "44444444", CX_PROJECT, CX_ROOT), f1); // 음성이 안 굳는다
  rmSync(f1); // 파일 소실 - 캐시를 믿지 않고 재탐색한다
  assert.equal(await findCodexTranscript(sid, "44444444", CX_PROJECT, CX_ROOT), null);
  const sid2 = "eeeeeeee-0000-4000-8000-00000000000e";
  cxFile(`${CX_PROJECT}/.dira/worktrees/w1`, [["66666666", sid2]]);
  cxFile(`${CX_PROJECT}/.dira/worktrees/w2`, [["66666666", sid2]]);
  assert.equal(await findCodexTranscript(sid2, "66666666", CX_PROJECT, CX_ROOT), null); // 모호
});

test("findCodexTranscript - 읽기 결과가 나중에 append되면 그때 연결된다", async () => {
  const sid = "dddddddd-0000-4000-8000-00000000000d";
  const f = cxFile(`${CX_PROJECT}/.dira/worktrees/w1`, []);
  assert.equal(await findCodexTranscript(sid, "55555555", CX_PROJECT, CX_ROOT), null);
  appendFileSync(f, rec({ timestamp: "2026-10-09T13:00:09.000Z", type: "response_item", payload: { type: "function_call_output", id: "fo", call_id: "c", output: `---\nticket: 55555555\nsession_id: ${sid}\n---\n` } }));
  assert.equal(await findCodexTranscript(sid, "55555555", CX_PROJECT, CX_ROOT), f);
});

test("codex - 메시지-reasoning-도구가 사건이 되고 event_msg 중복과 미지원은 건너뛴다", async () => {
  const f = path.join(tmp, "cx-events.jsonl");
  const ts = (n: number) => `2026-10-09T13:00:0${n}.000Z`;
  const ri = (n: number, payload: object) => rec({ timestamp: ts(n), type: "response_item", payload });
  writeFileSync(
    f,
    rec({ timestamp: ts(0), type: "session_meta", payload: { cwd: CX_PROJECT } }) +
      ri(1, { type: "message", id: "m1", role: "developer", content: [{ type: "input_text", text: "지시문" }] }) +
      ri(1, { type: "message", id: "m2", role: "user", content: [{ type: "input_text", text: "프롬프트" }] }) +
      rec({ timestamp: ts(1), type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage" } } }) +
      ri(2, { type: "reasoning", id: "r1", summary: [{ type: "summary_text", text: "생각" }] }) +
      ri(2, { type: "reasoning", id: "r2", summary: [], encrypted_content: "x" }) +
      ri(3, { type: "custom_tool_call", id: "t1", call_id: "k1", name: "exec", input: "ls" }) +
      ri(4, { type: "custom_tool_call_output", id: "t1o", call_id: "k1", output: [{ type: "input_text", text: "a\nb" }] }) +
      ri(5, { type: "function_call", id: "f1", call_id: "k2", name: "shell", arguments: '{"cmd":"pwd"}' }) +
      ri(6, { type: "function_call_output", call_id: "k2", output: "/x" }) +
      ri(7, { type: "message", id: "m3", role: "assistant", content: [{ type: "output_text", text: "끝" }] }) +
      rec({ timestamp: ts(7), type: "event_msg", payload: { type: "agent_message", message: "끝" } }) +
      ri(8, { type: "mystery" }),
  );
  const { events } = await tailEvents(f, 0, "codex");
  assert.deepEqual(events.map((e) => e.kind), ["prompt", "thinking", "tool_use", "tool_result", "tool_use", "tool_result", "text"]);
  assert.equal(events[2].toolId, "k1");
  assert.equal(events[3].toolId, "k1");
  assert.equal(events[3].body, "a\nb");
  assert.equal(events[4].body, JSON.stringify({ cmd: "pwd" }, null, 2));
  assert.equal(new Set(events.map((e) => e.key)).size, events.length);
});

test("codex - 불완전한 마지막 줄은 완성된 뒤 한 번만 나온다", async () => {
  const f = path.join(tmp, "cx-partial.jsonl");
  const line = rec({ timestamp: "2026-10-09T13:00:01.000Z", type: "response_item", payload: { type: "message", id: "p1", role: "assistant", content: [{ type: "output_text", text: "안녕" }] } });
  writeFileSync(f, line.slice(0, 40));
  const a = await tailEvents(f, 0, "codex");
  assert.equal(a.events.length, 0);
  appendFileSync(f, line.slice(40));
  const b = await tailEvents(f, a.offset, "codex");
  assert.equal(b.events.length, 1);
  assert.equal((await tailEvents(f, b.offset, "codex")).events.length, 0);
});

test("timeoutMs - 양의 정수 timeout만 붙고, 백그라운드와 다른 줄에는 키가 없다 (P521 결정 1-2)", () => {
  const ev = (input: unknown, name = "Bash") =>
    recordToEvents({
      type: "assistant",
      uuid: "u1",
      timestamp: "2026-10-25T00:00:00.000Z",
      message: { role: "assistant", content: [{ type: "tool_use", name, id: "t1", input }] },
    })[0];
  assert.equal(ev({ command: "ls", timeout: 400000 }).timeoutMs, 400000);
  assert.equal(ev({ pattern: "x", timeout: 1000 }, "Monitor").timeoutMs, 1000); // 도구 이름을 안 본다
  for (const input of [
    { command: "ls" },
    { command: "ls", timeout: 0 },
    { command: "ls", timeout: -5 },
    { command: "ls", timeout: 1.5 },
    { command: "ls", timeout: "400000" },
    { command: "ls", timeout: 400000, run_in_background: true },
  ]) {
    assert.equal("timeoutMs" in ev(input), false, JSON.stringify(input));
  }
  const res = recordToEvents({
    type: "user",
    uuid: "u2",
    timestamp: "2026-10-25T00:00:01.000Z",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
  })[0];
  assert.equal("timeoutMs" in res, false);
});

test("roundStartOffset - init 0건 재활용 세션: 2회차는 디스패치 프롬프트 레코드에서 시작하고 프롬프트는 한 번만 뜬다 (P532)", async () => {
  const f = path.join(tmp, "p532.jsonl");
  const ask = (h: string) => `${h} 티켓을 확인해 주세요. (해당 티켓은 이미 진행중으로 잡아두었습니다.)`;
  const ts = (n: number) => `2026-10-26T12:00:0${n}.000Z`;
  const user = (h: string, n: number) =>
    rec({ type: "user", timestamp: ts(n), uuid: `u${n}`, message: { role: "user", content: [{ type: "text", text: ask(h) }] } });
  const a = (text: string, n: number) =>
    rec({ type: "assistant", timestamp: ts(n), uuid: `a${n}`, message: { role: "assistant", content: [{ type: "text", text }] } });
  const head = rec({ type: "queue-operation", operation: "enqueue", timestamp: ts(0) }) + user("d3c20100", 1) + a("1회차 사건", 2);
  const enq2 = rec({ type: "queue-operation", operation: "enqueue", timestamp: ts(3), content: ask("2d6ce5af") });
  const deq2 = rec({ type: "queue-operation", operation: "dequeue", timestamp: ts(3) });
  writeFileSync(f, head + enq2 + deq2 + user("2d6ce5af", 4) + a("2회차 사건", 5));

  const off2 = Buffer.byteLength(head);
  assert.equal(await roundStartOffset(f, 2), off2); // enqueue가 앞이다
  const round2 = await tailEvents(f, off2);
  assert.equal(round2.events[0].body, ask("2d6ce5af")); // 첫 사건이 2회차 프롬프트
  assert.equal(round2.events.filter((e) => e.body.includes("2d6ce5af")).length, 1); // 한 번만
  assert.ok(!round2.events.some((e) => e.body.includes("1회차")));
  const first = await tailEvents(f, 0);
  assert.equal(round2.events[0].kind, first.events[0].kind); // 1회차 첫 프롬프트와 같은 줄 종류
  // 3회차 레코드도 init도 없으면 종전대로 지금 파일 끝
  assert.equal(await roundStartOffset(f, 3), Buffer.byteLength(head + enq2 + deq2 + user("2d6ce5af", 4) + a("2회차 사건", 5)));
});

// P599: 실측 순서 - `enqueue`(본문) -> `attachment queued_command`(같은 글) -> `remove`
const P599_TXT = "참견 본문입니다.";
const p599Enq = (content?: string) =>
  rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-12-02T08:00:01.000Z", ...(content ? { content } : {}) });
const p599Qc = (prompt: unknown) =>
  rec({ type: "attachment", uuid: "qc1", timestamp: "2026-12-02T08:00:05.000Z", attachment: { type: "queued_command", prompt } });
const p599Rm = rec({ type: "queue-operation", operation: "remove", timestamp: "2026-12-02T08:00:05.100Z", content: P599_TXT });
const p599Head = rec({ type: "queue-operation", operation: "enqueue", timestamp: "2026-12-02T08:00:00.000Z", content: "세션 프롬프트" });

test("P599 - enqueue 본문 + queued_command 같은 글은 처음부터 읽으면 참견 하나", async () => {
  const f = path.join(tmp, "p599a.jsonl");
  writeFileSync(f, p599Head + p599Enq(P599_TXT) + p599Qc(P599_TXT) + p599Rm);
  const r = await tailEvents(f, 0);
  assert.equal(r.events.filter((e) => e.kind === "interject" && e.body === P599_TXT).length, 1);
});

test("P599 - enqueue 직후 오프셋에서 갈라 이어 읽고 화면 병합을 거쳐도 하나", async () => {
  const f = path.join(tmp, "p599b.jsonl");
  const a = p599Head + p599Enq(P599_TXT);
  writeFileSync(f, a);
  const first = await tailEvents(f, 0);
  writeFileSync(f, a + p599Qc(P599_TXT) + p599Rm);
  const second = await tailEvents(f, first.offset);
  const { dedupeInterjects } = await import("./urls.ts");
  const merged = dedupeInterjects([...first.events, ...second.events]);
  assert.equal(merged.filter((e) => e.kind === "interject" && e.body === P599_TXT).length, 1);
});

test("P599 - 본문 없는 enqueue는 queued_command가 한 줄이고 task-notification은 0", async () => {
  const f = path.join(tmp, "p599c.jsonl");
  writeFileSync(
    f,
    p599Head + p599Enq() + p599Qc([{ type: "text", text: P599_TXT }]) + p599Rm + p599Qc("<task-notification>\nx</task-notification>"),
  );
  const r = await tailEvents(f, 0);
  assert.deepEqual(r.events.filter((e) => e.kind === "interject").map((e) => e.body), [P599_TXT]);
});

test("openableSession — `.wip`·`.done`이고 fm session_id가 유효하고 기록이 있고 손님이 아닐 때만 연다 (§P649 결정 4·5)", () => {
  const fm = { session_id: UUID };
  assert.strictEqual(openableSession({ state: "wip", fm }, true, false), UUID);
  assert.strictEqual(openableSession({ state: "done", fm }, true, false), UUID);
  assert.strictEqual(openableSession({ state: "open", fm }, true, false), null);
  assert.strictEqual(openableSession({ state: "done", fm: {} }, true, false), null); // `runner.log` 폴백만 있는 티켓
  assert.strictEqual(openableSession({ state: "done", fm: { session_id: "../x" } }, true, false), null);
  assert.strictEqual(openableSession({ state: "done", fm }, false, false), null);
  assert.strictEqual(openableSession({ state: "done", fm }, true, true), null);
});
