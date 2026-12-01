/** 손님 요청 판정 - 허용 목록 한 벌(DESIGN.md P585 결정 3, §값 - 호스팅 `앱 판정`).
 *
 *  `tunnel.py`가 터널을 지난 모든 요청에 `x-dira-via-tunnel: 1`을 붙이고, 손님이면 `x-dira-guest-*`를 더한다.
 *  `proxy.ts`는 그 헤더가 있는 요청마다 `decideGuest`를 부른다. 기본은 거절이고, 아래 표에 있는 것만 연다.
 *  표 세 개(`PAGES` - `APIS` - `ACTIONS`)에 없는 진입점이 생기면 `guest-scope.test.ts`가 실패한다.
 *
 *  ponytail: 서버 액션 id는 불투명한 해시라 proxy가 이름을 못 가린다. 그래서 액션 POST는 "그 쪽 페이지가 `edit` 액션을
 *  가진 경로인가"로 거칠게 판정한다(`ACTION_HOSTS`). `보기` 손님은 액션 POST 전부 거절이라 액션으로 읽는 화면(진행 기록
 *  꼬리 등)은 안 돈다. 이름 단위 판정이 필요하면 빌드의 server-reference-manifest로 id를 이름에 이어 `actionId`에 쓴다. */

export type Scope = "view" | "edit";
export type Class = Scope | "deny";
export interface Guest { id: string; project: string; scope: Scope; name: string }

/** 페이지 경로 -> 등급. `[project]`는 손님의 프로젝트와 같을 때만 열린다. 표에 없으면 deny. */
export const PAGES: Record<string, Class> = {
  "/p/[project]": "deny", // P595: 홈은 손님에게 닫힌다. 자기 프로젝트 홈 GET/HEAD는 proxy가 보드로 307 보낸다
  "/p/[project]/board": "view",
  "/p/[project]/tickets/[hash]": "view",
  "/p/[project]/epics/[[...epic]]": "view",
  "/p/[project]/personas/[[...persona]]": "view",
  "/p/[project]/workers": "view",
  "/p/[project]/protocols": "view",
  "/p/[project]/ontology": "view",
  "/p/[project]/env": "view",
  "/": "deny",
  "/market": "deny",
  "/docs/[[...slug]]": "deny",
  "/privacy": "deny",
  "/terms": "deny",
  "/en/[[...path]]": "deny",
};

/** `route.ts` 파일의 URL -> 등급. `project`가 붙은 읽기 API는 쿼리 `project`가 손님의 프로젝트일 때만 열린다
 *  (`SCOPED_QUERY`). 나머지는 등록된 프로젝트 전부를 내거나 쓰기라 deny다. */
export const APIS: Record<string, Class> = {
  "/api/revision": "view",
  "/api/attachment": "view",
  "/api/transcript-image": "view",
  "/api/awaiting": "deny",
  "/api/work": "deny",
  "/api/gate": "deny",
  "/api/mcp-pending": "deny",
  "/api/share-pending": "deny",
  "/api/runtime/v1/[...path]": "deny", // P585-4 라우트가 표에 없어 가드 테스트가 막았다. 열리는 것은 TOKEN_OPEN(Bearer 런타임 토큰을 라우트가 판정)
  "/api/share/v1/connect": "deny", // 손님은 못 연다. 열리는 것은 아래 TOKEN_OPEN(Bearer 키를 라우트가 판정)
  "/api/share/v1/connect/[connId]": "deny",
  "/api/migrations": "deny",
  "/api/follows/ack": "deny",
  "/api/follows/done": "deny",
  "/api/error-report": "deny",
  "/api/error-report/purge": "deny",
  "/api/tunnel/v1/tunnels": "deny",
  "/api/tunnel/v1/tunnels/[id]": "deny",
  "/api/tunnel/v1/tunnels/[id]/next": "deny",
  "/api/tunnel/v1/tunnels/[id]/responses/[reqId]": "deny",
  "/p/[project]/cdp/[hash]": "deny",
  "/p/[project]/home/pty/[id]": "deny",
  "/llms.txt": "deny",
  "/t/[id]/[[...path]]": "deny",
  "/.well-known/oauth-authorization-server/t/[id]": "deny",
  "/.well-known/oauth-protected-resource/t/[id]/[[...path]]": "deny",
};
const SCOPED_QUERY = new Set(["/api/revision", "/api/attachment", "/api/transcript-image"]);

/** 서버 액션 파일(`apps/teams` 기준) -> 이름별 등급. `"*"`는 그 파일의 나머지 전부. 파일의 export 함수가 여기 없으면 테스트 실패. */
export const ACTIONS: Record<string, Record<string, Class>> = {
  "app/actions.ts": { "*": "deny" },
  "app/(app)/market/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/actions.ts": { createEpic: "edit", uploadAttachment: "edit", "*": "deny" },
  "app/(app)/p/[project]/board/actions.ts": { "*": "edit" },
  "app/(app)/p/[project]/epics/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/home/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/ontology/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/personas/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/protocols/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/workers/actions.ts": { "*": "deny" },
  "app/(app)/p/[project]/tickets/[hash]/actions.ts": {
    tailSession: "view", refreshRefs: "view",
    openTicketFileAction: "deny", deleteTicket: "deny",
    "*": "edit",
  },
};

