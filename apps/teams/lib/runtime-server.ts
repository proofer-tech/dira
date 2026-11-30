/** P585-4 호스트 런타임 서버 - P478 `/api/runtime/v1/` 계약의 서버 쪽(DESIGN.md P585 §값 공유 워커).
 *  공유 워커 주인의 `remote.py`가 호스트(이 앱)에 붙는다. 판정은 전부 여기고 라우트는 얇은 껍데기다.
 *  신뢰 경계: 런타임 토큰(`drt_`)을 `~/.config/dira/hosting/<프로젝트 id>/workers.json`의 SHA-256과 상수 시간으로 대조한다.
 *  티켓 큐는 `tickets.py`(select - claim - reapclear)를 부르기만 하고 상태 규칙을 새로 쓰지 않는다.
 *  `workers.json` 모양(등록 화면 P585-5가 쓴다): `{workers: [{name, slug, token_sha256, runtime_id?}]}`.
 *  // ponytail: 상태(`state.json`)는 읽고-고치고-rename이다. 앱 서버 한 프로세스가 쓰는 전제라 락이 없다. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, appendFileSync, statSync, linkSync, unlinkSync, openSync, closeSync, writeSync, constants } from "node:fs";
import path from "node:path";
import { localDir } from "./paths.ts";
import { getProject } from "./projects.ts";
import { engineRepo } from "./workers.ts";
import { resolveAllEnv } from "./project-env.ts";

export const SIGNAL_TIMEOUT_MS = 300_000;
const MAX_EVENTS = 500;
const MAX_HANDOFFS = 20;
const MAX_BODY = 1 << 20;
const STEM_RE = /^[\w-]{1,80}$/;
const PERSONA_RE = /^[A-Za-z0-9_-]+$/;
const FM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HANDOFF_DROP = new Set(["ticket", "owner", "pid", "session_id", "assigned_at", "claimed_at", "remote_job", "awaiting", "inbox", "transcript"]);

type Worker = { name: string; slug: string; token_sha256: string; runtime_id?: string };
type Job = { slug: string; state: string; step?: string; command?: string | null; branch?: string; revoked?: boolean; merged?: boolean; at: number };
type State = { runtimes: Record<string, { slug: string; signal_at: number; tools?: unknown }>; jobs: Record<string, Job> };
type Ctx = { project: string; root: string; dir: string; worker: Worker; rid: string; now: number; deps: Deps };

export type Deps = {
  now?: () => number;
  local?: string;
  /** `tickets.py`가 있는 엔진 저장소. 기본은 `engineRepo()`. */
  engine?: string;
  env?: (root: string) => Promise<Record<string, string>>;
  pid?: number;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, error: string) => json(status, { error });
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const oneLine = (v: unknown) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
function writeAtomic(file: string, body: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, file);
}

const hostingDir = (local: string) => path.join(local, "hosting");
const statePath = (c: Pick<Ctx, "dir">) => path.join(c.dir, "state.json");
const loadState = (c: Pick<Ctx, "dir">): State => {
  const s = readJson<Partial<State>>(statePath(c), {});
  return { runtimes: s.runtimes ?? {}, jobs: s.jobs ?? {} };
};
const saveState = (c: Pick<Ctx, "dir">, s: State) => writeAtomic(statePath(c), JSON.stringify(s));

/** 토큰 -> (프로젝트 id, 워커). 해시를 전부 대조해 시간 차로 어느 항목이 맞는지 새지 않게 한다. */
function authenticate(local: string, header: string | null): { project: string; worker: Worker } | null {
  const m = /^Bearer (drt_[A-Za-z0-9_-]{16,128})$/.exec(header ?? "");
  if (!m) return null;
  const want = Buffer.from(sha256(m[1]), "hex");
  let hit: { project: string; worker: Worker } | null = null;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(hostingDir(local));
  } catch {}
  for (const project of dirs) {
    const list = readJson<{ workers?: Worker[] }>(path.join(hostingDir(local), project, "workers.json"), {}).workers ?? [];
    for (const w of list) {
      const have = Buffer.from(String(w.token_sha256 ?? ""), "hex");
      if (have.length === want.length && timingSafeEqual(have, want)) hit = { project, worker: w };
    }
  }
  return hit;
}

