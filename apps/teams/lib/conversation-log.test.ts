import { test } from "node:test";
import assert from "node:assert";
import { conversationLog } from "./conversation-log.ts";
import type { StreamEvent } from "./transcript.ts";

const ROOT = "/q/.dira";
const ONT = "/drive/ont";
const opts = { root: ROOT, ontology: ONT, model: "claude-opus-5" };
let n = 0;
const ev = (p: Partial<StreamEvent>): StreamEvent => ({
  key: `k${++n}`, ts: `2026-12-20T06:${String(n).padStart(2, "0")}:00Z`, kind: "text",
  label: "", summary: "", summaryMono: false, body: "", sidechain: false, ...p,
});
const tool = (label: string, input: object, id = `t${n + 1}`) =>
  ev({ kind: "tool_use", label, body: JSON.stringify(input), toolId: id });
const prompt = (body: string) => ev({ kind: "prompt", label: "프롬프트", body });
const T = "11964f97";
const tf = (s = "") => `${ROOT}/tickets/${T}${s}.md`;

test("티켓 - 온톨로지 판정, 접기, 상태, 삭제", () => {
  const log = conversationLog([
    tool("Write", { file_path: tf(), content: "---\ntitle: 첫 티켓\n---\n" }),
    tool("Edit", { file_path: tf() }),
    tool("Edit", { file_path: ".dira/tickets/11964f97.md" }),
    tool("Edit", { file_path: tf() }),
    tool("Bash", { command: `mv ${tf()} ${tf(".wip")} && mv .dira/tickets/${T}.wip.md .dira/tickets/${T}.done.md` }),
    tool("Write", { file_path: `${ONT}/a/note.md` }),
    tool("Bash", { command: `rm -f ${ROOT}/tickets/aaaaaaaa.wip.md` }),
  ], opts);
  const [del, ont, status2, status1, edits, create] = log.items;
  assert.deepEqual([create.badge, create.summary], ["create", "첫 티켓"]);
  assert.deepEqual([edits.badge, edits.count], ["edit", 3]);
  assert.deepEqual([status1.badge, status1.state], ["status", "wip"]);
  assert.deepEqual([status2.badge, status2.state], ["status", "done"]);
  assert.deepEqual([ont.kind, ont.badge, ont.path], ["ontology", "create", "a/note.md"]);
  assert.deepEqual([del.kind, del.badge, del.hash], ["ticket", "delete", "aaaaaaaa"]);
  assert.equal(log.items.length, 6);
  // 삭제만 있는 해시는 대화 티켓 목록에서 빠진다
  assert.deepEqual(log.tickets.map((t) => [t.hash, t.state]), [[T, "done"]]);
});

test("질문 - 서브에이전트 - 커밋 - 오류 - 알림", () => {
  const log = conversationLog([
    prompt("안녕\n둘째 줄"),
    prompt("<tunnel>\n<state>down</state>\n</tunnel>"),
    tool("Agent", { description: "조사한다" }),
    tool("Bash", { command: 'git commit -m "고쳤다"' }),
    tool("Bash", { command: 'bash .dira/push.sh ship abc12345 "제목입니다"' }),
    tool("Bash", { command: "false" }, "e1"),
    ev({ kind: "tool_result", toolId: "e1", error: true, body: "boom\nmore" }),
  ], opts);
  assert.deepEqual(log.items.map((i) => i.kind).reverse(), ["question", "notice", "agent", "commit", "commit", "error"]);
  const s = log.items.reverse().map((i) => i.summary);
  assert.equal(s[0], "안녕");
  assert.equal(s[2], "조사한다");
  assert.equal(s[3], "고쳤다");
  assert.equal(s[4], "제목입니다");
  assert.equal(s[5], "Bash boom");
  assert.equal(log.questions, 1);
});

test("컨텍스트 분자와 분모", () => {
  const u = (input: number) => ({ usage: { input, cacheCreate: 20, cacheRead: 300 } });
  const log = conversationLog([ev(u(1)), ev(u(10))], opts);
  assert.deepEqual(log.context, { used: 330, window: 200_000 });
  assert.equal(conversationLog([ev(u(10))], { ...opts, model: "claude-opus-5[1m]" }).context?.window, 1_000_000);
  assert.equal(conversationLog([ev({})], opts).context, null);
});

test("언급 위치", () => {
  const q = prompt(`${T} 를 고쳐줘`);
  const w = tool("Write", { file_path: tf() });
  const a = ev({ kind: "text", body: `${T} 완료` });
  const other = ev({ kind: "text", body: "무관" });
  const log = conversationLog([q, w, a, other], opts);
  assert.deepEqual(log.tickets[0].mentions, [q.key, w.key, a.key]);
  assert.deepEqual(log.tickets[0].mentionTs, [q.ts, w.ts, a.ts]);
});

