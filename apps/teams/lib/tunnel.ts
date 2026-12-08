/** P584-5 외부 접속 - 설정 `MCP` 절이 읽고 쓰는 `~/.config/dira/tunnel/` 파일들(DESIGN.md P584 §값).
 *  `tunnel.py`(엔진)가 같은 파일을 읽고 쓴다. 이 쪽은 앱이 하는 몫만 한다: 켬 표시 읽기, `pending/`의 결정 쓰기,
 *  `oauth.json`의 grant 지우기와 사전 등록 클라이언트 더하기, 정적 토큰 만들기.
 *  server-only(`node:*`). 신뢰 경계: 화면이 넘기는 id는 파일 이름이 되므로 `SAFE_ID`로 서버에서 거른다.
 *  ponytail: `oauth.json`은 읽고-고치고-임시 파일 rename이다. tunnel.py가 같은 순간 쓰면 한쪽이 진다(드문 일).
 *  동시 쓰기가 문제가 되면 tunnel.py와 같은 락 파일을 도입한다. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { registryPath } from "./projects.ts";
import { engineRepo } from "./workers.ts";
import { cleanGuestName } from "./guest.ts";
import { isProjectOpen } from "./hosting.ts";

export type TunnelProc = { pid: number; startedAt: string | null; command: string };
export type RemoteView = { on: boolean; mcpUrl: string | null; staticToken: boolean; processes: TunnelProc[] };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `ps -axo pid=,lstart=,command=` 출력에서 어떤 인자의 basename이 tunnel.py이고 바로 다음 인자가 `name`인 줄을 모은다
 *  (P614 결정 1, 엔진 tunnel.py find_same_name과 같은 규칙 - 코드는 나누지 않는다). 시작 시각은 로컬 시각 문자열 `YYYY-MM-DDTHH:MM:SS`. */
export function parseTunnelProcs(psOut: string, name = "mcp"): TunnelProc[] {
  const out: TunnelProc[] = [];
  for (const line of psOut.split("\n")) {
    const w = line.trim().split(/\s+/);
    if (w.length < 7 || !/^\d+$/.test(w[0])) continue;
    const args = w.slice(6);
    if (args[0].split("/").pop() === "grep") continue; // 검색 명령 자신은 터널이 아니다
    if (!args.some((a, i) => a.split("/").pop() === "tunnel.py" && args[i + 1] === name)) continue;
    const mo = MONTHS.indexOf(w[2]) + 1;
    const startedAt = mo && /^\d+$/.test(w[3]) && /^\d+$/.test(w[5])
      ? `${w[5]}-${String(mo).padStart(2, "0")}-${w[3].padStart(2, "0")}T${w[4]}`
      : null;
    out.push({ pid: Number(w[0]), startedAt, command: args.join(" ") });
  }
  return out;
}

