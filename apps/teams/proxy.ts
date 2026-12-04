/** 랜딩-only 경계 — 화면·서버 액션 두 층이 뚫는 유일한 자리(DESIGN.md §한 코드베이스 §플래그).
 *  판정은 요청이 라우트·서버 컴포넌트에 닿기 **전**에 여기서 끝난다 — `/p/[project]/layout.tsx`의
 *  `readProjects()` 같은 fs 읽기가 실행되지 않는다(fs 0회 요건은 화면을 막는 이 자리에서 같이 그대로다).
 *
 *  액션마다 `if`를 흩지 않는다: Next 서버 액션은 항상 **현재 페이지 URL로 POST**되고 `next-action`
 *  헤더가 실린다 — 그래서 경로 하나(`/`, `/p/**`)만 지키면 그 경로에서 부르는 액션은 지금 것도
 *  앞으로 추가되는 것도 자동으로 막힌다. `/p/**`는 모든 메서드를 404로 끊으므로 그 경로의 액션은
 *  이미 그걸로 거절되고, 아래 `next-action` 검사는 `/`(홈)의 액션까지 마저 덮는다.
 *
 *  `middleware.ts`가 아니라 `proxy.ts`다 — Next 16의 proxy는 **항상 Node.js 런타임**이다.
 *  `middleware.ts`(기본 Edge 런타임)로 두면 `instrumentation.ts`가 물고 있는 `node:fs/promises`
 *  체인이 같은 edge 번들에 실려 모든 요청이 500이었다(실측). */
import { NextResponse, type NextRequest } from "next/server.js";
import { isLandingOnly } from "./lib/flags.ts";
import { stripEn } from "./lib/i18n.ts";
import { isProjectOpen } from "./lib/hosting.ts";
import { decideGuest, guestFromHeaders } from "./lib/guest-scope.ts";
import { acceptLanguageLocale } from "./lib/site-locale.ts";

export const config = {
  matcher: [
    // P591: 터널 서브도메인 Host는 `/_next/**`를 포함한 모든 경로를 받는다.
    { source: "/:path*", has: [{ type: "host", value: "[a-z2-7]{16}\\.dira\\.(im|proofer\\.tech)" }] },
    // P610 결정 4: 옛 도메인 사이트 페이지 308은 이 함수에서 한다. 경로는 아래 함수가 가른다.
    { source: "/:path*", has: [{ type: "host", value: "(www\\.)?dira\\.proofer\\.tech" }] },
    "/", "/p/:path*", "/api/:path*", "/market", "/en", "/en/:path*", "/docs", "/docs/:path*", "/privacy", "/terms",
    // P585: 터널을 지난 요청은 경로와 무관하게 이 함수를 지난다(손님 판정이 빠지는 경로가 없게).
    // Next가 정적 리터럴로 읽어야 해서 여기에 `has`로 둔다. 로컬 요청에는 맞지 않는다.
    { source: "/((?!_next/static|_next/image).*)", has: [{ type: "header", key: "x-dira-via-tunnel" }] },
  ],
};

/** 공개 사이트 주소(한국어 기준)다 - 언어 판정이 걸리는 자리 전부. */
const PUBLIC_PATH = /^\/(docs(\/.*)?|privacy|terms)?$/;

/** PRF-2072 감사 10번 - 변형 URL(`/docs`, `/docs/install/`, `/privacy/`, `/en/`)의 정규 URL. 정규면 `null`.
 *  `skipTrailingSlashRedirect`(next.config.ts)라 Next가 안 해 주고, `redirects()`는 끝 슬래시를 느슨하게 맞춰
 *  `/docs` 규칙이 `/docs/`에도 걸려 루프가 난다. 그래서 정확히 비교하는 여기서 308한다. */
export function canonicalPath(pathname: string): string | null {
  const en = pathname === "/en" || pathname.startsWith("/en/");
  const base = stripEn(pathname);
  let want = base;
  if (base === "/docs") want = "/docs/";
  else if (base !== "/" && base !== "/docs/" && base.endsWith("/")) want = base.replace(/\/+$/, "") || "/";
  if (!PUBLIC_PATH.test(want)) return null;
  const out = en ? (want === "/" ? "/en" : `/en${want}`) : want;
  return out === pathname ? null : out;
}