/** 액션 POST를 `참여` 손님에게 여는 페이지(그 파일에 `edit` 액션이 있는 자리). 판정 근거는 위 ponytail. */
const ACTION_HOSTS = ["/p/[project]/board", "/p/[project]/tickets/[hash]"];

const STATIC = /^\/(_next\/(static|image)\/|fonts\/|icon\.svg$|manifest\.webmanifest$)/;

function toRegex(pattern: string): RegExp {
  const src = pattern
    .replace(/[.]/g, "\\.")
    .replace(/\/\[\[\.\.\.[^\]]+\]\]/g, "(?:/.*)?")
    .replace(/\[[^\]]+\]/g, "([^/]+)");
  return new RegExp(`^${src}$`);
}
const compile = (t: Record<string, Class>) => Object.entries(t).map(([p, c]) => ({ p, c, re: toRegex(p) }));
const PAGE_RE = compile(PAGES);
const API_RE = compile(APIS);
const HOST_RE = ACTION_HOSTS.map(toRegex);

const rank = { view: 1, edit: 2 } as const;
const allows = (cls: Class, scope: Scope) => cls !== "deny" && rank[cls] <= rank[scope];

/** 손님 헤더를 읽는다. 하나라도 빠지거나 범위가 `view`-`edit`이 아니면 null이다(= 손님 없음 = 전부 거절). */
export function guestFromHeaders(h: Headers): Guest | null {
  const id = h.get("x-dira-guest-id");
  const project = h.get("x-dira-guest-project");
  const scope = h.get("x-dira-guest-scope");
  if (!id || !project || (scope !== "view" && scope !== "edit")) return null;
  let name = h.get("x-dira-guest-name") ?? "";
  try { name = decodeURIComponent(name); } catch { /* 깨진 인코딩은 원문 그대로 둔다 */ }
  return { id, project, scope, name };
}

export interface Probe {
  method: string;
  pathname: string;
  /** 서버 액션 POST면 `next-action` 헤더 값. */
  actionId?: string | null;
  /** 쿼리 `project` - `SCOPED_QUERY` API가 본다. */
  queryProject?: string | null;
  guest: Guest | null;
  /** P586: 손님 프로젝트를 호스트가 열어 두었는가. 손님이 있는데 false면 정적 자산까지 전부 deny다. */
  projectOpen: boolean;
}

/** P585-7 호스트(A)가 B 앱에 보내는 `connect` 두 경로. 손님 판정이 아니라 Bearer 키를 라우트가 판정하므로 손님 없이 통과한다
 *  (`tunnel.py`도 `/api/share/v1/**`는 게이트 앞이다). 다른 메서드와 경로는 아래 규칙 그대로 deny다. */
const TOKEN_OPEN = /^\/api\/share\/v1\/connect(\/[A-Za-z0-9_-]{1,80})?$/;
const RUNTIME_OPEN = /^\/api\/runtime\/v1(\/|$)/; // 스펙 값 표: `/api/runtime/v1/**`는 게이트 앞이다(토큰은 라우트가 판정)

/** `allow` 또는 `deny`. 손님이 없으면 어떤 경로든 deny다(TOKEN_OPEN 제외). */
export function decideGuest(p: Probe): "allow" | "deny" {
  const m0 = p.method.toUpperCase();
  const pth = p.pathname.replace(/\/+$/, "");
  if (TOKEN_OPEN.test(pth) && (pth.endsWith("/connect") ? m0 === "POST" : m0 === "GET")) return "allow";
  if (RUNTIME_OPEN.test(pth) && !pth.split("/").includes("..")) return "allow";
  const g = p.guest;
  if (!g || !p.projectOpen) return "deny";
  const path = p.pathname.length > 1 ? p.pathname.replace(/\/+$/, "") : p.pathname;
  if (path.split("/").includes("..")) return "deny";
  const method = p.method.toUpperCase();
  const isRead = method === "GET" || method === "HEAD";

  if (isRead && STATIC.test(path)) return "allow";

  const own = (m: RegExpMatchArray | null) => {
    if (!m || m.length < 2) return true; // 프로젝트 자리가 없는 표 항목
    try { return decodeURIComponent(m[1]) === g.project; } catch { return false; }
  };

  // 서버 액션: 항상 페이지 URL로 POST된다.
  if (p.actionId || (method === "POST" && !path.startsWith("/api/"))) {
    if (g.scope !== "edit" || !p.actionId) return "deny";
    return HOST_RE.some((re) => { const m = path.match(re); return !!m && own(m); }) ? "allow" : "deny";
  }

  const api = API_RE.find((e) => e.re.test(path));
  if (api) {
    if (!isRead || !allows(api.c, g.scope)) return "deny";
    if (SCOPED_QUERY.has(api.p) && p.queryProject !== g.project) return "deny";
    return own(path.match(api.re)) ? "allow" : "deny";
  }
  const page = PAGE_RE.find((e) => e.re.test(path));
  if (page && isRead && allows(page.c, g.scope) && own(path.match(page.re))) return "allow";
  return "deny";
}
