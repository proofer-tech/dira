import { test } from "node:test";
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-share-"));
process.env.TICKET_LOCAL = LOCAL;
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const S = await import("./share.ts");

const dir = path.join(LOCAL, "share");
const goodBody = {
  host_name: "Hoon", project_name: "dira", server: "https://dira.proofer.tech/t/abc123",
  runtime_token: "drt_" + "A".repeat(43), git_url: "https://github.com/x/y.git", base_branch: "master",
};
const mk = (now = Date.now()) => S.createShareKey({ name: "mac", tool: "claude", slots: 2 }, dir, now)!;

test("키 + 맞는 본문은 202 경로이고 같은 키 두 번째는 401이다", () => {
  const { key } = mk();
  const a = S.acceptConnect(key, goodBody, dir);
  assert.ok(a.ok);
  const b = S.acceptConnect(key, goodBody, dir);
  assert.deepStrictEqual(b, { ok: false, reason: "unauthorized" });
  assert.deepStrictEqual(S.acceptConnect("dsk_nope" + "x".repeat(30), goodBody, dir), { ok: false, reason: "unauthorized" });
  assert.deepStrictEqual(S.acceptConnect(null, goodBody, dir), { ok: false, reason: "unauthorized" });
});

test("24시간 지난 키는 401이다", () => {
  const t0 = Date.now();
  const { key } = mk(t0);
  assert.deepStrictEqual(S.acceptConnect(key, goodBody, dir, t0 + S.KEY_TTL_MS + 1), { ok: false, reason: "unauthorized" });
  const { key: k2 } = mk(t0);
  assert.ok(S.acceptConnect(k2, goodBody, dir, t0 + S.KEY_TTL_MS - 1000).ok);
});

test("keys.json에 dsk_ 원문이 없고 0600이다", () => {
  const { key } = mk();
  const raw = readFileSync(path.join(dir, "keys.json"), "utf8");
  assert.ok(!raw.includes("dsk_"));
  assert.ok(!raw.includes(key));
  assert.strictEqual(statSync(path.join(dir, "keys.json")).mode & 0o777, 0o600);
  assert.ok(/^dsk_[A-Za-z0-9_-]{43}$/.test(key)); // 32바이트 base64url
});

test("틀린 본문은 400이고 키를 쓰지 않는다 - git_url 옵션 주입을 거른다", () => {
  const { key } = mk();
  for (const bad of [
    { ...goodBody, git_url: "--upload-pack=touch /tmp/x" },
    { ...goodBody, git_url: "ext::sh -c id" },
    { ...goodBody, git_url: "file:///etc" },
    { ...goodBody, server: "http://x.example" },
    { ...goodBody, base_branch: "-x" },
    { ...goodBody, runtime_token: "tok" },
    null,
  ]) assert.deepStrictEqual(S.acceptConnect(key, bad, dir), { ok: false, reason: "bad_request" });
  assert.ok(S.acceptConnect(key, goodBody, dir).ok); // 아직 안 쓰인 키다
});

test("pending 파일은 0600이고 승인이 share-accept를 스펙 인자로 부르고 GET이 approved를 돌려준다", async () => {
  const { key } = mk();
  const a = S.acceptConnect(key, goodBody, dir) as { ok: true; connId: string };
  const pfile = path.join(dir, "pending", `${a.connId}.json`);
  assert.strictEqual(statSync(pfile).mode & 0o777, 0o600);
  assert.strictEqual(S.connectState(key, a.connId, dir), "pending"); // 쓰인 키도 조회는 받는다
  assert.strictEqual(S.connectState("dsk_" + "z".repeat(40), a.connId, dir), null);
  assert.ok(S.listPendingCards(dir).some((c) => c.conn_id === a.connId));

  process.env.DIRA_REMOTE_PY = "/fake/remote.py";
  let argv: string[] = [];
  const r = await S.approveConn(a.connId, dir, async (v) => ((argv = v), { rc: 0, err: "" }));
  assert.ok(r.ok);
  assert.deepStrictEqual(argv, ["/fake/remote.py", "share-accept", "--pending", pfile]);
  assert.strictEqual(S.connectState(key, a.connId, dir), "approved");
  assert.ok(!readdirSync(path.join(dir, "pending")).includes(`${a.connId}.json`)); // 토큰 파일은 지운다
  assert.ok(!readFileSync(path.join(dir, "conns", `${a.connId}.json`), "utf8").includes("drt_"));
  assert.ok(S.readShare(dir).conns.some((c) => c.conn_id === a.connId));
});

