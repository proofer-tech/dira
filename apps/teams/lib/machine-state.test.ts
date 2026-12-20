import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FRESHNESS_MS,
  GAP_THRESHOLD_MS,
  INITIAL_OFFLINE,
  MERGE_WINDOW_MS,
  filterRead,
  isFresh,
  isOwner,
  isReachable,
  markResumeRead,
  mergeResume,
  nextOffline,
  parseHeartbeatMark,
  powerOffGap,
  recordResumeEvent,
  sleepGap,
  startHeartbeat,
  type ResumeEvent,
} from "./machine-state.ts";
import { alertsPath } from "./workers.ts";

// 진짜 `~/.config/dira/alerts.json`을 밟지 않는다(§0-10 §저장) — `recordResumeEvent`·
// `markResumeRead`가 파일 I/O를 하므로 이 테스트만의 디렉터리로 가둔다.
process.env.TICKET_LOCAL = mkdtempSync(path.join(tmpdir(), "mst-local-"));

test("판정 1 파싱 — 온라인 실측 문자열은 Reachable, 오프라인은 그 낱말이 없다", () => {
  // 이 세션은 이 머신의 실제 scutil -r 출력을 그대로 썼다: `Reachable,Transient Connection`.
  assert.ok(isReachable("Reachable,Transient Connection"));
  assert.ok(isReachable("Reachable,Connection Required"));
  // 오프라인 출력의 실제 바이트는 이 세션이 못 쟀다(## 결과의 §측정 못함 사유) — 판정 규칙
  // 자체는 스펙이 이미 확정했다("Reachable 부재"), 그 규칙만 여기서 검증한다.
  assert.ok(!isReachable("Unreachable,Connection Required"));
  assert.ok(!isReachable(""));
});

test("판정 1 연속 2회 규칙 — 미스 1회는 안 켜지고 2회째 켜진다, 히트 1회면 바로 꺼진다", () => {
  let s = INITIAL_OFFLINE;
  s = nextOffline(s, false);
  assert.equal(s.offline, false); // 1회 미스 — 아직
  s = nextOffline(s, false);
  assert.equal(s.offline, true); // 2회째 — 켜진다
  s = nextOffline(s, true);
  assert.equal(s.offline, false); // 히트 1회 — 바로 꺼진다
});

test("판정 2 공백 — 도는 중 공백은 60초 문턱, 기동 시 공백은 boottime 비교", () => {
  const t0 = 1_000_000;
  assert.equal(sleepGap(t0, t0 + GAP_THRESHOLD_MS), null); // 문턱 이하는 아니다
  const slept = sleepGap(t0, t0 + GAP_THRESHOLD_MS + 1);
  assert.deepEqual(slept, { from: t0, to: t0 + GAP_THRESHOLD_MS + 1, kind: "slept" });

  // heartbeat 파일 시각(F) < boottime = 그 사이 꺼져 있었다
  const poweredOff = powerOffGap(t0, t0 + 1, t0 + 5_000);
  assert.deepEqual(poweredOff, { from: t0, to: t0 + 5_000, kind: "poweredOff" });
  // boottime이 F보다 이르면(앱만 꺼졌다 켜졌다) 이벤트 없음
  assert.equal(powerOffGap(t0, t0 - 1, t0 + 5_000), null);
  // 첫 기동(파일 없음)도 이벤트 없음
  assert.equal(powerOffGap(null, t0, t0 + 5_000), null);
});

test("병합 — 10분 안이면 하나로 합치고(from·kind 유지), 밖이면 새 이벤트 그대로", () => {
  const first: ResumeEvent = { from: 0, to: 100_000, kind: "slept" };
  const within: ResumeEvent = { from: 100_000 + MERGE_WINDOW_MS, to: 200_000, kind: "slept" };
  assert.deepEqual(mergeResume(first, within), { from: 0, to: 200_000, kind: "slept" });

  const outside: ResumeEvent = { from: 100_000 + MERGE_WINDOW_MS + 1, to: 200_000, kind: "slept" };
  assert.deepEqual(mergeResume(first, outside), outside);

  assert.deepEqual(mergeResume(null, first), first);
});