test("order는 모든 사건 키를 오래된 순으로 낸다", () => {
  const ev = (key: string) => ({ key, ts: "2026-12-20T00:00:00Z", kind: "assistant", label: "", summary: "", body: "" }) as unknown as StreamEvent;
  const log = conversationLog([ev("a:0"), ev("b:0"), ev("c:1")], { root: "/q", ontology: "/o" });
  assert.deepEqual(log.order, ["a:0", "b:0", "c:1"]);
});

test("P640 self: 수정 제외, 계획 항목, tickets 제외, self 없으면 그대로", () => {
  const self = { hash: T, stem: T };
  const mk = () => [
    ev({ kind: "prompt", body: "시작" }),
    tool("Edit", { file_path: tf(".wip") }),
    tool("Edit", { file_path: tf(".wip") }),
    tool("Bash", { command: "ls" }),
    tool("Edit", { file_path: ".dira/tickets/11964f97.wip.md" }),
    tool("Bash", { command: `mv ${tf(".wip")} ${tf(".done")}` }),
    tool("Edit", { file_path: `${ROOT}/tickets/bbbbbbbb.md` }),
  ];
  const events = mk();
  const plan = [
    { text: "끝난 단계", state: "done" as const, start: "2026-12-20T05:00:00Z", end: events[3].ts },
    { text: "도는 단계", state: "doing" as const, start: events[5].ts, end: null },
    { text: "대기", state: "todo" as const, start: null, end: null },
    { text: "취소", state: "cancelled" as const, start: "2026-12-20T06:01:00Z", end: null },
  ];
  const log = conversationLog(events, { ...opts, self: [{ ...self, plan }] });
  assert.equal(log.items.filter((i) => i.kind === "ticket" && i.hash === T && i.badge === "edit").length, 0);
  assert.equal(log.items.filter((i) => i.badge === "status" && i.hash === T && i.state === "done").length, 1);
  const plans = log.items.filter((i) => i.kind === "plan");
  assert.deepEqual(plans.map((i) => [i.summary, i.badge]), [["도는 단계", "doing"], ["끝난 단계", "done"]]);
  assert.equal(plans[1].ts, events[3].ts);
  assert.equal(plans[1].key, events[3].key);
  // 시각순(최신이 위)
  assert.deepEqual(log.items.map((i) => i.ts), [...log.items.map((i) => i.ts)].sort().reverse());
  assert.ok(!log.tickets.some((x) => x.hash === T));
  assert.ok(log.tickets.some((x) => x.hash === "bbbbbbbb"));
  assert.deepEqual(log.self, [self]);
  // 시각이 첫 사건보다 이르면 첫 사건
  const early = conversationLog(events, { ...opts, self: [{ ...self, plan: [{ text: "x", state: "done", start: null, end: "2000-01-01T00:00:00Z" }] }] });
  assert.equal(early.items.find((i) => i.kind === "plan")!.key, events[0].key);
  // self 없으면 고치기 전과 같다
  const a = conversationLog(mk(), opts);
  assert.deepEqual(a.self, []);
  assert.equal(a.items.filter((i) => i.kind === "plan").length, 0);
  assert.equal(a.items.filter((i) => i.badge === "edit" && i.hash === T).length > 0, true);
  assert.ok(a.tickets.some((x) => x.hash === T));
});

test("P640 결정 8: self 두 장이면 두 티켓 모두 수정 제외, 계획 항목 둘, tickets에 없음", () => {
  const T2 = "cccccccc";
  const f2 = (st: string) => `${ROOT}/tickets/${T2}${st}.md`;
  const events = [
    ev({ kind: "prompt", body: "시작" }),
    tool("Edit", { file_path: tf(".wip") }),
    tool("Edit", { file_path: f2(".wip") }),
    tool("Edit", { file_path: ".dira/tickets/bbbbbbbb.md" }),
  ];
  const mkPlan = (text: string, ts: string) => [{ text, state: "done" as const, start: null, end: ts }];
  const log = conversationLog(events, {
    ...opts,
    self: [
      { hash: T2, stem: T2, plan: mkPlan("둘째", events[2].ts) },
      { hash: T, stem: T, plan: mkPlan("첫째", events[1].ts) },
    ],
  });
  assert.equal(log.items.filter((i) => i.kind === "ticket" && (i.hash === T || i.hash === T2)).length, 0);
  const plans = log.items.filter((i) => i.kind === "plan");
  assert.deepEqual(plans.map((i) => [i.summary, i.hash]), [["둘째", T2], ["첫째", T]]);
  assert.ok(!log.tickets.some((x) => x.hash === T || x.hash === T2));
  assert.ok(log.tickets.some((x) => x.hash === "bbbbbbbb"));
  assert.deepEqual(log.self.map((s) => s.hash), [T2, T]);
  assert.deepEqual(Object.keys(log.plan).sort(), [T, T2].sort());
});

