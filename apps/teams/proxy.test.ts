import { test } from "node:test";
import assert from "node:assert";
import { NextRequest } from "next/server.js";
import type { RequestInit } from "next/dist/server/web/spec-extension/request.js";
import { canonicalPath, proxy } from "./proxy.ts";

function req(url: string, init?: RequestInit) {
  return new NextRequest(new URL(url, "http://localhost:7331"), init);
}

function isPassthrough(res: Response) {
  return res.headers.get("x-middleware-next") === "1";
}

test("풀 모드(플래그 없음) — 화면·액션 전부 통과", () => {
  delete process.env.DIRA_LANDING_ONLY;
  assert.ok(isPassthrough(proxy(req("/p/dira"))));
  assert.ok(isPassthrough(proxy(req("/api/awaiting"))));
  assert.ok(
    isPassthrough(proxy(req("/", { method: "POST", headers: { "next-action": "abc" } }))),
  );
});

test("랜딩-only — /p/**·/api/**가 404 (메서드 무관)", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.strictEqual(proxy(req("/p/dira")).status, 404);
    assert.strictEqual(proxy(req("/p/dira/workers")).status, 404);
    assert.strictEqual(proxy(req("/api/awaiting")).status, 404);
    assert.strictEqual(proxy(req("/api/work")).status, 404);
    assert.strictEqual(
      proxy(req("/p/dira", { method: "POST", headers: { "next-action": "abc" } })).status,
      404,
    );
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("랜딩-only — /market도 404다(§페르소나 마켓 §화면)", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.strictEqual(proxy(req("/market")).status, 404);
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("풀 모드 — /market은 통과한다", () => {
  delete process.env.DIRA_LANDING_ONLY;
  assert.ok(isPassthrough(proxy(req("/market"))));
});

test("랜딩-only — 홈의 서버 액션(POST + next-action)이 거절된다", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    const res = proxy(req("/", { method: "POST", headers: { "next-action": "abc" } }));
    assert.strictEqual(res.status, 403);
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("랜딩-only — 홈 GET(액션 아님)은 그대로 통과", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.ok(isPassthrough(proxy(req("/"))));
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("랜딩-only - /api/error-report 하나만 통과하고 나머지 /api/**는 404다", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.ok(isPassthrough(proxy(req("/api/error-report", { method: "POST" }))));
    assert.ok(isPassthrough(proxy(req("/api/error-report/purge"))));
    assert.strictEqual(proxy(req("/api/error-report/purge/x")).status, 404);
    assert.strictEqual(proxy(req("/api/error-reports")).status, 404);
    assert.strictEqual(proxy(req("/api/awaiting")).status, 404);
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("P598 - 랜딩-only: 공개 주소는 Accept-Language와 쿠키가 무엇이든 302 없이 통과하고 Vary가 없다", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    const heads: Record<string, string>[] = [
      {},
      { "accept-language": "ko-KR,ko;q=0.9,en;q=0.8" },
      { "accept-language": "en-US,en;q=0.9" },
      { cookie: "dira-locale=en" },
      { "accept-language": "ko", cookie: "dira-locale=en" },
    ];
    for (const path of ["/", "/docs/install", "/privacy", "/terms"]) {
      for (const h of heads) {
        const r = proxy(req(path, { headers: h }));
        assert.ok(isPassthrough(r), `${path} ${JSON.stringify(h)}`);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get("location"), null);
        assert.doesNotMatch(r.headers.get("vary") ?? "", /Accept-Language/i);
      }
    }
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("P548 - /en/**는 한국어 라우트로 rewrite되고 x-site-locale: en이 실린다(어떤 헤더로도)", () => {
  for (const mode of ["1", undefined]) {
    if (mode) process.env.DIRA_LANDING_ONLY = mode;
    else delete process.env.DIRA_LANDING_ONLY;
    try {
      for (const [from, to] of [["/en", "/"], ["/en/docs/install", "/docs/install"], ["/en/privacy", "/privacy"], ["/en/terms", "/terms"]]) {
        const r = proxy(req(from, { headers: { "accept-language": "ko", cookie: "dira-locale=ko" } }));
        assert.strictEqual(new URL(r.headers.get("x-middleware-rewrite")!).pathname, to);
        assert.strictEqual(r.headers.get("x-middleware-request-x-site-locale"), "en");
      }
    } finally {
      delete process.env.DIRA_LANDING_ONLY;
    }
  }
});

test("P548 - 밖에서 보낸 x-site-locale은 한국어 주소에서 지워진다", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    const r = proxy(req("/docs/install", { headers: { "x-site-locale": "en" } }));
    assert.ok(isPassthrough(r));
    assert.ok(!r.headers.get("x-middleware-override-headers")?.includes("x-site-locale") || r.headers.get("x-middleware-request-x-site-locale") === null);
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("P548 - /en/p/dira는 공개 주소가 아니다(랜딩-only 404가 아니라 통과해 라우트 404)", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.ok(isPassthrough(proxy(req("/en/p/dira"))));
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("랜딩-only - P584 /api/tunnel/v1/tunnels POST는 통과하고 /api/foo는 404다", () => {
  process.env.DIRA_LANDING_ONLY = "1";
  try {
    assert.ok(isPassthrough(proxy(req("/api/tunnel/v1/tunnels", { method: "POST" }))));
    assert.ok(isPassthrough(proxy(req("/api/tunnel/v1/tunnels/abc/next"))));
    assert.strictEqual(proxy(req("/api/foo")).status, 404);
    assert.strictEqual(proxy(req("/api/tunnel")).status, 404);
  } finally {
    delete process.env.DIRA_LANDING_ONLY;
  }
});

test("P592 - 손님이 허용 밖 화면을 열면 403 카드, API는 JSON 403", () => {
  const h = { "x-dira-via-tunnel": "1", "x-dira-guest-id": "g1", "x-dira-guest-project": "dira", "x-dira-guest-scope": "view" };
  const page = proxy(req("/settings", { headers: { ...h, "accept-language": "ko" } }));
  assert.strictEqual(page.status, 403);
  return page.text().then(async (body) => {
    assert.ok(body.includes("이 화면은 호스트만 볼 수 있습니다"));
    assert.ok(body.includes('class="card"') && body.includes("<svg") && body.includes('<p class="st">403</p>'));
    const api = proxy(req("/api/settings", { headers: h }));
    assert.strictEqual(api.status, 403);
    assert.deepStrictEqual(await api.json(), { error: "guest_forbidden" });
  });
});

test("P591 - 터널 서브도메인 Host는 모든 경로를 /t/<id>/...로 rewrite하고, 다른 Host는 그대로다", () => {
  const id = "abcdefghijklmnop";
  for (const dom of ["dira.im", "dira.proofer.tech"]) {
  const sub = { headers: { host: `${id}.${dom}` } };
  for (const [path, want] of [["/p/x", `/t/${id}/p/x`], ["/_next/static/a.js", `/t/${id}/_next/static/a.js`], ["/api/y", `/t/${id}/api/y`], ["/", `/t/${id}`]]) {
    process.env.DIRA_LANDING_ONLY = "1";
    try {
      const res = proxy(req(path, sub));
      assert.strictEqual(res.status, 200, path);
      assert.strictEqual(res.headers.get("x-middleware-rewrite"), `http://localhost:7331${want}`, path);
    } finally {
      delete process.env.DIRA_LANDING_ONLY;
    }
  }
  }
  const other = proxy(req("/docs", { headers: { host: "dira.im" } }));
  assert.ok(!other.headers.get("x-middleware-rewrite")?.includes("/t/"));
  const bad = proxy(req("/", { headers: { host: "short.dira.im" } }));
  assert.ok(!bad.headers.get("x-middleware-rewrite")?.includes("/t/"));
});

test("P610 - 옛 도메인 사이트 페이지는 dira.im으로 308, 중계 경로와 POST는 리다이렉트가 아니다", () => {
  const h = { headers: { host: "dira.proofer.tech" } };
  const r = proxy(req("/docs/install?x=1", h));
  assert.strictEqual(r.status, 308);
  assert.strictEqual(r.headers.get("location"), "https://dira.im/docs/install?x=1");
  assert.strictEqual(proxy(req("/docs", h)).headers.get("location"), "https://dira.im/docs");
  assert.strictEqual(proxy(req("/sitemap.xml", h)).status, 308);
  assert.strictEqual(proxy(req("/docs", { headers: { host: "www.dira.proofer.tech" } })).status, 308);
  assert.strictEqual(proxy(req("/docs", { method: "HEAD", ...h })).status, 308);
  for (const path of ["/t/abcdefghijklmnop/mcp", "/api/tunnel/v1/tunnels", "/.well-known/oauth-protected-resource", "/_next/static/a.js"]) {
    assert.notStrictEqual(proxy(req(path, h)).status, 308, path);
  }
  assert.notStrictEqual(proxy(req("/api/tunnel/v1/tunnels", { method: "POST", ...h })).status, 308);
  assert.notStrictEqual(proxy(req("/docs", { method: "POST", ...h })).status, 308);
  assert.notStrictEqual(proxy(req("/docs/", { headers: { host: "dira.im" } })).status, 308);
});

test("PRF-2072 - 사이트 변형 URL만 정규 URL로 308, 정규 URL과 앱 경로는 그대로", () => {
  const cases: [string, string | null][] = [
    ["/docs", "/docs/"], ["/en/docs", "/en/docs/"], ["/docs/install/", "/docs/install"], ["/en/docs/install/", "/en/docs/install"],
    ["/privacy/", "/privacy"], ["/en/terms/", "/en/terms"], ["/en/", "/en"], ["/docs/install//", "/docs/install"],
    ["/docs/", null], ["/en/docs/", null], ["/docs/install", null], ["/", null], ["/en", null], ["/privacy", null],
    ["/p/dira/", null], ["/api/x/", null], ["/market/", null],
  ];
  for (const [from, to] of cases) assert.strictEqual(canonicalPath(from), to, from);
  const res = proxy(req("/docs/install/"));
  assert.strictEqual(res.status, 308);
  assert.strictEqual(new URL(res.headers.get("location")!).pathname, "/docs/install");
  assert.ok(!proxy(req("/docs/install/", { method: "POST" })).headers.get("location"));
});
