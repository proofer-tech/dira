/** 소스 컨트롤 표면의 서버 쪽 git 호출 (DESIGN.md §11-3 결정 1-2-3-4). 체크아웃 목록은 새로
 *  파싱하지 않는다(§11-3 결정 1) — 출처는 `lib/workers.ts`가 이미 `prepareWorktree`에서 쓰는
 *  `listWorktreeEntries`(`git worktree list --porcelain`)다. */
import { execFile } from "node:child_process";
import { access, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { listWorktreeEntries, nfc } from "./workers.ts";

const git = (cwd: string, args: string[]) =>
  promisify(execFile)("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024 });

/** `execFile`이 던지는 에러에서 사람이 읽을 사유를 뽑는다 — `stderr`가 있으면 그것, 없으면
 *  `message`(예: ENOENT). 화면은 이 문자열을 그대로 보여준다(§11-3 결정 4 — "실패 사유가
 *  그대로 뜬다"). */
function reasonOf(e: unknown): string {
  const err = e as { stderr?: string; message?: string };
  return (err.stderr?.trim() || err.message || String(e)).trim();
}

export type ScmOutcome = { ok: boolean; error: string | null };

/** 체크아웃 하나 — 루트 또는 워크트리 하나(§11-3 결정 1 · §비주얼 §72 ⑤). `id`가 `"root"`이면
 *  루트다. 워크트리의 `id`는 디렉터리 이름(= 워커 이름, §4-2가 워크트리 하나에 워커 하나를
 *  묶었다)이고, 그 값이 사람이 읽는 화면에서도 그대로 쓰인다(§비주얼 §72 ⑤ §고른 체크아웃의
 *  표기는 한 벌이다). `pushSh`는 워크트리에서만 뜻이 있다 — `<체크아웃>/.dira/push.sh`가
 *  있는가(§11-3 결정 4 "push.sh가 없는 프로젝트도 있다"). 루트는 `origin`으로 가므로 이 값이
 *  필요 없어 `null`이다. */
export type Checkout = { id: string; path: string; branch: string; isRoot: boolean; pushSh: boolean | null };

/** `repo`(git 프로젝트 루트, `path.dirname(project.root)`)의 체크아웃 전부. **워크트리가
 *  0개인 프로젝트에서도 루트 하나는 언제나 있다**(§4-2 — `git worktree list`가 루트 하나만
 *  주는 배치가 정상이다). 실경로로 비교하는 것은 `prepareWorktree`와 같은 근거다(맥
 *  `/private` 별칭 — §4-2). */
export async function listCheckouts(repo: string): Promise<Checkout[]> {
  const entries = await listWorktreeEntries(repo);
  const repoKey = nfc(await realpath(repo).catch(() => repo));
  const out: Checkout[] = [];
  for (const e of entries) {
    const key = nfc(await realpath(e.worktree).catch(() => e.worktree));
    const isRoot = key === repoKey;
    const pushSh = isRoot
      ? null
      : await access(path.join(e.worktree, ".dira", "push.sh"))
          .then(() => true)
          .catch(() => false);
    out.push({
      id: isRoot ? "root" : path.basename(e.worktree),
      path: e.worktree,
      branch: e.branch?.replace(/^refs\/heads\//, "") ?? "",
      isRoot,
      pushSh,
    });
  }
  return out;
}

/** 목록에서 `id`가 가리키는 체크아웃 하나를 다시 찾는다. **클라이언트가 경로를 직접 안 보낸다**
 *  — 서버 액션은 항상 이 함수로 `id`를 검증된 절대경로로 바꾼 뒤에만 그 경로에서 git을 부른다
 *  (신뢰 경계 — GUI가 받는 것은 체크아웃 id 하나뿐이다). */
export async function resolveCheckout(repo: string, id: string): Promise<Checkout | null> {
  const list = await listCheckouts(repo);
  return list.find((c) => c.id === id) ?? null;
}

/** 파일 한 줄의 상태(§비주얼 §72 ④). `word`가 `null`이면 아는 낱말이 없다는 뜻이고, 그때
 *  화면은 `code`를 `font-mono`로 그대로 보여준다 — 모르는 코드에 아는 낱말을 억지로 안 붙인다. */
export type StatusFile = { path: string; code: string; word: "modified" | "new" | "deleted" | "renamed" | null };

export type GitStatus = {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: StatusFile[];
  unstaged: StatusFile[];
};

function wordFor(code: string): StatusFile["word"] {
  if (code === "M") return "modified";
  if (code === "A" || code === "?") return "new";
  if (code === "D") return "deleted";
  if (code === "R" || code === "C") return "renamed";
  return null;
}

/** `git status --porcelain=v2 -b`를 줄 단위로 읽는다(§11-3 결정 2). 경로가 공백을 담을 수
 *  있어 고정폭 필드 뒤 `.*`로 나머지 전부를 문지 — 스페이스로 단순 `split`하면 그 경로에서
 *  깨진다. 이름 바뀐 줄(`2 …`)은 탭 뒤 옛 경로를 버린다 — 이 화면은 새 경로만 보여준다. */
export function parseStatus(output: string): GitStatus {
  let branch = "";
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const staged: StatusFile[] = [];
  const unstaged: StatusFile[] = [];
  for (const line of output.split("\n")) {
    if (line === "") continue;
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length);
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length);
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/^# branch\.ab \+(\d+) -(\d+)$/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith("1 ")) {
      const m = line.match(/^1 (\S+) \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/);
      if (!m) continue;
      const [, xy, filePath] = m;
      if (xy[0] !== ".") staged.push({ path: filePath, code: xy[0], word: wordFor(xy[0]) });
      if (xy[1] !== ".") unstaged.push({ path: filePath, code: xy[1], word: wordFor(xy[1]) });
    } else if (line.startsWith("2 ")) {
      const m = line.match(/^2 (\S+) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/);
      if (!m) continue;
      const [, xy, rest] = m;
      const filePath = rest.split("\t")[0];
      if (xy[0] !== ".") staged.push({ path: filePath, code: xy[0], word: wordFor(xy[0]) });
      if (xy[1] !== ".") unstaged.push({ path: filePath, code: xy[1], word: wordFor(xy[1]) });
    } else if (line.startsWith("? ")) {
      unstaged.push({ path: line.slice(2), code: "?", word: "new" });
    } else if (line.startsWith("u ")) {
      // 충돌(§11 결정 5 — 머지 화면을 안 그린다). 코드를 아는 낱말로 안 옮긴다(§비주얼 §72 ④).
      const m = line.match(/^u (\S+) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/);
      if (!m) continue;
      const [, xy, filePath] = m;
      unstaged.push({ path: filePath, code: xy, word: null });
    }
    // `!` (무시된 파일)은 그리지 않는다.
  }
  return { branch, upstream, ahead, behind, staged, unstaged };
}

