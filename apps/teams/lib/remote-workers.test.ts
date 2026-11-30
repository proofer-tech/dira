import { test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";

const LOCAL = mkdtempSync(path.join(tmpdir(), "fst-rw-"));
process.env.TICKET_LOCAL = LOCAL;
process.on("exit", () => rmSync(LOCAL, { recursive: true, force: true }));
const R = await import("./remote-workers.ts");
const { t } = await import("./i18n.ts");

const KEY = "dsk_" + "a".repeat(32);
const tdir = path.join(LOCAL, "tunnel");
mkdirSync(tdir, { recursive: true });
writeFileSync(path.join(tdir, "app.json"), JSON.stringify({ public_url: "https://dira.proofer.tech/t/abc" }));
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=x", ...a], { cwd, encoding: "utf8" }).trim();

/** 가짜 B 서버: 받은 요청을 모아 두고 state를 바꿀 수 있다. */
async function fakeB() {
  const seen: { method: string; url: string; auth: string | undefined; body: unknown }[] = [];
  const st = { state: "pending" };
  const srv = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body: b ? JSON.parse(b) : null });
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") { res.statusCode = 202; res.end(JSON.stringify({ conn_id: "c0nn1" })); }
      else res.end(JSON.stringify({ state: st.state }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const link = `http://127.0.0.1:${(srv.address() as { port: number }).port}/api/share/v1`;
  return { seen, st, link, close: () => srv.close() };
}

function repoWithOrigin() {
  const base = mkdtempSync(path.join(tmpdir(), "fst-rwg-"));
  const origin = path.join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "master", origin]);
  const repo = path.join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, repo]);
  writeFileSync(path.join(repo, "a.txt"), "1\n");
  g(repo, "add", "."); g(repo, "commit", "-qm", "init"); g(repo, "push", "-q", "origin", "HEAD:master");
  process.on("exit", () => rmSync(base, { recursive: true, force: true }));
  return { repo, origin };
}

test("등록은 connect에 본문 키 여섯을 보내고 approved면 연결됨, 해시만 0600으로 남는다", async () => {
  const b = await fakeB();
  const { repo, origin } = repoWithOrigin();
  const r = await R.registerRemoteWorker("p1", repo, "내 프로젝트", "호스트PC", b.link, KEY, { tunnelDir: tdir });
  assert.deepStrictEqual(r, { ok: true, id: "c0nn1", connId: "c0nn1" });
  const post = b.seen[0];
  assert.strictEqual(post.method, "POST");
  assert.strictEqual(post.url, "/api/share/v1/connect");
  assert.strictEqual(post.auth, `Bearer ${KEY}`);
  const body = post.body as Record<string, string>;
  assert.deepStrictEqual(Object.keys(body).sort(), ["base_branch", "git_url", "host_name", "project_name", "runtime_token", "server"]);
  assert.strictEqual(body.server, "https://dira.proofer.tech/t/abc");
  assert.strictEqual(body.git_url, origin);
  assert.strictEqual(body.base_branch, "master");
  assert.match(body.runtime_token, /^drt_[A-Za-z0-9_-]{43}$/);
  const file = path.join(R.hostingDir("p1")!, "workers.json");
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(body.runtime_token)); // 평문은 어디에도 없다
  assert.strictEqual(JSON.parse(raw).workers[0].token_hash, createHash("sha256").update(body.runtime_token).digest("hex"));
  assert.strictEqual(statSync(file).mode & 0o777, 0o600);

  assert.strictEqual(await R.pollRemoteWorker("p1", "c0nn1", KEY), "pending");
  assert.deepStrictEqual(R.remoteRows("p1", []).map((x) => x.status), ["waiting"]); // 연결 대기
  b.st.state = "approved";
  assert.strictEqual(await R.pollRemoteWorker("p1", "c0nn1", KEY), "approved");
  assert.strictEqual(b.seen[b.seen.length - 1].url, "/api/share/v1/connect/c0nn1");
  // 연결 뒤 신호가 오면 idle, 쥔 티켓이 있으면 running + 마지막 단계, 300초 넘게 끊기면 lost
  const dir = R.hostingDir("p1")!;
  const recs = JSON.parse(readFileSync(file, "utf8"));
  const name = recs.workers[0].name;
  assert.strictEqual(name, "r-c0nn1");
  recs.workers[0].last_seen_at = new Date().toISOString();
  writeFileSync(file, JSON.stringify(recs));
  const held = [{ stem: "h1", hash: "h1", owner: `developer / ${name}-abcd1234` }];
  assert.deepStrictEqual(R.remoteRows("p1", [])[0].status, "idle");
  const run = R.remoteRows("p1", held, () => "pnpm test")[0];
  assert.deepStrictEqual([run.status, run.holding, run.lastStep], ["running", "h1", "pnpm test"]);
  assert.strictEqual(R.remoteRows("p1", [], undefined, Date.now() + 301_000)[0].status, "lost");
  assert.ok(existsSync(dir));
  b.close();
});

