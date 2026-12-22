import { test } from "node:test";
import assert from "node:assert";
import { createTunnel, deleteTunnel, pollTunnel, POLL_WAIT, publicRequest, respondTunnel, upstashStore, type Store } from "./tunnel-relay.ts";

/** 가짜 저장소 - TTL은 무시하고 pop은 짧게 폴링한다. */
function fakeStore(ttls: Map<string, number> = new Map()): Store {
  const kv = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const n = new Map<string, number>();
  return {
    get: async (k) => kv.get(k) ?? null,
    set: async (k, v, t) => void (kv.set(k, v), ttls.set(k, t)),
    expire: async (k, t) => void ttls.set(k, t),
    del: async (k) => void kv.delete(k),
    incr: async (k) => n.set(k, (n.get(k) ?? 0) + 1).get(k)!,
    decr: async (k) => void n.set(k, (n.get(k) ?? 0) - 1),
    push: async (k, v) => lists.set(k, [...(lists.get(k) ?? []), v]).get(k)!.length,
    pop: async (k, t) => {
      // 응답을 못 받은 폴이 루프를 55초 붙잡지 않도록 대기를 0.2초로 자른다. 테스트는 빈 대기가 끝까지 가는 경로를 보지 않는다.
      const end = Date.now() + Math.min(t, 0.2) * 1000;
      for (;;) {
        const v = lists.get(k)?.shift();
        if (v !== undefined) return v;
        if (Date.now() >= end) return null;
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
}

const post = (url: string, init: RequestInit = {}) => new Request(`https://x.test${url}`, { method: "POST", ...init });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function mk(store: Store, ip = "1.1.1.1") {
  const r = await createTunnel(post("/api/tunnel/v1/tunnels", { body: "{}", headers: { "x-forwarded-for": ip } }), store);
  return { r, ...((await r.clone().json()) as { tunnel_id: string; agent_token: string; public_url: string }) };
}

test("공개 요청 -> 폴 -> 응답이 같은 status - 헤더 - 본문으로 돌아온다", async () => {
  const s = fakeStore();
  const { tunnel_id: id, agent_token: tok, public_url } = await mk(s);
  assert.match(id, /^[a-z2-7]{16}$/);
  assert.strictEqual(public_url, `https://dira.im/t/${id}`);
  // P610 결정 3: host가 옛 도메인이면 옛 도메인 주소가 나온다
  const legacy = await createTunnel(post("/api/tunnel/v1/tunnels", { body: "{}", headers: { host: "dira.proofer.tech", "x-forwarded-for": "2.2.2.2" } }), s);
  const lj = (await legacy.json()) as { tunnel_id: string; public_url: string };
  assert.strictEqual(lj.public_url, `https://dira.proofer.tech/t/${lj.tunnel_id}`);
  const modern = await createTunnel(post("/api/tunnel/v1/tunnels", { body: "{}", headers: { host: "dira.im", "x-forwarded-for": "3.3.3.3" } }), s);
  const mj = (await modern.json()) as { tunnel_id: string; public_url: string };
  assert.strictEqual(mj.public_url, `https://dira.im/t/${mj.tunnel_id}`);
  assert.ok(tok.startsWith("dta_"));
  // 폴이 한 번 있어야 alive
  const empty = await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, s);
  assert.deepStrictEqual(await empty.json(), { requests: [] });

  const pub = publicRequest(
    new Request("https://x.test/t/a/mcp?x=1", { method: "POST", body: "hello", headers: { host: "h", "x-forwarded-host": "z", "x-vercel-id": "v", "x-forwarded-for": "9.9.9.9", "content-type": "text/plain" } }),
    id, "/mcp", s,
  );
  const polled = (await (await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 5, s)).json()) as { requests: { req_id: string; method: string; path: string; query: string; body_b64: string; headers: Record<string, string> }[] };
  assert.strictEqual(polled.requests.length, 1);
  const q = polled.requests[0];
  assert.strictEqual(q.method, "POST");
  assert.strictEqual(q.path, "/mcp");
  assert.strictEqual(q.query, "x=1");
  assert.strictEqual(Buffer.from(q.body_b64, "base64").toString(), "hello");
  assert.strictEqual(q.headers.host, undefined);
  assert.strictEqual(q.headers["x-vercel-id"], undefined);
  assert.strictEqual(q.headers["x-forwarded-host"], undefined);
  assert.strictEqual(q.headers["x-dira-forwarded-for"], "9.9.9.9");
  assert.strictEqual(q.headers["x-dira-public-url"], public_url);

  const ack = await respondTunnel(
    post("/r", { headers: bearer(tok), body: JSON.stringify({ status: 201, headers: { "x-a": "1", "set-cookie": ["k=v; Domain=evil.test; Path=/"], connection: "close" }, body_b64: Buffer.from("world").toString("base64") }) }),
    id, q.req_id, s,
  );
  assert.strictEqual(ack.status, 204);
  const res = await pub;
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.headers.get("x-a"), "1");
  assert.strictEqual(res.headers.get("connection"), null);
  assert.strictEqual(res.headers.get("set-cookie"), "k=v; Path=/");
  assert.strictEqual(await res.text(), "world");
  // 이미 지난 요청에 다시 응답하면 410
  const again = await respondTunnel(post("/r", { headers: bearer(tok), body: JSON.stringify({ status: 200, headers: {}, body_b64: "" }) }), id, "0".repeat(32), s);
  assert.strictEqual(again.status, 410);
});