// ---- 엔진 호출 ----

const run = promisify(execFile);
async function py(c: Ctx, args: string[]): Promise<string> {
  const { stdout } = await run("python3", [path.join(engineOf(c.deps), "tickets.py"), ...args], {
    env: { ...process.env, TICKET_LOCAL: c.deps.local ?? localDir() },
    timeout: 30_000,
  });
  return stdout;
}
function engineOf(d: Deps): string {
  if (d.engine) return d.engine;
  const e = engineRepo();
  if ("error" in e) throw new Error(e.error);
  return e.path;
}

const wipPath = (c: Ctx, hash: string) => path.join(c.root, "tickets", `${hash}.wip.md`);
const splitFm = (text: string) => {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  return m ? { fm: m[1], rest: text.slice(m[0].length) } : { fm: "", rest: text };
};
const fmGet = (fm: string, key: string) => new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(fm)?.[1].trim().replace(/^["']|["']$/g, "") ?? "";

// ---- reap 보호 락 ----

const lockDir = (c: Ctx, slug: string) => {
  const name = `r-${slug}`;
  const h = createHash("sha1").update(`${c.root}/workers/${name}`).digest("hex").slice(0, 8);
  return path.join(c.deps.local ?? localDir(), "run", `${name}-${h}.lock`);
};
/** 원격 워커가 쥔 티켓이 있으면 앱 서버 pid를 락에 둔다. 없으면 락을 지운다. */
function syncLocks(c: Ctx, s: State) {
  for (const slug of new Set(Object.values(s.runtimes).map((r) => r.slug).concat(Object.values(s.jobs).map((j) => j.slug)))) {
    const held = Object.values(s.jobs).some((j) => j.slug === slug && !j.revoked && (j.state === "running" || j.state === "awaiting" || j.state === "claimed"));
    const d = lockDir(c, slug);
    if (held) {
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, "pid"), String(c.deps.pid ?? process.pid));
    } else rmSync(d, { recursive: true, force: true });
  }
}

/** 신호가 300초 끊긴 원격 워커의 티켓을 열린 상태로 돌려보내고 그 작업을 회수 표시한다(이후 상태 보고는 410). */
async function sweep(c: Ctx, s: State) {
  let changed = false;
  for (const [hash, j] of Object.entries(s.jobs)) {
    if (j.revoked || j.state === "done" || j.state === "failed") continue;
    const sig = Object.values(s.runtimes).find((r) => r.slug === j.slug)?.signal_at ?? 0;
    if (c.now - sig <= SIGNAL_TIMEOUT_MS) continue;
    await release(c, hash);
    j.revoked = true;
    changed = true;
  }
  if (changed) saveState(c, s);
}
async function release(c: Ctx, hash: string) {
  const p = wipPath(c, hash);
  if (existsSync(p)) await py(c, ["reapclear", p]).catch(() => {});
}

// ---- 핸들러 ----

