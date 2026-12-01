import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { NextRequest } from "next/server.js";
const LOCAL = mkdtempSync(join(tmpdir(), "fst-gs-"));
process.env.TICKET_LOCAL = LOCAL; // proxy가 읽는 open.json 자리
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const { setProjectOpen } = await import("./hosting.ts");
import { ACTIONS, APIS, PAGES, decideGuest, type Guest } from "./guest-scope.ts";
import { proxy } from "../proxy.ts";

const ROOT = join(import.meta.dirname, "..");
const view: Guest = { id: "g1", project: "dira", scope: "view", name: "민" };
const edit: Guest = { ...view, scope: "edit" };

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".next") continue;
    const f = join(dir, n);
    statSync(f).isDirectory() ? walk(f, out) : out.push(f);
  }
  return out;
}
const files = walk(join(ROOT, "app")).map((f) => relative(ROOT, f));
const urlOf = (f: string) =>
  "/" + f.replace(/^app\//, "").replace(/\/?route\.ts$/, "").split("/").filter((s) => !/^\(.*\)$/.test(s)).join("/");

test("표 누락 - app/**/route.ts 전부가 APIS에 있고 APIS에는 없는 파일이 없다", () => {
  const urls = files.filter((f) => f.endsWith("/route.ts")).map(urlOf).sort();
  assert.deepStrictEqual(urls, Object.keys(APIS).filter((k) => !(k in PAGES)).sort());
});

test("표 누락 - 서버 액션 파일과 export 함수 전부가 ACTIONS에 분류돼 있다", () => {
  const actionFiles = files.filter((f) => /(^|\/)actions\.ts$/.test(f)).sort();
  assert.deepStrictEqual(actionFiles, Object.keys(ACTIONS).sort());
  for (const f of actionFiles) {
    const names = [...readFileSync(join(ROOT, f), "utf8").matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]);
    const t = ACTIONS[f];
    for (const n of Object.keys(t)) {
      if (n !== "*") assert.ok(names.includes(n), `${f}: 표의 ${n}이 파일에 없다`);
    }
    for (const n of names) assert.ok(n in t || "*" in t, `${f}: ${n}이 표에 없다`);
  }
});

test("표 누락 - page.tsx 전부가 PAGES에 있다", () => {
  const urls = files.filter((f) => f.endsWith("/page.tsx")).map((f) => urlOf(f.replace(/page\.tsx$/, "route.ts")));
  for (const u of urls) {
    // (site)/(list)/page.tsx는 "/"다.
    assert.ok(u in PAGES, `PAGES에 ${u}이 없다`);
  }
});

test("손님 헤더가 없으면 어느 경로든 deny", () => {
  for (const p of ["/", "/p/dira", "/p/dira/board", "/api/revision", "/_next/static/a.js", "/anything"]) {
    assert.strictEqual(decideGuest({ method: "GET", pathname: p, guest: null, projectOpen: true }), "deny", p);
  }
});

test("보기: 읽기만 열리고 다른 프로젝트 - 설정 - 홈 - 쓰기는 deny", () => {
  const d = (method: string, pathname: string, extra = {}) => decideGuest({ method, pathname, guest: view, projectOpen: true, ...extra });
  assert.strictEqual(d("GET", "/p/dira/board"), "allow");
  assert.strictEqual(d("GET", "/p/dira/tickets/abcd1234"), "allow");
  assert.strictEqual(d("GET", "/p/dira/workers"), "allow");
  assert.strictEqual(d("GET", "/p/dira/env"), "allow");
  assert.strictEqual(d("GET", "/p/other/env"), "deny");
  assert.strictEqual(d("POST", "/p/dira/env", { actionId: "x" }), "deny");
  assert.strictEqual(d("GET", "/p/other/board"), "deny");
  assert.strictEqual(d("GET", "/p/dira/home"), "deny");
  assert.strictEqual(d("GET", "/"), "deny");
  assert.strictEqual(d("GET", "/api/revision", { queryProject: "dira" }), "allow");
  assert.strictEqual(d("GET", "/api/revision", { queryProject: "other" }), "deny");
  assert.strictEqual(d("GET", "/api/awaiting"), "deny");
  assert.strictEqual(d("POST", "/p/dira/board", { actionId: "x" }), "deny"); // 티켓 만들기
  assert.strictEqual(d("GET", "/p/dira/../other/board"), "deny");
  assert.strictEqual(d("GET", "/_next/static/chunk.js"), "allow");
});

test("참여: 티켓 만들기 통과, 다른 프로젝트 - 설정 - 환경변수 쓰기는 deny", () => {
  const d = (pathname: string, actionId: string | null = "x") =>
    decideGuest({ method: "POST", pathname, actionId, guest: edit, projectOpen: true });
  assert.strictEqual(d("/p/dira/board"), "allow");
  assert.strictEqual(d("/p/dira/tickets/abcd1234"), "allow");
  assert.strictEqual(d("/p/other/board"), "deny");
  assert.strictEqual(d("/"), "deny"); // 설정 - 환경변수(전역 액션)는 홈에서 부른다
  assert.strictEqual(d("/p/dira/workers"), "deny");
  assert.strictEqual(d("/p/dira/protocols"), "deny");
  assert.strictEqual(d("/p/dira/board", null), "deny"); // 액션 아닌 POST
});