test("잘못된 링크 - 키 - 터널 미기동 - 거절은 항목을 남기지 않는다", async () => {
  const { repo } = repoWithOrigin();
  assert.deepStrictEqual(await R.registerRemoteWorker("p2", repo, "n", "h", "ftp://x", KEY, { tunnelDir: tdir }), { ok: false, error: "bad_link" });
  assert.deepStrictEqual(await R.registerRemoteWorker("p2", repo, "n", "h", "https://x.y/z", "nope", { tunnelDir: tdir }), { ok: false, error: "bad_key" });
  assert.deepStrictEqual(await R.registerRemoteWorker("../x", repo, "n", "h", "https://x.y/z", KEY, { tunnelDir: tdir }), { ok: false, error: "bad_project" });
  let started = 0;
  const none = path.join(LOCAL, "none");
  assert.deepStrictEqual(await R.registerRemoteWorker("p2", repo, "n", "h", "https://x.y/z", KEY, { tunnelDir: none, startTunnel: () => started++ }), { ok: false, error: "tunnel_starting" });
  assert.strictEqual(started, 1);
  const rej = await R.registerRemoteWorker("p2", repo, "n", "h", "https://x.y/z", KEY, { tunnelDir: tdir, fetch: (async () => new Response("", { status: 401 })) as typeof fetch });
  assert.deepStrictEqual(rej, { ok: false, error: "rejected", detail: "401" });
  assert.deepStrictEqual(R.readWorkerRecs(R.hostingDir("p2")!), []);
});

test("해제 뒤 그 토큰의 workers.json 항목이 없고 쥔 티켓은 unassign된다", async () => {
  const b = await fakeB();
  const { repo } = repoWithOrigin();
  await R.registerRemoteWorker("p3", repo, "n", "h", b.link, KEY, { tunnelDir: tdir });
  const dir = R.hostingDir("p3")!;
  const hash = R.readWorkerRecs(dir)[0].token_hash;
  const un: string[] = [];
  const wip = [{ stem: "h9", hash: "h9", owner: "developer / r-c0nn1-12345678" }, { stem: "h8", hash: "h8", owner: "developer / w1-aaaaaaaa" }];
  assert.strictEqual(await R.releaseRemoteWorker("p3", "c0nn1", wip, async (s) => { un.push(s); }), true);
  assert.ok(!R.readWorkerRecs(dir).some((w) => w.token_hash === hash));
  assert.deepStrictEqual(un, ["h9"]);
  assert.strictEqual(await R.releaseRemoteWorker("p3", "c0nn1", wip, async () => {}), false);
  b.close();
});

