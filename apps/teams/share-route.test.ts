import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-share-route-"));
process.env.TICKET_LOCAL = LOCAL;
process.env.DIRA_TUNNEL_PY = "/nonexistent/tunnel.py"; // 터널을 진짜로 띄우지 않는다
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const S = await import("./lib/share.ts");
const C = await import("./app/api/share/v1/connect/route.ts");
const G = await import("./app/api/share/v1/connect/[connId]/route.ts");

const body = {
  host_name: "Hoon", project_name: "dira", server: "https://dira.proofer.tech/t/abc123",
  runtime_token: "drt_" + "A".repeat(43), git_url: "git@github.com:x/y.git", base_branch: "master",
};
const post = (key: string, b: unknown = body) =>
  C.POST(new Request("http://x/api/share/v1/connect", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(b) }));
const get = (key: string, id: string) =>
  G.GET(new Request(`http://x/api/share/v1/connect/${id}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ connId: id }) });

test("connect: 맞는 키 202, 같은 키 두 번째 401, 24시간 지난 키 401, 본문이 틀리면 400", async () => {
  const { key } = S.createShareKey({ name: "mac", tool: "claude", slots: 1 })!;
  const a = await post(key);
  assert.strictEqual(a.status, 202);
  const { conn_id } = await a.json();
  assert.ok(conn_id);
  assert.strictEqual((await post(key)).status, 401);

  const old = S.createShareKey({ name: "old", tool: "claude", slots: 1 }, S.shareDir(), Date.now() - S.KEY_TTL_MS - 1000)!;
  assert.strictEqual((await post(old.key)).status, 401);

  const k3 = S.createShareKey({ name: "k3", tool: "claude", slots: 1 })!;
  assert.strictEqual((await post(k3.key, { ...body, git_url: "--x" })).status, 400);
  assert.strictEqual((await post("dsk_" + "q".repeat(40))).status, 401);

  const g = await get(key, conn_id); // 쓰인 키도 조회는 받는다
  assert.strictEqual(g.status, 200);
  assert.deepStrictEqual(await g.json(), { state: "pending" });
  assert.strictEqual((await get(k3.key, conn_id)).status, 401); // 다른 연결의 키는 못 본다
});
