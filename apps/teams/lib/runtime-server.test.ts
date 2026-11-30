import { test } from "node:test";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-rt-"));
process.env.TICKET_LOCAL = LOCAL;
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const { handleRuntime, SIGNAL_TIMEOUT_MS } = await import("./runtime-server.ts");

const ROOT = path.join(LOCAL, "proj", ".dira");
const TD = path.join(ROOT, "tickets");
mkdirSync(TD, { recursive: true });
mkdirSync(path.join(ROOT, "workers"), { recursive: true });
mkdirSync(path.join(ROOT, "personas/developer/memory"), { recursive: true });
mkdirSync(path.join(ROOT, "protocols"), { recursive: true });
writeFileSync(path.join(ROOT, "personas/developer/PROFILE.md"), "profile");
writeFileSync(path.join(ROOT, "personas/developer/memory/secret.md"), "private");
writeFileSync(path.join(ROOT, "protocols/AGENTS.md"), "proto");
writeFileSync(path.join(LOCAL, "gui-projects.json"), JSON.stringify({ projects: [{ id: "proj", name: "proj", root: ROOT }] }));
const TOKEN = "drt_" + "a".repeat(43);
mkdirSync(path.join(LOCAL, "hosting/proj"), { recursive: true });
writeFileSync(path.join(LOCAL, "hosting/proj/workers.json"), JSON.stringify({
  workers: [{ name: "Bob", slug: "bob", token_sha256: createHash("sha256").update(TOKEN).digest("hex") }],
}));

const ticket = (h: string, kind: string, extra = "") =>
  writeFileSync(path.join(TD, `${h}.md`), `---\nticket: ${h}\ntitle: t-${h}\nkind: ${kind}\npersona: developer\n${extra}---\n\n## Goal\n${h}\n`);
ticket("aaaa1111", "request");
ticket("bbbb2222", "work");