// proxy 통합 - 헤더가 어떻게 판정에 닿는가
const req = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  new NextRequest(new URL(path, "http://localhost:7331"), { method, headers });
const next = (r: Response) => r.headers.get("x-middleware-next") === "1";

test("x-dira-via-tunnel만 있고 x-dira-guest-*가 없으면 어느 경로든 403", async () => {
  for (const p of ["/", "/p/dira", "/p/dira/board", "/docs", "/privacy", "/en", "/market"]) {
    assert.strictEqual(proxy(req(p, { "x-dira-via-tunnel": "1" })).status, 403, p);
  }
  const api = proxy(req("/api/revision?project=dira", { "x-dira-via-tunnel": "1" }));
  assert.strictEqual(api.status, 403);
  assert.deepStrictEqual(await api.json(), { error: "guest_forbidden" });
});

test("proxy - 보기 손님의 티켓 만들기는 403 guest_forbidden, 참여는 통과", async () => {
  const h = (scope: string) => ({
    "x-dira-via-tunnel": "1", "x-dira-guest-id": "g1", "x-dira-guest-project": "dira",
    "x-dira-guest-scope": scope, "x-dira-guest-name": encodeURIComponent("민"), "next-action": "abc",
  });
  setProjectOpen("dira", true);
  const denied = proxy(req("/p/dira/board", h("view"), "POST"));
  assert.strictEqual(denied.status, 403);
  assert.deepStrictEqual(await denied.json(), { error: "guest_forbidden" });
  assert.ok(next(proxy(req("/p/dira/board", h("edit"), "POST"))));
  assert.strictEqual(proxy(req("/p/other/board", h("edit"), "POST")).status, 403);
  assert.strictEqual(proxy(req("/", h("edit"), "POST")).status, 403);
  setProjectOpen("dira", false); // P586: 닫히면 같은 손님도 403, 다시 열면 통과
  assert.strictEqual(proxy(req("/p/dira/board", h("edit"), "POST")).status, 403);
  setProjectOpen("dira", true);
  assert.ok(next(proxy(req("/p/dira/board", h("edit"), "POST"))));
});

test("proxy - 페이지 403은 한 장이고 언어를 따른다", async () => {
  const ko = await proxy(req("/p/dira", { "x-dira-via-tunnel": "1", "accept-language": "ko" })).text();
  const en = await proxy(req("/p/dira", { "x-dira-via-tunnel": "1", "accept-language": "en" })).text();
  assert.ok(ko.includes("이 화면은 호스트만 볼 수 있습니다"));
  assert.ok(en.includes("host only"));
});

test("proxy - x-dira-via-tunnel이 없는 로컬 요청은 그대로 통과(손님 헤더는 무시)", () => {
  delete process.env.DIRA_LANDING_ONLY;
  assert.ok(next(proxy(req("/p/dira"))));
  assert.ok(next(proxy(req("/api/awaiting"))));
  assert.ok(next(proxy(req("/", {}, "POST"))));
  assert.ok(next(proxy(req("/p/other", { "x-dira-guest-scope": "view" }))));
});

test("P586: 손님이 있고 프로젝트가 닫혀 있으면 보드와 정적 자산 모두 deny, 열려 있으면 그대로", () => {
  for (const [m, p] of [["GET", "/p/dira/board"], ["GET", "/_next/static/a.js"]]) {
    assert.strictEqual(decideGuest({ method: m, pathname: p, guest: view, projectOpen: false }), "deny", p);
    assert.strictEqual(decideGuest({ method: m, pathname: p, guest: view, projectOpen: true }), "allow", p);
  }
  assert.strictEqual(decideGuest({ method: "GET", pathname: "/api/runtime/v1/x", guest: null, projectOpen: false }), "allow");
});

test("P595 - 손님의 자기 프로젝트 홈은 보드로 307, 남의 것과 닫힌 것은 403, 홈 액션 POST는 403", () => {
  const h = (scope: string, project = "x") => ({
    "x-dira-via-tunnel": "1", "x-dira-guest-id": "g1", "x-dira-guest-project": project, "x-dira-guest-scope": scope,
  });
  setProjectOpen("x", true);
  for (const [u, want] of [["/p/x", "/p/x/board"], ["/p/x/", "/p/x/board"], ["/p/x?a=1", "/p/x/board?a=1"]]) {
    const r = proxy(req(u, h("view")));
    assert.strictEqual(r.status, 307, u);
    assert.strictEqual(r.headers.get("location"), want, u);
    assert.ok(!next(r), u);
  }
  assert.strictEqual(proxy(req("/p/y", h("view"))).status, 403);
  assert.strictEqual(proxy(req("/p/x", { ...h("edit"), "next-action": "abc" }, "POST")).status, 403);
  assert.ok(next(proxy(req("/p/x/board", { ...h("edit"), "next-action": "abc" }, "POST"))));
  assert.ok(next(proxy(req("/p/x")))); // 손님 헤더 없는 호스트는 홈 그대로
  setProjectOpen("x", false);
  assert.strictEqual(proxy(req("/p/x", h("view"))).status, 403);
  setProjectOpen("x", true);
});