async function claimJobs(c: Ctx, req: Request, s: State): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { max?: unknown };
  const max = Math.min(4, Math.max(1, Number(b.max) || 1));
  s.runtimes[c.rid] ??= { slug: c.worker.slug, signal_at: c.now };
  const rows = (await py(c, ["select", c.root])).split("\n").filter(Boolean).map((l) => l.split("|"));
  const jobs: unknown[] = [];
  let env: Record<string, string> | null = null;
  for (const r of rows) {
    if (jobs.length >= max) break;
    const [file, hash, kind, persona, , , , squad] = r;
    const who = persona || squad;
    if (kind !== "work" || !PERSONA_RE.test(who ?? "") || !/^[\w-]{1,80}$/.test(hash)) continue;
    let dst: string;
    try {
      dst = (await py(c, ["claim", file])).trim();
    } catch {
      continue; // 다른 쪽이 먼저 잡았다
    }
    const owner = `${who} / r-${c.worker.slug}-${hash.slice(0, 8)}`;
    await py(c, ["assign", dst, `r-${c.worker.slug}`, owner]);
    const { fm, rest } = splitFm(readFileSync(dst, "utf8"));
    env ??= await (c.deps.env ?? resolveAllEnv)(c.root);
    const job: Record<string, unknown> = {
      job_id: hash, title: fmGet(fm, "title"), persona: who, body: rest.replace(/^\n/, ""),
      job_token: `djt_${randomBytes(32).toString("base64url")}`,
      job_token_expires_at: new Date(c.now + 24 * 3600_000).toISOString(),
      env,
    };
    for (const k of ["priority", "duedate"]) if (fmGet(fm, k)) job[k] = fmGet(fm, k);
    s.jobs[hash] = { slug: c.worker.slug, state: "claimed", at: c.now };
    jobs.push(job);
  }
  saveState(c, s);
  syncLocks(c, s);
  return json(200, { jobs });
}

function heldJob(c: Ctx, s: State, hash: string): Job | Response {
  const j = s.jobs[hash];
  if (!STEM_RE.test(hash) || !j || j.slug !== c.worker.slug) return fail(404, "unknown_job");
  if (j.revoked || !existsSync(wipPath(c, hash))) return fail(410, "job_revoked");
  return j;
}

function appendSection(file: string, text: string, fmSet?: Record<string, string>) {
  let t = readFileSync(file, "utf8");
  if (fmSet) {
    const { fm, rest } = splitFm(t);
    const lines = fm.split("\n");
    for (const [k, v] of Object.entries(fmSet)) {
      const i = lines.findIndex((l) => l.startsWith(`${k}:`));
      if (i >= 0) lines[i] = `${k}: ${v}`;
      else lines.push(`${k}: ${v}`);
    }
    t = `---\n${lines.join("\n")}\n---\n${rest}`;
  }
  if (!t.endsWith("\n")) t += "\n";
  writeAtomic(file, `${t}\n${text.replace(/\s+$/, "")}\n`);
}

