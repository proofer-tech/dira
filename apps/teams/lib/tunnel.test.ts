import { test } from "node:test";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-tunnel-"));
process.env.TICKET_LOCAL = LOCAL;
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const T = await import("./tunnel.ts");

const dir = path.join(LOCAL, "tunnel");
const put = (rel: string, body: unknown) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), typeof body === "string" ? body : JSON.stringify(body));
};

test("pending 파일이 확인 문자와 함께 카드로 뜨고 승인이 decision을 원자 교체로 쓴다", () => {
  const now = Date.now();
  put("pending/abc123.json", {
    client_id: "c1", client_name: "Claude", redirect_uri: "https://claude.ai/api/mcp/auth_callback", code: "X",
    confirm: "K7Q2", created_at: new Date(now).toISOString(),
  });
  const cards = T.listPending(dir, now);
  assert.deepStrictEqual(cards.map((c) => [c.id, c.clientName, c.host, c.confirm]), [["abc123", "Claude", "claude.ai", "K7Q2"]]);

  assert.strictEqual(T.decidePending("abc123", "approve", dir), true);
  const rec = JSON.parse(readFileSync(path.join(dir, "pending/abc123.json"), "utf8"));
  assert.strictEqual(rec.decision, "approve");
  assert.strictEqual(rec.code, "X"); // 나머지 칸은 그대로다
  assert.strictEqual(statSync(path.join(dir, "pending/abc123.json")).mode & 0o777, 0o600);
  assert.deepStrictEqual(readdirSync(path.join(dir, "pending")), ["abc123.json"]); // 임시 파일이 안 남는다
  assert.strictEqual(T.decidePending("abc123", "deny", dir), false); // 이미 결정된 것
  assert.deepStrictEqual(T.listPending(dir, now), []);
});

test("만료된 요청은 카드가 아니다 - 경로 탈출 id는 거부한다", () => {
  const now = Date.now();
  put("pending/old1.json", { client_id: "c", created_at: new Date(now - 6 * 60 * 1000).toISOString() });
  assert.deepStrictEqual(T.listPending(dir, now), []);
  assert.strictEqual(T.decidePending("../oauth", "approve", dir), false);
  assert.strictEqual(T.decidePending("a/b", "approve", dir), false);
});

test("연결 끊기가 그 grant만 지운다", () => {
  put("oauth.json", {
    clients: [{ client_id: "c1", client_name: "Claude" }],
    grants: [
      { grant_id: "g1", client_id: "c1", created_at: "t1", last_used_at: "t2" },
      { grant_id: "g2", client_id: "c1", created_at: "t3", last_used_at: "t4" },
    ],
  });
  assert.deepStrictEqual(T.listGrants(dir).map((g) => [g.grantId, g.clientName]), [["g1", "Claude"], ["g2", "Claude"]]);
  assert.strictEqual(T.revokeGrant("g1", dir), true);
  assert.deepStrictEqual(T.listGrants(dir).map((g) => g.grantId), ["g2"]);
  assert.strictEqual(JSON.parse(readFileSync(path.join(dir, "oauth.json"), "utf8")).clients.length, 1);
  assert.strictEqual(T.revokeGrant("g1", dir), false);
});

test("정적 토큰과 사전 등록 시크릿은 반환값으로 한 번만 나오고 파일에는 해시만 남는다", () => {
  const token = T.createStaticToken(dir);
  const file = path.join(dir, "static-token");
  assert.strictEqual(readFileSync(file, "utf8"), createHash("sha256").update(token).digest("hex"));
  assert.ok(!readFileSync(file, "utf8").includes(token));
  assert.strictEqual(statSync(file).mode & 0o777, 0o600);

  const pre = T.createPrereg("내 도구", dir)!;
  const raw = readFileSync(path.join(dir, "oauth.json"), "utf8");
  assert.ok(!raw.includes(pre.secret));
  const c = JSON.parse(raw).clients.find((x: { client_id: string }) => x.client_id === pre.clientId);
  assert.strictEqual(c.secret_hash, createHash("sha256").update(pre.secret).digest("hex"));
  assert.strictEqual(c.kind, "preregistered");
  assert.strictEqual(JSON.parse(raw).grants.length, 1); // 기존 grant를 안 건드린다
  assert.strictEqual(T.createPrereg("  ", dir), null);
});

test("켬 표시는 mcp.json의 존재고 공개 MCP URL은 public_url + /mcp다", () => {
  const empty = path.join(LOCAL, "none");
  assert.deepStrictEqual(T.readRemote(empty, []), { on: false, mcpUrl: null, staticToken: false, processes: [] });
  put("mcp.json", { tunnel_id: "t", agent_token: "a", public_url: "https://dira.im/t/abcd", target: "x" });
  const r = T.readRemote(dir, []);
  assert.strictEqual(r.on, true);
  assert.strictEqual(r.mcpUrl, "https://dira.im/t/abcd/mcp");
  assert.strictEqual(r.staticToken, true);
  assert.strictEqual(T.claudeCodeCommand(r.mcpUrl!), "claude mcp add --transport http dira https://dira.im/t/abcd/mcp");
});

test("ko-en: 외부 접속 글자 전부가 영어판에 있고 영어로 나온다", async () => {
  const { ko, en, t } = await import("./i18n.ts");
  const keys = Object.keys(ko).filter((k) => /^(settings\.mcp\.(remote|approve|apps|prereg)\.|notify\.mcp\.)/.test(k));
  assert.ok(keys.length >= 25);
  for (const k of keys) {
    assert.ok(en[k], `${k} 영어 없음`);
    if (!["settings.mcp.prereg.clientId", "settings.mcp.remote.claudeCode"].includes(k)) assert.notStrictEqual(en[k], ko[k], `${k} 가 한국어 그대로`);
  }
  assert.strictEqual(t("en", "settings.mcp.remote.label"), "Remote access");
  assert.strictEqual(t("ko", "settings.mcp.remote.label"), "외부 접속");
});