test("신선도 — to에서 10분 안이면 살아 있고 지나면 죽는다", () => {
  const ev: ResumeEvent = { from: 0, to: 1_000_000, kind: "poweredOff" };
  assert.ok(isFresh(ev, 1_000_000 + FRESHNESS_MS));
  assert.ok(!isFresh(ev, 1_000_000 + FRESHNESS_MS + 1));
});

test("읽음 필터 — 읽은 to와 같으면 지워지고, 병합으로 to가 자라거나 빗나가면 그대로 남는다", () => {
  const ev: ResumeEvent = { from: 0, to: 100_000, kind: "slept" };
  assert.equal(filterRead(ev, ev.to), null); // 읽음 → resume null
  const grown: ResumeEvent = { ...ev, to: 200_000 };
  assert.deepEqual(filterRead(grown, ev.to), grown); // 병합으로 to가 자란 뒤 → 다시 나온다
  assert.deepEqual(filterRead(ev, 999), ev); // 빗나간 to(이미 자란 이벤트) → 무시되고 남는다
  assert.equal(filterRead(null, ev.to), null);
});

test("하트비트 표식 파싱 — 새 형식(JSON)과 옛 형식(시각 하나)을 둘 다 읽는다", () => {
  assert.deepEqual(parseHeartbeatMark('{"owner":"a","at":1000}'), { owner: "a", at: 1000 });
  assert.deepEqual(parseHeartbeatMark("1000"), { owner: null, at: 1000 }); // 옛 형식
  assert.equal(parseHeartbeatMark(""), null);
  assert.equal(parseHeartbeatMark("not json or a number"), null);
  assert.equal(parseHeartbeatMark("{}"), null); // at 없음
});

test("§개정 소유자 판정 — 표식 없음 / 내 것 / 남의 것이고 신선함 / 남의 것이고 오래됨", () => {
  const now = 1_000_000;
  assert.equal(isOwner(null, "me", now), true); // 표식 없음 — 내가 소유자
  assert.equal(isOwner({ owner: "me", at: now - 5_000 }, "me", now), true); // 내 것
  assert.equal(isOwner({ owner: "other", at: now - 5_000 }, "me", now), false); // 남의 것 — 신선함(60초 안)
  assert.equal(isOwner({ owner: "other", at: now - GAP_THRESHOLD_MS - 1 }, "me", now), true); // 남의 것 — 오래됨
});

test("핫리로드 가드 — 두 번째 startHeartbeat는 새 타이머를 안 만든다", () => {
  const g = globalThis as unknown as { __diraMachineTimer?: NodeJS.Timeout };
  delete g.__diraMachineTimer; // 이 테스트 파일 안에서 격리
  try {
    let calls = 0;
    const created1 = startHeartbeat({ tick: () => calls++ });
    const timerAfterFirst = g.__diraMachineTimer;
    const created2 = startHeartbeat({ tick: () => calls++ });
    assert.equal(created1, true);
    assert.equal(created2, false);
    assert.equal(g.__diraMachineTimer, timerAfterFirst); // 같은 타이머 — 안 늘었다
  } finally {
    if (g.__diraMachineTimer) clearInterval(g.__diraMachineTimer);
    delete g.__diraMachineTimer;
  }
});

// ── 받은 편지함 (§0-10 §받은 편지함) — ⑥의 저장이 파일로 내려온다 ────────────

test("recordResumeEvent — 병합으로 to가 자라면 편지함에 새 줄이 뜬다 (§0-10 §쓰는 자리)", async () => {
  rmSync(alertsPath(), { force: true });
  const first: ResumeEvent = { from: 0, to: 100_000, kind: "slept" };
  await recordResumeEvent(first);
  const grown: ResumeEvent = { from: 0, to: 200_000, kind: "slept" }; // mergeResume이 낼 모양
  await recordResumeEvent(grown);

  const written = JSON.parse(readFileSync(alertsPath(), "utf8"));
  assert.deepStrictEqual(written.machine["100000"], { from: 0, kind: "slept", archived: null });
  assert.deepStrictEqual(written.machine["200000"], { from: 0, kind: "slept", archived: null });
});

