/** 해시 → 경로 조회(`findTicket`)와 상태 전이(`unassign`).
 *
 *  조회는 `tickets.py find`의 미러가 답한다(38b11db5 — 스폰이 요청마다 160~360ms였다). 그래서
 *  여기서 볼 것은 **판정이 엔진과 같은가**다: 경로를 조립하면 통과할 수 없는 케이스(접미사 붙은
 *  이름·`re-` 폴백·형식 밖 해시·`ticket:`이 파일명과 갈린 티켓)를 고른다.
 *  find_any 자체의 패리티(엔진 출력과 줄 단위 대조)는 `queue.test.ts`가 고정한다. */
import { describe, test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { discardGateDirty, findTicket, openLinkBrowser, preempt, releaseLinkBrowser, runWorker, unassign } from "./engine.ts";
import { listTickets, type Suffixes } from "./queue.ts";
import { commonSourceLine } from "./workers.ts";
import { scaffold } from "./scaffold.ts";

const DEFAULT: Suffixes = { inProgress: ".wip", done: ".done" };
const KO: Suffixes = { inProgress: "-진행중", done: "-완료" };

// 락·토큰은 머신 로컬로 간다. 테스트가 사람의 ~/.config를 건드리지 않게 한 곳으로 돌려둔다.
// 동시 실행(아래 describe)에서 테스트마다 env를 덮어쓰면 서로의 값을 밟으므로 파일당 한 번만 정한다.
const localDir = mkdtempSync(path.join(tmpdir(), "fst-eng-local-"));
process.on("exit", () => rmSync(localDir, { recursive: true, force: true }));
process.env.TICKET_LOCAL = localDir;
// discard 테스트의 scaffold가 `dira_apm.py install`(파이썬 하위 프로세스, 부하에서 수십 초)을 부른다.
// 이 파일은 push.sh만 보므로 성공만 하는 가짜 apm으로 돌린다(scaffold.test.ts가 쓰는 DIRA_APM_BIN).
const fakeApmDir = mkdtempSync(path.join(tmpdir(), "fst-eng-apm-"));
process.on("exit", () => rmSync(fakeApmDir, { recursive: true, force: true }));
writeFileSync(path.join(fakeApmDir, "apm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
process.env.DIRA_APM_BIN = path.join(fakeApmDir, "apm");

const root = mkdtempSync(path.join(tmpdir(), "fst-eng-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
mkdirSync(path.join(root, "tickets"));
const put = (name: string, fm = "") =>
  writeFileSync(path.join(root, "tickets", name), `---\ntitle: t\n${fm}---\n`);
put("aaaa1111.md");
put("bbbb2222.wip.md");
put("re-cccc3333.md");
put("dddd4444-완료.md");
// 해시 ≠ 파일명 stem. `Ticket.hash`는 frontmatter 우선이라 보드가 URL에 싣는 건 이 값이다
put("한글파일명.md", "ticket: hangul-nfc\n");
put("한글파일명NFD.wip.md".normalize("NFD"), "ticket: hangul-nfd\n");
put("순수한글.md"); // `ticket:` 없음 → 해시 = stem. 엔진이 디스패치하는 티켓이다
put("물고있는한글.wip.md".normalize("NFD")); // `ticket:` 없는 .wip → 해시에 접미사가 들어간다

// P643-2: 서로 상태를 공유하지 않는 테스트(각자 임시 큐)라 동시에 돈다. 느린 것은 tick.sh 하위 프로세스다.
describe("engine", { concurrency: true }, () => {
test("findTicket — 접미사·`re-` 폴백을 엔진과 같이 판정한다", async () => {
  const t = (n: string) => path.join(root, "tickets", n);
  assert.strictEqual(await findTicket(root, "aaaa1111", DEFAULT), t("aaaa1111.md"));
  assert.strictEqual(await findTicket(root, "bbbb2222", DEFAULT), t("bbbb2222.wip.md"));
  assert.strictEqual(await findTicket(root, "cccc3333", DEFAULT), t("re-cccc3333.md"));
  assert.strictEqual(await findTicket(root, "zzzz9999", DEFAULT), null); // 없는 해시 = 404
  // 접미사는 프로젝트별이다: 기본 접미사로는 `-완료`가 이름의 일부라 안 맞고, 한글 접미사로는 맞는다
  assert.strictEqual(await findTicket(root, "dddd4444", DEFAULT), null);
  assert.strictEqual(await findTicket(root, "dddd4444", KO), t("dddd4444-완료.md"));
});

/** a606dd0e — 보드는 `Ticket.hash`(frontmatter 우선)로 링크를 걸고 조회는 stem으로 했다.
 *  둘이 갈리는 티켓은 화면이 링크한 URL이 404였다. 여기서 판정을 고정한다:
 *  **보드가 URL에 실을 수 있는 값은 전부 파일로 해석된다.** */
test("findTicket — 해시가 파일명 stem과 갈려도 찾는다", async () => {
  const t = (n: string) => path.join(root, "tickets", n);
  const listed = await listTickets(root, DEFAULT);
  const hashOf = (stem: string) =>
    listed.find((x) => path.basename(x.path).normalize("NFC").startsWith(stem))!.hash;

  // frontmatter 해시 — stem으로는 안 맞는다. 이게 보드가 그렸던 404다
  assert.strictEqual(hashOf("한글파일명."), "hangul-nfc");
  assert.strictEqual(await findTicket(root, "hangul-nfc", DEFAULT), t("한글파일명.md"));
  // NFD로 저장된 파일도 같다. 반환은 파일시스템 원본 표기여서 NFC 비교로 확인한다
  assert.strictEqual(hashOf("한글파일명NFD"), "hangul-nfd");
  const nfd = await findTicket(root, "hangul-nfd", DEFAULT);
  assert.strictEqual(nfd?.normalize("NFC"), t("한글파일명NFD.wip.md").normalize("NFC"));
  // `ticket:` 없는 한글 파일명 = 엔진이 디스패치하는 티켓. 해시 = stem이라 폴백 없이 맞는다
  assert.strictEqual(hashOf("순수한글"), "순수한글");
  assert.strictEqual(await findTicket(root, "순수한글", DEFAULT), t("순수한글.md"));
  // `ticket:` 없는 `.wip` 티켓은 해시에 접미사가 들어간다(`ticket_hash`가 stem을 그대로 쓴다).
  // 옛 규칙 `^[a-z0-9-]{4,40}$`은 `.`도 걸렀다 — 이 해시로는 URL을 만들 수 없었다.
  const wip = "물고있는한글.wip";
  assert.strictEqual(hashOf("물고있는한글"), wip);
  const got = await findTicket(root, wip, DEFAULT);
  assert.strictEqual(got?.normalize("NFC"), t("물고있는한글.wip.md").normalize("NFC"));
  // 반대 방향은 열리지 않는다: 없는 frontmatter 해시는 여전히 404다
  assert.strictEqual(await findTicket(root, "hangul-nope", DEFAULT), null);
});

test("findTicket — 경로가 될 수 있는 해시는 큐를 보지도 않는다", async () => {
  for (const bad of ["../../etc/passwd", "a/b", "..", ".hidden", "a\0b", ""]) {
    assert.strictEqual(await findTicket(root, bad, DEFAULT), null, JSON.stringify(bad));
  }
  // 형식은 통과하지만 큐에 없는 이름 = 404 (판정은 파일 목록이 한다)
  for (const miss of ["AAAA1111", "ab", "한글티켓"]) {
    assert.strictEqual(await findTicket(root, miss, DEFAULT), null, miss);
  }
});

// ── 할당 해제 ───────────────────────────────────────────────────────────────
// 상태 전이는 TS로 다시 구현하지 않는다(제약 2). 그래서 여기서 볼 것은 **진짜 워커 스크립트가
// 돌았는가**다: session_id가 비고 진행중 접미사가 떨어졌으면 tick.sh가 한 일이다.

const TICK = fileURLToPath(new URL("../../../tick.sh", import.meta.url));

/** 워커 하나짜리 티켓 루트. 워커는 tick.sh를 source하는 두 줄이 전부다(worker.sh.example). */
function scratch(workers: string[]) {
  const r = mkdtempSync(path.join(tmpdir(), "fst-una-"));
  process.on("exit", () => rmSync(r, { recursive: true, force: true }));
  mkdirSync(path.join(r, "tickets"));
  mkdirSync(path.join(r, "workers"));
  for (const w of workers) {
    writeFileSync(path.join(r, "workers", `${w}.sh`), `#!/bin/bash\n. "${TICK}"\n`, { mode: 0o755 });
  }
  return r;
}

test("unassign — 워커 스크립트가 session_id를 비우고 진행중 접미사를 뗀다", async () => {
  const r = scratch(["w1"]);
  const wip = path.join(r, "tickets", "eeee5555.wip.md");
  writeFileSync(
    wip,
    "---\nticket: eeee5555\ntitle: 잡힌 티켓\nsession_id: sess-1\nowner: developer / w1\n---\n본문\n",
  );

  const run = await unassign(r, "eeee5555");
  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(run.worker, "w1"); // 화면이 `w1.sh unassign <해시>`라고 적는 근거
  assert.match(run.output, /할당 해제: eeee5555/);

  assert.strictEqual(existsSync(wip), false); // 진행중 접미사가 떨어졌다
  const back = path.join(r, "tickets", "eeee5555.md");
  assert.match(readFileSync(back, "utf8"), /^session_id:\s*$/m); // 비었다
});

test("unassign — 워커 0개면 부를 스크립트가 없다(화면은 이 사유로 비활성화한다)", async () => {
  const r = scratch([]);
  writeFileSync(path.join(r, "tickets", "ffff6666.wip.md"), "---\nticket: ffff6666\n---\n");
  const run = await unassign(r, "ffff6666");
  assert.strictEqual(run.ok, false);
  assert.strictEqual(run.worker, null);
  assert.match(run.output, /워커가 없습니다/);
  // 형식 밖 해시는 스크립트를 부르지도 않는다
  assert.strictEqual((await unassign(scratch(["w1"]), "../../x")).ok, false);
});

// ── 선점 ───────────────────────────────────────────────────────────────────
// `preempt <해시> [--dryrun]`은 엔진 계약(`3acc1a56`)이 아직 안 들어와 있다(DESIGN.md §1-5
// 갈래 C, 이 티켓의 착수 근거) — 그래서 `unassign`처럼 real tick.sh를 물지 않고 스텁 워커
// 스크립트로 **인자 전달과 워커 선택**만 고정한다. 판정 자체(피해자 셋)는 엔진 쪽 테스트다.

function preemptStub(r: string, name: string, out: string) {
  writeFileSync(
    path.join(r, "workers", `${name}.sh`),
    `#!/bin/sh\necho "$@" >> "$(dirname "$0")/../ran.txt"\nprintf '%s' ${JSON.stringify(out)}\n`,
    { mode: 0o755 },
  );
}

test("preempt — dryrun이면 `preempt <해시> --dryrun`을, 아니면 `preempt <해시>`를 부른다", async () => {
  const r = scratch([]);
  preemptStub(r, "w1", "victim1234 - 제목 - w1");

  const dry = await preempt(r, "abcd1234", true);
  assert.strictEqual(dry.ok, true, dry.output);
  assert.strictEqual(dry.worker, "w1");
  assert.strictEqual(dry.output, "victim1234 - 제목 - w1");
  assert.strictEqual(readFileSync(path.join(r, "ran.txt"), "utf8").trim(), "preempt abcd1234 --dryrun");

  rmSync(path.join(r, "ran.txt"));
  const real = await preempt(r, "abcd1234", false);
  assert.strictEqual(real.ok, true, real.output);
  assert.strictEqual(readFileSync(path.join(r, "ran.txt"), "utf8").trim(), "preempt abcd1234");
});

test("preempt — 워커 0개면 부를 스크립트가 없고, 형식 밖 해시는 스크립트를 부르지도 않는다", async () => {
  const r = scratch([]);
  const run = await preempt(r, "abcd1234", true);
  assert.strictEqual(run.ok, false);
  assert.strictEqual(run.worker, null);
  assert.match(run.output, /워커가 없습니다/);

  const r2 = scratch(["w1"]);
  preemptStub(r2, "w1", "안 불려야 한다");
  assert.strictEqual((await preempt(r2, "../../x", true)).ok, false);
  assert.strictEqual(existsSync(path.join(r2, "ran.txt")), false);
});

/** §2-5 — 산 세션은 종료 코드 `3`으로 거부되고, `--force`면 그 세션을 끊고 풀린다.
 *
 *  **판정은 코드다. 거부 문구가 아니다**: 화면이 문구를 정규식으로 읽으면 문구를 고치는 순간
 *  확인 다이얼로그가 조용히 사라진다. 그래서 여기서 고정하는 것은 `run.code === 3` 하나다.
 *
 *  산 pid는 진짜로 만든다(`sleep`) — `ps`가 답해야 `tick.sh`의 생존 판정이 돈다. 조상 사슬
 *  면제에는 안 걸린다: 이 자식은 워커 스크립트의 **형제**지 조상이 아니다(주인 세션이 자기 손으로
 *  푸는 경로만 면제다). 부모 `tick.sh`가 없는 손 클레임 모양이라 푸는 것은 강제 경로 자신이다.
 *
 *  **16초쯤 걸린다** — 강제 경로가 부모의 release를 15초까지 기다린 뒤 자기가 푼다(`tick.sh:136`).
 *  줄일 방법은 엔진의 유예를 건드리는 것뿐인데 그건 읽기 전용이고, 그 기다림 자체가 이 경로다. */
// ── discardGateDirty (DESIGN.md §0-10 §전부 잔해일 때만 버튼 하나가 뜬다 결정 4, 요구 `cd1673fd`) ──

test("discardGateDirty — `bash <root>/push.sh discard` 한 번을 부르고 결과를 그대로 돌려준다", async () => {
  const r = mkdtempSync(path.join(tmpdir(), "fst-discard-"));
  process.on("exit", () => rmSync(r, { recursive: true, force: true }));
  writeFileSync(
    path.join(r, "push.sh"),
    `#!/bin/sh\necho "$@" >> "${path.join(r, "ran.txt")}"\nprintf 'discarded'\n`,
    { mode: 0o755 },
  );
  const run = await discardGateDirty(r);
  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(run.output, "discarded");
  assert.strictEqual(readFileSync(path.join(r, "ran.txt"), "utf8").trim(), "discard");
});

test("discardGateDirty — push.sh가 0이 아닌 코드로 끝나면 실패로 옮긴다(사람 편집이 섞였을 때)", async () => {
  const r = mkdtempSync(path.join(tmpdir(), "fst-discard-fail-"));
  process.on("exit", () => rmSync(r, { recursive: true, force: true }));
  writeFileSync(path.join(r, "push.sh"), `#!/bin/sh\necho "사람 편집이 섞여 있습니다" >&2\nexit 1\n`, {
    mode: 0o755,
  });
  const run = await discardGateDirty(r);
  assert.strictEqual(run.ok, false);
  assert.strictEqual(run.code, 1);
  assert.match(run.output, /사람 편집이 섞여 있습니다/);
});

// P354-5 QA — 서버 프로세스의 cwd가 등록된 프로젝트와 무관한 레포에 있어도 `root`가 가리키는
// 받는 트리에서 discard가 돌아야 한다(가짜 스텁이 아니라 진짜 `push.sh`를 문다 — 스텁은 cwd
// 불일치를 못 잡는다는 것이 이 결함의 근본 원인이었다).
test("discardGateDirty — 서버 cwd가 딴 레포여도 `root`가 가리키는 받는 트리에서 discard가 돈다", async () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const initRepo = (dir: string, branch: string) => {
    git(dir, "init", "-q", "-b", branch);
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
  };

  const project = mkdtempSync(path.join(tmpdir(), "fst-discard-recv-"));
  const other = mkdtempSync(path.join(tmpdir(), "fst-discard-other-"));
  process.on("exit", () => {
    rmSync(project, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  initRepo(project, "main");
  writeFileSync(path.join(project, "foo.txt"), "A\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "c1"); // foo.txt=A가 역사에 있다
  writeFileSync(path.join(project, "foo.txt"), "B\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "c2"); // HEAD는 B
  writeFileSync(path.join(project, "foo.txt"), "A\n"); // 워킹트리만 도로 A — 잔해(과거 커밋과 blob 일치)

  initRepo(other, "main"); // 무관한 레포. 딴 방식으로 더럽혀 discard가 안 건드렸는지 잰다
  writeFileSync(path.join(other, "bar.txt"), "무관\n");
  git(other, "add", "-A");
  git(other, "commit", "-qm", "c1");
  writeFileSync(path.join(other, "bar.txt"), "더러움\n");

  const made = await scaffold(project, { branch: "main" });

  const cwdBefore = process.cwd();
  process.chdir(other); // 서버 프로세스가 등록된 프로젝트와 무관한 레포에 떠 있는 상황을 흉내
  let run: Awaited<ReturnType<typeof discardGateDirty>>;
  try {
    run = await discardGateDirty(made.root);
  } finally {
    process.chdir(cwdBefore);
  }

  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(git(project, "status", "--porcelain", "-uno").trim(), ""); // project 쪽 잔해가 버려졌다
  assert.strictEqual(git(project, "show", "HEAD:foo.txt"), "B\n"); // 되돌아간 게 아니라 버려진 것
  assert.strictEqual(readFileSync(path.join(other, "bar.txt"), "utf8"), "더러움\n"); // other는 안 건드렸다
});

// ── openLinkBrowser · releaseLinkBrowser (DESIGN.md §11-15 결정 1 · 4, 요구 `69b74fed`) ──

test("openLinkBrowser — browse.sh c0ffee00 goto <url>을 DIRA_SESSION_KIND=home으로 부른다", async () => {
  const r = mkdtempSync(path.join(tmpdir(), "fst-link-open-"));
  process.on("exit", () => rmSync(r, { recursive: true, force: true }));
  writeFileSync(
    path.join(r, "browse.sh"),
    `#!/bin/sh\nprintf '%s|%s\\n' "$DIRA_SESSION_KIND" "$*" >> "${path.join(r, "ran.txt")}"\nprintf 'ok'\n`,
    { mode: 0o755 },
  );
  const run = await openLinkBrowser(r, "https://example.com");
  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(run.output, "ok");
  assert.strictEqual(
    readFileSync(path.join(r, "ran.txt"), "utf8").trim(),
    "home|c0ffee00 goto https://example.com",
  );
});

test("releaseLinkBrowser — browse.sh c0ffee00 release만 부른다(다른 해시는 인자로 안 실린다)", async () => {
  const r = mkdtempSync(path.join(tmpdir(), "fst-link-release-"));
  process.on("exit", () => rmSync(r, { recursive: true, force: true }));
  writeFileSync(
    path.join(r, "browse.sh"),
    `#!/bin/sh\necho "$@" >> "${path.join(r, "ran.txt")}"\nprintf 'released'\n`,
    { mode: 0o755 },
  );
  const run = await releaseLinkBrowser(r);
  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(run.output, "released");
  assert.strictEqual(readFileSync(path.join(r, "ran.txt"), "utf8").trim(), "c0ffee00 release");
});

test("unassign — 산 세션은 코드 3으로 거부하고 --force면 끊고 푼다", async () => {
  const r = scratch(["w1"]);
  const wip = path.join(r, "tickets", "aaaa9999.wip.md");
  // 3600s: 이 픽스처의 생존 창이 실측(느린 환경에서 두 unassign 호출 합계 78s)보다
  // 넉넉해야 한다 — 짧으면 자연 만료가 강제 경로의 kill보다 먼저 와서 `ps`가 이미
  // 죽었다고 답하고, 그러면 강제 경로 자체가 아니라 결정 9(자진 해제) 문구가 나온다
  // (8eb1397d — `sleep 30`은 20~30s대 python3/bash 호출 지연이 겹치면 굶는다).
  const victim = spawn("sleep", ["3600"], { stdio: "ignore" });
  try {
    writeFileSync(
      wip,
      `---\nticket: aaaa9999\ntitle: 산 세션이 물고 있다\nsession_id: sess-live\npid: ${victim.pid}\nowner: developer / w1\n---\n본문\n`,
    );

    // 플래그 없이는 종전대로 거부다 — 티켓은 `.wip` 그대로고 코드가 3이다
    const denied = await unassign(r, "aaaa9999");
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.code, 3, denied.output); // ← 화면이 확인을 띄우는 계약
    assert.strictEqual(existsSync(wip), true);

    // 강제 — 세션이 죽고 티켓이 백로그로 돌아간다
    const forced = await unassign(r, "aaaa9999", true);
    assert.strictEqual(forced.ok, true, forced.output);
    assert.strictEqual(forced.code, 0);
    assert.match(forced.output, /강제 할당 해제: aaaa9999/);
    assert.strictEqual(existsSync(wip), false); // 진행중 접미사가 떨어졌다
    const back = readFileSync(path.join(r, "tickets", "aaaa9999.md"), "utf8");
    assert.match(back, /^session_id:\s*$/m);
    assert.match(back, /^pid:\s*$/m);
    assert.strictEqual(victim.killed || victim.exitCode !== null || victim.signalCode !== null, true);
  } finally {
    victim.kill("SIGKILL"); // 거부 쪽에서 죽으면 `sleep`이 남는다
  }
});

/** 죽은 세션은 `--force`가 붙어도 종전 경로다(§2-5 — 플래그가 갈라 놓는 자리는 거부하던 한 곳뿐).
 *  회귀다: 강제가 별도 전이를 만들면 여기서 문구가 갈린다. */
test("unassign — 죽은 세션은 --force가 붙어도 종전 경로다", async () => {
  const r = scratch(["w1"]);
  writeFileSync(
    path.join(r, "tickets", "bbbb8888.wip.md"),
    "---\nticket: bbbb8888\ntitle: 죽은 세션\nsession_id: sess-dead\n---\n본문\n",
  );
  const run = await unassign(r, "bbbb8888", true);
  assert.strictEqual(run.ok, true, run.output);
  assert.strictEqual(run.code, 0);
  assert.match(run.output, /할당 해제: bbbb8888/); // `강제 할당 해제`가 아니다
});

/** 모르는 플래그는 사용법(코드 `2`)이다 — `3`과 갈려야 화면이 확인을 안 띄운다. */
test("unassign — 코드가 갈래를 가른다(2는 사용법이라 확인이 아니다)", async () => {
  const r = scratch(["w1"]);
  const run = await runWorker(r, "w1", ["unassign", "cccc7777", "--forse"]);
  assert.strictEqual(run.ok, false);
  assert.strictEqual(run.code, 2);
});

/** bcac177c — `context.sh` 없이 `source` 줄만 심긴 워커(옛 `공통 적용`)를 `/workers` 화면을
 *  한 번도 거치지 않고 티켓 상세의 `할당 해제`·`수거`(둘 다 `runWorker`)로 바로 부른 경로.
 *  `readCommonContext`(워커 화면 전용)만 낫히면 이 경로는 여전히 `No such file`을 낸다 —
 *  `runWorker` 자신이 낫혀야 한다. */
test("runWorker — context.sh 없이 source 줄만 있어도 낫힌 뒤 부른다(워커 화면을 거치지 않고)", async () => {
  const r = scratch([]);
  writeFileSync(
    path.join(r, "workers", "w1.sh"),
    `#!/bin/bash\n${commonSourceLine(r)}\n. "${TICK}"\n`,
    { mode: 0o755 },
  );
  assert.strictEqual(existsSync(path.join(r, "context.sh")), false);

  const run = await runWorker(r, "w1", ["list"]);
  assert.strictEqual(run.ok, true, run.output);
  assert.doesNotMatch(run.output, /No such file or directory/);
  assert.strictEqual(existsSync(path.join(r, "context.sh")), true); // 낫힌 자국

  const un = await unassign(r, "gggg1111");
  assert.doesNotMatch(un.output, /No such file or directory/);
});

});