test("병합: 충돌 없는 브랜치는 병합 커밋, 충돌 브랜치는 병합 전과 같게 두고 conflict", async () => {
  const { repo, origin } = repoWithOrigin();
  const other = path.join(path.dirname(repo), "other");
  execFileSync("git", ["clone", "-q", origin, other]);
  g(other, "checkout", "-qb", "shared/w/clean"); writeFileSync(path.join(other, "b.txt"), "b\n");
  g(other, "add", "."); g(other, "commit", "-qm", "b"); g(other, "push", "-q", "origin", "shared/w/clean");
  g(other, "checkout", "-q", "master"); g(other, "checkout", "-qb", "shared/w/bad"); writeFileSync(path.join(other, "a.txt"), "theirs\n");
  g(other, "add", "."); g(other, "commit", "-qm", "t"); g(other, "push", "-q", "origin", "shared/w/bad");
  // 호스트가 같은 파일을 다르게 고쳐 둔다
  writeFileSync(path.join(repo, "a.txt"), "ours\n"); g(repo, "commit", "-qam", "o");

  assert.deepStrictEqual(await R.mergeBranch("p4", repo, "--upload-pack=x"), { ok: false, error: "bad_branch" });
  assert.deepStrictEqual(await R.mergeBranch("p4", repo, "shared/../x"), { ok: false, error: "bad_branch" });

  assert.deepStrictEqual(await R.mergeBranch("p4", repo, "shared/w/clean"), { ok: true });
  assert.strictEqual(g(repo, "log", "-1", "--format=%p").split(" ").length, 2); // 병합 커밋
  const before = g(repo, "rev-parse", "HEAD");
  assert.deepStrictEqual(await R.mergeBranch("p4", repo, "shared/w/bad"), { ok: false, error: "conflict" });
  assert.strictEqual(g(repo, "rev-parse", "HEAD"), before);
  assert.strictEqual(g(repo, "status", "--porcelain"), "");
  assert.strictEqual(readFileSync(path.join(repo, "a.txt"), "utf8"), "ours\n");
  assert.ok(!existsSync(path.join(repo, ".git", "MERGE_HEAD")));

  // 병합 대기 목록: 병합한 것은 빠진다
  const done = [
    { hash: "d1", body: "## 결과 (공유 워커)\n- branch: shared/w/clean\n" },
    { hash: "d2", body: "## 결과 (공유 워커)\nbranch: shared/w/bad\n" },
    { hash: "d3", body: "## 결과\nshared/x/y 는 공유 워커 결과가 아니다" },
  ];
  assert.deepStrictEqual(R.pendingMerges("p4", done), [{ branch: "shared/w/bad", ticket: "d2" }]);

  writeFileSync(path.join(repo, "a.txt"), "dirty\n");
  assert.deepStrictEqual(await R.mergeBranch("p4", repo, "shared/w/clean"), { ok: false, error: "dirty" });
});

test("창 - 행 - 버튼 글자가 ko-en 둘 다 있다", () => {
  const keys = ["remoteWorker.open", "remoteWorker.title", "remoteWorker.link", "remoteWorker.key", "remoteWorker.warning", "remoteWorker.submit",
    "remoteWorker.badge", "remoteWorker.status.waiting", "remoteWorker.status.idle", "remoteWorker.status.running", "remoteWorker.status.lost",
    "remoteWorker.release", "remoteWorker.merge.title", "remoteWorker.merge.button", "remoteWorker.merge.conflict", "remoteWorker.merge.ticket",
    "remoteWorker.merge.empty", "remoteWorker.err.tunnel_starting", "remoteWorker.err.rejected", "remoteWorker.pending", "remoteWorker.denied", "remoteWorker.err.no_git_origin", "remoteWorker.err.bad_link", "remoteWorker.err.bad_key", "remoteWorker.err.git", "remoteWorker.merge.dirty", "remoteWorker.lastStep"];
  for (const k of keys) for (const l of ["ko", "en"] as const) {
    const v = t(l, k);
    assert.ok(v && v !== k, `${l} ${k}`);
  }
  assert.strictEqual(t("ko", "remoteWorker.warning"), "이 워커의 주인은 이 프로젝트의 티켓 본문 - 페르소나 - 프로토콜과 환경변수 값을 보게 되고, 결과는 git 브랜치로 돌아옵니다.");
  assert.strictEqual(t("en", "remoteWorker.warning"), "The owner of this worker will see this project's tickets, personas, protocols and environment variable values. Results come back as git branches.");
});