test("폴이 없는 터널은 502 tunnel offline", async () => {
  const s = fakeStore();
  const { tunnel_id: id } = await mk(s);
  const res = await publicRequest(new Request("https://x.test/t/a"), id, "/", s);
  assert.strictEqual(res.status, 502);
  assert.strictEqual(await res.text(), "tunnel offline");
});

test("틀린 agent_token은 401", async () => {
  const s = fakeStore();
  const { tunnel_id: id } = await mk(s);
  const get = (h: HeadersInit) => new Request("https://x.test/p", { headers: h });
  assert.strictEqual((await pollTunnel(get(bearer("dta_wrong")), id, 0, s)).status, 401);
  assert.strictEqual((await pollTunnel(get({}), id, 0, s)).status, 401);
  assert.strictEqual((await deleteTunnel(new Request("https://x.test/d", { method: "DELETE", headers: bearer("dta_wrong") }), id, s)).status, 401);
  assert.strictEqual((await pollTunnel(get(bearer("dta_x")), "../etc", 0, s)).status, 401);
});

test("4 MB 넘는 본문은 413", async () => {
  const s = fakeStore();
  const { tunnel_id: id, agent_token: tok } = await mk(s);
  await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, s);
  const big = Buffer.alloc(4 * 1024 * 1024 + 1);
  const res = await publicRequest(new Request("https://x.test/t/a", { method: "POST", body: big }), id, "/", s);
  assert.strictEqual(res.status, 413);
  // 응답 쪽도 같다
  const pub = publicRequest(new Request("https://x.test/t/a"), id, "/", s);
  const q = ((await (await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 5, s)).json()) as { requests: { req_id: string }[] }).requests[0];
  const r = await respondTunnel(post("/r", { headers: bearer(tok), body: JSON.stringify({ status: 200, headers: {}, body_b64: big.toString("base64") }) }), id, q.req_id, s);
  assert.strictEqual(r.status, 413);
  void pub; // 응답이 안 와 60초 뒤 504가 되지만 시험은 기다리지 않는다
});

test("같은 IP 시간당 6번째 만들기는 429", async () => {
  const s = fakeStore();
  for (let i = 0; i < 5; i++) assert.strictEqual((await mk(s, "2.2.2.2")).r.status, 200);
  assert.strictEqual((await mk(s, "2.2.2.2")).r.status, 429);
  assert.strictEqual((await mk(s, "3.3.3.3")).r.status, 200);
});

test("저장소 env가 없으면 503 relay_unconfigured", async () => {
  assert.strictEqual(upstashStore({}), null);
  const res = await createTunnel(post("/api/tunnel/v1/tunnels"), upstashStore({}));
  assert.strictEqual(res.status, 503);
  assert.deepStrictEqual(await res.json(), { error: "relay_unconfigured" });
  assert.strictEqual((await publicRequest(new Request("https://x.test/t/a"), "a".repeat(16), "/", null)).status, 503);
});

