/** P584 중계 서버 - 파이프다. 토큰을 검증하지 않고 본문을 해석하지 않는다.
 *  터널 소유 확인(에이전트 토큰)과 크기 - 시간 - 빈도 상한만 지킨다(DESIGN.md §P584 §값).
 *  라우트는 얇은 껍데기고 판정은 전부 여기에 있다 - 저장소(`Store`)를 시험에서 바꿔 끼운다. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const PUBLIC_DOMAIN = "dira.im";
/** P610 결정 2-3: 업데이트 전 설치본이 쓰는 옛 도메인. 요청 host가 이쪽이면 공개 주소도 옛 도메인으로 낸다. */
export const LEGACY_DOMAIN = "dira.proofer.tech";

/** P610 결정 3: 요청 host가 옛 도메인(또는 그 서브도메인)이면 옛 도메인, 아니면 dira.im. */
export function publicDomain(req: Request): string {
  const host = (req.headers.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
  return host === LEGACY_DOMAIN || host.endsWith(`.${LEGACY_DOMAIN}`) ? LEGACY_DOMAIN : PUBLIC_DOMAIN;
}
export const MAX_BODY = 4 * 1024 * 1024;
const MAX_PENDING = 32;
const MAX_PER_MIN = 600;
const MAX_CREATE_PER_HOUR = 5;
const POLL_BATCH = 8;
const TUNNEL_TTL = 30 * 24 * 3600;
const ALIVE_TTL = 60;
const REQ_TTL = 120;

export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
  del(key: string): Promise<void>;
  /** 증가시킨 값. 처음(1)일 때 ttl을 건다. */
  incr(key: string, ttlSec: number): Promise<number>;
  decr(key: string): Promise<void>;
  /** 뒤에 넣고 넣은 뒤 길이를 돌려준다. */
  push(key: string, value: string): Promise<number>;
  expire(key: string, ttlSec: number): Promise<void>;
  /** 맨 앞 하나. `timeoutSec`이 0이면 기다리지 않는다. 없으면 null. */
  pop(key: string, timeoutSec: number): Promise<string | null>;
}

const json = (status: number, body: unknown, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const fail = (status: number, error: string) => json(status, { error });

/** Upstash REST로 말하는 저장소. 환경변수가 없으면 null(-> `503 relay_unconfigured`).
 *  `@upstash/redis`를 안 쓴다 - 명령 6개를 REST 한 줄로 부르는 일이라 의존성이 대체하는 코드가 20줄이다.
 *  `BLPOP`을 REST로 먼저 시도하고 오류면 500ms `LPOP` 폴링으로 같은 시간 상한을 지킨다(§값 저장소 대체).
 *  // ponytail: 폴링 폴백은 명령을 많이 쓴다. BLPOP이 REST로 안 되는 게 확인되면 한도를 보고 간격을 늘린다. */
export function upstashStore(env: Record<string, string | undefined> = process.env): Store | null {
  const url = env.KV_REST_API_URL;
  const token = env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  let blpopBroken = false;
  const cmd = async (...args: (string | number)[]): Promise<unknown> => {
    const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(args) });
    const j = (await r.json()) as { result?: unknown; error?: string };
    if (j.error) throw new Error(j.error);
    return j.result;
  };
  return {
    get: async (k) => ((await cmd("GET", k)) as string | null) ?? null,
    set: async (k, v, ttl) => void (await cmd("SET", k, v, "EX", ttl)),
    del: async (k) => void (await cmd("DEL", k)),
    incr: async (k, ttl) => {
      const n = (await cmd("INCR", k)) as number;
      if (n === 1) await cmd("EXPIRE", k, ttl);
      return n;
    },
    decr: async (k) => void (await cmd("DECR", k)),
    push: async (k, v) => (await cmd("RPUSH", k, v)) as number,
    expire: async (k, ttl) => void (await cmd("EXPIRE", k, ttl)),
    pop: async (k, timeoutSec) => {
      if (timeoutSec <= 0) return ((await cmd("LPOP", k)) as string | null) ?? null;
      if (!blpopBroken) {
        try {
          const r = (await cmd("BLPOP", k, timeoutSec)) as [string, string] | null;
          return r ? r[1] : null;
        } catch {
          blpopBroken = true;
        }
      }
      const end = Date.now() + timeoutSec * 1000;
      for (;;) {
        const v = (await cmd("LPOP", k)) as string | null;
        if (v !== null) return v;
        if (Date.now() >= end) return null;
        await new Promise((r) => setTimeout(r, 500));
      }
    },
  };
}

