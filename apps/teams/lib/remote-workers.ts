/** P585-5 호스트(A) 쪽 원격 워커 - `원격 워커 등록`, 원격 워커 행, `해제`, `병합 대기`와 `병합`(DESIGN.md P585 §값 - 공유 워커).
 *  파일은 `~/.config/dira/hosting/<프로젝트 id>/`(= `<localDir>/hosting/<id>/`)다.
 *   - `workers.json` 0600: `{workers: [{id, name, token_hash, link, conn_id, state, created_at, last_seen_at?}]}`.
 *     `token_hash`는 런타임 토큰 `drt_...`의 SHA-256 hex다. 런타임 서버(`app/api/runtime/v1`, P585-4)가 이 해시로 Bearer를 대조하고
 *     `last_seen_at`을 갱신한다. 해제는 항목을 지우는 것이라 다음 요청부터 `401`이다.
 *   - `events/<해시>.jsonl`: 런타임 서버가 쌓는 진행 기록. 이쪽은 마지막 줄만 읽는다.
 *   - `merged.json`: 병합을 마친 브랜치 표시.
 *  server-only(`node:*`). 신뢰 경계: 프로젝트 id와 브랜치 이름은 서버에서 거른다(경로 - git 인자가 된다).
 *  ponytail: `workers.json`은 읽고-고치고-임시 파일 rename이다. 런타임 서버가 같은 순간 `last_seen_at`을 쓰면 한쪽이 진다(드문 일). */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { registryPath } from "./projects.ts";
import { tunnelDir, tunnelPy } from "./tunnel.ts";

const run = promisify(execFile);
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** 공유 워커가 push하는 브랜치 `shared/<워커 이름>/<해시>`. 앞 `-`로 git 옵션이 되는 길을 막는다. */
const BRANCH_RE = /^shared\/(?!\.+\/)[A-Za-z0-9._-]+\/(?!\.+$)[A-Za-z0-9._-]+$/;
export const LAST_SEEN_STALE_MS = 300_000; // 신호 300초가 끊기면 `끊김`(런타임 서버의 회수 시점과 같다)
export const POLL_MS = 5000;

export type RemoteWorkerRec = {
  id: string;
  name: string;
  token_hash: string;
  link: string;
  conn_id: string;
  state: "pending" | "connected";
  created_at: string;
  last_seen_at?: string;
};
export type RemoteStatus = "waiting" | "idle" | "running" | "lost";
export type RemoteRow = {
  id: string;
  name: string;
  status: RemoteStatus;
  holding: string | null;
  lastStep: string | null;
};
export type PendingMerge = { branch: string; ticket: string };
export type RegisterResult =
  | { ok: true; id: string; connId: string }
  | { ok: false; error: "bad_project" | "bad_link" | "bad_key" | "tunnel_starting" | "no_git_origin" | "rejected" | "unreachable"; detail?: string };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const sluggify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "worker";

export function hostingDir(projectId: string): string | null {
  return SAFE_ID.test(projectId) ? path.join(path.dirname(registryPath()), "hosting", projectId) : null;
}

