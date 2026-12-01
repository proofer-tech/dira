/** P585-7 워커 공유하기 - B(워커 주인) 쪽 파일과 판정(DESIGN.md P585 §값 - 공유 워커).
 *  `~/.config/dira/share/` 아래: `keys.json`(키는 SHA-256 해시만), `pending/<conn id>.json`(런타임 토큰이 들어 있어 0600 -
 *  `remote.py share-accept`가 읽는다), `conns/<conn id>.json`(토큰 없는 연결 기록 - 상태 조회와 목록용).
 *  server-only(`node:*`). 신뢰 경계: `connect` 본문과 id는 밖에서 온 값이라 여기서 서버가 거른다. 특히 `git_url`은 뒤에
 *  `git clone`에 들어가므로 옵션처럼 읽히는 값과 `ext::` 전송을 막는 형태만 받는다.
 *  ponytail: 파일 읽고-고치고-rename. 한 프로세스의 동기 구간이라 같은 앱 안에서는 경합이 없다. 터널 수명은 화면을 읽을 때와
 *  connect 때 다시 맞춘다(키 만료만으로는 내려가지 않는다 - 그때는 다음 읽기에서). */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import os from "node:os";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { registryPath } from "./projects.ts";
import { ENGINES, engineRepo } from "./workers.ts";
import { startTunnel, stopTunnel, tunnelDir } from "./tunnel.ts";
import { listOpenProjects } from "./hosting.ts";

export const KEY_TTL_MS = 24 * 60 * 60 * 1000;
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000; // 키와 같이 하루 - 사람이 자리에 없다가 돌아와도 카드가 남는다
export const SHARE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const OWNED = "tunnel-owned"; // B가 띄운 터널 표시. 호스팅 스위치와 켬 표시(`app.json`)를 나눠 쓰므로 누가 띄웠는지를 여기 적는다

export type ShareKeyRec = { id: string; hash: string; name: string; tool: string; slots: number; created_at: string; expires_at: string; used_at: string | null };
export type ConnState = "pending" | "approved" | "denied" | "disconnected";
export type ConnRec = { conn_id: string; key_id: string; host_name: string; project_name: string; git_url: string; base_branch: string; worker_name: string; tool: string; slots: number; state: ConnState; created_at: string; decided_at?: string };
export type ConnCard = Pick<ConnRec, "conn_id" | "host_name" | "project_name" | "git_url" | "created_at">;

export const shareDir = (): string => path.join(path.dirname(registryPath()), "share");
export const sharedDir = (): string => path.join(path.dirname(registryPath()), "shared");

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (ms: number) => new Date(ms).toISOString();

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