/** P548 결정 1-2 - `/en/**`는 한국어 라우트를 `x-site-locale: en`과 함께 rewrite해 그린다
 *  (`app/(site)/request-locale.ts`가 읽는다). 클라이언트가 보낸 같은 이름 헤더는 늘 지운다. */
function publicLocale(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const base = stripEn(pathname);
  const isEn = base !== pathname;
  const headers = new Headers(request.headers);
  headers.delete("x-site-locale");
  if (isEn) {
    headers.set("x-site-locale", "en");
    const url = request.nextUrl.clone();
    url.pathname = base;
    return NextResponse.rewrite(url, { request: { headers } });
  }
  // P598 결정 1-3 - 공개 주소는 쿠키와 Accept-Language가 무엇이든 그 주소의 언어로 통과한다.
  // 302도 Vary도 없다(캐시가 한 URL에 한 본문만 갖는다). 언어 전환은 토글이 주소를 바꿔 한다.
  return NextResponse.next({ request: { headers } });
}

const FORBIDDEN_PAGE = {
  ko: "이 화면은 호스트만 볼 수 있습니다",
  en: "This page is for the host only",
};

const FORBIDDEN_LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="#3E89F7" fill-rule="evenodd" aria-hidden="true"><path d="M2 0H10A2 2 0 0 1 12 2V6H30A2 2 0 0 1 32 8V30A2 2 0 0 1 30 32H2A2 2 0 0 1 0 30V2A2 2 0 0 1 2 0ZM10 10H22A2 2 0 0 1 24 12V14A4 4 0 0 0 24 22V24A2 2 0 0 1 22 26H10A2 2 0 0 1 8 24V22A4 4 0 0 0 8 14V12A2 2 0 0 1 10 10Z"/></svg>';
/** P592 - tunnel.py STYLE과 같은 값 한 벌(엔진과 앱은 코드를 나누지 않는다). 손님은 쿠키 전이라 앱 CSS를 못 받는다. */
const FORBIDDEN_STYLE =
  ':root{--bg:oklch(1 0 0);--fg:oklch(.145 0 0);--mf:oklch(.556 0 0);--bd:oklch(.922 0 0)}' +
  '@media(prefers-color-scheme:dark){:root{--bg:oklch(.145 0 0);--fg:oklch(.985 0 0);--mf:oklch(.708 0 0);--bd:oklch(1 0 0/15%)}}' +
  '*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;background:var(--bg);color:var(--fg);font:16px/1.5 "Wanted Sans Variable","Wanted Sans",Pretendard,system-ui,sans-serif}' +
  '.card{width:100%;max-width:24rem;padding:1.5rem;border:1px solid var(--bd);border-radius:.625rem;background:var(--bg)}' +
  '.brand{display:flex;align-items:center;gap:.5rem;font-weight:600;margin-bottom:1rem}.brand svg{width:24px;height:24px}' +
  'h1{font-size:1.125rem;line-height:1.4;margin:0 0 .75rem;font-weight:600}.st{color:var(--mf);font-size:.875rem;margin:0}';