test("markResumeRead — 목록에 든 `to` 전부의 archived를 한 번에 적는다 (§0-10 §⑥이 한 항목으로 뜨고 한 번에 보관된다)", async () => {
  rmSync(alertsPath(), { force: true });
  const a: ResumeEvent = { from: 0, to: 300_000, kind: "poweredOff" };
  // 병합 창(10분 = 600_000ms) 밖으로 떨어뜨려 둔다 — 붙어 있으면 읽는 자리에서 한 줄로
  // 합쳐져(요구 `f830e318`) 두 `to`를 따로 보관하는 이 테스트의 전제가 무너진다.
  const b: ResumeEvent = { from: 1_000_000, to: 1_100_000, kind: "slept" };
  await recordResumeEvent(a);
  await recordResumeEvent(b);

  await markResumeRead([300_000, 1_100_000]);
  const written = JSON.parse(readFileSync(alertsPath(), "utf8"));
  assert.equal(typeof written.machine["300000"].archived, "string");
  assert.equal(typeof written.machine["1100000"].archived, "string");

  // 목록에 없는 `to`(상한에 밀렸거나 아직 하트비트가 안 적은 사건)는 조용히 넘어간다.
  await assert.doesNotReject(markResumeRead([999_999]));
});

test("recordResumeEvent — 머신 전체 상한 200건, 넘치면 `to`가 이른 것부터 버린다 (§0-10 §무한히 쌓이는 것)", async () => {
  rmSync(alertsPath(), { force: true });
  // 병합 창(10분) 밖으로 서로 떨어뜨려 둔다 — 안 그러면 읽는 자리에서 다 한 줄로 합쳐져
  // (요구 `f830e318`) 200건을 못 채우고 상한 판정 자체가 안 걸린다.
  for (let i = 0; i < 205; i++) {
    await recordResumeEvent({ from: i * 1_000_000, to: i * 1_000_000 + 1_000, kind: "slept" });
  }

  const written = JSON.parse(readFileSync(alertsPath(), "utf8"));
  const keys = Object.keys(written.machine)
    .map(Number)
    .sort((a, b) => a - b);
  assert.strictEqual(keys.length, 200);
  assert.strictEqual(keys[0], 5 * 1_000_000 + 1_000); // 가장 이른 5개(i=0..4)가 버려졌다
});

test("notifyBeat - 4박마다 한 번, 앞 실행이 살아 있으면 건너뛰고, 실패가 박동을 안 멈춘다 (P626-3)", async () => {
  const { notifyBeat, resetNotifyForTest } = await import("./machine-state.ts");
  resetNotifyForTest();
  const calls: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const deps = {
    roots: async () => ["/a/.dira", "/b/.dira"],
    run: (root: string) => {
      calls.push(root);
      if (root === "/a/.dira") return gate; // a는 계속 살아 있다
      return Promise.reject(new Error("exit 1")); // b는 실패한다
    },
  };
  const first = await notifyBeat(deps); // 1박: 띄운다
  assert.deepStrictEqual(calls, ["/a/.dira", "/b/.dira"]);
  await Promise.all([first[1]]); // b 실패는 삼켜진다
  for (let i = 0; i < 3; i++) assert.deepStrictEqual(await notifyBeat(deps), []); // 2-4박: 안 띄운다
  assert.strictEqual(calls.length, 2);
  const fifth = await notifyBeat(deps); // 5박: a는 아직 살아 있어 건너뛰고 b만 다시
  assert.deepStrictEqual(calls.slice(2), ["/b/.dira"]);
  await Promise.all(fifth);
  release();
  await first[0];
  // 소유자가 아니면 tickOnce가 notifyBeat를 부르지 않는다 - 호출 자리가 `if (nowOwner)` 안인지 확인
  const src = readFileSync(new URL("./machine-state.ts", import.meta.url), "utf8");
  const owner = src.indexOf("if (nowOwner) {");
  assert.ok(owner > 0 && src.indexOf("await notifyBeat();") > owner);
});