test("터널 지우기 - 204 뒤 대기 중인 요청은 502, 터널은 사라진다", async () => {
  const s = fakeStore();
  const { tunnel_id: id, agent_token: tok } = await mk(s);
  await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, s);
  const pub = publicRequest(new Request("https://x.test/t/a"), id, "/", s);
  await new Promise((r) => setTimeout(r, 30));
  const del = await deleteTunnel(new Request("https://x.test/d", { method: "DELETE", headers: bearer(tok) }), id, s);
  assert.strictEqual(del.status, 204);
  assert.strictEqual((await pub).status, 502);
  assert.strictEqual((await publicRequest(new Request("https://x.test/t/a"), id, "/", s)).status, 502);
});

test("TTL - 폴이 tunnel TTL을 30일로 갱신하고 두 번째 요청은 q TTL을 늘리지 않는다", async () => {
  const ttls = new Map<string, number>();
  const s = fakeStore(ttls);
  const { tunnel_id: id, agent_token: tok } = await mk(s);
  ttls.set(`tunnel:${id}`, 1); // 줄어든 상태를 만든다
  const rnd = Math.random;
  Math.random = () => 0; // P629: 갱신은 확률 1/64 - 이 시험은 갱신이 걸린 폴을 고정한다
  try {
    await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, s);
  } finally {
    Math.random = rnd;
  }
  assert.strictEqual(ttls.get(`tunnel:${id}`), 30 * 24 * 3600);

  const pub = () => publicRequest(new Request("https://x.test/t/a/mcp", { method: "POST", body: "x" }), id, "/mcp", s);
  void pub();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(ttls.get(`q:${id}`), 120);
  ttls.set(`q:${id}`, 77); // 첫 요청의 남은 시간
  void pub();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(ttls.get(`q:${id}`), 77);
});

test("P629 재등록: 같은 id - 토큰으로 되살리고 다른 토큰은 거절한다", async () => {
  const old = fakeStore();
  const { tunnel_id: id, agent_token: tok } = await mk(old);
  const fresh = fakeStore(); // 저장소를 새로 붙인 상황: 터널 기록이 없다
  const reg = (store: Store, body: unknown, ip: string) =>
    createTunnel(post("/api/tunnel/v1/tunnels", { body: JSON.stringify(body), headers: { "x-forwarded-for": ip } }), store);
  const a = await reg(fresh, { tunnel_id: id, agent_token: tok }, "5.5.5.1");
  assert.strictEqual(a.status, 200);
  assert.strictEqual(((await a.json()) as { tunnel_id: string }).tunnel_id, id);
  const polled = await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, fresh);
  assert.strictEqual(polled.status, 200);
  // 같은 토큰으로 다시 등록해도 되지만 다른 토큰은 401이고 기존 소유자는 그대로다
  assert.strictEqual((await reg(fresh, { tunnel_id: id, agent_token: tok }, "5.5.5.2")).status, 200);
  const evil = `dta_${"x".repeat(43)}`;
  assert.strictEqual((await reg(fresh, { tunnel_id: id, agent_token: evil }, "5.5.5.3")).status, 401);
  assert.strictEqual((await pollTunnel(new Request("https://x.test/p", { headers: bearer(evil) }), id, 0, fresh)).status, 401);
  assert.strictEqual((await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, fresh)).status, 200);
  // 형식이 틀리면 400
  assert.strictEqual((await reg(fresh, { tunnel_id: "../x", agent_token: tok }, "5.5.5.4")).status, 400);
  assert.strictEqual((await reg(fresh, { tunnel_id: id }, "5.5.5.5")).status, 400);
});

test("P629: 터널 둘이 빈 폴만 할 때 하루 명령 수가 10000 이하", async () => {
  const base = fakeStore();
  let count = 0;
  const s = Object.fromEntries(Object.entries(base).map(([k, f]) => [k, (...a: unknown[]) => (count++, (f as (...x: unknown[]) => unknown)(...a))])) as unknown as Store;
  const { tunnel_id: id, agent_token: tok } = await mk(s);
  const rnd = Math.random;
  Math.random = () => 0.99; // 갱신 없는 일반 폴
  try {
    count = 0;
    await pollTunnel(new Request("https://x.test/p", { headers: bearer(tok) }), id, 0, s);
  } finally {
    Math.random = rnd;
  }
  const perPoll = count + 1 / 64; // 갱신 EXPIRE의 기댓값
  const perDay = 2 * (86400 / POLL_WAIT) * perPoll;
  assert.ok(perDay <= 10000, `하루 ${perDay} 명령`);
});