/** P585 결정 3 - 터널 요청은 허용 목록에 있을 때만 통과한다. 거절은 API 403 JSON, 페이지 403 한 장. */
function guestGate(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  const guest = guestFromHeaders(request.headers);
  // P595: 자기 프로젝트 홈 GET/HEAD는 보드로 보낸다(Location은 호스트 없는 경로라 터널 안에 머문다). 남의 프로젝트와 닫힌 프로젝트는 아래 403이다.
  const home = /^\/p\/([^/]+)\/?$/.exec(pathname);
  if (guest && home && (request.method === "GET" || request.method === "HEAD") && isProjectOpen(guest.project)) {
    let own = false;
    try { own = decodeURIComponent(home[1]) === guest.project; } catch { /* 깨진 인코딩은 own 아님 */ }
    if (own) return new NextResponse(null, { status: 307, headers: { location: `/p/${home[1]}/board${request.nextUrl.search}` } });
  }
  const verdict = decideGuest({
    method: request.method,
    pathname,
    actionId: request.headers.get("next-action"),
    queryProject: request.nextUrl.searchParams.get("project"),
    guest,
    projectOpen: !!guest && isProjectOpen(guest.project),
  });
  if (verdict === "allow") return null;
  if (pathname.startsWith("/api/") || request.method !== "GET") {
    return NextResponse.json({ error: "guest_forbidden" }, { status: 403 });
  }
  const loc = acceptLanguageLocale(request.headers.get("accept-language")) === "en" ? "en" : "ko";
  const msg = FORBIDDEN_PAGE[loc];
  return new NextResponse(
    `<!doctype html><html lang="${loc}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>403</title><style>${FORBIDDEN_STYLE}</style><body><main class="card"><div class="brand">${FORBIDDEN_LOGO} dira</div><h1>${msg}</h1><p class="st">403</p></main></body></html>`,
    { status: 403, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** P591 결정 3 + P610 결정 2 - `<id>.dira.im`과 `<id>.dira.proofer.tech` 요청은 경로·메서드와 무관하게 `/t/<id><경로>`로 rewrite한다. */
const TUNNEL_HOST = /^([a-z2-7]{16})\.dira\.(?:im|proofer\.tech)$/;
const LEGACY_SITE_HOST = /^(?:www\.)?dira\.proofer\.tech$/;
const RELAY_PATH = /^\/(?:t|api|\.well-known|_next)(?:\/|$)/;

export function proxy(request: NextRequest) {
  const host = (request.headers.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
  const m = TUNNEL_HOST.exec(host);
  if (m) {
    const url = request.nextUrl.clone();
    url.pathname = `/t/${m[1]}${url.pathname === "/" ? "" : url.pathname}`;
    return NextResponse.rewrite(url);
  }
  // P610 결정 4: 옛 도메인의 사이트 페이지(GET/HEAD, 중계 경로 밖)는 dira.im으로 308. 경로와 쿼리를 보존한다.
  if (
    LEGACY_SITE_HOST.test(host) &&
    (request.method === "GET" || request.method === "HEAD") &&
    !RELAY_PATH.test(request.nextUrl.pathname)
  ) {
    return new NextResponse(null, { status: 308, headers: { location: `https://dira.im${request.nextUrl.pathname}${request.nextUrl.search}` } });
  }
  if (request.headers.has("x-dira-via-tunnel")) {
    const denied = guestGate(request);
    if (denied) return denied;
  }
  const { pathname } = request.nextUrl;
  // 공개 주소의 서버 액션 POST는 아래 랜딩-only 경로(403)가 맡는다.
  const action = request.method === "POST" && request.headers.has("next-action");
  const canonical = request.method === "GET" || request.method === "HEAD" ? canonicalPath(pathname) : null;
  if (canonical) {
    // `nextUrl.clone()`은 원래 주소의 끝 슬래시 여부를 기억했다가 다시 붙인다 - 새 URL로 만든다.
    return NextResponse.redirect(new URL(canonical + request.nextUrl.search, request.url), 308);
  }
  if (PUBLIC_PATH.test(stripEn(pathname)) && !(isLandingOnly() && action)) return publicLocale(request);
  if (!isLandingOnly()) return NextResponse.next();

  // 오류 제보 수신(§P513 결정 2)은 랜딩-only에서도 열린 유일한 `/api/**`다. fs를 읽지 않는 라우트다.
  // 90일 파기 크론(§P513 결정 7)의 purge도 열린다 - 라우트가 CRON_SECRET으로 스스로 막는다.
  // P584 중계: 에이전트용 `/api/tunnel/v1/**`도 열린다. 라우트가 fs를 안 읽고 저장소(Upstash)만 쓴다.
  // 공개 `/t/**`와 `/.well-known/**`은 matcher 밖이라 이 함수에 오지 않는다.
  if (pathname.startsWith("/api/tunnel/v1/")) return NextResponse.next();
  if (pathname === "/api/error-report" || pathname === "/api/error-report/purge") return NextResponse.next();
  if (
    pathname === "/p" ||
    pathname.startsWith("/p/") ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    // 마켓도 레지스트리·마켓 저장소를 읽는 화면이라 §플래그의 fs 요건에 걸린다(§페르소나 마켓
    // §화면). `/p/**`와 같은 경계 — 서브경로가 없어 `startsWith` 없이 정확히 하나만 막는다.
    pathname === "/market"
  ) {
    return new NextResponse(null, { status: 404 });
  }
  if (request.method === "POST" && request.headers.has("next-action")) {
    return new NextResponse(null, { status: 403 });
  }
  return NextResponse.next();
}