test("notifyBeat - notify.py 없음/연속 3번 실패는 받은 편지함에 키마다 한 번 (P628-2)", async () => {
  const { notifyBeat, resetNotifyForTest, NOTIFY_EVERY } = await import("./machine-state.ts");
  resetNotifyForTest();
  const reports: string[] = [];
  const seen = new Set<string>(); // 실제 reportToInbox의 "이미 있으면 안 씀"을 흉내낸다
  const report = async (root: string, key: string) => {
    if (!seen.has(root + key)) {
      seen.add(root + key);
      reports.push(`${root}:${key}`);
    }
  };
  const beat = async (deps: Parameters<typeof notifyBeat>[0]) => {
    const started = await notifyBeat(deps);
    await Promise.all(started);
    for (let i = 1; i < NOTIFY_EVERY; i++) await notifyBeat(deps);
  };
  const missing = { roots: async () => ["/a/.dira"], run: async () => {}, exists: async () => false, report };
  await beat(missing);
  await beat(missing);
  assert.deepStrictEqual(reports, ["/a/.dira:notify-missing"]);

  resetNotifyForTest();
  reports.length = 0;
  seen.clear();
  let fail = true;
  const failing = {
    roots: async () => ["/a/.dira"],
    run: () => (fail ? Promise.reject(new Error("exit 1")) : Promise.resolve()),
    exists: async () => true,
    report,
  };
  await beat(failing);
  await beat(failing);
  assert.deepStrictEqual(reports, []); // 2번까지는 조용하다
  fail = false;
  await beat(failing); // 성공 한 번이 연속 수를 0으로
  fail = true;
  await beat(failing);
  await beat(failing);
  assert.deepStrictEqual(reports, []);
  await beat(failing); // 연속 3번째
  await beat(failing);
  assert.deepStrictEqual(reports, ["/a/.dira:notify-failing"]);
});

test("notifyBeat - 종료 코드 3은 notify-no-claude를 한 번 올리고 notify-failing은 안 만든다 (P630-2)", async () => {
  const { notifyBeat, resetNotifyForTest, NOTIFY_EVERY } = await import("./machine-state.ts");
  resetNotifyForTest();
  const keys: string[] = [];
  const seen = new Set<string>();
  const report = async (root: string, key: string) => {
    if (!seen.has(root + key)) {
      seen.add(root + key);
      keys.push(key);
    }
  };
  const deps = {
    roots: async () => ["/a/.dira"],
    run: () => Promise.reject(Object.assign(new Error("exit 3"), { code: 3 })),
    exists: async () => true,
    report,
  };
  for (let b = 0; b < 6; b++) {
    await Promise.all(await notifyBeat(deps));
    for (let i = 1; i < NOTIFY_EVERY; i++) await notifyBeat(deps);
    if (b === 0) assert.deepStrictEqual(keys, ["notify-no-claude"]);
  }
  assert.deepStrictEqual(keys, ["notify-no-claude"]);
});

test("notifyBeat - 종료 코드 4는 notify-auth-expired를 한 번 올리고 notify-failing은 안 만든다 (P634-2)", async () => {
  const { notifyBeat, resetNotifyForTest, NOTIFY_EVERY } = await import("./machine-state.ts");
  resetNotifyForTest();
  const keys: string[] = [];
  const seen = new Set<string>();
  const report = async (root: string, key: string) => {
    if (!seen.has(root + key)) {
      seen.add(root + key);
      keys.push(key);
    }
  };
  const deps = {
    roots: async () => ["/a/.dira"],
    run: () => Promise.reject(Object.assign(new Error("exit 4"), { code: 4 })),
    exists: async () => true,
    report,
  };
  for (let b = 0; b < 6; b++) {
    await Promise.all(await notifyBeat(deps));
    for (let i = 1; i < NOTIFY_EVERY; i++) await notifyBeat(deps);
    if (b === 0) assert.deepStrictEqual(keys, ["notify-auth-expired"]);
  }
  assert.deepStrictEqual(keys, ["notify-auth-expired"]);
});