function atomicWrite(file: string, body: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

export function readWorkerRecs(dir: string): RemoteWorkerRec[] {
  const j = readJson(path.join(dir, "workers.json")) as { workers?: unknown } | null;
  return Array.isArray(j?.workers) ? (j!.workers as RemoteWorkerRec[]).filter((w) => w && typeof w.id === "string") : [];
}
const writeWorkerRecs = (dir: string, workers: RemoteWorkerRec[]) => atomicWrite(path.join(dir, "workers.json"), JSON.stringify({ workers }, null, 2));

/** 링크는 https이고 끝 `/`는 없앤다. 로컬 시험용으로 `http://127.0.0.1`만 http를 받는다. */
export function parseLink(link: string): string | null {
  try {
    const u = new URL(link.trim());
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
    if (u.username || u.password) return null;
    return u.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** A의 `app` 터널 공개 주소. 켬 표시 = `app.json`. 없으면 `tunnel.py app`을 띄우고(상주는 keepalive가 맡는다) null. */
export function ensureAppTunnel(tdir = tunnelDir(), start = startAppTunnel): string | null {
  const rec = readJson(path.join(tdir, "app.json")) as { public_url?: unknown } | null;
  const url = typeof rec?.public_url === "string" ? rec.public_url.replace(/\/+$/, "") : "";
  if (url) return url;
  start();
  return null;
}
function startAppTunnel() {
  const py = tunnelPy();
  if (!py) return;
  const child = spawn("python3", [py, "app"], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, timeout: 60_000, maxBuffer: 4 << 20 });
  return stdout.trim();
}

export type RegisterDeps = { fetch?: typeof fetch; tunnelDir?: string; startTunnel?: () => void };

/** `원격 워커 등록`: 터널 확인 -> 런타임 토큰 -> `connect` -> 해시 저장. 항목은 `connect`가 202일 때만 남는다. */
export async function registerRemoteWorker(
  projectId: string,
  repo: string,
  projectName: string,
  hostName: string,
  rawLink: string,
  key: string,
  deps: RegisterDeps = {},
): Promise<RegisterResult> {
  const dir = hostingDir(projectId);
  if (!dir) return { ok: false, error: "bad_project" };
  const link = parseLink(rawLink);
  if (!link) return { ok: false, error: "bad_link" };
  if (!/^dsk_[A-Za-z0-9_-]{20,}$/.test(key.trim())) return { ok: false, error: "bad_key" };
  const server = ensureAppTunnel(deps.tunnelDir, deps.startTunnel);
  if (!server) return { ok: false, error: "tunnel_starting" };
  let gitUrl = "";
  let baseBranch = "";
  try {
    gitUrl = await git(repo, ["remote", "get-url", "origin"]);
    baseBranch = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  } catch {
    return { ok: false, error: "no_git_origin" };
  }
  const token = "drt_" + randomBytes(32).toString("base64url");
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${link}/connect`, {
      method: "POST",
      headers: { authorization: `Bearer ${key.trim()}`, "content-type": "application/json" },
      body: JSON.stringify({
        host_name: hostName,
        project_name: projectName,
        server,
        runtime_token: token,
        git_url: gitUrl,
        base_branch: baseBranch,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, error: "unreachable", detail: (e as Error).message };
  }
  if (res.status !== 202) return { ok: false, error: "rejected", detail: String(res.status) };
  const body = (await res.json().catch(() => null)) as { conn_id?: unknown; worker_name?: unknown } | null;
  const connId = typeof body?.conn_id === "string" ? body.conn_id : "";
  if (!SAFE_ID.test(connId)) return { ok: false, error: "rejected", detail: "conn_id" };
  const label = typeof body?.worker_name === "string" && body.worker_name ? body.worker_name : connId.slice(0, 8);
  const rec: RemoteWorkerRec = {
    id: connId,
    name: `r-${sluggify(label)}`,
    token_hash: sha256(token),
    link,
    conn_id: connId,
    state: "pending",
    created_at: new Date().toISOString(),
  };
  writeWorkerRecs(dir, [...readWorkerRecs(dir).filter((w) => w.id !== connId), rec]);
  return { ok: true, id: connId, connId };
}

/** 5초마다 부른다: `GET <링크>/connect/<conn id>`. `approved`면 항목을 연결됨으로, `denied`면 항목을 지운다. */
export async function pollRemoteWorker(
  projectId: string,
  id: string,
  key: string,
  deps: Pick<RegisterDeps, "fetch"> = {},
): Promise<"pending" | "approved" | "denied" | "error"> {
  const dir = hostingDir(projectId);
  if (!dir) return "error";
  const rec = readWorkerRecs(dir).find((w) => w.id === id);
  if (!rec) return "error";
  if (rec.state === "connected") return "approved";
  let state: unknown;
  try {
    const res = await (deps.fetch ?? fetch)(`${rec.link}/connect/${encodeURIComponent(rec.conn_id)}`, {
      headers: { authorization: `Bearer ${key.trim()}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return "error";
    state = ((await res.json()) as { state?: unknown }).state;
  } catch {
    return "error";
  }
  const all = readWorkerRecs(dir);
  if (state === "approved") {
    writeWorkerRecs(dir, all.map((w) => (w.id === id ? { ...w, state: "connected" } : w)));
    return "approved";
  }
  if (state === "denied") {
    writeWorkerRecs(dir, all.filter((w) => w.id !== id));
    return "denied";
  }
  return "pending";
}

type HeldTicket = { stem: string; hash: string; owner: string };

/** 원격 워커 행. 쥔 티켓은 `.wip`의 owner `<페르소나> / r-<이름>-<job id 앞 8자>`로 역추적한다. */
export function remoteRows(
  projectId: string,
  wipTickets: HeldTicket[],
  lastStepOf: (dir: string, hash: string) => string | null = readLastStep,
  now = Date.now(),
): RemoteRow[] {
  const dir = hostingDir(projectId);
  if (!dir) return [];
  return readWorkerRecs(dir).map((w) => {
    const held = wipTickets.find((t) => t.owner.includes(` / ${w.name}-`));
    const seen = w.last_seen_at ? Date.parse(w.last_seen_at) : NaN;
    const lost = Number.isFinite(seen) && now - seen > LAST_SEEN_STALE_MS;
    const status: RemoteStatus =
      w.state === "pending" || !Number.isFinite(seen) ? "waiting" : lost ? "lost" : held ? "running" : "idle";
    return { id: w.id, name: w.name, status, holding: held?.hash ?? null, lastStep: held ? lastStepOf(dir, held.hash) : null };
  });
}

/** 진행 기록 마지막 줄의 `step`-`command`-`text`-`type` 중 먼저 있는 문자열. */
function readLastStep(dir: string, hash: string): string | null {
  if (!SAFE_ID.test(hash)) return null;
  try {
    const lines = readFileSync(path.join(dir, "events", `${hash}.jsonl`), "utf8").trim().split("\n");
    const j = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
    const v = j.step ?? j.command ?? j.text ?? j.type;
    return typeof v === "string" ? v.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** `해제`: 항목을 지우고(다음 요청부터 `401`) 쥔 티켓을 `unassign`한다. */
export async function releaseRemoteWorker(
  projectId: string,
  id: string,
  wipTickets: HeldTicket[],
  unassign: (stem: string) => Promise<unknown>,
): Promise<boolean> {
  const dir = hostingDir(projectId);
  if (!dir) return false;
  const all = readWorkerRecs(dir);
  const rec = all.find((w) => w.id === id);
  if (!rec) return false;
  writeWorkerRecs(dir, all.filter((w) => w.id !== id));
  for (const t of wipTickets) if (t.owner.includes(` / ${rec.name}-`)) await unassign(t.stem).catch(() => {});
  return true;
}

/** `병합 대기`: `.done` 티켓의 `## 결과 (공유 워커)` 절 아래 `shared/<이름>/<해시>` 줄 중 아직 병합 표시가 없는 것. */
export function pendingMerges(projectId: string, doneTickets: { hash: string; body: string }[]): PendingMerge[] {
  const dir = hostingDir(projectId);
  if (!dir) return [];
  const merged = new Set(Object.keys((readJson(path.join(dir, "merged.json")) as Record<string, unknown>) ?? {}));
  const out: PendingMerge[] = [];
  for (const t of doneTickets) {
    const i = t.body.indexOf("## 결과 (공유 워커)");
    if (i < 0) continue;
    const m = t.body.slice(i).match(/shared\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+/);
    if (m && !merged.has(m[0])) out.push({ branch: m[0], ticket: t.hash });
  }
  return out;
}

export type MergeResult = { ok: true } | { ok: false; error: "bad_branch" | "dirty" | "conflict" | "git"; detail?: string };

/** `병합`: A 프로젝트 체크아웃에서 `git fetch origin <branch>` 뒤 `git merge --no-ff`. 충돌이면 `--abort`로 병합 전과 같게 둔다.
 *  더러운 트리에서는 시작하지 않는다(git이 사람의 변경을 덮는 일을 막는다). */
export async function mergeBranch(projectId: string, repo: string, branch: string): Promise<MergeResult> {
  const dir = hostingDir(projectId);
  if (!dir || !BRANCH_RE.test(branch)) return { ok: false, error: "bad_branch" };
  try {
    if (await git(repo, ["status", "--porcelain", "--untracked-files=no"])) return { ok: false, error: "dirty" };
    await git(repo, ["fetch", "origin", branch]);
    try {
      await git(repo, ["merge", "--no-ff", "--no-edit", "-m", `병합 ${branch}`, "FETCH_HEAD"]);
    } catch (e) {
      const unmerged = await git(repo, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
      await git(repo, ["merge", "--abort"]).catch(() => {});
      if (unmerged) return { ok: false, error: "conflict" };
      return { ok: false, error: "git", detail: (e as Error).message.split("\n")[0] };
    }
  } catch (e) {
    return { ok: false, error: "git", detail: (e as Error).message.split("\n")[0] };
  }
  const file = path.join(dir, "merged.json");
  atomicWrite(file, JSON.stringify({ ...((readJson(file) as object) ?? {}), [branch]: new Date().toISOString() }, null, 2));
  return { ok: true };
}