/** 첫 요소(길이 1)일 때만 TTL을 건다 - 이어지는 요청이 앞선 요청의 만료를 늘리지 않는다. */
async function pushFirstTtl(s: Store, key: string, value: string, ttlSec: number) {
  if ((await s.push(key, value)) === 1) await s.expire(key, ttlSec);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const ID_RE = /^[a-z2-7]{16}$/;
const REQ_RE = /^[0-9a-f]{32}$/;
export const isTunnelId = (s: string) => ID_RE.test(s);

function base32(buf: Buffer): string {
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, acc = 0, out = "";
  for (const b of buf) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += A[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";

/** 저장소 오류(무료 한도 초과 포함)는 503으로 끝낸다. */
async function guarded(store: Store | null, fn: (s: Store) => Promise<Response>): Promise<Response> {
  if (!store) return fail(503, "relay_unconfigured");
  try {
    return await fn(store);
  } catch {
    return fail(503, "relay_unavailable");
  }
}

/** 에이전트 토큰 검사 - 상수 시간 비교. 없는 터널도 같은 401이다(존재 여부를 안 알려 준다). */
async function owns(store: Store, id: string, req: Request): Promise<boolean> {
  if (!isTunnelId(id)) return false;
  const raw = await store.get(`tunnel:${id}`);
  const m = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "");
  if (!raw || !m) return false;
  const want = Buffer.from((JSON.parse(raw) as { agent_hash: string }).agent_hash);
  const got = Buffer.from(sha256(m[1]));
  return want.length === got.length && timingSafeEqual(want, got);
}

export const createTunnel = (req: Request, store: Store | null) =>
  guarded(store, async (s) => {
    const hour = Math.floor(Date.now() / 3_600_000);
    if ((await s.incr(`rl:create:${clientIp(req)}:${hour}`, 3600)) > MAX_CREATE_PER_HOUR) return fail(429, "rate_limited");
    // P629 결정 4: 본문에 tunnel_id와 agent_token이 있으면 재등록이다(저장소를 새로 붙인 뒤 같은 공개 주소를 되살린다).
    // 이미 있는 id는 해시가 맞을 때만 받고, 없는 id는 형식이 맞으면 그 토큰의 해시로 새로 쓴다.
    // ponytail: get 뒤 set이라 같은 id의 동시 최초 등록이 겹치면 나중 것이 이긴다. id가 80비트라 실제로는 본인뿐이다.
    let given: { tunnel_id?: unknown; agent_token?: unknown } = {};
    try {
      given = JSON.parse((await req.text()) || "{}") ?? {};
    } catch {
      return fail(400, "bad_json");
    }
    if (given.tunnel_id !== undefined || given.agent_token !== undefined) {
      const { tunnel_id: rid, agent_token: rtok } = given;
      if (typeof rid !== "string" || !isTunnelId(rid) || typeof rtok !== "string" || !/^dta_[A-Za-z0-9_-]{43}$/.test(rtok)) return fail(400, "bad_request");
      const raw = await s.get(`tunnel:${rid}`);
      if (raw) {
        const want = Buffer.from((JSON.parse(raw) as { agent_hash: string }).agent_hash);
        const got = Buffer.from(sha256(rtok));
        if (want.length !== got.length || !timingSafeEqual(want, got)) return fail(401, "unauthorized");
      }
      await s.set(`tunnel:${rid}`, JSON.stringify({ agent_hash: sha256(rtok), created_at: new Date().toISOString() }), TUNNEL_TTL);
      return json(200, { tunnel_id: rid, agent_token: rtok, public_url: `https://${publicDomain(req)}/t/${rid}` });
    }
    const id = base32(randomBytes(10));
    const agent_token = `dta_${randomBytes(32).toString("base64url")}`;
    await s.set(`tunnel:${id}`, JSON.stringify({ agent_hash: sha256(agent_token), created_at: new Date().toISOString() }), TUNNEL_TTL);
    return json(200, { tunnel_id: id, agent_token, public_url: `https://${publicDomain(req)}/t/${id}` });
  });

export const deleteTunnel = (req: Request, id: string, store: Store | null) =>
  guarded(store, async (s) => {
    if (!(await owns(s, id, req))) return fail(401, "unauthorized");
    await s.del(`tunnel:${id}`);
    await s.del(`alive:${id}`);
    // 아직 에이전트가 안 집어 간 요청은 502로 풀어 준다. 집어 간 것은 응답이 오거나 60초 뒤 504다.
    for (let v = await s.pop(`q:${id}`, 0); v !== null; v = await s.pop(`q:${id}`, 0)) {
      const { req_id } = JSON.parse(v) as { req_id: string };
      await pushFirstTtl(s, `resp:${req_id}`, JSON.stringify({ status: 502, headers: {}, body_b64: "" }), REQ_TTL);
    }
    return new Response(null, { status: 204 });
  });

export const pollTunnel = (req: Request, id: string, wait: number, store: Store | null) =>
  guarded(store, async (s) => {
    if (!(await owns(s, id, req))) return fail(401, "unauthorized");
    const w = Math.min(25, Math.max(0, Number.isFinite(wait) ? Math.floor(wait) : 25));
    await s.set(`alive:${id}`, "1", ALIVE_TTL);
    await s.expire(`tunnel:${id}`, TUNNEL_TTL); // 방침: 마지막 폴 뒤 30일
    const requests: unknown[] = [];
    const first = await s.pop(`q:${id}`, w);
    if (first !== null) {
      requests.push(JSON.parse(first));
      while (requests.length < POLL_BATCH) {
        const v = await s.pop(`q:${id}`, 0);
        if (v === null) break;
        requests.push(JSON.parse(v));
      }
    }
    await s.set(`alive:${id}`, "1", ALIVE_TTL); // 기다린 뒤에도 60초를 다시 준다
    return json(200, { requests });
  });

export const respondTunnel = (req: Request, id: string, reqId: string, store: Store | null) =>
  guarded(store, async (s) => {
    if (!(await owns(s, id, req))) return fail(401, "unauthorized");
    if (!REQ_RE.test(reqId) || (await s.get(`req:${reqId}`)) !== id) return fail(410, "gone");
    const text = await req.text();
    if (text.length > MAX_BODY * 1.4) return fail(413, "too_large"); // base64는 4/3배 + 여유
    let body: { status?: unknown; headers?: unknown; body_b64?: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      return fail(400, "bad_json");
    }
    const status = body.status;
    if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) return fail(400, "bad_status");
    const b64 = typeof body.body_b64 === "string" ? body.body_b64 : "";
    if (Buffer.byteLength(b64, "base64") > MAX_BODY) return fail(413, "too_large");
    await pushFirstTtl(s, `resp:${reqId}`, JSON.stringify({ status, headers: body.headers ?? {}, body_b64: b64 }), REQ_TTL);
    return new Response(null, { status: 204 });
  });

const DROP_REQ = (n: string) => n === "host" || n === "connection" || n.startsWith("x-vercel-") || n.startsWith("x-forwarded-");
const NO_BODY = new Set([204, 205, 304]);

/** 공개 요청 한 건. `path`는 에이전트에 보낼 경로(`/mcp`, `/.well-known/...`)다. */
export const publicRequest = (req: Request, id: string, path: string, store: Store | null) =>
  guarded(store, async (s) => {
    if (!isTunnelId(id)) return fail(404, "not_found");
    if (!(await s.get(`alive:${id}`))) return new Response("tunnel offline", { status: 502 });
    const minute = Math.floor(Date.now() / 60_000);
    if ((await s.incr(`rl:req:${id}:${minute}`, 120)) > MAX_PER_MIN) return fail(429, "rate_limited");
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return fail(413, "too_large");
    const body = Buffer.from(await req.arrayBuffer());
    if (body.length > MAX_BODY) return fail(413, "too_large");

    if ((await s.incr(`pend:${id}`, REQ_TTL + 10)) > MAX_PENDING) {
      await s.decr(`pend:${id}`);
      return fail(429, "too_many_pending");
    }
    try {
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => {
        if (!DROP_REQ(k)) headers[k] = v;
      });
      headers["x-dira-forwarded-for"] = clientIp(req);
      // P591 결정 3: 서브도메인으로 들어왔으면 그 꼴이 공개 주소다(proxy.ts가 /t/<id>로 rewrite해도 Host는 그대로다)
      const domain = publicDomain(req);
      headers["x-dira-public-url"] =
        req.headers.get("host")?.toLowerCase() === `${id}.${domain}` ? `https://${id}.${domain}` : `https://${domain}/t/${id}`;
      const reqId = randomBytes(16).toString("hex");
      await s.set(`req:${reqId}`, id, REQ_TTL);
      const u = new URL(req.url);
      await pushFirstTtl(
        s,
        `q:${id}`,
        JSON.stringify({ req_id: reqId, method: req.method, path, query: u.search.replace(/^\?/, ""), headers, body_b64: body.toString("base64") }),
        REQ_TTL,
      );
      const raw = await s.pop(`resp:${reqId}`, 60);
      if (raw === null) return new Response("gateway timeout", { status: 504 });
      const r = JSON.parse(raw) as { status: number; headers: Record<string, string | string[]>; body_b64: string };
      const out = new Headers();
      for (const [k, v] of Object.entries(r.headers ?? {})) {
        const n = k.toLowerCase();
        if (n === "transfer-encoding" || n === "connection" || n === "content-length") continue;
        for (const one of Array.isArray(v) ? v : [v]) out.append(k, n === "set-cookie" ? one.replace(/;\s*domain=[^;]*/gi, "") : one);
      }
      return new Response(NO_BODY.has(r.status) ? null : Buffer.from(r.body_b64, "base64"), { status: r.status, headers: out });
    } finally {
      await s.decr(`pend:${id}`);
    }
  });