test("P591: writeAppJson이 PORT와 pid를 0600 run/app.json에 쓴다", () => {
  process.env.PORT = "7444";
  T.writeAppJson();
  const f = path.join(LOCAL, "run", "app.json");
  const j = JSON.parse(readFileSync(f, "utf8"));
  assert.equal(j.port, 7444);
  assert.equal(j.pid, process.pid);
  assert.equal(statSync(f).mode & 0o777, 0o600);
});

test("P591: startTunnel(app)이 자식 환경에 DIRA_APP_PORT를 넣는다", async () => {
  process.env.PORT = "7555";
  const fake = path.join(LOCAL, "eng");
  mkdirSync(fake, { recursive: true });
  const out = path.join(LOCAL, "env-out");
  writeFileSync(path.join(fake, "tunnel.py"), `import os\nopen(${JSON.stringify(out)},"w").write(os.environ.get("DIRA_APP_PORT",""))\n`);
  const prev = process.env.DIRA_TUNNEL_PY;
  process.env.DIRA_TUNNEL_PY = path.join(fake, "tunnel.py");
  try {
    assert.equal(T.startTunnel("app"), true);
    for (let i = 0; i < 50 && !readdirSync(LOCAL).includes("env-out"); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(readFileSync(out, "utf8"), "7555");
  } finally {
    if (prev === undefined) delete process.env.DIRA_TUNNEL_PY; else process.env.DIRA_TUNNEL_PY = prev;
  }
});

test("P605-4: ema_setup 승인 파일은 kind로 구별되고 승인은 지금 MCP 카드처럼 decision을 쓴다", () => {
  const now = Date.now();
  put("pending/ema001.json", { kind: "ema_setup", client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata", client_name: "Claude", redirect_uri: "https://claude.ai/api/mcp/auth_callback", confirm: "ZZ99", created_at: new Date(now).toISOString() });
  const c = T.listPending(dir, now).find((x) => x.id === "ema001");
  assert.deepStrictEqual([c?.kind, c?.confirm], ["ema_setup", "ZZ99"]);
  assert.strictEqual(T.decidePending("ema001", "approve", dir), true);
  assert.strictEqual(JSON.parse(readFileSync(path.join(dir, "pending/ema001.json"), "utf8")).decision, "approve");
});

test("P605-4: ema.json 읽기 - 쓰기는 0600이고 다른 칸을 유지하며 정규식 밖 발급자는 거절한다", () => {
  const f = path.join(dir, "ema.json");
  assert.deepStrictEqual(T.readEma(dir), { issuer: "", emails: [] });
  assert.strictEqual(T.setEmaIssuer("https://evil.example/issuers/abc", dir), false);
  assert.strictEqual(T.setEmaIssuer("https://identity.anthropic.com/issuers/a/b", dir), false);
  put("ema.json", { issuer: "", emails: [], set_at: "", extra: 1 });
  assert.strictEqual(T.setEmaIssuer("https://identity.anthropic.com/issuers/abc_1", dir), true);
  assert.strictEqual(T.addEmaEmail(" A@Example.com ", dir), true);
  assert.strictEqual(T.addEmaEmail("a@example.com", dir), true); // 중복 무시
  assert.strictEqual(T.addEmaEmail("not-an-email", dir), false);
  let j = JSON.parse(readFileSync(f, "utf8"));
  assert.deepStrictEqual([j.issuer, j.emails, j.extra], ["https://identity.anthropic.com/issuers/abc_1", ["a@example.com"], 1]);
  assert.ok(j.set_at);
  assert.strictEqual(statSync(f).mode & 0o777, 0o600);
  assert.strictEqual(T.removeEmaEmail("A@example.com", dir), true);
  assert.strictEqual(T.removeEmaEmail("a@example.com", dir), false);
  assert.strictEqual(T.setEmaIssuer("", dir), true);
  j = JSON.parse(readFileSync(f, "utf8"));
  assert.deepStrictEqual([j.issuer, j.emails], ["", []]);
});

test("P614: ps 파서는 tunnel.py mcp만 같은 이름으로 센다", () => {
  const ps = [
    "  2825 Thu Dec  3 11:30:35 2026     python3 /a/tunnel.py mcp",
    "52534 Tue Dec  1 10:51:47 2026     /x/Python bin/engines/tunnel.py mcp",
    "  100 Tue Dec  1 10:51:47 2026     python3 /a/tunnel.py app",
    "  101 Tue Dec  1 10:51:47 2026     python3 /a/tunnel.py status",
    "  102 Tue Dec  1 10:51:47 2026     python3 /a/tunnel.py down mcp",
    "  103 Tue Dec  1 10:51:47 2026     grep tunnel.py mcp",
  ].join("\n");
  const r = T.parseTunnelProcs(ps, "mcp");
  assert.deepStrictEqual(r.map((p) => p.pid), [2825, 52534]);
  assert.strictEqual(r[1].startedAt, "2026-12-01T10:51:47");
  assert.strictEqual(r[0].startedAt, "2026-12-03T11:30:35");
  assert.deepStrictEqual(T.parseTunnelProcs(ps, "app").map((p) => p.pid), [100]);
  assert.strictEqual(T.readRemote(path.join(LOCAL, "none"), r).processes.length, 2);
});