test("notifyBeat - 종료 코드 5는 mismatch 줄마다 notify-mismatch-<id>를 한 번 올리고 notify-failing은 안 만든다 (P635-2)", async () => {
  const { notifyBeat, resetNotifyForTest, NOTIFY_EVERY } = await import("./machine-state.ts");
  resetNotifyForTest();
  const keys: string[] = [];
  const seen = new Set<string>();
  const report = async (root: string, key: string) => {
    if (!seen.has(root + key)) {
      seen.add(root + key);
      keys.push(key);
    }
  };
  const deps = {
    roots: async () => ["/a/.dira"],
    run: () => Promise.reject(Object.assign(new Error("exit 5"), { code: 5, stdout: "tick\nmismatch abcd1234-done\nmismatch ../x y\n" })),
    exists: async () => true,
    report,
  };
  for (let b = 0; b < 6; b++) {
    await Promise.all(await notifyBeat(deps));
    for (let i = 1; i < NOTIFY_EVERY; i++) await notifyBeat(deps);
    if (b === 0) assert.deepStrictEqual(keys, ["notify-mismatch-abcd1234-done"]);
  }
  assert.deepStrictEqual(keys, ["notify-mismatch-abcd1234-done"]);
});

test("받은 편지함 notify 줄 - 실제 쓰기는 한 번이고 보관돼도 안 다시 쓴다, 화면 사유가 i18n이다 (P628-2)", async () => {
  const { notifyBeat, resetNotifyForTest, NOTIFY_EVERY } = await import("./machine-state.ts");
  const { readAlerts, writeAlerts } = await import("./workers.ts");
  const { t } = await import("./i18n.ts");
  resetNotifyForTest();
  const deps = { roots: async () => ["/q/.dira"], run: async () => {}, exists: async () => false };
  // 기본 report를 쓰려면 defaultNotifyDeps를 그대로 타야 한다 - exists만 덮는다
  const { defaultNotifyDeps } = await import("./machine-state.ts");
  const d = { ...defaultNotifyDeps, ...deps };
  await Promise.all(await notifyBeat(d));
  let a = await readAlerts();
  assert.strictEqual(Object.keys(a.queues["/q/.dira"]).join(), "notify-missing");
  const row = a.queues["/q/.dira"]["notify-missing"];
  assert.ok(t("ko", row.reason).includes("notify.py") && t("en", row.reason).includes("notify.py"));
  row.archived = "2026-12-18T00:00:00Z";
  await writeAlerts(a);
  for (let i = 0; i < NOTIFY_EVERY; i++) await notifyBeat(d);
  a = await readAlerts();
  assert.strictEqual(Object.keys(a.queues["/q/.dira"]).length, 1);
  assert.ok(a.queues["/q/.dira"]["notify-missing"].archived);
});

test("tunnelBeat - relay_ok_at이 10분 넘게 지나면 받은 편지함 한 줄, 더 돌려도 안 늘고, 90초 안이면 없다 (P629-5)", async () => {
  const { tunnelBeat, defaultTunnelDeps } = await import("./machine-state.ts");
  const { readAlerts } = await import("./workers.ts");
  const { alertReason } = await import("./i18n.ts");
  const now = Date.parse("2026-12-18T10:00:00Z");
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  let rows: { name: string; relay_ok_at: string; relay_error: string; processes: unknown[] }[] = [
    { name: "mcp", relay_ok_at: ago(60), relay_error: "", processes: [{}] },
  ];
  const deps = { ...defaultTunnelDeps, roots: async () => ["/tn/.dira"], status: async () => rows, now: () => now };
  await tunnelBeat(deps);
  assert.strictEqual((await readAlerts()).queues["/tn/.dira"], undefined); // 90초 안: 줄 없음
  rows = [{ name: "mcp", relay_ok_at: ago(700), relay_error: "503", processes: [{}] }];
  await tunnelBeat(deps);
  await tunnelBeat(deps);
  await tunnelBeat(deps);
  const q = (await readAlerts()).queues["/tn/.dira"];
  assert.deepStrictEqual(Object.keys(q), ["tunnel-down:mcp"]);
  assert.ok(alertReason("ko", q["tunnel-down:mcp"].reason).includes("503"));
  assert.ok(alertReason("en", q["tunnel-down:mcp"].reason).includes("relay"));
  // 프로세스가 없으면(죽음) 이 알림이 아니다
  rows = [{ name: "app", relay_ok_at: ago(9999), relay_error: "x", processes: [] }];
  await tunnelBeat(deps);
  assert.deepStrictEqual(Object.keys((await readAlerts()).queues["/tn/.dira"]), ["tunnel-down:mcp"]);
});