function atomicWrite(file: string, body: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

function readKeys(dir: string): ShareKeyRec[] {
  const rec = readJson(path.join(dir, "keys.json")) as { keys?: unknown } | null;
  return Array.isArray(rec?.keys) ? (rec!.keys as ShareKeyRec[]).filter((k) => k && typeof k.hash === "string") : [];
}
const writeKeys = (dir: string, keys: ShareKeyRec[]) => atomicWrite(path.join(dir, "keys.json"), JSON.stringify({ keys }));

/** 키 원문은 반환값으로 한 번만 나간다. 파일에는 해시뿐이다. 만료가 지난 옛 기록은 이때 같이 치운다. */
export function createShareKey(opts: { name: string; tool: string; slots: number }, dir = shareDir(), now = Date.now()): { key: string; rec: ShareKeyRec } | null {
  const name = opts.name.trim().slice(0, 60);
  const slots = Math.trunc(opts.slots);
  if (!name || !ENGINES.some((e) => e.id === opts.tool) || !(slots >= 1 && slots <= 4)) return null;
  const key = `dsk_${randomBytes(32).toString("base64url")}`;
  const rec: ShareKeyRec = { id: randomBytes(9).toString("base64url"), hash: sha256(key), name, tool: opts.tool, slots, created_at: iso(now), expires_at: iso(now + KEY_TTL_MS), used_at: null };
  const keep = readKeys(dir).filter((k) => k.used_at || Date.parse(k.expires_at) > now);
  writeKeys(dir, [...keep, rec]);
  return { key, rec };
}

const findKey = (keys: ShareKeyRec[], token: string): ShareKeyRec | null => {
  const h = Buffer.from(sha256(token));
  let hit: ShareKeyRec | null = null;
  for (const k of keys) {
    const kb = Buffer.from(k.hash);
    if (kb.length === h.length && timingSafeEqual(kb, h)) hit = k; // 끝까지 돈다 - 어디서 맞았는지로 시간이 갈리지 않게
  }
  return hit;
};

export const bearerOf = (header: string | null): string | null => header?.match(/^Bearer (dsk_[A-Za-z0-9_-]{20,})$/)?.[1] ?? null;

export type ConnectBody = { host_name: string; project_name: string; server: string; runtime_token: string; git_url: string; base_branch: string };

/** 본문 검증. 틀리면 null. 길이 상한은 파일이 밖에서 부푸는 것을 막는다. */
export function parseConnectBody(raw: unknown): ConnectBody | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof b[k] === "string" && (b[k] as string).length >= 1 && (b[k] as string).length <= max ? (b[k] as string) : null);
  const host_name = str("host_name", 80), project_name = str("project_name", 80), server = str("server", 300);
  const runtime_token = str("runtime_token", 200), git_url = str("git_url", 500), base_branch = str("base_branch", 100);
  if (!host_name || !project_name || !server || !runtime_token || !git_url || !base_branch) return null;
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\/-]*)?$/.test(server)) return null;
  if (!/^drt_[A-Za-z0-9_-]{20,}$/.test(runtime_token)) return null;
  if (!/^(https:\/\/|ssh:\/\/|git@[A-Za-z0-9.-]+:)[A-Za-z0-9._~:@\/+-]+$/.test(git_url)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(base_branch) || base_branch.includes("..")) return null;
  return { host_name, project_name, server, runtime_token, git_url, base_branch };
}

/** `POST connect`. 키가 맞고 안 쓰였고 만료 전이면 쓰인 것으로 바꾸고 pending + conns를 쓴다. 아니면 `unauthorized` / `bad_request`. */
export function acceptConnect(
  token: string | null,
  raw: unknown,
  dir = shareDir(),
  now = Date.now(),
): { ok: true; connId: string } | { ok: false; reason: "unauthorized" | "bad_request" } {
  const keys = readKeys(dir);
  const k = token ? findKey(keys, token) : null;
  if (!k || k.used_at || Date.parse(k.expires_at) <= now) return { ok: false, reason: "unauthorized" };
  const body = parseConnectBody(raw);
  if (!body) return { ok: false, reason: "bad_request" };
  const connId = randomBytes(12).toString("base64url");
  const conn: ConnRec = {
    conn_id: connId, key_id: k.id, host_name: body.host_name, project_name: body.project_name, git_url: body.git_url,
    base_branch: body.base_branch, worker_name: k.name, tool: k.tool, slots: k.slots, state: "pending", created_at: iso(now),
  };
  writeKeys(dir, keys.map((x) => (x.id === k.id ? { ...x, used_at: iso(now) } : x)));
  atomicWrite(path.join(dir, "conns", `${connId}.json`), JSON.stringify(conn));
  // share-accept가 읽는 파일: 연결 기록 + 호스트 서버와 런타임 토큰
  atomicWrite(path.join(dir, "pending", `${connId}.json`), JSON.stringify({ ...conn, server: body.server, runtime_token: body.runtime_token }));
  return { ok: true, connId };
}