/** 새 파일은 O_EXCL로만 만든다. */
function createExcl(file: string, text: string) {
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

function writeHandoffs(c: Ctx, list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const made: string[] = [];
  for (const h of list.slice(0, MAX_HANDOFFS)) {
    const o = h as { fm?: unknown; body?: unknown };
    let pairs: [string, string][] = [];
    if (typeof o.fm === "string") pairs = o.fm.split("\n").flatMap((l) => { const m = /^([A-Za-z_]\w*):\s*(.*)$/.exec(l); return m ? [[m[1], m[2]] as [string, string]] : []; });
    else if (o.fm && typeof o.fm === "object") pairs = Object.entries(o.fm as Record<string, unknown>).map(([k, v]) => [k, oneLine(v)]);
    pairs = pairs.filter(([k]) => FM_KEY_RE.test(k) && !HANDOFF_DROP.has(k));
    for (let tries = 0; tries < 5; tries++) {
      const hash = randomBytes(4).toString("hex");
      const file = path.join(c.root, "tickets", `${hash}.md`);
      const text = `---\nticket: ${hash}\n${pairs.map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n${String(o.body ?? "").slice(0, MAX_BODY)}\n`;
      try {
        createExcl(file, text);
        made.push(hash);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }
  return made;
}

async function status(c: Ctx, req: Request, s: State, hash: string): Promise<Response> {
  const j = heldJob(c, s, hash);
  if (j instanceof Response) return j;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const st = oneLine(b?.state);
  if (!b || !["running", "awaiting", "done", "failed"].includes(st)) return fail(400, "bad_state");
  const p = wipPath(c, hash);
  if (st === "done") {
    const branch = oneLine(b.branch);
    if (b.branch !== undefined && !/^[\w./-]{1,200}$/.test(branch)) return fail(400, "bad_branch");
    let text = typeof b.body === "string" ? b.body.slice(0, MAX_BODY) : "";
    text += `${text ? "\n\n" : ""}## 결과 (공유 워커)\n\n${branch ? `- 브랜치: ${branch}\n` : ""}`;
    appendSection(p, text);
    const handoffs = writeHandoffs(c, b.handoffs);
    const dst = path.join(c.root, "tickets", `${hash}.done.md`);
    linkSync(p, dst); // 이미 있으면 EEXIST - 덮지 않는다
    unlinkSync(p);
    j.state = "done";
    if (branch) { j.branch = branch; j.merged = false; }
    saveState(c, s);
    syncLocks(c, s);
    return json(200, { ok: true, handoffs });
  }
  if (st === "failed") {
    await release(c, hash);
    j.state = "failed";
    j.revoked = true;
  } else j.state = st;
  j.at = c.now;
  saveState(c, s);
  syncLocks(c, s);
  return json(200, { ok: true });
}

async function questions(c: Ctx, req: Request, s: State, hash: string): Promise<Response> {
  const j = heldJob(c, s, hash);
  if (j instanceof Response) return j;
  const b = (await req.json().catch(() => null)) as { stem?: unknown; markdown?: unknown } | null;
  const stem = String(b?.stem ?? "");
  if (!STEM_RE.test(stem) || typeof b?.markdown !== "string" || !b.markdown.trim()) return fail(400, "bad_question");
  const p = wipPath(c, hash);
  const { fm } = splitFm(readFileSync(p, "utf8"));
  const deps = fmGet(fm, "deps").replace(/^\[|\]$/g, "").split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  if (!deps.includes(stem)) deps.push(stem);
  appendSection(p, b.markdown.slice(0, MAX_BODY), { awaiting: stem, deps: deps.join(", ") });
  j.state = "awaiting";
  saveState(c, s);
  return json(200, { ok: true });
}

function answers(c: Ctx, s: State): Response {
  const out: unknown[] = [];
  for (const [hash, j] of Object.entries(s.jobs)) {
    if (j.slug !== c.worker.slug || j.revoked || j.state !== "awaiting") continue;
    const p = wipPath(c, hash);
    if (!existsSync(p)) continue;
    const stem = fmGet(splitFm(readFileSync(p, "utf8")).fm, "awaiting");
    const f = path.join(c.root, "tickets", `${stem}.done.md`);
    if (!STEM_RE.test(stem) || !existsSync(f)) continue;
    out.push({ job_id: hash, stem, markdown: splitFm(readFileSync(f, "utf8")).rest.replace(/^\n/, "") });
  }
  return json(200, { answers: out });
}

async function events(c: Ctx, req: Request, s: State, hash: string): Promise<Response> {
  const j = heldJob(c, s, hash);
  if (j instanceof Response) return j;
  const b = (await req.json().catch(() => null)) as { events?: unknown } | null;
  if (!Array.isArray(b?.events)) return fail(400, "bad_events");
  const evs = b.events.slice(0, MAX_EVENTS).filter((e) => e && typeof e === "object");
  const file = path.join(c.dir, "events", `${hash}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!existsSync(file) || statSync(file).size < 2 << 20) appendFileSync(file, evs.map((e) => JSON.stringify(e)).join("\n") + (evs.length ? "\n" : ""), { mode: 0o600 });
  const last = evs[evs.length - 1] as { step?: unknown; command?: unknown } | undefined;
  if (last) {
    j.step = oneLine(last.step).slice(0, 80);
    j.command = last.command == null ? null : oneLine(last.command).slice(0, 300);
    saveState(c, s);
  }
  return json(200, { ok: true });
}

/** `<dir>` 아래 텍스트 파일 -> {상대경로: 본문}. 숨김 파일 - memory/ - 큰 파일은 뺀다(페르소나 개인 기록은 안 나간다). */
function readTree(base: string, skipMemory: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || (skipMemory && e.name === "memory")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile() && statSync(path.join(d, e.name)).size <= 512 * 1024) out[r] = readFileSync(path.join(d, e.name), "utf8");
    }
  };
  if (existsSync(base)) walk(base, "");
  return out;
}
function bundle(key: "personas" | "protocols", root: string): Response {
  const dir = path.join(root, key);
  let inner: Record<string, unknown>;
  if (key === "personas") {
    const personas: Record<string, Record<string, string>> = {};
    if (existsSync(dir)) for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && PERSONA_RE.test(e.name)) personas[e.name] = readTree(path.join(dir, e.name), true);
    inner = { personas };
  } else inner = { protocols: readTree(dir, false) };
  const sha = sha256(JSON.stringify(inner));
  const raw = JSON.stringify({ version: sha.slice(0, 12), ...inner });
  return json(200, { version: sha.slice(0, 12), sha256: sha256(raw), bundle: raw });
}

/** 라우트가 부르는 단일 진입점. `parts`는 `/api/runtime/v1/` 뒤의 경로 조각이다. */
export async function handleRuntime(req: Request, parts: string[], deps: Deps = {}): Promise<Response> {
  const local = deps.local ?? localDir();
  const [a, b, c2] = parts;
  if (a === "device" || (a === "objects" && req.method === "PUT")) return fail(404, "not_found");
  const au = authenticate(local, req.headers.get("authorization"));
  if (!au) return fail(401, "unauthorized");
  const project = await getProject(au.project);
  if (!project) return fail(404, "project_gone");
  const now = (deps.now ?? Date.now)();
  const rid = au.worker.runtime_id ?? `rt_${au.worker.slug}`;
  const c: Ctx = { project: au.project, root: project.root, dir: path.join(hostingDir(local), au.project), worker: au.worker, rid, now, deps };
  const s = loadState(c);
  await sweep(c, s);
  const m = req.method;
  try {
    if (a === "runtimes" && !b && m === "POST") {
      s.runtimes[rid] = { slug: au.worker.slug, signal_at: now };
      saveState(c, s);
      return json(200, { runtime_id: rid });
    }
    if (a === "runtimes" && b === rid && c2 === "heartbeat" && m === "POST") {
      const body = (await req.json().catch(() => ({}))) as { tools?: unknown };
      s.runtimes[rid] = { slug: au.worker.slug, signal_at: now, tools: body.tools };
      saveState(c, s);
      return json(200, { ok: true });
    }
    if (a === "runtimes" && b === rid && !c2 && m === "DELETE") {
      for (const [h, j] of Object.entries(s.jobs)) if (j.slug === au.worker.slug && !j.revoked && j.state !== "done" && j.state !== "failed") { await release(c, h); j.revoked = true; }
      delete s.runtimes[rid];
      saveState(c, s);
      syncLocks(c, s);
      return json(200, { ok: true });
    }
    if (a === "jobs" && b === "claim" && m === "POST") return await claimJobs(c, req, s);
    if (a === "jobs" && b && m === "POST") {
      if (c2 === "status") return await status(c, req, s, b);
      if (c2 === "events") return await events(c, req, s, b);
      if (c2 === "questions") return await questions(c, req, s, b);
    }
    if (a === "answers" && m === "GET") return answers(c, s);
    if (a === "personas" && b === "bundle" && m === "GET") return bundle("personas", c.root);
    if (a === "protocols" && b === "bundle" && m === "GET") return bundle("protocols", c.root);
    if (a === "schema" && b === "bundle" && m === "GET") return fail(404, "not_found");
    if (a === "reads" && m === "GET") return json(200, { reads: [] });
    if (a === "writes" && m === "GET") return json(200, { writes: [] });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return fail(409, "conflict");
    return fail(500, "server_error");
  }
  return fail(404, "not_found");
}
