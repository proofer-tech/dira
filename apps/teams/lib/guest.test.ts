import { test } from "node:test";
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// P585-3 손님 - 승인 카드, 손님 화면 셸, 티켓 fm `guest:`, `내보내기`.
const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-guest-"));
process.env.TICKET_LOCAL = LOCAL;
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const T = await import("./tunnel.ts");
const G = await import("./guest.ts");
const H = await import("./hosting.ts");
H.setProjectOpen("dira", true);
const { ticketText } = await import("./ticket-text.ts");

const dir = path.join(LOCAL, "tunnel");
const put = (rel: string, body: unknown) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), JSON.stringify(body));
};
const read = (rel: string) => JSON.parse(readFileSync(path.join(dir, rel), "utf8"));
const hdr = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

test("손님 승인 카드: kind guest 파일이 손님 카드로 뜨고 승인이 decision과 guest를 쓴다(이름은 호스트가 고친 값)", () => {
  const now = Date.now();
  put("pending/g1.json", { kind: "guest", guest_name: "민수", project: "dira", confirm: "AB12", created_at: new Date(now).toISOString() });
  const [c] = T.listPending(dir, now);
  assert.deepStrictEqual([c.kind, c.clientName, c.project, c.confirm], ["guest", "민수", "dira", "AB12"]);

  assert.strictEqual(T.decidePending("g1", "approve", dir), false, "범위 없이는 승인되지 않는다");
  assert.strictEqual(T.decidePending("g1", "approve", dir, { name: " 김 민수\n", scope: "edit" }), true);
  const rec = read("pending/g1.json");
  assert.strictEqual(rec.decision, "approve");
  assert.deepStrictEqual(rec.guest, { name: "김 민수", project: "dira", scope: "edit" });
});

test("손님 승인에서 프로젝트는 파일의 값이다 - 화면이 넘겨도 못 바꾼다, 거절은 guest 없이 쓴다", () => {
  const now = Date.now();
  put("pending/g2.json", { kind: "guest", guest_name: "A", project: "dira", created_at: new Date(now).toISOString() });
  assert.strictEqual(T.decidePending("g2", "deny", dir), true);
  assert.strictEqual(read("pending/g2.json").decision, "deny");
  assert.strictEqual(read("pending/g2.json").guest, undefined);
  put("pending/g3.json", { kind: "guest", guest_name: "B", project: "../x", created_at: new Date(now).toISOString() });
  assert.strictEqual(T.decidePending("g3", "approve", dir, { name: "B", scope: "view" }), false); // 경로 탈출 프로젝트
});

test("참여를 고를 때만 경고가 보이고 문장은 스펙 그대로다", async () => {
  const { ko, en } = await import("./i18n.ts");
  assert.strictEqual(ko["settings.guest.approve.editWarn"], "이 사람이 만든 티켓은 이 PC의 워커가 확인 없이 명령으로 실행합니다. 믿는 사람만 참여로 승인하세요.");
  assert.strictEqual(en["settings.guest.approve.editWarn"], "Tickets this person creates run as commands on this computer's workers without confirmation. Only approve people you trust.");
  const src = readFileSync("components/settings-dialog.tsx", "utf8");
  assert.match(readFileSync("components/connection-request.tsx", "utf8"), /scope === "edit" && <p[^>]*>\{t\("settings\.guest\.approve\.editWarn"\)\}/);
});