export async function readStatus(cwd: string): Promise<GitStatus> {
  const { stdout } = await git(cwd, ["status", "--porcelain=v2", "-b"]);
  return parseStatus(stdout);
}

/** 스테이지 - 해제 - 전부 스테이지(§11-3 결정 2). `--`가 경로를 옵션으로 안 읽는다. 트리
 *  밖을 가리키는 경로는 git 자신이 거절한다(`resolveCheckout`이 `cwd`를 이미 검증했다). */
export async function stageFile(cwd: string, filePath: string): Promise<void> {
  await git(cwd, ["add", "--", filePath]);
}

export async function unstageFile(cwd: string, filePath: string): Promise<void> {
  await git(cwd, ["restore", "--staged", "--", filePath]);
}

export async function stageAll(cwd: string): Promise<void> {
  await git(cwd, ["add", "-A"]);
}

/** 스테이지 넷 - 업스트림의 공통 꼴(§0-25 결정 9) - 조작이 던지면 git 사유를 `error`에 담고, 실행 직후
 *  status를 다시 읽어 같이 돌려준다. `false`를 돌려주는 조작(`setUpstream`이 목록 밖 브랜치를 거절한
 *  경우)은 git이 아니라 신뢰 경계 거절이라 `UNLISTED_UPSTREAM` 표지로 가른다 - 화면이 A/S에 안 넘긴다. */
export const UNLISTED_UPSTREAM = "UNLISTED_UPSTREAM";
export async function gitResult(
  cwd: string,
  op: () => Promise<boolean | void>,
): Promise<{ status: GitStatus | null; error: string | null }> {
  let error: string | null = null;
  try {
    if ((await op()) === false) error = UNLISTED_UPSTREAM;
  } catch (e) {
    error = reasonOf(e);
  }
  try {
    return { status: await readStatus(cwd), error };
  } catch (e) {
    return { status: null, error: error ?? reasonOf(e) };
  }
}

/** 업스트림 후보 목록(§11-3 결정 3). `origin/HEAD` 같은 symref는 뺀다 — 그건 사람이 고를
 *  추적 대상이 아니라 리모트의 기본 브랜치를 가리키는 별칭이다. 기본 출력(`-> ` 화살표가 붙는
 *  그 한 줄)으로 거른다 — `--format=%(refname:short)`는 그 줄을 `origin/HEAD`가 아니라
 *  `origin`으로 줄여서 `/HEAD` 접미사로는 못 거른다(실측). */