/** `GET connect/<id>`: 쓰인 키도 받지만 그 연결을 만든 키여야 한다. 못 찾으면 null. */
export function connectState(token: string | null, connId: string, dir = shareDir()): ConnState | null {
  if (!token || !SHARE_ID.test(connId)) return null;
  const k = findKey(readKeys(dir), token);
  const c = readJson(path.join(dir, "conns", `${connId}.json`)) as ConnRec | null;
  if (!k || !c || c.key_id !== k.id) return null;
  return c.state;
}

export function listConns(dir = shareDir()): ConnRec[] {
  let names: string[] = [];
  try {
    names = readdirSync(path.join(dir, "conns")).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: ConnRec[] = [];
  for (const n of names) {
    const c = readJson(path.join(dir, "conns", n)) as ConnRec | null;
    if (c && SHARE_ID.test(String(c.conn_id)) && `${c.conn_id}.json` === n) out.push(c);
  }
  return out.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function listPendingCards(dir = shareDir(), now = Date.now()): ConnCard[] {
  return listConns(dir)
    .filter((c) => c.state === "pending" && now - Date.parse(c.created_at) <= PENDING_TTL_MS)
    .map(({ conn_id, host_name, project_name, git_url, created_at }) => ({ conn_id, host_name, project_name, git_url, created_at }));
}

function setState(dir: string, connId: string, state: ConnState) {
  const file = path.join(dir, "conns", `${connId}.json`);
  const c = readJson(file) as ConnRec | null;
  if (c) atomicWrite(file, JSON.stringify({ ...c, state, decided_at: iso(Date.now()) }));
}

/** `remote.py` 위치 - `tunnel.ts`의 `tunnelPy`와 같은 순서(엔진 체크아웃 -> 설치본 엔진). */
export function remotePy(): string | null {
  if (process.env.DIRA_REMOTE_PY) return process.env.DIRA_REMOTE_PY;
  const repo = engineRepo();
  const cands = [
    ..."path" in repo ? [path.join(repo.path, "remote.py")] : [],
    path.join(os.homedir(), ".config", "dira", "bin", "engines", "remote.py"),
  ];
  return cands.find((c) => existsSync(c)) ?? null;
}

/** `승인`: `python3 remote.py share-accept --pending <파일>`을 부르고 rc 0이면 approved. 실패하면 pending으로 둔 채 사유를 돌려준다. */
export function approveConn(connId: string, dir = shareDir(), run: (argv: string[]) => Promise<{ rc: number; err: string }> = runPy): Promise<{ ok: boolean; message?: string }> {
  const file = path.join(dir, "pending", `${connId}.json`);
  const c = SHARE_ID.test(connId) ? (readJson(path.join(dir, "conns", `${connId}.json`)) as ConnRec | null) : null;
  if (!c || c.state !== "pending" || !existsSync(file)) return Promise.resolve({ ok: false, message: "notFound" });
  const py = remotePy();
  if (!py) return Promise.resolve({ ok: false, message: "noEngine" });
  return run([py, "share-accept", "--pending", file]).then(({ rc, err }) => {
    if (rc !== 0) return { ok: false, message: err.trim().slice(-300) || `rc ${rc}` };
    setState(dir, connId, "approved");
    rmSync(file, { force: true }); // 토큰이 든 파일은 쓰고 나면 남기지 않는다(자격 증명은 share-accept가 P478 자리에 옮겼다)
    return { ok: true };
  });
}

function runPy(argv: string[]): Promise<{ rc: number; err: string }> {
  return new Promise((resolve) => {
    execFile("python3", argv, { timeout: 120_000 }, (e, _out, stderr) => {
      resolve({ rc: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : 1) : 0, err: String(stderr || e?.message || "") });
    });
  });
}

export function denyConn(connId: string, dir = shareDir()): boolean {
  const c = SHARE_ID.test(connId) ? (readJson(path.join(dir, "conns", `${connId}.json`)) as ConnRec | null) : null;
  if (!c || c.state !== "pending") return false;
  setState(dir, connId, "denied");
  rmSync(path.join(dir, "pending", `${connId}.json`), { force: true });
  return true;
}

/** `끊기`: 사본 큐(`shared/<conn id>`)를 지워 sync-all이 이 루트를 더 안 돌게 하고 연결을 `disconnected`로 둔다. */
export function disconnectConn(connId: string, dir = shareDir(), shared = sharedDir()): boolean {
  const c = SHARE_ID.test(connId) ? (readJson(path.join(dir, "conns", `${connId}.json`)) as ConnRec | null) : null;
  if (!c || c.state !== "approved") return false;
  rmSync(path.join(shared, connId), { recursive: true, force: true });
  setState(dir, connId, "disconnected");
  return true;
}

/** 터널 수명: 쓰이지 않은(만료 전) 키가 있거나 열린 프로젝트가 있을 때만 상주한다. 둘 다 없으면 내린다.
 *  스펙 표에 없는 셋째 이유 하나: 승인을 기다리는 연결이 있는 동안. A의 `GET connect/<id>` 조회가 이 터널로 오므로
 *  키가 쓰이자마자 내리면 승인 결과를 A가 못 받는다(결정이 나면 이 이유가 사라져 곧 내려간다). */
export function tunnelWanted(dir = shareDir(), now = Date.now(), tdir = tunnelDir(), hroot?: string): boolean {
  const unused = readKeys(dir).some((k) => !k.used_at && Date.parse(k.expires_at) > now);
  const hosting = listOpenProjects(hroot).length > 0; // P586: 열린 프로젝트가 하나라도 있으면 호스팅
  return unused || listPendingCards(dir, now).length > 0 || hosting;
}

/** 터널이 없으면 B가 띄우고 B 것이라고 적는다. 이미 떠 있으면(호스팅) 건드리지 않는다. */
export function ensureShareTunnel(dir = shareDir(), tdir = tunnelDir()) {
  if (existsSync(path.join(tdir, "app.json"))) return;
  atomicWrite(path.join(dir, OWNED), "");
  startTunnel("app");
}

/** 호스팅 스위치가 켜질 때 부른다: 이 터널은 이제 호스팅 것이라 B 쪽 사정으로 내리지 않는다. */
export function adoptTunnel(dir = shareDir()) {
  rmSync(path.join(dir, OWNED), { force: true });
}

/** 켜져 있어야 하면 두고 내려야 하면 내린다. 터널은 `app.json`의 존재가 켬 표시다. */
export function reconcileTunnel(dir = shareDir(), tdir = tunnelDir(), hroot?: string) {
  const on = existsSync(path.join(tdir, "app.json"));
  if (tunnelWanted(dir, Date.now(), tdir, hroot)) {
    if (!on) ensureShareTunnel(dir, tdir);
  } else if (on) {
    stopTunnel(tdir, "app");
    rmSync(path.join(dir, OWNED), { force: true });
  }
}

/** 공유 링크: `tunnel/app.json`의 공개 주소 + `/api/share/v1`. 터널이 아직 안 떴으면 null. */
export function shareLink(tdir = tunnelDir()): string | null {
  const rec = readJson(path.join(tdir, "app.json")) as { public_url?: unknown } | null;
  const base = typeof rec?.public_url === "string" ? rec.public_url.replace(/\/+$/, "") : "";
  return base ? `${base}/api/share/v1` : null;
}

export type ShareView = { engines: string[]; defaultName: string; unusedKeys: number; conns: ConnRec[]; cards: ConnCard[] };

export function readShare(dir = shareDir(), now = Date.now()): ShareView {
  return {
    engines: ENGINES.map((e) => e.id),
    defaultName: os.hostname().replace(/\.local$/, "").slice(0, 60) || "worker",
    unusedKeys: readKeys(dir).filter((k) => !k.used_at && Date.parse(k.expires_at) > now).length,
    conns: listConns(dir).filter((c) => c.state === "approved"),
    cards: listPendingCards(dir, now),
  };
}