test("승인 실패는 pending으로 남고 거절은 denied다 - 끊기는 approved만", async () => {
  const k1 = mk(), k2 = mk();
  const a1 = S.acceptConnect(k1.key, goodBody, dir) as { ok: true; connId: string };
  const a2 = S.acceptConnect(k2.key, goodBody, dir) as { ok: true; connId: string };
  process.env.DIRA_REMOTE_PY = "/fake/remote.py";
  const bad = await S.approveConn(a1.connId, dir, async () => ({ rc: 1, err: "boom" }));
  assert.ok(!bad.ok && bad.message === "boom");
  assert.strictEqual(S.connectState(k1.key, a1.connId, dir), "pending");
  assert.strictEqual(S.denyConn(a2.connId, dir), true);
  assert.strictEqual(S.connectState(k2.key, a2.connId, dir), "denied");
  assert.strictEqual(S.disconnectConn(a1.connId, dir, path.join(LOCAL, "shared")), false);
  assert.strictEqual(S.denyConn("../x", dir), false);
});

test("터널 수명: 쓰이지 않은 키 또는 열린 프로젝트 또는 승인 대기 연결이 있을 때만", async () => {
  const d2 = path.join(LOCAL, "share2"), td = path.join(LOCAL, "tun2");
  mkdirSync(td, { recursive: true });
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), false);
  const { key } = S.createShareKey({ name: "m", tool: "claude", slots: 1 }, d2)!;
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), true);
  assert.strictEqual(S.tunnelWanted(d2, Date.now() + S.KEY_TTL_MS + 5, td), false); // 만료
  const a = S.acceptConnect(key, goodBody, d2) as { ok: true; connId: string };
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), true); // 승인 대기
  S.denyConn(a.connId, d2);
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), false);
  const H = await import("./hosting.ts");
  H.setProjectOpen("pa", true); // 열린 프로젝트 1이면 키가 없어도 true
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), true);
  H.setProjectOpen("pa", false);
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), false);
  S.createShareKey({ name: "m", tool: "claude", slots: 1 }, d2); // 열린 0 - 쓰이지 않은 키 1
  assert.strictEqual(S.tunnelWanted(d2, Date.now(), td), true);
});

test("입력 검증: 슬롯 범위와 모르는 도구는 키를 안 만든다", () => {
  assert.strictEqual(S.createShareKey({ name: "m", tool: "claude", slots: 5 }, dir), null);
  assert.strictEqual(S.createShareKey({ name: "m", tool: "nope", slots: 1 }, dir), null);
  assert.strictEqual(S.createShareKey({ name: " ", tool: "claude", slots: 1 }, dir), null);
});

test("ko-en: 공유하기 - 카드 - 알림 글자가 두 언어에 다 있고 경고문은 스펙 그대로다", async () => {
  const { ko, en } = await import("./i18n.ts");
  const keys = Object.keys(ko).filter((k) => k.startsWith("share.") || k === "notify.share.title");
  assert.ok(keys.length >= 20);
  for (const k of keys) assert.ok(en[k] && en[k] !== ko[k], k);
  assert.strictEqual(ko["share.card.warning"], "이 호스트의 티켓 - 페르소나 - 프로토콜이 이 PC에서 확인 없이 명령으로 실행됩니다.");
  assert.strictEqual(en["share.card.warning"], "This host's tickets, personas and protocols run as commands on this computer without confirmation.");
  assert.strictEqual(ko["share.trigger"], "워커 공유하기");
  assert.strictEqual(en["share.trigger"], "Share a worker");
});

test("터널을 지난 connect 두 경로는 손님 없이도 앱 판정을 통과하고 다른 메서드는 deny다", async () => {
  const { decideGuest } = await import("./guest-scope.ts");
  const p = (method: string, pathname: string) => decideGuest({ method, pathname, actionId: null, queryProject: null, guest: null, projectOpen: true });
  assert.strictEqual(p("POST", "/api/share/v1/connect"), "allow");
  assert.strictEqual(p("GET", "/api/share/v1/connect/abc_1"), "allow");
  assert.strictEqual(p("GET", "/api/share/v1/connect"), "deny");
  assert.strictEqual(p("POST", "/api/share/v1/connect/abc"), "deny");
  assert.strictEqual(p("GET", "/api/share/v1/connect/../x"), "deny");
  assert.strictEqual(p("GET", "/api/share-pending"), "deny");
});