export async function listRemoteBranches(cwd: string): Promise<string[]> {
  const { stdout } = await git(cwd, ["branch", "-r"]);
  return stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !s.includes("->"));
}

/** 업스트림을 바꾼다 — **`origin`의 URL도, 브랜치도 안 만든다**(§11-3 결정 3, 답 `4-1.(a)`).
 *  `branch`는 부르는 쪽이 `listRemoteBranches`가 낸 목록에서만 고른 값이어야 한다(서버가
 *  같은 목록으로 다시 확인한다 — 화면과 별개로 값이 실재하는 원격 추적 브랜치인지 본다). */
export async function setUpstream(cwd: string, branch: string): Promise<boolean> {
  const remotes = await listRemoteBranches(cwd);
  if (!remotes.includes(branch)) return false;
  await git(cwd, ["branch", `--set-upstream-to=${branch}`]);
  return true;
}

/** 스테이지된 것만 커밋한다(§11-3 결정 4) — `-a`를 안 쓴다, 그래서 스테이지 안 된 것은 안
 *  들어간다. 트레일러를 안 붙인다 - `-m` 하나뿐이다(`Ticket:`은 `push.sh ship`이 세션의
 *  마무리 의례에서 붙이는 것이라 사람이 화면에서 하는 커밋에는 없다). 스테이지가 비어 있으면
 *  git 자신이 거절하고 그 사유가 그대로 나간다. */
export async function commitStaged(cwd: string, message: string): Promise<ScmOutcome> {
  try {
    await git(cwd, ["commit", "-m", message]);
    return { ok: true, error: null };
  } catch (e) {
    return { ok: false, error: reasonOf(e) };
  }
}

/** 워크트리를 통합 브랜치(로컬)와 동기화한다(DESIGN.md §0-25 결정 10). 이미 조상이면 아무것도
 *  안 한다. 갈라졌으면 깨끗한 체크아웃에서만 `git merge --no-edit`이고, 충돌이면 이번 조작이
 *  시작한 merge만 abort한다 - reset --hard와 stash는 안 쓴다. 사유가 있으면 문자열을 낸다. */
async function syncWithIntegration(cwd: string, integration: string): Promise<string | null> {
  const ref = `refs/heads/${integration}`;
  try {
    await git(cwd, ["rev-parse", "--verify", "-q", ref]);
  } catch {
    return `INTEGRATION_BRANCH_MISSING: ${integration}`;
  }
  const isAncestor = await git(cwd, ["merge-base", "--is-ancestor", ref, "HEAD"]).then(
    () => true,
    () => false,
  );
  if (isAncestor) return null;
  try {
    const gitDir = (await git(cwd, ["rev-parse", "--git-dir"])).stdout.trim();
    const abs = path.resolve(cwd, gitDir);
    for (const f of ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"]) {
      if (await access(path.join(abs, f)).then(() => true, () => false)) return `IN_PROGRESS: ${f}`;
    }
    if ((await git(cwd, ["symbolic-ref", "-q", "HEAD"]).catch(() => ({ stdout: "" }))).stdout.trim() === "") {
      return "DETACHED_HEAD";
    }
    if ((await git(cwd, ["status", "--porcelain"])).stdout.trim() !== "") return "DIRTY_CHECKOUT";
    const before = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
    try {
      await git(cwd, ["merge", "--no-edit", ref]);
    } catch (e) {
      const reason = reasonOf(e);
      const now = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
      const merging = await access(path.join(abs, "MERGE_HEAD")).then(() => true, () => false);
      if (merging && now === before) {
        try {
          await git(cwd, ["merge", "--abort"]);
        } catch (ae) {
          return `ABORT_FAILED: ${reasonOf(ae)}`;
        }
      }
      return reason;
    }
    return null;
  } catch (e) {
    return reasonOf(e);
  }
}

/** push - 자리마다 향하는 곳이 하나로 정해진다(§11-3 결정 4, 답 `4-2.(c)`). 루트는 `git push`
 *  (= `origin`), 워크트리는 로컬 통합 브랜치와 먼저 동기화한 뒤 `.dira/push.sh`를 인자 없이
 *  부른다(= 통합 브랜치 - 락의 정본이 그 파일이다, §0-25 결정 10). 헬퍼가 non-ff로 거절하면
 *  한 번만 다시 동기화하고 재호출한다. **`push.sh`를 고치지 않는다 - 부르기만 한다.** 그 파일이
 *  없으면(`pushSh === false`) 헬퍼를 만들어 넣지 않고 사유만 낸다. `integration`이 `null`이면
 *  대상을 추측하지 않고 `NO_INTEGRATION_BRANCH`다. */