test("손님 헤더가 있는 렌더: 사이드바 프로젝트 하나, 설정 - 홈 - 전환 입구 없음, 갱신 15초", () => {
  const projects = [{ id: "dira" }, { id: "other" }, { id: "third" }];
  const guest = G.guestFromHeaders(hdr({ "x-dira-via-tunnel": "1", "x-dira-guest-project": "dira", "x-dira-guest-scope": "edit", "x-dira-guest-name": "%EB%AF%BC%EC%88%98" }));
  assert.deepStrictEqual(guest, { id: "", project: "dira", scope: "edit", name: "민수" });
  assert.deepStrictEqual(G.shellFor(projects, guest), { projects: [{ id: "dira" }], settings: false, home: false, switcher: false, pollMs: 15000 });
  assert.deepStrictEqual(G.shellFor(projects, null), { projects, settings: true, home: true, switcher: true, pollMs: 5000 });
  // 레이아웃이 이 판정을 실제로 쓴다
  const layout = readFileSync("app/(app)/p/[project]/layout.tsx", "utf8");
  assert.match(layout, /shellFor\(projects, guest\)/);
  assert.match(layout, /shell\.projects\.map/);
  assert.match(layout, /shell\.settings && \(/);
});

test("헤더 판정: 터널을 안 지났거나 범위가 틀리면 손님이 아니다 - 이름의 개행은 걷는다", () => {
  assert.strictEqual(G.guestFromHeaders(hdr({ "x-dira-guest-project": "dira", "x-dira-guest-scope": "edit" })), null);
  assert.strictEqual(G.guestFromHeaders(hdr({ "x-dira-via-tunnel": "1", "x-dira-guest-project": "dira", "x-dira-guest-scope": "admin" })), null);
  assert.strictEqual(G.guestFromHeaders(hdr({ "x-dira-via-tunnel": "1" })), null);
  const g = G.guestFromHeaders(hdr({ "x-dira-via-tunnel": "1", "x-dira-guest-project": "p", "x-dira-guest-scope": "view", "x-dira-guest-name": "a%0Ab%0D%0Ac" }));
  assert.strictEqual(g?.name, "a b c");
});

test("손님 참여 요청으로 만든 티켓 fm에 guest 줄이 있다 - createTicket이 보기 범위는 거부한다", () => {
  const base = { hash: "abcd1234", title: "t", kind: "work", persona: "developer", squad: "", epic: "", req: false, priority: 3, duedate: "", deps: [], content: "본문\n" };
  const withGuest = ticketText({ ...base, guest: "민수" });
  assert.match(withGuest, /^---\nticket: abcd1234\n[\s\S]*\nguest: 민수\n[\s\S]*\n---\n/);
  assert.doesNotMatch(ticketText(base), /guest:/);
  const src = readFileSync("app/(app)/p/[project]/board/actions.ts", "utf8");
  assert.match(src, /guest: guest\?\.name/);
  assert.match(src, /guest\.scope !== "edit" \|\| guest\.project !== projectId/);
});

test("내보내기가 oauth.json에서 그 grant를 지운다 - 범위 바꾸기는 그 grant의 scope만 고친다", () => {
  put("oauth.json", {
    clients: [],
    grants: [
      { grant_id: "gg1", client_id: "x", created_at: "t1", last_used_at: "t2", guest: { name: "민수", project: "dira", scope: "view" } },
      { grant_id: "gg2", client_id: "x", created_at: "t3", last_used_at: "t4", guest: { name: "영희", project: "dira", scope: "edit" } },
      { grant_id: "mm1", client_id: "x", created_at: "t5", last_used_at: "t6" },
    ],
  });
  assert.deepStrictEqual(T.listGrants(dir).filter((g) => g.guest).map((g) => [g.grantId, g.guest?.scope]), [["gg1", "view"], ["gg2", "edit"]]);
  assert.strictEqual(T.setGuestScope("gg1", "edit", dir), true);
  assert.strictEqual(T.setGuestScope("mm1", "edit", dir), false, "손님이 아닌 grant는 범위가 없다");
  assert.strictEqual(read("oauth.json").grants[0].guest.scope, "edit");
  assert.strictEqual(T.revokeGrant("gg2", dir), true); // 내보내기 = 연결 끊기와 같은 삭제
  assert.deepStrictEqual(read("oauth.json").grants.map((g: { grant_id: string }) => g.grant_id), ["gg1", "mm1"]);
});

test("호스팅 켬 표시는 app.json의 존재고 공개 주소 끝 슬래시는 걷는다", () => {
  assert.deepStrictEqual(T.readHosting(dir), { on: false, publicUrl: null });
  put("app.json", { public_url: "https://dira.im/t/abc/" });
  assert.deepStrictEqual(T.readHosting(dir), { on: true, publicUrl: "https://dira.im/t/abc" });
});

test("끄기는 터널만 내린다 - 액션 소스가 grant를 건드리지 않는다", () => {
  const src = readFileSync("app/actions.ts", "utf8");
  const body = src.slice(src.indexOf("export async function setProjectHostingAction"), src.indexOf("export async function setGuestScopeAction"));
  assert.match(body, /reconcileTunnel\(\)/);
  assert.doesNotMatch(body, /revokeGrant/);
});

test("P586: open.json 읽기-쓰기 - 0600, 열린 목록, 위험한 id 거부", () => {
  const root = path.join(LOCAL, "hosting-t");
  assert.deepStrictEqual(H.listOpenProjects(root), []);
  assert.strictEqual(H.setProjectOpen("a1", true, root), true);
  assert.strictEqual(H.isProjectOpen("a1", root), true);
  assert.strictEqual(H.isProjectOpen("b1", root), false);
  assert.strictEqual(statSync(path.join(root, "a1", "open.json")).mode & 0o777, 0o600);
  assert.deepStrictEqual(H.listOpenProjects(root), ["a1"]);
  assert.strictEqual(H.setProjectOpen("../x", true, root), false);
  H.setProjectOpen("a1", false, root);
  assert.deepStrictEqual(H.listOpenProjects(root), []);
});

test("P586: 닫힌 프로젝트 손님 승인 파일은 listPending이 deny로 결정하고 뺀다, approve는 false", () => {
  const now = Date.now();
  const mk = (id: string, project: string) => put(`pending/${id}.json`, { kind: "guest", guest_name: "손", project, confirm: "ZZ99", created_at: new Date(now).toISOString() });
  mk("c1", "closed"); mk("o1", "dira");
  assert.strictEqual(T.decidePending("c1", "approve", dir, { name: "손", scope: "view" }), false);
  assert.deepStrictEqual(T.listPending(dir, now).map((c) => c.id), ["o1"]);
  assert.strictEqual(read("pending/c1.json").decision, "deny");
  assert.strictEqual(read("pending/o1.json").decision, undefined);
});

test("ko-en: 호스팅 - 손님 글자 전부가 영어판에 있고 영어로 나온다", async () => {
  const { ko, en } = await import("./i18n.ts");
  const keys = Object.keys(ko).filter((k) => /^(settings\.(tree\.hosting|hosting\.|guest\.)|notify\.guest\.|guest\.)/.test(k));
  assert.ok(keys.length >= 20);
  for (const k of keys) {
    assert.ok(en[k], `${k} 영어 없음`);
    assert.notStrictEqual(en[k], ko[k], `${k} 가 한국어 그대로`);
  }
});

test("P586-2 화면: 공통 노드는 열린 프로젝트만, 손님 수와 함께 보인다", () => {
  const rows = G.openProjectRows({
    projects: [
      { id: "a", name: "A", link: "https://x/p/a", open: true },
      { id: "b", name: "B", link: null, open: false },
    ],
    guests: [{ guest: { project: "a" } }, { guest: { project: "b" } }, { guest: { project: "a" } }, { guest: null }],
  });
  assert.deepStrictEqual(rows, [{ id: "a", name: "A", link: "https://x/p/a", guests: 2 }]);
});

test("P586-2 화면: 프로젝트 절 - 링크는 열림일 때만, 손님과 카드는 그 프로젝트 것만, 스위치와 검색 색인", () => {
  const act = readFileSync("app/actions.ts", "utf8");
  const read = act.slice(act.indexOf("export async function readProjectHostingAction"), act.indexOf("export async function setProjectHostingAction"));
  assert.match(read, /link: open && h\.publicUrl/); // 닫힌 프로젝트는 링크 null
  assert.match(read, /g\.guest\?\.project === projectId/);
  assert.match(read, /c\.project === projectId/);
  const src = readFileSync("components/settings-dialog.tsx", "utf8");
  assert.match(src, /data-setting="project\.hosting"/);
  assert.match(src, /anchor: "project\.hosting"/);
  assert.match(src, /<ProjectHostingField/);
  const common = src.slice(src.indexOf("function HostingSection"), src.indexOf("function ProjectHostingField"));
  assert.doesNotMatch(common, /role="switch"/);
  assert.match(common, /openProjectRows/);
});