// P644 결정 1-3 - 셸 리다이렉트로 만든 티켓
const sh = (command: string, o: Parameters<typeof conversationLog>[1] = opts) =>
  conversationLog([tool("Bash", { command })], o);
const titles = [
  { hash: "aaaaaaa1", title: "P1-1 첫째 `코드`" },
  { hash: "bbbbbbb2", title: "P1-2 둘째" },
];

test("P644 (1) cd + 변수 해시 + heredoc 둘은 제목이 맞는 큐 티켓 둘의 생성", () => {
  const cmd = [
    `cd ${ROOT} && H1=$(openssl rand -hex 4); H2=$(openssl rand -hex 4)`,
    "cat > tickets/$H1.md <<EOF",
    "---",
    "title: P1-1 첫째 \\`코드\\`",
    "---",
    "mv x y > z",
    "EOF",
    'cat > "tickets/${H2}.md" <<\'EOF\'',
    "---",
    "title: P1-2 둘째",
    "---",
    "EOF",
  ].join("\n");
  const log = sh(cmd, { ...opts, titles });
  assert.deepEqual(log.items.map((i) => [i.badge, i.hash, i.summary]).reverse(), [
    ["create", "aaaaaaa1", "P1-1 첫째 `코드`"],
    ["create", "bbbbbbb2", "P1-2 둘째"],
  ]);
});

test("P644 (2) 본문 ticket 줄이 리터럴이면 그 해시의 생성", () => {
  const log = sh('cat > ".dira/tickets/$H.md" <<EOF\nticket: a1b2c3d4\ntitle: 제목\nEOF');
  assert.deepEqual(log.items.map((i) => [i.badge, i.hash, i.summary]), [["create", "a1b2c3d4", "제목"]]);
});

test("P644 (3) >> 는 수정이고 self면 항목이 없다", () => {
  const cmd = "cat >> .dira/tickets/a1b2c3d4.wip.md <<EOF\n## 결과\nEOF";
  assert.deepEqual(sh(cmd).items.map((i) => [i.badge, i.hash]), [["edit", "a1b2c3d4"]]);
  assert.equal(sh(cmd, { ...opts, self: [{ hash: "a1b2c3d4", stem: "a1b2c3d4.wip" }] }).items.length, 0);
});

test("P644 (4) heredoc 본문의 mv 줄은 항목을 만들지 않는다", () => {
  assert.equal(sh("cat > /tmp/x.md <<EOF\nmv .dira/tickets/a1b2c3d4.md .dira/tickets/a1b2c3d4.done.md\nrm .dira/tickets/a1b2c3d4.md\nEOF").items.length, 0);
});

test("P644 (5) 해시를 못 풀면 해시 없는 생성 하나", () => {
  const l2 = sh(`cd ${ROOT} && cat > tickets/$H.md <<EOF\ntitle: 모르는 제목\nEOF`, { ...opts, titles });
  assert.deepEqual(l2.items.map((i) => [i.badge, i.hash, i.summary]), [["create", undefined, "모르는 제목"]]);
});

test("P644 (6) 큐 밖 리다이렉트는 무시하고 tee는 읽는다", () => {
  assert.equal(sh("ls 2>/dev/null; echo hi >&2; make &>/tmp/log; foo > /tmp/a").items.length, 0);
  assert.deepEqual(sh("echo x | tee -a .dira/tickets/a1b2c3d4.md").items.map((i) => i.badge), ["edit"]);
});

test("P644 결정 4 - followers는 tickets에만 들어가고 items에는 없다", () => {
  const f = [
    { hash: "f0000001", state: "todo" as const, ts: "2026-12-20T07:00:00Z" },
    { hash: "11964f97", state: "wip" as const, ts: "2026-12-20T07:00:00Z" }, // self는 제외
  ];
  const self = [{ hash: T, stem: T }];
  const log = conversationLog([prompt("f0000001 확인")], { ...opts, self, followers: f });
  assert.deepEqual(log.tickets.map((t) => [t.hash, t.state, t.mentions.length]), [["f0000001", "todo", 1]]);
  assert.equal(log.items.filter((i) => i.kind === "ticket").length, 0);
  // self가 없으면 followers를 안 넘기므로 결과가 같다
  assert.deepEqual(conversationLog([prompt("x")], opts).tickets, []);
});