export async function pushCheckout(checkout: Checkout, integration: string | null = null): Promise<ScmOutcome> {
  if (checkout.isRoot) return syncRoot(checkout.path, true);
  if (!checkout.pushSh) return { ok: false, error: "NO_PUSH_SH" };
  if (!integration) return { ok: false, error: "NO_INTEGRATION_BRANCH" };
  const helper = () =>
    promisify(execFile)("bash", [path.join(checkout.path, ".dira", "push.sh")], {
      cwd: checkout.path,
      maxBuffer: 16 * 1024 * 1024,
    });
  // 헬퍼 사본이 다른 브랜치로 push하면 성공을 반환하고 통합 브랜치는 그대로다 - 부르기 전에 거른다.
  const text = await readFile(path.join(checkout.path, ".dira", "push.sh"), "utf8").catch(() => "");
  if (text.includes('_branch="<통합 브랜치>"')) return { ok: false, error: "HELPER_TARGET_UNFILLED" };
  if (integration !== "master" && /HEAD:master\b/.test(text)) {
    return { ok: false, error: `HELPER_TARGET_MISMATCH: push.sh는 master로 push하는데 통합 브랜치는 ${integration}다` };
  }
  const sync = await syncWithIntegration(checkout.path, integration);
  if (sync) return { ok: false, error: sync };
  // 성공을 믿지 않고 반영을 확인한다 - HEAD가 통합 브랜치의 후손이어야 push가 된 것이다.
  const landed = async () =>
    (await git(checkout.path, ["merge-base", "--is-ancestor", "HEAD", `refs/heads/${integration}`]).then(
      () => true,
      () => false,
    ))
      ? { ok: true as const, error: null }
      : { ok: false as const, error: `NOT_INTEGRATED: push.sh가 성공했지만 HEAD가 ${integration}에 없다` };
  try {
    await helper();
    return await landed();
  } catch (e) {
    const reason = reasonOf(e);
    // ponytail: git push의 non-ff 문구로만 가른다. 헬퍼가 종료 코드를 구분하면 그쪽으로.
    if (!/non-fast-forward|fetch first/i.test(reason)) return { ok: false, error: reason };
    const again = await syncWithIntegration(checkout.path, integration);
    if (again) return { ok: false, error: again };
    try {
      await helper();
      return await landed();
    } catch (e2) {
      return { ok: false, error: reasonOf(e2) };
    }
  }
}

/** pull - 설정된 upstream을 fetch하고 같음/앞섬은 성공, 뒤처짐은 ff, 분기는 merge 커밋이다(§0-25 결정 10).
 *  기존 커밋은 재작성하지 않는다. */
export async function pullCheckout(cwd: string): Promise<ScmOutcome> {
  return syncRoot(cwd, false);
}

// ── 일반 동기화(§0-25 결정 10) ──────────────────────────────────────────────

// ponytail: 프로세스 안 직렬화만 한다. 서버가 여럿이면 git index.lock이 마지막 방어선이다.
const chains = ((globalThis as { __scmChains?: Map<string, Promise<unknown>> }).__scmChains ??= new Map());
async function serialized<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  const key = await realpath(cwd).catch(() => cwd);
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  chains.set(key, tail);
  try {
    return await run;
  } finally {
    if (chains.get(key) === tail) chains.delete(key);
  }
}

class SyncError extends Error {}
const fail = (m: string): never => {
  throw new SyncError(m);
};
const out = async (cwd: string, args: string[]) => (await git(cwd, args)).stdout.trim();
const tryOut = (cwd: string, args: string[]) => out(cwd, args).catch(() => null);

type Target = { branch: string; remote: string; ref: string; upstream: string };

/** 병합을 시작해도 되는 체크아웃인가 - 진행 중 작업과 detached HEAD, upstream 부재는 이유만 낸다. */
async function target(cwd: string): Promise<Target> {
  for (const f of ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    const p = await out(cwd, ["rev-parse", "--git-path", f]);
    if (await access(path.resolve(cwd, p)).then(() => true, () => false)) fail("OP_IN_PROGRESS: " + f);
  }
  const head = await tryOut(cwd, ["symbolic-ref", "-q", "--short", "HEAD"]);
  if (!head) fail("DETACHED_HEAD");
  const branch = head as string;
  const remote = await tryOut(cwd, ["config", `branch.${branch}.remote`]);
  const ref = await tryOut(cwd, ["config", `branch.${branch}.merge`]);
  if (!remote || !ref) fail("이 브랜치에는 연결된 원격 브랜치가 없어 가져오거나 보낼 수 없습니다. 원격을 추가하고 upstream을 설정하세요.");
  return { branch, remote: remote as string, ref: ref as string, upstream: `${remote}/${(ref as string).replace(/^refs\/heads\//, "")}` };
}