/** ponytail: 읽을 때마다 ps 한 번. 설정 화면이 열려 있는 동안만 불린다. */
export function listTunnelProcs(name = "mcp"): TunnelProc[] {
  try {
    return parseTunnelProcs(execFileSync("ps", ["-axo", "pid=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }), name);
  } catch {
    return [];
  }
}
export type PendingCard = {
  id: string; clientName: string; host: string; confirm: string; createdAt: string;
  /** P585: `kind: "guest"` 승인 파일이면 손님 카드다. `clientName`은 손님이 적은 이름, `project`는 `next`의 `/p/<id>`. */
  kind: "mcp" | "guest" | "ema_setup"; project: string;
};
export type GuestInfo = { name: string; project: string; scope: "view" | "edit" };
export type GrantRow = { grantId: string; clientName: string; createdAt: string; lastUsedAt: string; guest: GuestInfo | null };
export type EmaView = { issuer: string; emails: string[] };
export type HostingView = { on: boolean; publicUrl: string | null };

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const PENDING_TTL_MS = 5 * 60 * 1000; // 인가 화면이 5분 뒤 만료 문구를 보인다 - 카드도 같이 지운다

export const tunnelDir = (): string => path.join(path.dirname(registryPath()), "tunnel");

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** 0600 임시 파일 뒤 rename. 새 파일이든 교체든 같다. */
function atomicWrite(file: string, body: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (n: number) => randomBytes(n).toString("base64url");

/** 켬 표시 = `mcp.json`의 존재. 공개 MCP URL = `public_url` + `/mcp`. */
export function readRemote(dir = tunnelDir(), processes: TunnelProc[] = listTunnelProcs("mcp")): RemoteView {
  const rec = readJson(path.join(dir, "mcp.json")) as { public_url?: unknown } | null;
  const staticToken = existsSync(path.join(dir, "static-token"));
  if (!rec) return { on: existsSync(path.join(dir, "mcp.json")), mcpUrl: null, staticToken, processes };
  const base = typeof rec.public_url === "string" ? rec.public_url.replace(/\/+$/, "") : "";
  return { on: true, mcpUrl: base ? `${base}/mcp` : null, staticToken, processes };
}

export const claudeCodeCommand = (mcpUrl: string) => `claude mcp add --transport http dira ${mcpUrl}`;

/** `redirect_uri`의 호스트만. 파싱이 안 되면 빈 문자열 - 카드는 호스트 없이 뜬다. */
export function hostOf(uri: unknown): string {
  try {
    return typeof uri === "string" ? new URL(uri).host : "";
  } catch {
    return "";
  }
}

/** 확인 문자: 파일에 `confirm`(4자)이 있으면 그것이다(tunnel.py가 인가 화면에 보인 값). 없으면 `request_id` 앞 4자(대문자).
 *  ponytail: 스펙 값 표의 pending 모양에 확인 문자 칸이 없어 둘 다 받는다. tunnel.py가 `confirm`을 쓰면 첫째 갈래만 탄다. */
export function listPending(dir = tunnelDir(), now = Date.now(), hroot?: string): PendingCard[] {
  const pdir = path.join(dir, "pending");
  let names: string[] = [];
  try {
    names = readdirSync(pdir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: PendingCard[] = [];
  for (const n of names) {
    const id = n.slice(0, -5);
    if (!SAFE_ID.test(id)) continue;
    const rec = readJson(path.join(pdir, n)) as Record<string, unknown> | null;
    if (!rec || typeof rec !== "object" || rec.decision) continue; // 이미 결정됐으면 에이전트가 곧 지운다
    const created = typeof rec.created_at === "string" ? Date.parse(rec.created_at) : NaN;
    if (Number.isFinite(created) && now - created > PENDING_TTL_MS) continue;
    const guest = rec.kind === "guest";
    // P586: 닫힌 프로젝트로 온 손님 요청은 앱이 읽는 즉시 거절하고 목록에서 뺀다(엔진은 안 고친다)
    if (guest && !isProjectOpen(String(rec.project ?? ""), hroot)) {
      decidePending(id, "deny", dir, undefined, hroot);
      continue;
    }
    const confirm = typeof rec.confirm === "string" && rec.confirm ? rec.confirm : id.slice(0, 4).toUpperCase();
    out.push({
      id,
      clientName: guest
        ? cleanGuestName(String(rec.guest_name ?? ""))
        : typeof rec.client_name === "string" && rec.client_name ? rec.client_name : String(rec.client_id ?? ""),
      host: hostOf(rec.redirect_uri),
      kind: guest ? "guest" : rec.kind === "ema_setup" ? "ema_setup" : "mcp",
      project: guest && SAFE_ID.test(String(rec.project ?? "")) ? String(rec.project) : "",
      confirm,
      createdAt: typeof rec.created_at === "string" ? rec.created_at : "",
    });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** `승인`/`거절`: 그 파일에 `decision`을 원자 교체로 쓴다. 없는 id나 이미 결정된 것은 false.
 *  손님 승인 파일(`kind: "guest"`)은 승인 때 `guest: {name, project, scope}`를 같이 쓴다. 이름은 호스트가 카드에서 고친 값이고,
 *  프로젝트는 **파일에 적힌 값**만 쓴다(화면이 넘긴 값은 안 믿는다 - 다른 프로젝트로 범위를 넓히는 길을 닫는다). */
export function decidePending(
  id: string,
  decision: "approve" | "deny",
  dir = tunnelDir(),
  guest?: { name: string; scope: "view" | "edit" },
  hroot?: string,
): boolean {
  if (!SAFE_ID.test(id) || (decision !== "approve" && decision !== "deny")) return false;
  const file = path.join(dir, "pending", `${id}.json`);
  const rec = readJson(file) as Record<string, unknown> | null;
  if (!rec || typeof rec !== "object" || rec.decision) return false;
  if (rec.kind === "guest" && decision === "approve") {
    const name = cleanGuestName(guest?.name ?? String(rec.guest_name ?? ""));
    const project = String(rec.project ?? "");
    if (!name || !SAFE_ID.test(project) || !isProjectOpen(project, hroot) || (guest?.scope !== "view" && guest?.scope !== "edit")) return false;
    atomicWrite(file, JSON.stringify({ ...rec, decision, guest: { name, project, scope: guest.scope } }));
    return true;
  }
  atomicWrite(file, JSON.stringify({ ...rec, decision }));
  return true;
}

type OauthFile = { clients?: Record<string, unknown>[]; grants?: Record<string, unknown>[]; [k: string]: unknown };

const readOauth = (dir: string): OauthFile => {
  const rec = readJson(path.join(dir, "oauth.json"));
  return rec && typeof rec === "object" ? (rec as OauthFile) : {};
};

export function listGrants(dir = tunnelDir()): GrantRow[] {
  const o = readOauth(dir);
  const names = new Map<string, string>();
  for (const c of o.clients ?? []) if (typeof c.client_id === "string") names.set(c.client_id, String(c.client_name ?? c.client_id));
  return (o.grants ?? [])
    .filter((g) => typeof g.grant_id === "string")
    .map((g) => ({
      grantId: g.grant_id as string,
      clientName: names.get(String(g.client_id)) ?? String(g.client_id ?? ""),
      createdAt: String(g.created_at ?? ""),
      lastUsedAt: String(g.last_used_at ?? ""),
      guest: guestOf(g.guest),
    }));
}

function guestOf(v: unknown): GuestInfo | null {
  const g = v as Record<string, unknown> | null;
  if (!g || typeof g !== "object" || typeof g.name !== "string" || typeof g.project !== "string") return null;
  return { name: g.name, project: g.project, scope: g.scope === "edit" ? "edit" : "view" };
}

/** 손님 범위 바꾸기: 그 grant의 `guest.scope`만 고친다. 손님 grant가 아니면 false. */
export function setGuestScope(grantId: string, scope: "view" | "edit", dir = tunnelDir()): boolean {
  if (!SAFE_ID.test(grantId) || (scope !== "view" && scope !== "edit")) return false;
  const o = readOauth(dir);
  let hit = false;
  const grants = (o.grants ?? []).map((g) => {
    if (g.grant_id !== grantId || !guestOf(g.guest)) return g;
    hit = true;
    return { ...g, guest: { ...(g.guest as object), scope } };
  });
  if (hit) atomicWrite(path.join(dir, "oauth.json"), JSON.stringify({ ...o, grants }));
  return hit;
}

/** 호스팅 켬 표시 = `app.json`의 존재(P585 `dira tunnel app`). 공개 주소 = `public_url`. */
export function readHosting(dir = tunnelDir()): HostingView {
  const rec = readJson(path.join(dir, "app.json")) as { public_url?: unknown } | null;
  const on = existsSync(path.join(dir, "app.json"));
  return { on, publicUrl: rec && typeof rec.public_url === "string" ? rec.public_url.replace(/\/+$/, "") : null };
}

/** `연결 끊기`: 그 grant를 지운다(액세스와 리프레시가 같이 죽는다). 지웠으면 true. */
export function revokeGrant(grantId: string, dir = tunnelDir()): boolean {
  if (!SAFE_ID.test(grantId)) return false;
  const o = readOauth(dir);
  const grants = o.grants ?? [];
  const next = grants.filter((g) => g.grant_id !== grantId);
  if (next.length === grants.length) return false;
  atomicWrite(path.join(dir, "oauth.json"), JSON.stringify({ ...o, grants: next }));
  return true;
}

/** 정적 토큰: 원문은 반환값으로 한 번만 나가고 파일에는 SHA-256 hex만 남는다(`static-token`, 0600). 다시 만들면 옛 것은 죽는다. */
export function createStaticToken(dir = tunnelDir()): string {
  const token = `dts_${b64url(32)}`;
  atomicWrite(path.join(dir, "static-token"), sha256(token));
  return token;
}

/** 사전 등록 클라이언트: `client_id`와 시크릿을 한 번 돌려주고 `oauth.json`에는 `secret_hash`만 남긴다. */
export function createPrereg(name: string, dir = tunnelDir()): { clientId: string; secret: string } | null {
  const clean = name.trim().slice(0, 100);
  if (!clean) return null;
  const clientId = randomUUID();
  const secret = `dcs_${b64url(32)}`;
  const o = readOauth(dir);
  const clients = [
    ...(o.clients ?? []),
    { client_id: clientId, client_name: clean, redirect_uris: [], secret_hash: sha256(secret), kind: "preregistered" },
  ];
  atomicWrite(path.join(dir, "oauth.json"), JSON.stringify({ ...o, clients }));
  return { clientId, secret };
}

export function removeTunnelFiles(dir = tunnelDir(), name: "mcp" | "app" = "mcp") {
  rmSync(path.join(dir, `${name}.json`), { force: true });
}

/** `tunnel.py` 위치 - `kick.ts`의 `dispatchPy`와 같은 순서(설치본 엔진 -> `bin/engines/`). 없으면 null. */
export function tunnelPy(): string | null {
  if (process.env.DIRA_TUNNEL_PY) return process.env.DIRA_TUNNEL_PY;
  const repo = engineRepo();
  const cands = [
    ..."path" in repo ? [path.join(repo.path, "tunnel.py")] : [],
    path.join(os.homedir(), ".config", "dira", "bin", "engines", "tunnel.py"),
  ];
  return cands.find((c) => existsSync(c)) ?? null;
}

/** P591: 이 서버가 듣는 포트. 데스크톱은 `PORT`로 넘기고, 없으면 dev/start 스크립트 기본값 7331이다. */
export const appPort = (): number => Number(process.env.PORT) || 7331;

/** P591: `run/app.json`에 `{pid, port, started_at}`을 쓴다(0600). tunnel.py가 요청마다 읽어 포트를 정한다. */
export function writeAppJson(): void {
  atomicWrite(path.join(path.dirname(registryPath()), "run", "app.json"), JSON.stringify({ pid: process.pid, port: appPort(), started_at: new Date().toISOString() }));
}

/** 스위치를 켠다: `tunnel.py <대상>`을 떼어 띄운다(처음 뜰 때 터널과 `<대상>.json`을 만든다). 그 뒤 상주는 keepalive가 맡는다. */
export function startTunnel(target: "mcp" | "app" = "mcp"): boolean {
  const py = tunnelPy();
  if (!py) return false;
  const child = spawn("python3", [py, target], { detached: true, stdio: "ignore", env: { ...process.env, DIRA_APP_PORT: String(appPort()) } });
  child.on("error", () => {});
  child.unref();
  return true;
}

/** 스위치를 끈다: `tunnel.py down mcp`(중계의 터널과 로컬 파일을 지운다). 엔진이 없으면 켬 표시만 지워 keepalive가 안 살리게 한다. */
export function stopTunnel(dir = tunnelDir(), target: "mcp" | "app" = "mcp") {
  const py = tunnelPy();
  if (py) {
    const child = spawn("python3", [py, "down", target], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } else rmSync(path.join(dir, `${target}.json`), { force: true });
}

/** P605-4 Claude 자동 연결: `ema.json` `{issuer, emails, set_at}`(0600). tunnel.py가 같은 파일을 게이트마다 읽는다.
 *  쓸 때는 읽은 객체를 펼쳐 다른 칸을 유지한다. 신뢰 경계: 발급자는 정규식, 주소는 `EMAIL_RE`로 서버에서 거른다. */
export const EMA_ISSUER_RE = /^https:\/\/identity\.anthropic\.com\/issuers\/[A-Za-z0-9_-]{1,100}$/;
const EMAIL_RE = /^[^\s@,;<>"]{1,64}@[^\s@,;<>"]{1,255}$/;

const readEmaRaw = (dir: string): Record<string, unknown> => {
  const rec = readJson(path.join(dir, "ema.json"));
  return rec && typeof rec === "object" && !Array.isArray(rec) ? (rec as Record<string, unknown>) : {};
};

export function readEma(dir = tunnelDir()): EmaView {
  const r = readEmaRaw(dir);
  return {
    issuer: typeof r.issuer === "string" ? r.issuer : "",
    emails: Array.isArray(r.emails) ? r.emails.filter((e): e is string => typeof e === "string") : [],
  };
}

const writeEma = (dir: string, patch: Record<string, unknown>) => {
  const r = readEmaRaw(dir);
  const v = readEma(dir);
  atomicWrite(path.join(dir, "ema.json"), JSON.stringify({ set_at: "", ...r, issuer: v.issuer, emails: v.emails, ...patch }));
};

/** 발급자 저장(빈 문자열 = 지우기). 정규식 밖이면 false. */
export function setEmaIssuer(issuer: string, dir = tunnelDir()): boolean {
  const v = issuer.trim();
  if (v !== "" && !EMA_ISSUER_RE.test(v)) return false;
  writeEma(dir, { issuer: v, set_at: new Date().toISOString() });
  return true;
}

/** 허용 이메일 추가: 소문자로 맞추고 중복은 무시(true). 모양이 틀리면 false. */
export function addEmaEmail(email: string, dir = tunnelDir()): boolean {
  const e = email.trim().toLowerCase();
  if (!EMAIL_RE.test(e)) return false;
  const v = readEma(dir);
  if (!v.emails.some((x) => x.toLowerCase() === e)) writeEma(dir, { emails: [...v.emails, e] });
  return true;
}

export function removeEmaEmail(email: string, dir = tunnelDir()): boolean {
  const e = email.trim().toLowerCase();
  const v = readEma(dir);
  const next = v.emails.filter((x) => x.toLowerCase() !== e);
  if (next.length === v.emails.length) return false;
  writeEma(dir, { emails: next });
  return true;
}