let clock = Date.parse("2026-12-01T00:00:00Z");
const deps = { now: () => clock, env: async () => ({ FOO: "bar" }), pid: process.pid };
const call = (method: string, p: string, body?: unknown, token: string | null = TOKEN) =>
  handleRuntime(
    new Request("http://x/api/runtime/v1/" + p, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    p.split("?")[0].split("/"),
    deps,
  );
const j = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

test("틀린 Bearer는 401이고 device는 404다", async () => {
  assert.strictEqual((await call("POST", "runtimes", {}, "drt_" + "b".repeat(43))).status, 401);
  assert.strictEqual((await call("POST", "runtimes", {}, null)).status, 401);
  assert.strictEqual((await call("POST", "device/code", {}, null)).status, 404);
});

let rid = "";
test("등록 후 jobs/claim은 kind work만 잡아 .wip과 owner r-를 남기고 env를 싣는다", async () => {
  rid = (await j(await call("POST", "runtimes", { machine_name: "m" }))).runtime_id;
  const r = await j(await call("POST", "jobs/claim", { runtime_id: rid, tools: ["claude"], max: 3 }));
  assert.deepStrictEqual(r.jobs.map((x: { job_id: string }) => x.job_id), ["bbbb2222"]);
  assert.deepStrictEqual(r.jobs[0].env, { FOO: "bar" });
  assert.strictEqual(r.jobs[0].persona, "developer");
  assert.ok(existsSync(path.join(TD, "bbbb2222.wip.md")));
  assert.ok(existsSync(path.join(TD, "aaaa1111.md")), "request는 그대로 열려 있다");
  assert.match(readFileSync(path.join(TD, "bbbb2222.wip.md"), "utf8"), /^owner: developer \/ r-bob-bbbb2222$/m);
  const locks = readdirSync(path.join(LOCAL, "run"));
  assert.ok(locks.some((n) => n.startsWith("r-bob-") && n.endsWith(".lock")));
  assert.strictEqual(readFileSync(path.join(LOCAL, "run", locks[0], "pid"), "utf8"), String(process.pid));
  assert.deepStrictEqual((await j(await call("POST", "jobs/claim", { max: 3 }))).jobs, []);
});

test("묶음은 memory를 빼고 sha256이 맞고, reads는 빈 목록이다", async () => {
  const r = await j(await call("GET", "personas/bundle"));
  assert.strictEqual(createHash("sha256").update(r.bundle).digest("hex"), r.sha256);
  assert.deepStrictEqual(Object.keys(JSON.parse(r.bundle).personas.developer), ["PROFILE.md"]);
  assert.strictEqual(JSON.parse((await j(await call("GET", "protocols/bundle"))).bundle).protocols["AGENTS.md"], "proto");
  assert.deepStrictEqual(await j(await call("GET", "reads")), { reads: [] });
  assert.strictEqual((await call("GET", "schema/bundle")).status, 404);
});

test("questions는 절과 awaiting - deps를 걸고 답 파일이 생기면 answers가 돌려준다", async () => {
  const q = await call("POST", "jobs/bbbb2222/questions", { stem: "bbbb2222-q1", markdown: "## 질문 1\n\n### 1. 어느 쪽?\n- (a) 하나\n" });
  assert.strictEqual(q.status, 200);
  const t = readFileSync(path.join(TD, "bbbb2222.wip.md"), "utf8");
  assert.match(t, /^awaiting: bbbb2222-q1$/m);
  assert.match(t, /^deps: bbbb2222-q1$/m);
  assert.match(t, /## 질문 1/);
  assert.deepStrictEqual((await j(await call("GET", "answers?runtime_id=" + rid))).answers, []);
  writeFileSync(path.join(TD, "bbbb2222-q1.done.md"), "---\nkind: answer\nticket: bbbb2222-q1\n---\n\n(a)\n");
  const a = (await j(await call("GET", "answers?runtime_id=" + rid))).answers;
  assert.deepStrictEqual(a, [{ job_id: "bbbb2222", stem: "bbbb2222-q1", markdown: "(a)\n" }]);
  assert.strictEqual((await call("POST", "jobs/bbbb2222/questions", { stem: "../x", markdown: "x" })).status, 400);
});

test("done은 본문과 브랜치 줄을 붙여 .done으로 바꾸고 handoff를 새 해시 티켓으로 만든다", async () => {
  const r = await call("POST", "jobs/bbbb2222/status", {
    state: "done", branch: "shared/bob/bbbb2222", body: "## 결과\n\n했다\n",
    handoffs: [{ fm: { title: "다음 일", kind: "work", persona: "qa", owner: "x", session_id: "s" }, body: "본문" }],
  });
  assert.strictEqual(r.status, 200);
  const [h] = (await j(r)).handoffs;
  assert.ok(!existsSync(path.join(TD, "bbbb2222.wip.md")));
  const done = readFileSync(path.join(TD, "bbbb2222.done.md"), "utf8");
  assert.match(done, /## 결과\n\n했다/);
  assert.match(done, /## 결과 \(공유 워커\)\n\n- 브랜치: shared\/bob\/bbbb2222/);
  const nt = readFileSync(path.join(TD, `${h}.md`), "utf8");
  assert.match(nt, new RegExp(`^ticket: ${h}$`, "m"));
  assert.match(nt, /^persona: qa$/m);
  assert.doesNotMatch(nt, /owner:|session_id:/);
  assert.ok(!readdirSync(path.join(LOCAL, "run")).some((n) => n.startsWith("r-bob-")), "쥔 티켓이 없으면 락을 지운다");
});

test("신호가 300초 끊기면 티켓이 열린 상태로 돌아오고 그 뒤 상태 보고는 410이다", async () => {
  ticket("cccc3333", "work");
  const r = await j(await call("POST", "jobs/claim", { runtime_id: rid, max: 1 }));
  const id: string = r.jobs[0].job_id; // handoff로 생긴 티켓이 먼저 잡힐 수 있다 - 어느 쪽이든 같은 검증이다
  assert.ok(existsSync(path.join(TD, id + ".wip.md")));
  assert.strictEqual((await call("POST", "runtimes/" + rid + "/heartbeat", { tools: [] })).status, 200);
  clock += SIGNAL_TIMEOUT_MS - 1000;
  assert.strictEqual((await call("POST", `jobs/${id}/events`, { events: [{ at: "t", step: "edit", command: "ls" }] })).status, 200);
  clock += 2000; // 마지막 신호 뒤 300초 초과
  const s = await call("POST", `jobs/${id}/status`, { state: "running" });
  assert.strictEqual(s.status, 410);
  assert.ok(existsSync(path.join(TD, id + ".md")) && !existsSync(path.join(TD, id + ".wip.md")));
  assert.doesNotMatch(readFileSync(path.join(TD, id + ".md"), "utf8"), /^owner:[ \t]*\S/m);
  assert.ok(existsSync(path.join(LOCAL, `hosting/proj/events/${id}.jsonl`)));
});