/** fetch -> 관계 판정 -> 필요하면 ff 또는 merge. 충돌은 이번 merge만 abort한다. */
async function integrate(cwd: string, t: Target): Promise<void> {
  if (t.remote !== ".") await git(cwd, ["fetch", t.remote]);
  const tip = await tryOut(cwd, ["rev-parse", "--verify", "-q", t.remote === "." ? t.ref : `refs/remotes/${t.upstream}`]);
  if (!tip) fail(`원격 브랜치 ${t.upstream}을(를) 찾을 수 없어 가져오거나 보낼 수 없습니다.`);
  const [ahead, behind] = (await out(cwd, ["rev-list", "--left-right", "--count", `HEAD...${tip}`])).split(/\s+/).map(Number);
  if (behind === 0) return; // 같음, 로컬만 앞섬
  if ((await out(cwd, ["status", "--porcelain", "--untracked-files=all"])) !== "") fail("DIRTY_CHECKOUT");
  const before = await out(cwd, ["rev-parse", "HEAD"]);
  try {
    await git(cwd, ahead === 0 ? ["merge", "--ff-only", tip as string] : ["merge", "--no-edit", "--no-ff", tip as string]);
  } catch (e) {
    const reason = reasonOf(e);
    const merging = await tryOut(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    const now = await tryOut(cwd, ["rev-parse", "HEAD"]);
    if (!merging) fail(reason);
    if (now !== before) fail("HEAD_MOVED: " + reason); // 다른 실행의 변경은 되돌리지 않는다
    try {
      await git(cwd, ["merge", "--abort"]);
    } catch (a) {
      fail("ABORT_FAILED: " + reasonOf(a));
    }
    fail("MERGE_CONFLICT: " + reason);
  }
}

/** push 대상이 upstream과 같은 원격 브랜치 하나인지 본다. 다르거나 여럿이면 추측하지 않고 거절한다. */
async function pushTarget(cwd: string, t: Target): Promise<void> {
  const pushRemote =
    (await tryOut(cwd, ["config", `branch.${t.branch}.pushRemote`])) ??
    (await tryOut(cwd, ["config", "remote.pushDefault"])) ??
    t.remote;
  if (pushRemote !== t.remote) fail(`PUSH_TARGET_MISMATCH: pushRemote ${pushRemote} != ${t.remote}`);
  const specs = (await tryOut(cwd, ["config", "--get-all", `remote.${t.remote}.push`]))?.split("\n").filter(Boolean) ?? [];
  if (specs.length > 1) fail("PUSH_TARGET_AMBIGUOUS: " + specs.join(" "));
  if (specs.length === 1) {
    const dst = specs[0].replace(/^\+/, "").split(":")[1];
    if (dst !== t.ref) fail(`PUSH_TARGET_MISMATCH: refspec ${specs[0]}`);
  }
  const mode = (await tryOut(cwd, ["config", "push.default"])) ?? "simple";
  if (mode === "matching") fail("PUSH_TARGET_AMBIGUOUS: push.default=matching");
  if (mode === "nothing") fail("PUSH_TARGET_MISMATCH: push.default=nothing");
  if ((mode === "simple" || mode === "current") && t.ref !== `refs/heads/${t.branch}`)
    fail(`PUSH_TARGET_MISMATCH: push.default=${mode} sends ${t.branch} to a branch named differently from ${t.ref}`);
}

const NON_FF = /non-fast-forward|fetch first|tip of your current branch is behind/i;

function syncRoot(cwd: string, push: boolean): Promise<ScmOutcome> {
  return serialized(cwd, async () => {
    try {
      const t = await target(cwd);
      if (push) await pushTarget(cwd, t);
      await integrate(cwd, t);
      if (push) {
        const send = () => git(cwd, ["push", t.remote, `HEAD:${t.ref}`]);
        try {
          await send();
        } catch (e) {
          if (!NON_FF.test(reasonOf(e)) || /remote rejected|hook/i.test(reasonOf(e))) throw e;
          await integrate(cwd, t); // 대상이 push 도중 전진했다 - 한 번만 다시 통합하고 보낸다
          await send();
        }
      }
      return { ok: true, error: null };
    } catch (e) {
      return { ok: false, error: e instanceof SyncError ? e.message : reasonOf(e) };
    }
  });
}
