#!/usr/bin/env python3
"""원격 큐 - 연결 설정, 자격 증명, connect/disconnect, sync 골격 (DESIGN.md P478).

표준 라이브러리만 쓴다. remote.json이 없는 큐에서는 전부 아무것도 안 하고 rc 0이다.
"""
import argparse
import concurrent.futures
import datetime
import glob
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

API = "/api/runtime/v1/"
SYNC_INTERVAL = 10  # 초. 직전 sync 뒤 이 시간이 안 지났으면 빠진다
LOCK_STALE = 120  # 초. timeout 20에 죽은 sync가 남긴 락을 이 시간 뒤 치운다
ALREADY = "이 프로젝트는 이미 다른 워크스페이스에 연결돼 있습니다"


class Unauthorized(Exception):
    pass


def cfg_home():
    return os.path.join(os.path.expanduser("~"), ".config", "dira", "remote")


def ws_dir(ws):
    # 워크스페이스 id는 서버가 준 값이라 경로 이탈을 막는다
    if not ws or ws in (".", "..") or "/" in ws or "\\" in ws or "\0" in ws:
        raise ValueError("workspace_id가 올바르지 않습니다")
    return os.path.join(cfg_home(), ws)


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_json(path, obj, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.tmp-%d" % (path, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def load_config(root):
    return read_json(os.path.join(root, "remote.json"))


ROOT_FILES = ("last-sync", "manifest.json", "state.json", "progress.json",
              "personas-version", "bundles-checked", "last-error")


def root_dir(ws, root):
    key = hashlib.sha256(os.path.realpath(root).encode()).hexdigest()[:16]
    return os.path.join(ws_dir(ws), "roots", key)


def load_runtime(ws):
    """워크스페이스 런타임 {server, runtime_id} 또는 None (P491)."""
    r = read_json(os.path.join(ws_dir(ws), "runtime.json"))
    return r if isinstance(r, dict) and r.get("runtime_id") else None


def load_token(ws, root=None):
    c = read_json(os.path.join(ws_dir(ws), "credentials.json"))
    return c.get("runtime_token") if isinstance(c, dict) else None


def list_projects(ws):
    """이 워크스페이스에 연결된 루트 [{project, queue_root}] - root.json과 그 루트의 remote.json이 다 맞는 것만."""
    out, base = [], os.path.join(ws_dir(ws), "roots")
    for k in sorted(os.listdir(base)) if os.path.isdir(base) else []:
        r = read_json(os.path.join(base, k, "root.json"))
        qr = r.get("queue_root") if isinstance(r, dict) else None
        c = load_config(qr) if isinstance(qr, str) and qr else None
        if c and c.get("workspace_id") == ws:
            out.append({"project": r.get("project"), "queue_root": qr})
    return out


def http(server, method, path, body=None, token=None, timeout=15):
    """(status, 파싱한 JSON 또는 None). 4xx-5xx도 값으로 돌려준다. 401은 Unauthorized."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(server.rstrip("/") + API + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
        e.close()
    if status == 401 and token:
        raise Unauthorized()
    try:
        return status, (json.loads(raw) if raw else None)
    except ValueError:
        return status, None


# ---- sync ----

class Ctx:
    def __init__(self, root, cfg, token):
        self.root, self.cfg, self.token = root, cfg, token
        self.server, self.ws = cfg["server"], cfg["workspace_id"]
        self.project = cfg.get("project")
        self.used = set()  # 이번 sync에서 띄운 슬롯 번호와 해시(P499)
        rt = load_runtime(self.ws)
        self.runtime_id = rt["runtime_id"] if rt else cfg["runtime_id"]  # 정본은 runtime.json

    def call(self, method, path, body=None):
        return http(self.server, method, path, body, self.token)

    def q(self):
        """루트별 호출의 project 쿼리 조각 (P491)."""
        return "&project=" + urllib.parse.quote(str(self.project), safe="") if self.project else ""



# ---- 온톨로지 올리기(O4)와 원격 쓰기(O5) ----

PUSH_MAX = 200
SUBDIRS = ("objects", "versions")


def worker_ontology(root):
    """워커 스크립트 `TICKET_ONTOLOGY="..."` 첫 줄. 크론의 sync-all에는 환경변수가 없어 스크립트에서 읽는다."""
    try:
        names = sorted(os.listdir(os.path.join(root, "workers")))
    except OSError:
        return None
    for n in names:
        if not n.endswith(".sh"):
            continue
        try:
            with open(os.path.join(root, "workers", n), encoding="utf-8") as f:
                for line in f.readlines()[:20]:
                    m = re.match(r"""\s*(?:export\s+)?TICKET_ONTOLOGY=(["']?)(.+?)\1\s*$""", line)
                    if m and os.path.isdir(m.group(2)):
                        return m.group(2)
        except (OSError, UnicodeDecodeError):
            continue
    return None


def ont_root(root):
    return os.path.abspath(os.environ.get("TICKET_ONTOLOGY") or worker_ontology(root) or os.path.join(root, "ontology"))


def ont_roots(root):
    """올릴 온톨로지 위치들. 앞이 주(쓰기 기본)이고 큐 안 ontology는 옛 객체 보존용 보조다."""
    a, b = ont_root(root), os.path.abspath(os.path.join(root, "ontology"))
    return [a] if a == b else [a, b]


def sha_of(data):
    return hashlib.sha256(data).hexdigest()


def scan_ontology(ont):
    """{ont 상대경로: sha256}. 심링크는 따라가지 않는다."""
    out = {}
    for sub in SUBDIRS:
        for d, dirs, files in os.walk(os.path.join(ont, sub)):
            dirs[:] = [x for x in dirs if not os.path.islink(os.path.join(d, x))]
            for n in files:
                f = os.path.join(d, n)
                if n.endswith(".md") and not os.path.islink(f):
                    with open(f, "rb") as fh:
                        out[os.path.relpath(f, ont).replace(os.sep, "/")] = sha_of(fh.read())
    return out


def scan_all(onts):
    """({상대경로: sha256}, {상대경로: 소유 위치}). 같은 경로면 앞 위치가 이긴다."""
    now, owner = {}, {}
    for ont in onts:
        for p, h in scan_ontology(ont).items():
            if p not in now:
                now[p], owner[p] = h, ont
    return now, owner


def ontology_push(ctx):
    onts = ont_roots(ctx.root)
    mpath = os.path.join(root_dir(ctx.ws, ctx.root), "manifest.json")
    old = read_json(mpath) or {}
    now, owner = scan_all(onts)
    todo = [p for p in sorted(now) if old.get(p) != now[p]] + [p for p in sorted(old) if p not in now]
    todo = todo[:PUSH_MAX]  # ponytail: 한 번에 200건. 남은 것은 다음 sync가 올린다
    if not todo:
        return
    changes = []
    for p in todo:
        if p in now:
            with open(os.path.join(owner[p], p), "rb") as f:
                data = f.read()
            changes.append({"path": p, "sha256": sha_of(data), "content": data.decode("utf-8", "replace")})
        else:
            changes.append({"path": p, "deleted": True})
    st, _ = ctx.call("PUT", "objects" + ("?project=" + urllib.parse.quote(str(ctx.project), safe="") if ctx.project else ""),
                     {"changes": changes})
    if st not in (200, 204):
        log("objects HTTP %s" % st)
        return
    for p in todo:
        if p in now:
            old[p] = now[p]
        else:
            old.pop(p, None)
    write_json(mpath, old)


def safe_target(ont, rel):
    """objects/-versions/ 안의 .md 절대경로. 밖이면 None(.. 절대경로 심링크 포함)."""
    if not isinstance(rel, str) or not rel or "\0" in rel or os.path.isabs(rel):
        return None
    parts = rel.split("/")
    if parts[0] not in SUBDIRS or len(parts) < 2 or any(x in ("", ".", "..") for x in parts) \
            or not rel.endswith(".md"):
        return None
    base = os.path.realpath(os.path.join(ont, parts[0]))
    path = os.path.join(ont, *parts)
    if os.path.islink(path):
        return None
    # objects/-versions/ 자체가 없으면(새 프로젝트) 아래가 전부 새로 만들 폴더라 심링크가 끼어들 수 없다
    if not os.path.lexists(os.path.join(ont, parts[0])):
        return path
    # 아직 없는 중간 폴더까지 따져 가장 깊은 기존 조상을 확인한다(깨진 심링크도 조상으로 잡아 밖이면 막는다)
    anc = os.path.dirname(path)
    while not os.path.lexists(anc):
        anc = os.path.dirname(anc)
    r = os.path.realpath(anc)
    return path if r == base or r.startswith(base + os.sep) else None


def log_action(ont, action, name, op_id):
    d = os.path.join(ont, "action-log")
    os.makedirs(d, exist_ok=True)
    t = time.localtime()
    line = "- %s %s: %s - 원격 편집 (op %s)\n" % (time.strftime("%H:%M", t), action, name, op_id)
    fd = os.open(os.path.join(d, time.strftime("%Y-%m-%d", t) + ".md"), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, line.encode("utf-8"))  # O_APPEND 한 번
    finally:
        os.close(fd)


def apply_write(ont, w):
    """('applied', None) 또는 ('conflict', 지금 sha256 또는 None)."""
    path = safe_target(ont, w.get("path"))
    if not path:
        return "conflict", None
    try:
        with open(path, "rb") as f:
            cur = sha_of(f.read())
    except FileNotFoundError:
        cur = None
    if cur != w.get("base_sha256"):
        return "conflict", cur
    content = w.get("content")
    if not isinstance(content, str):
        return "conflict", cur
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.remote-tmp-%d" % (path, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as f:
        f.write(content.encode("utf-8"))
    os.replace(tmp, path)
    log_action(ont, "새객체" if cur is None else "값갱신", os.path.basename(path)[:-3], w.get("op_id"))
    return "applied", None


def apply_writes(ctx):
    st, r = ctx.call("GET", "writes?runtime_id=" + urllib.parse.quote(str(ctx.runtime_id), safe="") + ctx.q())
    if st != 200 or not r:
        return
    onts = ont_roots(ctx.root)
    mpath = os.path.join(root_dir(ctx.ws, ctx.root), "manifest.json")
    for w in r.get("writes", []):
        op = w.get("op_id")
        if not op or "/" in str(op):
            continue
        # 파일이 있는 위치에 쓴다. 어디에도 없으면 주 위치
        ont = next((o for o in onts if os.path.lexists(os.path.join(o, str(w.get("path"))))), onts[0])
        result, sha = apply_write(ont, w)
        if result == "applied":
            m = read_json(mpath) or {}
            m[w["path"]] = sha_of(w["content"].encode("utf-8"))  # 서버가 이미 아는 내용이라 다시 안 올린다
            write_json(mpath, m)
            ctx.call("POST", "writes/%s" % urllib.parse.quote(str(op), safe=""), {"result": "applied"})
        else:
            ctx.call("POST", "writes/%s" % urllib.parse.quote(str(op), safe=""), {"result": "conflict", "sha256": sha})


# 단계 함수 f(ctx)를 순서대로 부른다. 뒤 장(P478-2..7)이 여기에 채운다:
# 살아 있음 신호 -> 작업 잡기 -> 상태-진행 기록-질문 올리기 -> 답 내려받기 ->
# 온톨로지 올리기 -> 원격 쓰기 적용 -> 페르소나-스키마 묶음 확인
STEPS = []  # 아래 단계 함수 정의 뒤에 채운다


def log(msg):
    print("REMOTE " + msg, flush=True)


# ---- 작업 잡기 / 상태 보고 (P478-3) ----

TICKET_RE = re.compile(r"^([0-9a-f]{8})(\.wip|\.done)?\.md$")


def jobs_dir():
    return os.path.join(os.path.expanduser("~"), ".config", "dira", "run", "remote-jobs")


def split_fm(text):
    """(fm 줄 목록, 본문). fm이 없으면 ([], text)."""
    if not text.startswith("---\n"):
        return [], text
    end = text.find("\n---\n", 3)
    if end < 0:
        return [], text
    return text[4:end].split("\n"), text[end + 5:]


def fm_get(lines, key):
    for l in lines:
        if l.startswith(key + ":"):
            return l[len(key) + 1:].strip()
    return None


def remote_tickets(root):
    """remote_job 이 있는 티켓: [{job_id, hash, path, suffix, fm, body}]. 상태는 파일명과 fm이 정한다."""
    tdir = os.path.join(root, "tickets")
    out = []
    # ponytail: 매 sync 전체 재스캔. 티켓 수천 건 되면 mtime 캐시
    for n in os.listdir(tdir):
        m = TICKET_RE.match(n)
        if not m:
            continue
        path = os.path.join(tdir, n)
        try:
            text = open(path, encoding="utf-8").read()
        except OSError:
            continue
        fm, body = split_fm(text)
        job = fm_get(fm, "remote_job")
        if job:
            out.append({"job_id": job, "hash": m.group(1), "path": path,
                        "suffix": (m.group(2) or "")[1:], "fm": fm, "body": body})
    return out


def one_line(s):
    return " ".join(str(s if s is not None else "").split())


def new_hash(tdir):
    while True:
        h = secrets.token_hex(4)
        if not any(n.startswith(h + ".") for n in os.listdir(tdir)):
            return h


def create_ticket(root, job, token_info, extra=None):
    tdir = os.path.join(root, "tickets")
    h = new_hash(tdir)
    persona = one_line(job.get("persona"))
    if not re.fullmatch(r"[\w.-]+", persona):
        raise ValueError("persona가 올바르지 않습니다: %r" % persona)
    fm = ["---", "ticket: " + h, "title: " + one_line(job.get("title")), "kind: work",
          "persona: " + persona]
    for k in ("priority", "duedate"):
        if job.get(k) not in (None, ""):
            fm.append("%s: %s" % (k, one_line(job[k])))
    fm += ["remote_job: " + one_line(job["job_id"]), "---", ""]
    text = "\n".join(fm) + "\n" + (job.get("body") or "")
    if not text.endswith("\n"):
        text += "\n"
    # 토큰 파일이 먼저다. 티켓이 보이는 순간 tick.sh가 읽을 수 있어야 한다
    tok = {"job_id": job["job_id"], "job_token": token_info[0], "job_token_expires_at": token_info[1]}
    if extra:
        tok.update(extra)
        tok["body_len"] = len(split_fm(text)[1])  # share: done 때 서버가 준 본문 뒤만 올린다 (P585-6)
    write_json(os.path.join(jobs_dir(), h + ".json"), tok, 0o600)
    tmp = os.path.join(root, ".remote-tmp-" + h)
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
        os.link(tmp, os.path.join(tdir, h + ".md"))  # 새 이름만 허용(덮어쓰기 없음)
    except BaseException:
        drop_token(h)
        raise
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass
    return h


def drop_token(h):
    try:
        os.unlink(os.path.join(jobs_dir(), h + ".json"))
    except FileNotFoundError:
        pass


def free_workers(root):
    wdir = os.path.join(root, "workers")
    n = len([x for x in os.listdir(wdir) if x.endswith(".sh")]) if os.path.isdir(wdir) else 0
    wip = len([x for x in os.listdir(os.path.join(root, "tickets")) if x.endswith(".wip.md")])
    return max(0, n - wip)


SLOTS_DEFAULT = 2


def slots_of(root):
    """remote.json의 slots(P499). 없거나 정수가 아니면 2, 음수는 0. 0이면 슬롯을 끈다."""
    v = (load_config(root) or {}).get("slots")
    if isinstance(v, bool) or not isinstance(v, int):
        return SLOTS_DEFAULT
    return max(0, v)


def slot_lock(root, n):
    """tick.sh의 워커 락과 같은 계산: $LOCAL/run/remote<n>-<sha1(<root>/workers/remote<n>)[:8]>.lock."""
    local = os.environ.get("TICKET_LOCAL") or os.path.join(os.path.expanduser("~"), ".config", "dira")
    h = hashlib.sha1(("%s/workers/remote%d" % (root, n)).encode()).hexdigest()[:8]
    return os.path.join(local, "run", "remote%d-%s.lock" % (n, h))


def slot_busy(root, n):
    try:
        with open(os.path.join(slot_lock(root, n), "pid")) as f:
            os.kill(int(f.read().strip()), 0)
        return True
    except PermissionError:
        return True  # 다른 사용자의 산 프로세스
    except (OSError, ValueError):
        return False


def free_slots(root):
    """(슬롯 수, 빈 슬롯 번호들)."""
    slots = slots_of(root)
    return slots, [n for n in range(1, slots + 1) if not slot_busy(root, n)]


def migration_block(root):
    """claim 전 마이그레이션(P505). 헤드리스라 이 루트에 apply를 한 번 돌린 뒤 gate를 본다.
    막는 이유 한 줄을 돌려주고, 통과면 None. 실행 자체가 실패해도 막는다(tick.sh 게이트와 같다)."""
    mig = os.path.join(os.path.dirname(os.path.realpath(__file__)), "migrate.py")
    out = ""
    for cmd in (["apply", "--root", root, "--no-retry"], ["gate", root]):
        try:
            # ponytail: apply는 이 루트의 .wip 세션이 끝나기를 기다린다(상한 20분). sync가 그만큼 붙잡힌다
            r = subprocess.run([sys.executable, mig, *cmd], capture_output=True, text=True)
        except OSError as e:
            return "마이그레이션 게이트 실패 %s" % e
        if cmd[0] == "gate":
            out = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else ""
            if r.returncode == 0:
                return None
            return out if r.returncode == 1 and out else "마이그레이션 게이트 실패 rc=%d" % r.returncode
    return None


def claim_jobs(ctx):
    slots, idle = free_slots(ctx.root)
    free = len(idle) if slots >= 1 else free_workers(ctx.root)
    if free <= 0:
        return
    tools = claim_tools(ctx.ws)
    if not tools:
        return  # 로그인 점검을 통과한 도구가 없으면 작업을 안 잡는다
    why = migration_block(ctx.root)
    if why:
        log("claim-skip migration %s" % why)
        return
    body = {"runtime_id": ctx.runtime_id, "tools": tools, "max": free}
    if ctx.project:
        body["project"] = ctx.project
    st, r = ctx.call("POST", "jobs/claim", body)
    if st != 200 or not r:
        log("claim HTTP %s" % st)
        return
    have = {t["job_id"] for t in remote_tickets(ctx.root)}
    made = []
    for job in r.get("jobs", []):
        jid = one_line(job.get("job_id"))
        if not jid or jid in have:
            continue
        try:
            extra = {"env": clean_env(job.get("env"))} if is_share(ctx.cfg) else None
            made.append(create_ticket(ctx.root, job, (job.get("job_token"), job.get("job_token_expires_at")), extra))
            have.add(jid)
        except (ValueError, KeyError, OSError) as e:
            log("claim-skip %s: %s" % (jid, e))
    if slots >= 1:
        launch_remote(ctx.root, made, ctx.used)
    else:
        dispatch_made(ctx.root, made)


def launch_remote(root, hashes, used=None):
    """해시마다 첫 빈 원격 슬롯에서 `tick.sh remote`를 분리 실행한다(P499). 기다리지 않고 예외를 올리지 않는다.
    used: 이번 sync에서 이미 고른 슬롯 번호와 해시(set) - 다시 안 쓴다."""
    if not hashes:
        return []
    used = set() if used is None else used
    wdir = os.path.join(root, "workers")
    try:
        base = min(f[:-3] for f in os.listdir(wdir) if f.endswith(".sh"))
    except (OSError, ValueError):
        log("launch %s: 기준 워커 없음" % hashes[0])
        return []
    _, idle = free_slots(root)
    idle = [n for n in idle if n not in used]
    done = []
    for h in hashes:
        if h in used:
            continue
        if not idle:
            break
        n = idle.pop(0)
        used.update((n, h))
        env = dict(os.environ, TICKET_NAME="remote%d" % n)
        if is_share(load_config(root)):
            extra = share_prepare(root, n, h)
            if extra is None:
                continue  # 못 띄운 티켓은 열린 채 남고 다음 sync가 다시 시도한다
            env.update(extra)
        try:
            with open(os.path.join(wdir, "cron.log"), "ab") as out:
                subprocess.Popen(["bash", os.path.join(wdir, base + ".sh"), "remote", h],
                                 env=env,
                                 stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True)
        except (OSError, subprocess.SubprocessError) as e:
            log("launch %s: %s" % (h, type(e).__name__))
            continue
        log("launch %s remote%d" % (h, n))
        done.append(h)
    return done


DISPATCH_TIMEOUT = 10  # 초. 해시 하나당 dispatch.py를 기다리는 상한
NOT_CANDIDATE = "그 해시는 후보가 아니다"


def dispatch_made(root, hashes):
    """잡은 작업을 같은 sync에서 띄운다(P492). 최적화라서 어떤 실패도 올리지 않는다 - 안 뜨면 cron이 집는다."""
    if not hashes:
        return
    disp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dispatch.py")
    if not os.path.isfile(disp):
        log("dispatch-missing")
        return
    wdir = os.path.join(root, "workers")
    try:
        pool = sorted(f[:-3] for f in os.listdir(wdir) if f.endswith(".sh"))
    except OSError:
        return
    for h in hashes:
        while pool:
            w = pool.pop(0)  # 시도한 워커는 rc와 무관하게 이번 sync에서 다시 안 쓴다
            try:
                r = subprocess.run([sys.executable, disp, "run", root, "--reason", "direct", "--hash", h,
                                    "--worker", w], capture_output=True, text=True,
                                   stdin=subprocess.DEVNULL, timeout=DISPATCH_TIMEOUT)
            except (OSError, subprocess.SubprocessError) as e:
                log("dispatch %s: %s" % (h, type(e).__name__))
                break
            if r.returncode == 0:
                break
            try:
                why = json.loads(r.stdout).get("why")
            except (ValueError, AttributeError):
                log("dispatch %s: rc %s, JSON 아님" % (h, r.returncode))
                break
            if why == NOT_CANDIDATE:
                break


def job_state(root, t):
    """remote_failed: 값 = failed, .done = done, awaiting: stem 파일이 없으면 awaiting, .wip = running. 아니면 None.
    본문 ## 블록은 안 본다 - 엔진이 블록을 답변 대기로 바꾸므로 사람이 답할 일이지 끝이 아니다(P495)."""
    if fm_get(t["fm"], "remote_failed"):
        return "failed"
    if t["suffix"] == "done":
        return "done"
    stem = fm_get(t["fm"], "awaiting")
    if stem and not os.path.exists(os.path.join(root, "tickets", stem + ".done.md")):
        return "awaiting"
    if t["suffix"] == "wip":
        return "running"
    return None


NOTOKEN_RESULT = ("작업 토큰 파일이 없어 세션을 띄우지 않고 닫았다. 원격 서버에는 failed로 보고한다. "
                  "다시 하려면 원격 서비스에서 작업을 다시 발행한다.")
ASSIGN_KEYS = ("pid", "session_id", "assigned_at", "owner", "inbox")


def cmd_notoken(path):
    """토큰 없는 .wip 원격 작업을 .done 으로 닫는다: remote_failed: no-token + 할당 키 비움 + ## 결과 한 줄."""
    m = re.match(r"^([0-9a-f]{8})\.wip\.md$", os.path.basename(path))
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return 1
    if not m or not text.startswith("---\n") or text.find("\n---\n", 3) < 0:
        return 1
    end = text.find("\n---\n", 3)
    fm = [l for l in text[4:end].split("\n") if l.split(":", 1)[0] not in ASSIGN_KEYS]
    if fm_get(fm, "remote_failed") is None:
        fm.append("remote_failed: no-token")
    body = text[end + 5:].rstrip("\n")
    out = "---\n" + "\n".join(fm) + "\n---\n" + body + "\n\n## 결과\n\n" + NOTOKEN_RESULT + "\n"
    tmp = "%s.remote-%d" % (path, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(out)
    os.replace(tmp, path)
    os.replace(path, os.path.join(os.path.dirname(path), m.group(1) + ".done.md"))
    return 0


def mark_revoked(t):
    # 돌고 있는 세션의 편집을 덮지 않도록 쓰기 직전에 다시 읽는다
    with open(t["path"], encoding="utf-8") as f:
        text = f.read()
    fm, _ = split_fm(text)
    if fm_get(fm, "remote_revoked") is not None:
        return
    end = text.find("\n---\n", 3)
    tmp = "%s.remote-%d" % (t["path"], os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text[:end] + "\nremote_revoked: true" + text[end:])
    os.replace(tmp, t["path"])


def report_status(ctx):
    sp = os.path.join(root_dir(ctx.ws, ctx.root), "state.json")
    state = read_json(sp) or {}
    changed = False
    for t in remote_tickets(ctx.root):
        if fm_get(t["fm"], "remote_revoked") == "true":
            continue
        s = job_state(ctx.root, t)
        if s is None or state.get(t["job_id"]) == s:
            continue
        at = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
        body = {"state": s, "hash": t["hash"], "at": at}
        hh = []
        if s == "done" and is_share(ctx.cfg):
            fields, hh = share_done(ctx, t, state)
            body.update(fields)
        if s == "failed":
            body["reason"] = fm_get(t["fm"], "remote_failed")
        st, _ = ctx.call("POST", "jobs/%s/status" % urllib.parse.quote(t["job_id"], safe=""), body)
        if st == 410:
            mark_revoked(t)
            drop_token(t["hash"])
            continue
        if st not in (200, 204):
            log("status %s HTTP %s" % (t["hash"], st))
            continue
        state[t["job_id"]] = s
        changed = True
        if s == "done":
            drop_token(t["hash"])
            if is_share(ctx.cfg):
                state["handoffs"] = sorted(set(state.get("handoffs", [])) | set(hh))
    if changed:
        os.makedirs(os.path.dirname(sp), exist_ok=True)
        tmp = sp + ".tmp-%d" % os.getpid()
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
        os.replace(tmp, sp)


# ---- 공유 연결 kind: share (P585-6) ----

SHARE_SIGNAL = 60  # 초. 공유 연결의 살아 있음 신호 간격 (결정 10)
BLOCKED_ENV = re.compile(r"^(PATH|HOME|SHELL|USER|LOGNAME|PWD|TMPDIR|LD_.*|DYLD_.*|DIRA_.*|TICKET_.*|GIT_.*)$")
SHARE_PUSH_SH = """#!/bin/bash
# 공유 연결의 사본 큐 push 헬퍼(P585-6). 인자: ship <해시> "<제목>" ["<본문>"]. 현재 브랜치를 origin 같은 이름으로 push한다(통합 브랜치로 안 간다)
set -u
[ "${1:-}" = ship ] || { echo "push.sh: ship만 지원합니다" >&2; exit 2; }
h=${2:?해시}; title=${3:?제목}; body=${4:-}
git add -A
if ! git diff --cached --quiet; then
  git commit -q -m "$title" -m "${body:+$body

}Ticket: $h" || exit 1
fi
br=$(git rev-parse --abbrev-ref HEAD)
git push -q origin "HEAD:refs/heads/$br" || { git fetch -q origin && git push -q origin "HEAD:refs/heads/$br"; }
"""


def is_share(cfg):
    return isinstance(cfg, dict) and cfg.get("kind") == "share"


def ws_is_share(ws):
    return any(is_share(load_config(p["queue_root"])) for p in list_projects(ws))


def slug(v):
    return re.sub(r"[^A-Za-z0-9._-]+", "-", str(v)).strip("-.")[:60] or "x"


def clean_env(env):
    """잡기 응답의 env: 이름이 안전한 문자열 값만. 실행 환경을 바꾸는 이름은 버린다."""
    if not isinstance(env, dict):
        return {}
    return {k: v for k, v in env.items() if isinstance(k, str) and isinstance(v, str)
            and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", k) and not BLOCKED_ENV.match(k) and "\0" not in v}


def share_git(root, *args, cwd=None):
    r = subprocess.run(["git", *args], cwd=cwd or os.path.join(root, "repo"), capture_output=True, text=True,
                       env=dict(os.environ, GIT_ALLOW_PROTOCOL="file:git:http:https:ssh", GIT_TERMINAL_PROMPT="0"),
                       stdin=subprocess.DEVNULL, timeout=300)
    return r.returncode == 0, (r.stderr or r.stdout).strip()


def share_branch(cfg, job_id):
    return "shared/%s/%s" % (slug(cfg.get("worker_name") or "worker"), slug(job_id))


def share_prepare(root, n, h):
    """작업 하나의 cwd를 만든다: repo의 git worktree wt/remote<n>을 origin/<base>에서 작업 브랜치로 맞추고,
    tick.sh가 쓰는 remote-cwd 자리를 그 worktree 심링크로 바꾼다(tick.sh를 안 고친다). 세션 환경에 넣을 env를 돌려준다. 실패는 None."""
    cfg = load_config(root)
    tok = read_json(os.path.join(jobs_dir(), h + ".json")) or {}
    jid = tok.get("job_id")
    if not jid:
        return None
    base, br = cfg.get("base_branch") or "master", share_branch(cfg, jid)
    wt = os.path.join(root, "wt", "remote%d" % n)
    ok, why = share_git(root, "fetch", "-q", "origin")
    if ok:
        if os.path.isdir(wt):
            ok, why = share_git(root, "checkout", "-q", "-f", "-B", br, "origin/" + base, cwd=wt)
            if ok:
                ok, why = share_git(root, "clean", "-fdq", cwd=wt)
        else:
            os.makedirs(os.path.dirname(wt), exist_ok=True)
            ok, why = share_git(root, "worktree", "add", "-q", "-f", "-B", br, wt, "origin/" + base)
    if not ok:
        log("share-prepare %s: %s" % (h, one_line(why)[:200]))
        return None
    link = os.path.join(wt, ".dira")
    if not os.path.islink(link):
        os.symlink(root, link)
    local = os.environ.get("TICKET_LOCAL") or os.path.join(os.path.expanduser("~"), ".config", "dira")
    cwd = os.path.join(local, "run", "remote-cwd", hashlib.sha1(root.encode()).hexdigest()[:8], "remote%d" % n)
    os.makedirs(os.path.dirname(cwd), exist_ok=True)
    if os.path.islink(cwd) or os.path.isfile(cwd):
        os.unlink(cwd)
    elif os.path.isdir(cwd):
        os.rmdir(cwd)
    os.symlink(wt, cwd)
    return clean_env(tok.get("env"))


def share_done(ctx, t, state):
    """done 상태에 싣는 선택 필드 셋과 이번에 올린 handoff 해시들.
    직전에 한 번 더 push한다(push.sh가 이미 했어도 무해). branch는 push가 성공했을 때만 싣는다."""
    tok = read_json(os.path.join(jobs_dir(), t["hash"] + ".json")) or {}
    fields = {"body": t["body"][tok.get("body_len", 0):].strip("\n")}
    br = share_branch(ctx.cfg, t["job_id"])
    ok, why = share_git(ctx.root, "push", "-q", "origin", "refs/heads/%s:refs/heads/%s" % (br, br))
    if ok:
        fields["branch"] = br
    else:
        log("share-push %s: %s" % (t["hash"], one_line(why)[:200]))
    sent, hand = set(state.get("handoffs", [])), []
    tdir = os.path.join(ctx.root, "tickets")
    # ponytail: remote_job 없는 열린 티켓은 전부 이 done의 handoff로 본다(동시에 도는 작업이 둘이면 먼저 done 되는 쪽이 가져간다)
    for n in sorted(os.listdir(tdir)):
        m = re.fullmatch(r"([0-9a-f]{8})\.md", n)
        if not m or m.group(1) in sent:
            continue
        fm, body = split_fm(open(os.path.join(tdir, n), encoding="utf-8").read())
        if fm_get(fm, "remote_job") is not None:
            continue
        hand.append({"fm": {l.split(":", 1)[0]: l.split(":", 1)[1].strip() for l in fm if ":" in l}, "body": body.strip("\n"), "_h": m.group(1)})
    if hand:
        fields["handoffs"] = [{"fm": x["fm"], "body": x["body"]} for x in hand]
    return fields, [x["_h"] for x in hand]


def cmd_share_accept(pending):
    """승인된 pending 파일로 사본 큐 - clone - 자격 증명 - 등록을 만든다. 실패하면 만든 것을 지우고 rc 1."""
    p = read_json(pending)
    keys = ("host_name", "project_name", "server", "runtime_token", "git_url", "base_branch")
    if not isinstance(p, dict) or not all(isinstance(p.get(k), str) and p[k] for k in keys):
        print("pending 파일이 올바르지 않습니다", file=sys.stderr)
        return 1
    conn = str(p.get("conn_id") or os.path.basename(pending)[:-5])
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", conn) or p["git_url"].startswith("-") \
            or not re.fullmatch(r"[A-Za-z0-9._/-]+", p["base_branch"]) or p["base_branch"].startswith("-"):
        print("pending 값이 올바르지 않습니다", file=sys.stderr)
        return 1
    ws = "share-" + conn
    root = os.path.join(os.path.expanduser("~"), ".config", "dira", "shared", conn)
    if os.path.exists(root):
        print("이미 있는 연결입니다: " + conn, file=sys.stderr)
        return 1
    worker = slug(p.get("worker_name") or socket.gethostname().split(".")[0])
    server = p["server"].rstrip("/")
    try:
        for d in ("tickets", "personas", "protocols", "workers"):
            os.makedirs(os.path.join(root, d))
        write_worker(os.path.join(root, "workers"), "s1")  # 크론에는 안 넣는다. 원격 슬롯이 기준 워커로 쓴다
        with open(os.path.join(root, "push.sh"), "w") as f:
            f.write(SHARE_PUSH_SH)
        os.chmod(os.path.join(root, "push.sh"), 0o755)
        ok, why = share_git(root, "clone", "-q", "--", p["git_url"], os.path.join(root, "repo"), cwd=root)
        if not ok:
            raise RuntimeError("git clone 실패: " + one_line(why)[:200])
        with open(os.path.join(root, "repo", ".git", "info", "exclude"), "a") as f:
            f.write("\n.dira\n")
        write_json(os.path.join(ws_dir(ws), "credentials.json"), {"runtime_token": p["runtime_token"]}, 0o600)
        project = p["project_name"]
        st, reg = http(server, "POST", "runtimes",
                       {"machine_name": socket.gethostname(), "project": project,
                        "projects": [{"project": project, "queue_root": root}],
                        "tools": tools_payload(ws, refresh_health(ws, force=True))}, p["runtime_token"])
        if st != 200 or not reg or not reg.get("runtime_id"):
            raise RuntimeError("런타임을 등록하지 못했습니다 (HTTP %s)" % st)
        rid = reg["runtime_id"]
        write_json(os.path.join(ws_dir(ws), "runtime.json"), {"server": server, "runtime_id": rid})
        write_json(os.path.join(root_dir(ws, root), "root.json"), {"queue_root": os.path.realpath(root), "project": project})
        write_json(os.path.join(root, "remote.json"),
                   {"server": server, "workspace_id": ws, "runtime_id": rid, "project": project,
                    "slots": min(max(int(p.get("slots") or 1), 1), 4), "kind": "share",
                    "base_branch": p["base_branch"], "worker_name": worker})
    except (OSError, RuntimeError, Unauthorized, ValueError, subprocess.SubprocessError) as e:
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(ws_dir(ws), ignore_errors=True)
        print("share-accept 실패: %s" % one_line(e), file=sys.stderr)
        return 1
    ensure_clock()  # sync-all이 ~/.config/dira/remote/ 아래 이 워크스페이스를 돈다
    print("공유 연결을 만들었습니다: " + ws)
    return 0


def take_lock(lock):
    try:
        os.mkdir(lock)
        return True
    except FileExistsError:
        try:
            if time.time() - os.stat(lock).st_mtime > LOCK_STALE:
                os.rmdir(lock)
                os.mkdir(lock)
                return True
        except OSError:
            pass
        return False


def cmd_sync(root, now=False, report=False):
    """now: 10초 간격 검사를 건너뛴다. report: 보고 단계 셋만 돌고 last-sync를 안 쓴다. 둘 다 락 충돌이면 rc 75 (P497)."""
    cfg = load_config(root)
    if not cfg:
        return 0
    lock = os.path.join(root, ".remote-sync.lock")
    if not take_lock(lock):
        return 75 if now or report else 0
    try:
        if not report:
            try:
                merge_legacy(cfg["workspace_id"])
            except (OSError, Unauthorized) as e:
                log("merge %s: %s" % (type(e).__name__, e))
            stamp = os.path.join(root_dir(cfg["workspace_id"], root), "last-sync")
            try:
                if not now and time.time() - os.stat(stamp).st_mtime < SYNC_INTERVAL:
                    return 0
            except OSError:
                pass
            os.makedirs(os.path.dirname(stamp), exist_ok=True)
            with open(stamp, "w") as f:
                f.write(str(time.time()))
        token = load_token(cfg["workspace_id"])
        if not token:
            log("no-credentials")
            return 0
        ctx = Ctx(root, cfg, token)
        fail = None
        for step in ((report_status, report_events, report_questions) if report else STEPS):
            try:
                step(ctx)
            except Unauthorized:
                print("unauthorized", file=sys.stderr)
                return 1
            except Exception as e:  # 다음 단계는 계속 돈다. 마지막 실패를 stderr 마지막 줄로 남긴다
                fail = "%s %s: %s" % (step.__name__, type(e).__name__, one_line(e))
                log(fail)
        if fail:
            print(fail, file=sys.stderr)
            return 1
        return 0
    finally:
        try:
            os.rmdir(lock)
        except OSError:
            pass


# ---- 페르소나 묶음 (R9) - 스키마 묶음 (O1) ----

BUNDLE_INTERVAL = 600  # 초. 묶음 확인은 10분마다


class Rejected(Exception):
    pass


def safe_rel(rel):
    """묶음이 준 상대경로. 절대경로-'..'-NUL이면 묶음 전체를 거절한다."""
    if (not isinstance(rel, str) or not rel or "\0" in rel or "\\" in rel
            or rel.startswith("/") or ".." in rel.split("/")):
        raise Rejected("경로가 올바르지 않습니다: %r" % (rel,))
    return rel


def inside(base, path):
    # 심링크를 풀고도 base 안이어야 한다
    b, p = os.path.realpath(base), os.path.realpath(path)
    return p == b or p.startswith(b + os.sep)


def fetch_bundle(ctx, path):
    """GET <path> -> (version, sha256, 파싱한 묶음). sha256이 틀리면 Rejected.
    bundle은 JSON 문자열이고 sha256은 그 UTF-8 바이트에 건다(객체로 오면 정렬-압축 직렬화)."""
    st, r = ctx.call("GET", path)
    if st != 200 or not r:
        raise Rejected("HTTP %s" % st)
    raw = r.get("bundle")
    if not isinstance(raw, str):
        raw = json.dumps(raw, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    if hashlib.sha256(raw.encode("utf-8")).hexdigest() != r.get("sha256"):
        raise Rejected("sha256이 맞지 않습니다")
    try:
        b = json.loads(raw)
    except ValueError:
        raise Rejected("묶음이 JSON이 아닙니다")
    if not isinstance(b, dict):
        raise Rejected("묶음 형식이 올바르지 않습니다")
    return str(r.get("version", b.get("version"))), r["sha256"], b


def write_new(path, text):
    """임시 파일(O_EXCL)에 쓴 뒤 replace."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.remote-tmp-%d" % (path, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, path)


def install_personas(ctx):
    ver, sha, b = fetch_bundle(ctx, "personas/bundle")
    state = os.path.join(root_dir(ctx.ws, ctx.root), "personas-version")
    if (read_json(state) or {}).get("sha256") == sha:
        return
    pers = b.get("personas")
    if not isinstance(pers, dict):
        raise Rejected("personas가 없습니다")
    # 쓰기 전에 전부 검증한다 - 하나라도 나쁘면 아무것도 안 바꾼다
    for name, files in pers.items():
        safe_rel(name)
        if "/" in name or not isinstance(files, dict):
            raise Rejected("페르소나 이름이 올바르지 않습니다: %r" % (name,))
        for rel, body in files.items():
            safe_rel(rel)
            if not isinstance(body, str):
                raise Rejected("본문이 문자열이 아닙니다: %s/%s" % (name, rel))
    pdir = os.path.join(ctx.root, "personas")
    for name, files in pers.items():
        d = os.path.join(pdir, name)
        mark = os.path.join(d, ".remote")
        if os.path.exists(d) and not os.path.exists(mark):
            log("persona-skip " + name)  # 사용자 것이라 덮지 않는다
            continue
        # ponytail: 묶음에 든 파일만 덮는다(memory/ 같은 사용자 파일은 남는다). 옛 판에만 있던 파일은 안 지운다
        for rel, body in files.items():
            if not inside(pdir, os.path.join(d, rel)):
                raise Rejected("페르소나 밖으로 나가는 경로: %s/%s" % (name, rel))
        for rel, body in files.items():
            write_new(os.path.join(d, rel), body)
        write_json(mark, {"workspace_id": ctx.ws, "version": ver, "sha256": sha})
    write_json(state, {"version": ver, "sha256": sha})


def install_schema(ctx):
    """충돌이 있으면 [경로...]를 담은 Rejected 대신 (2, 경로들)을 돌려준다. 성공은 (0, [])."""
    ver, sha, b = fetch_bundle(ctx, "schema/bundle")
    files, lines = b.get("files"), b.get("schema_lines", [])
    if not isinstance(files, dict) or not isinstance(lines, list):
        raise Rejected("files/schema_lines 형식이 올바르지 않습니다")
    ont = ont_root(ctx.root)
    base = os.path.join(ont, "_ontology")
    todo, conflicts = [], []
    for rel, body in files.items():
        safe_rel(rel)
        if not isinstance(body, str):
            raise Rejected("본문이 문자열이 아닙니다: " + rel)
        path = os.path.join(base, rel)
        if not inside(base, path):
            raise Rejected("_ontology 밖으로 나가는 경로: " + rel)
        if os.path.lexists(path):
            try:
                same = open(path, "rb").read() == body.encode("utf-8")
            except OSError:
                same = False
            if not same:
                conflicts.append(rel)
                continue
        else:
            todo.append((path, body))
    if conflicts:
        return 2, conflicts
    schema = os.path.join(base, "SCHEMA.md")
    cur = open(schema, encoding="utf-8").read() if os.path.exists(schema) else ""
    have = set(cur.splitlines())
    add = [l for l in lines if isinstance(l, str) and l.strip() and l not in have]
    for path, body in todo:
        write_new(path, body)
    if add:
        write_new(schema, cur + ("" if cur == "" or cur.endswith("\n") else "\n") + "\n".join(add) + "\n")
    if todo or add:
        now = datetime.datetime.now()
        d = os.path.join(ont, "action-log")
        os.makedirs(d, exist_ok=True)
        out = ""
        for l in add:
            cells = [c.strip() for c in l.strip().strip("|").split("|")]
            rng = cells[1] if len(cells) > 1 and "->" in cells[1] else "타입"
            out += ("- %s 스키마개정: %s(중량, %s) - 원격 스키마 묶음 v%s - 버린 대안: 사용자마다 시딩\n"
                    % (now.strftime("%H:%M"), cells[0], rng, ver))
        if out:
            fd = os.open(os.path.join(d, now.strftime("%Y-%m-%d") + ".md"),
                         os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
            try:
                os.write(fd, out.encode("utf-8"))  # O_APPEND 한 번
            finally:
                os.close(fd)
    return 0, []


def step_bundles(ctx):
    stamp = os.path.join(root_dir(ctx.ws, ctx.root), "bundles-checked")
    try:
        if time.time() - os.stat(stamp).st_mtime < BUNDLE_INTERVAL:
            return
    except OSError:
        pass
    with open(stamp, "w") as f:
        f.write(str(time.time()))
    for fn in (install_personas, install_schema):
        try:
            rc, bad = (fn(ctx) or (0, []))
            if rc:
                log("schema-conflict " + ", ".join(bad))
        except Rejected as e:
            log("%s rejected: %s" % (fn.__name__, e))


STEPS.append(step_bundles)


def bundle_cmd(root, which):
    cfg = load_config(root)
    if not cfg:
        return 0
    token = load_token(cfg["workspace_id"])
    if not token:
        log("no-credentials")
        return 0
    ctx = Ctx(root, cfg, token)
    try:
        rc, bad = (install_personas(ctx) or (0, [])) if which == "persona-install" else install_schema(ctx)
    except Rejected as e:
        print("거절: %s" % e, file=sys.stderr)
        return 1
    except Unauthorized:
        log("unauthorized")
        return 0
    for p in bad:
        print("충돌: " + p, file=sys.stderr)
    return rc

# ---- 진행 기록(R4)과 사람 결정(R5) ----

CMD_MAX = 2000
READ_TOOLS = ("Read", "Grep", "Glob")
WRITE_TOOLS = ("Write", "Edit")
NEW_TICKET = re.compile(r"tickets/[0-9a-f]{8}\.md\b")


def step_of(name, inp, own_hash):
    """도구 사용 하나의 단계 이름 또는 None. handoff는 tickets/ 아래 새 티켓 파일을 만드는 쓰기다."""
    inp = inp if isinstance(inp, dict) else {}
    if name in READ_TOOLS:
        return "read"
    if name in WRITE_TOOLS:
        m = NEW_TICKET.search(str(inp.get("file_path", "")))
        return "handoff" if m and own_hash not in m.group(0) else "wrote"
    if name == "Bash":
        for m in re.finditer(r">\s*\S*(tickets/[0-9a-f]{8}\.md)\b", str(inp.get("command", ""))):
            if own_hash not in m.group(1):
                return "handoff"
    return None


def trim(cmd):
    b = str(cmd).encode("utf-8")
    return cmd if len(b) <= CMD_MAX else b[:CMD_MAX].decode("utf-8", "ignore")


def session_events(path, offset, seen, own_hash):
    """(이벤트 목록, 새 offset, 새로 본 단계). 완결된 줄까지만 읽는다. 모델 본문-도구 결과는 만지지 않는다."""
    with open(path, "rb") as f:
        f.seek(offset)
        raw = f.read()
    end = raw.rfind(b"\n") + 1
    events, seen = [], set(seen)
    for line in raw[:end].split(b"\n"):
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if not isinstance(o, dict) or o.get("type") != "assistant":
            continue
        at = o.get("timestamp") or datetime.datetime.now().astimezone().isoformat(timespec="seconds")
        content = (o.get("message") or {}).get("content")
        for c in content if isinstance(content, list) else []:
            if not isinstance(c, dict) or c.get("type") != "tool_use":
                continue
            step = step_of(c.get("name"), c.get("input"), own_hash)
            if step and (step not in seen or step == "handoff"):
                seen.add(step)
                events.append({"at": at, "step": step, "command": None})
            if c.get("name") == "Bash" and isinstance(c.get("input"), dict) and c["input"].get("command"):
                events.append({"at": at, "step": None, "command": trim(c["input"]["command"])})
    return events, offset + end, seen


def load_prog(ctx):
    return read_json(os.path.join(root_dir(ctx.ws, ctx.root), "progress.json")) or {}


def save_prog(ctx, prog):
    write_json(os.path.join(root_dir(ctx.ws, ctx.root), "progress.json"), prog)


def report_events(ctx):
    import glob
    prog = load_prog(ctx)
    logs = os.path.join(ctx.root, "workers", "logs")
    for t in remote_tickets(ctx.root):
        if fm_get(t["fm"], "remote_revoked") == "true":
            continue
        p = prog.setdefault(t["job_id"], {})
        offs, seen = p.setdefault("offsets", {}), p.setdefault("seen", [])
        evs, newoffs, newseen = [], {}, set(seen)
        for lp in sorted(glob.glob(os.path.join(logs, "*-%s.log" % t["hash"]))):
            k = os.path.basename(lp)
            e, newoffs[k], newseen = session_events(lp, offs.get(k, 0), newseen, t["hash"])
            evs += e
        if t["suffix"] != "done" and job_state(ctx.root, t) == "awaiting" and "awaiting" not in newseen:
            newseen.add("awaiting")
            evs.append({"at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
                        "step": "awaiting", "command": None})
        if evs:
            st, _ = ctx.call("POST", "jobs/%s/events" % urllib.parse.quote(t["job_id"], safe=""), {"events": evs})
            if st == 410:
                mark_revoked(t)
                drop_token(t["hash"])
                continue
            if st not in (200, 204):
                log("events %s HTTP %s" % (t["hash"], st))
                continue
        offs.update(newoffs)
        p["seen"] = sorted(newseen)
    save_prog(ctx, prog)


def last_question(body):
    """마지막 `## 질문 n` 절 전문(다음 `## ` 앞까지). 없으면 None."""
    ms = list(re.finditer(r"^## 질문 \d+.*$", body, re.M))
    if not ms:
        return None
    rest = body[ms[-1].start():]
    nxt = re.search(r"^## (?!질문 \d)", rest[3:], re.M)
    return (rest[:nxt.start() + 3] if nxt else rest).strip() + "\n"


def report_questions(ctx):
    prog = load_prog(ctx)
    for t in remote_tickets(ctx.root):
        stem = fm_get(t["fm"], "awaiting")
        if not stem or job_state(ctx.root, t) != "awaiting" or fm_get(t["fm"], "remote_revoked") == "true":
            continue
        p = prog.setdefault(t["job_id"], {})
        md = last_question(t["body"])
        if not md or p.get("asked") == [stem, len(md)]:
            continue
        st, _ = ctx.call("POST", "jobs/%s/questions" % urllib.parse.quote(t["job_id"], safe=""),
                         {"stem": stem, "markdown": md})
        if st in (200, 204):
            p["asked"] = [stem, len(md)]  # ponytail: 같은 stem에 질문 절이 늘면 길이가 달라져 다시 간다
        else:
            log("questions %s HTTP %s" % (t["hash"], st))
    save_prog(ctx, prog)


def fetch_answers(ctx):
    st, r = ctx.call("GET", "answers?runtime_id=" + urllib.parse.quote(str(ctx.runtime_id), safe="") + ctx.q())
    if st != 200 or not r:
        return
    # 서버가 준 stem은 그 작업 티켓이 실제로 기다리는 stem일 때만 쓴다(경로 이탈 방지)
    waiting = {(t["job_id"], fm_get(t["fm"], "awaiting")) for t in remote_tickets(ctx.root)}
    tdir = os.path.join(ctx.root, "tickets")
    for a in r.get("answers", []):
        stem, md = a.get("stem"), a.get("markdown")
        if (a.get("job_id"), stem) not in waiting or not isinstance(md, str) \
                or not re.fullmatch(r"[\w-]+", stem):
            log("answer-skip %s" % one_line(stem))
            continue
        text = "---\nkind: answer\nticket: %s\n---\n\n%s" % (stem, md if md.endswith("\n") else md + "\n")
        tmp = os.path.join(ctx.root, ".remote-tmp-ans-%s-%d" % (stem, os.getpid()))
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(text)
            os.link(tmp, os.path.join(tdir, stem + ".done.md"))  # 이미 있으면 FileExistsError - 덮지 않는다
        except FileExistsError:
            pass
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def relaunch_open(ctx):
    """열린 원격 작업 티켓을 슬롯으로 이어 띄운다(P499). 답이 온 것과 앞서 못 뜬 것이 여기서 뜬다."""
    if slots_of(ctx.root) < 1:
        return
    found = []
    for t in remote_tickets(ctx.root):
        if t["suffix"]:
            continue
        try:
            found.append((os.stat(t["path"]).st_mtime, t["hash"]))
        except OSError:
            pass
    launch_remote(ctx.root, [h for _, h in sorted(found)], ctx.used)


STEPS += [report_events, report_questions, fetch_answers, relaunch_open]


# ---- connect / disconnect ----

def engines_dir():
    return os.path.join(os.path.expanduser("~"), ".config", "dira", "bin", "engines")


def now():
    return time.time()  # 테스트가 갈아 끼우는 시계


def tool_names():
    d = engines_dir()
    return [n for n in ("claude", "codex", "agy", "grok") if os.access(os.path.join(d, n), os.X_OK)]


def tool_version(name):
    try:
        r = subprocess.run([os.path.join(engines_dir(), name), "--version"], capture_output=True,
                           text=True, timeout=5)
        lines = r.stdout.strip().splitlines()
        return lines[0] if r.returncode == 0 and lines else None
    except (OSError, subprocess.SubprocessError):
        return None


# ponytail: agy-grok 최소 프롬프트 형식은 -p로 추정. 틀리면 needs_check로 떠서 드러난다
LOGIN_ARGS = {"codex": ["exec", "--skip-git-repo-check", "ok"]}
LOGIN_CHECK_EVERY = 6 * 3600
LOGIN_RECHECK_EVERY = 10 * 60  # needs_check인 도구는 일시 실패가 6시간 고정되지 않게 자주 다시 본다
REASON_MAX = 200


def check_due(entry, t):
    return not entry or t - entry["checked_at"] >= (
        LOGIN_CHECK_EVERY if entry.get("health") == "ok" else LOGIN_RECHECK_EVERY)


def short_reason(text, secret=""):
    """stderr 마지막 줄을 200자로 자른다. 토큰으로 보이는 긴 문자열은 가린다."""
    lines = (text or "").strip().splitlines()
    line = lines[-1].strip() if lines else ""
    if secret:
        line = line.replace(secret, "***")
    return re.sub(r"[A-Za-z0-9_\-]{32,}", "***", line)[:REASON_MAX]


def login_check(name):
    """통과하면 None, 실패하면 이유 문자열(종료 코드 또는 시간 초과 + stderr 마지막 줄)."""
    cmd = [os.path.join(engines_dir(), name)] + LOGIN_ARGS.get(name, ["-p", "ok"])
    env = dict(os.environ)
    secret = ""
    if name == "claude":  # 디스패치(tick.sh engine_gate_ok)와 같은 토큰으로 점검한다
        tf = os.path.join(os.environ.get("TICKET_LOCAL") or os.path.join(os.path.expanduser("~"), ".config", "dira"),
                          "oauth-token")
        try:
            with open(tf, encoding="utf-8") as f:
                env["CLAUDE_CODE_OAUTH_TOKEN"] = f.read().strip()
        except OSError:
            pass
        secret = env.get("CLAUDE_CODE_OAUTH_TOKEN", "")
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, errors="replace",
                           stdin=subprocess.DEVNULL, env=env, timeout=60)
    except subprocess.TimeoutExpired:
        return "timeout 60s"
    except (OSError, subprocess.SubprocessError) as e:
        return short_reason(str(e), secret) or "exec failed"
    if r.returncode == 0:
        return None
    return ("exit %d: %s" % (r.returncode, short_reason(r.stderr, secret))).rstrip(": ")


def login_ok(name):
    return login_check(name) is None


def login_entry(name, t):
    why = login_check(name)
    e = {"health": "ok" if why is None else "needs_check", "checked_at": t}
    if why is not None:
        e["reason"] = why
    return e


def health_path(ws):
    return os.path.join(ws_dir(ws), "health.json")


def mark_auth_error(ws, tool):
    """인증 오류로 끝난 세션 직후 부른다. 다음 sync가 그 도구를 다시 점검한다."""
    st = read_json(health_path(ws)) or {}
    errs = st.setdefault("auth_error", [])
    if tool not in errs:
        errs.append(tool)
    write_json(health_path(ws), st)


# 백그라운드 점검이 이 시간 안에 안 끝나면 죽은 것으로 보고 다시 띄운다(도구당 60초 상한 x 4 + 여유)
CHECK_PENDING_MAX = 600


def run_check(ws, names):
    """도구 로그인 점검을 돌려 health.json에 합친다. sync 밖의 분리된 자식에서 돈다."""
    res = {n: login_entry(n, now()) for n in names}
    st = read_json(health_path(ws)) or {}
    st.setdefault("tools", {}).update(res)
    st["auth_error"] = [n for n in st.get("auth_error", []) if n not in res]
    st.pop("checking_since", None)
    write_json(health_path(ws), st)


def spawn_check(ws, names):
    # tick이 sync를 `timeout 20`으로 감싼다 - 새 세션이라야 timeout의 프로세스 그룹 kill을 피하고,
    # fd를 다 떼야 tick의 `| while read`가 자식을 기다리지 않는다
    subprocess.Popen([sys.executable, os.path.abspath(__file__), "check-health", "--ws", ws] + names,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     start_new_session=True, close_fds=True)


def refresh_health(ws, force=False):
    """점검 시점 - 처음(연결 때)-ok는 6시간마다, needs_check는 10분마다-인증 오류 표식. 그 밖에는 안 돌린다.
    force(연결 때)만 그 자리에서 기다리고, sync에서는 분리된 자식으로 띄우고 직전 값을 돌려준다.
    점검 한 번이 수 분 걸려(실측 166초) sync의 `timeout 20` 안에 하트비트를 막았다."""
    st = read_json(health_path(ws)) or {}
    tools, errs, t = st.get("tools", {}), st.get("auth_error", []), now()
    names = tool_names()
    due = [n for n in names if force or n in errs or not tools.get(n)
           or check_due(tools[n], t)]
    if force:
        for n in due:
            tools[n] = login_entry(n, t)
        st = {"tools": {n: tools[n] for n in names}, "auth_error": []}
        write_json(health_path(ws), st)
        return st["tools"]
    for n in names:
        tools.setdefault(n, {"health": "needs_check", "checked_at": 0})
    st["tools"] = {n: tools[n] for n in names}
    if due and t - st.get("checking_since", 0) >= CHECK_PENDING_MAX:
        st["checking_since"] = t
        write_json(health_path(ws), st)
        spawn_check(ws, due)
    return st["tools"]


def tools_payload(ws, health):
    return [{"name": n, "version": tool_version(n), "health": health[n]["health"]} for n in health]


def claim_tools(ws):
    """jobs/claim의 tools - 점검에 실패한 도구는 뺀다."""
    h = (read_json(health_path(ws)) or {}).get("tools", {})
    return [n for n in tool_names() if h.get(n, {}).get("health") == "ok"]


def ticket_owners(root):
    """{워커 이름 접두 판정용 owner: 해시} - .wip 티켓의 fm owner."""
    out = []
    tdir = os.path.join(root, "tickets")
    for f in os.listdir(tdir) if os.path.isdir(tdir) else []:
        if not f.endswith(".wip.md"):
            continue
        try:
            with open(os.path.join(tdir, f), encoding="utf-8") as fh:
                head = fh.read(4096)
        except OSError:
            continue
        for line in head.splitlines():
            if line.startswith("owner:"):
                out.append((line[6:].split("/")[-1].strip(), f[:-len(".wip.md")]))
    return out


def next_dispatch_iso():
    # ponytail: 크론이 :00과 :30에 뜬다고 가정한 계산. 간격을 바꾸면 여기도 바꾼다
    t = (int(now()) // 30 + 1) * 30
    return datetime.datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds")


def workers_payload(root):
    wdir = os.path.join(root, "workers")
    names = sorted(f[:-3] for f in os.listdir(wdir) if f.endswith(".sh")) if os.path.isdir(wdir) else []
    owners = ticket_owners(root)
    nxt = next_dispatch_iso()
    return [{"name": n,
             "busy": next((h for o, h in owners if o == n or o.startswith(n + "-")), None),
             "next_dispatch_at": nxt} for n in names]


ERROR_MAX = 500


def signal_body(ws, projs=None):
    entries = []
    for p in list_projects(ws) if projs is None else projs:
        e = {"project": p["project"], "workers": workers_payload(p["queue_root"]),
             "next_claim_at": next_dispatch_iso()}  # 시계가 :00 :30에 돈다(P492)
        slots, idle = free_slots(p["queue_root"])
        if slots >= 1:
            e["remote_slots"] = len(idle)
        try:
            with open(os.path.join(root_dir(ws, p["queue_root"]), "last-error"), encoding="utf-8") as f:
                err = one_line(f.read())
        except OSError:
            err = ""
        if err:
            e["error"] = err.encode("utf-8")[:ERROR_MAX].decode("utf-8", "ignore")
        entries.append(e)
    rd = not ws_is_share(ws)  # 공유 연결은 원격 읽기를 끈다 (P585 결정 10)
    return {"tools": tools_payload(ws, refresh_health(ws)), "projects": entries, "reads": rd, "read_names": rd}


def send_signal(server, rid, token, ws, projs=None):
    st, _ = http(server, "POST", "runtimes/%s/heartbeat" % rid, signal_body(ws, projs), token)
    return st


STEPS += [claim_jobs, report_status]  # 잡기 -> 상태 올리기. 살아 있음 신호는 sync-all이 보낸다(P491)
STEPS += [apply_writes]  # 온톨로지 올리기(O4)는 P496에서 껐다. 읽기는 sync-all 끝의 긴 대기가 답한다


def crontab_rw(new_lines=None):
    """현재 crontab 문자열을 돌려주고, new_lines가 있으면 덧붙여 쓴다.
    DIRA_CRONTAB_FILE이 있으면 그 파일을 crontab 대신 쓴다(테스트용)."""
    f = os.environ.get("DIRA_CRONTAB_FILE")
    if f:
        cur = open(f, encoding="utf-8").read() if os.path.exists(f) else ""
    else:
        r = subprocess.run(["crontab", "-l"], capture_output=True, text=True)
        cur = r.stdout if r.returncode == 0 else ""
    if new_lines:
        add = [l for l in new_lines if l not in cur]
        if add:
            cur = cur + ("" if cur == "" or cur.endswith("\n") else "\n") + "\n".join(add) + "\n"
            if f:
                open(f, "w", encoding="utf-8").write(cur)
            else:
                subprocess.run(["crontab", "-"], input=cur, text=True, check=True)
    return cur


CLOCK_MARK = " sync-all "


def clock_lines():
    log_ = os.path.join(cfg_home(), "sync.log")
    one = 'python3 "%s" sync-all >> "%s" 2>&1' % (os.path.abspath(__file__), log_)
    return ["* * * * * " + one, "* * * * * sleep 30; " + one]


def has_clock():
    return any(CLOCK_MARK in l and "remote.py" in l for l in crontab_rw().splitlines())


def ensure_clock():
    """컴퓨터 시계 두 줄을 crontab에 넣는다. 이미 sync-all 줄이 있으면 아무것도 안 한다. 시계가 있으면 True."""
    try:
        if not has_clock():
            crontab_rw(clock_lines())
        return has_clock()
    except (OSError, subprocess.SubprocessError):
        return False


def remove_clock():
    f = os.environ.get("DIRA_CRONTAB_FILE")
    keep = [l for l in crontab_rw().splitlines() if not (CLOCK_MARK in l and "remote.py" in l)]
    text = "\n".join(keep) + ("\n" if keep else "")
    if f:
        open(f, "w", encoding="utf-8").write(text)
    else:
        subprocess.run(["crontab", "-"], input=text, text=True, check=True)


READER_LABEL = "dev.dira.remote-reads"


def reader_plist_path():
    d = os.environ.get("DIRA_LAUNCHD_DIR") or os.path.join(os.path.expanduser("~"), "Library", "LaunchAgents")
    return os.path.join(d, READER_LABEL + ".plist")


def reader_plist():
    return {"Label": READER_LABEL,
            "ProgramArguments": [sys.executable, os.path.abspath(__file__), "reads"],
            "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 5,
            "StandardOutPath": os.path.join(cfg_home(), "reads.launchd.log"),
            "StandardErrorPath": os.path.join(cfg_home(), "reads.launchd.log")}


def launchctl(*args):
    if os.environ.get("DIRA_LAUNCHD_DIR"):
        return
    try:
        subprocess.run(["launchctl", *args], capture_output=True)
    except OSError:
        pass


def ensure_reader():
    """읽기 전용 상주 프로세스의 launchd 에이전트를 설치한다(P504). macOS가 아니면 False."""
    import plistlib
    if sys.platform != "darwin":
        return False
    path, want = reader_plist_path(), reader_plist()
    try:
        with open(path, "rb") as f:
            if plistlib.load(f) == want:
                return True
    except (OSError, plistlib.InvalidFileException, ValueError):
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    os.makedirs(cfg_home(), exist_ok=True)
    with open(path, "wb") as f:
        plistlib.dump(want, f)
    target = "gui/%d" % os.getuid()
    launchctl("bootout", "%s/%s" % (target, READER_LABEL))
    launchctl("bootstrap", target, path)
    return True


def remove_reader():
    path = reader_plist_path()
    launchctl("bootout", "gui/%d/%s" % (os.getuid(), READER_LABEL))
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def write_worker(wdir, name):
    sh = os.path.join(wdir, name + ".sh")
    here = os.path.dirname(os.path.abspath(__file__))
    tick = os.path.join(here, "tick.sh")
    if not os.path.exists(tick):  # 구운 사본(engines/)에서 돌 때: tick.sh가 code-dir에 적어 둔 자리
        try:
            tick = os.path.join(open(os.path.join(here, "code-dir"), encoding="utf-8").read().strip(), "tick.sh")
        except OSError:
            pass
    with open(sh, "w", encoding="utf-8") as f:
        f.write('#!/bin/bash\n. "%s"\n' % tick)
    os.chmod(sh, 0o755)
    return sh


def ensure_worker(root):
    wdir = os.path.join(root, "workers")
    if os.path.isdir(wdir) and any(n.endswith(".sh") for n in os.listdir(wdir)):
        return False
    os.makedirs(wdir, exist_ok=True)
    sh = write_worker(wdir, "w1")
    log_ = os.path.join(wdir, "cron.log")
    one = '"%s" >> "%s" 2>&1' % (sh, log_)
    crontab_rw(["* * * * * " + one, "* * * * * sleep 30; " + one])
    return True


def reuse_candidates(server):
    """같은 서버의 런타임과 토큰이 이미 있는 워크스페이스 id 목록."""
    home, out = cfg_home(), []
    for ws in sorted(os.listdir(home)) if os.path.isdir(home) else []:
        rt = read_json(os.path.join(home, ws, "runtime.json"))
        if isinstance(rt, dict) and str(rt.get("server", "")).rstrip("/") == server and load_token(ws):
            out.append(ws)
    return out


def device_login(server, body):
    """기기 코드 승인을 기다려 (토큰 응답, rc)."""
    st, r = http(server, "POST", "device/code", body)
    if st != 200 or not r:
        print("기기 코드를 받지 못했습니다 (HTTP %s)" % st, file=sys.stderr)
        return None, 1
    print("코드: %s" % r["user_code"])
    print("다음 주소에서 코드를 승인하세요: %s" % r["verification_uri"], flush=True)
    deadline = time.monotonic() + r.get("expires_in", 600)
    while time.monotonic() < deadline:
        time.sleep(max(r.get("interval", 5), 0))
        st, t = http(server, "POST", "device/token", {"device_code": r["device_code"]})
        if st == 428:
            continue
        if st == 200 and t:
            return t, 0
        print("승인을 확인하지 못했습니다 (HTTP %s)" % st, file=sys.stderr)
        return None, 1
    print("코드가 만료됐습니다", file=sys.stderr)
    return None, 1


def cmd_connect(server, root, workspace=None, new=False):
    server = server.rstrip("/")
    old = load_config(root)
    machine = socket.gethostname()
    project = os.path.basename(os.path.dirname(os.path.abspath(root)))
    qr = os.path.realpath(root)
    ws = None
    if not new:
        cands = reuse_candidates(server)
        if workspace:
            if workspace not in cands:
                print("이 컴퓨터에 그 워크스페이스의 연결이 없습니다: %s" % workspace, file=sys.stderr)
                return 2
            ws = workspace
        elif old and old.get("workspace_id") in cands:
            ws = old["workspace_id"]
        elif len(cands) == 1:
            ws = cands[0]
        elif len(cands) > 1:
            print("워크스페이스가 둘 이상입니다. --workspace로 고르세요: %s" % ", ".join(cands), file=sys.stderr)
            return 2
    reuse = ws is not None
    if reuse:
        rt = load_token(ws)
    else:
        body = {"machine_name": machine}
        if 1 <= len(project) <= 200:
            body["project"] = project
        if 1 <= len(qr) <= 1000:
            body["queue_root"] = qr
        body["tools"] = [str(n) for n in tool_names()][:20]
        tok, rc = device_login(server, body)
        if not tok:
            return rc
        ws, rt = tok["workspace_id"], tok["runtime_token"]
    if old and old.get("workspace_id") != ws:
        print(ALREADY, file=sys.stderr)
        return 2
    others = [p for p in list_projects(ws) if p["queue_root"] != qr]
    for p in others:
        if p["project"] == project:
            print("같은 이름의 프로젝트가 이 워크스페이스에 이미 연결돼 있습니다: %s" % p["queue_root"], file=sys.stderr)
            return 2
    projects = others + [{"project": project, "queue_root": qr}]
    try:
        st, reg = http(server, "POST", "runtimes",
                       {"machine_name": machine, "project": project, "projects": projects,
                        "tools": tools_payload(ws, refresh_health(ws, force=not reuse))}, rt)
    except Unauthorized:
        print("저장된 토큰이 거절됐습니다. --new로 다시 연결하세요", file=sys.stderr)
        return 1
    if st != 200 or not reg:
        print("런타임을 등록하지 못했습니다 (HTTP %s)" % st, file=sys.stderr)
        return 1
    rid = reg["runtime_id"]
    prev, prev_tok = load_runtime(ws), load_token(ws)
    write_json(os.path.join(ws_dir(ws), "credentials.json"), {"runtime_token": rt}, 0o600)
    write_json(os.path.join(ws_dir(ws), "runtime.json"), {"server": server, "runtime_id": rid})
    write_json(os.path.join(root_dir(ws, root), "root.json"), {"queue_root": qr, "project": project})
    write_json(os.path.join(root, "remote.json"),
               {"server": server, "workspace_id": ws, "runtime_id": rid, "project": project,
                "slots": slots_of(root)})
    if prev and prev["runtime_id"] != rid:
        for p in others:  # remote.json의 runtime_id는 옛 클라이언트용 사본이라 같은 값으로 맞춘다
            c = load_config(p["queue_root"])
            write_json(os.path.join(p["queue_root"], "remote.json"), dict(c, runtime_id=rid))
        if not reuse and prev_tok:
            try:
                http(server, "DELETE", "runtimes/" + str(prev["runtime_id"]), None, prev_tok)
            except (Unauthorized, OSError) as e:
                log("old-runtime-delete %s" % e)
    if reuse:
        print("이미 연결된 워크스페이스 %s에 프로젝트를 더했습니다" % ws)
    if ensure_worker(root):
        print("워커 w1과 크론 두 줄을 만들었습니다")
    ensure_clock()
    try:
        ensure_reader()
    except OSError:
        pass
    print("연결했습니다. 크론 실행을 위해 전체 디스크 접근 권한을 켜 주세요.")
    print("구독 로그인이면 `claude setup-token`으로 장기 토큰을 만들어 두세요.")
    return 0


def cmd_disconnect(root):
    cfg = load_config(root)
    if not cfg:
        print("연결돼 있지 않습니다")
        return 0
    ws, qr = cfg["workspace_id"], os.path.realpath(root)
    rt, token = load_runtime(ws), load_token(ws)
    last = not [p for p in list_projects(ws) if p["queue_root"] != qr]
    try:
        os.unlink(os.path.join(root, "remote.json"))
    except FileNotFoundError:
        pass
    shutil.rmtree(root_dir(ws, root), ignore_errors=True)
    if last and rt:  # 마지막 루트면 런타임을 해제한다. 아니면 다음 신호의 목록이 이 프로젝트를 뺀다
        if token:
            try:
                http(cfg["server"], "DELETE", "runtimes/" + str(rt["runtime_id"]), None, token)
            except (Unauthorized, OSError) as e:
                log("disconnect %s" % e)  # 서버에 못 알려도 로컬 연결은 끊는다
        for n in ("runtime.json", "credentials.json"):
            try:
                os.unlink(os.path.join(ws_dir(ws), n))
            except FileNotFoundError:
                pass
        home = cfg_home()
        if not any(os.path.exists(os.path.join(home, w, "runtime.json")) for w in os.listdir(home)):
            remove_clock()  # 이 컴퓨터에 런타임이 하나도 안 남았다
            remove_reader()
    print("연결을 해제했습니다")
    return 0


# ---- 옛 배치 합치기 (P491) ----

def merge_legacy(ws):
    """루트마다 credentials.json(P485) 또는 <ws>/credentials.json만(P485 이전)인 배치를 워크스페이스 런타임 하나로 합친다.
    runtime.json이 있으면 아무것도 안 한다. 네트워크 오류는 OSError로 올라가고 다음에 다시 시도한다."""
    wd = ws_dir(ws)
    if not os.path.isdir(wd) or os.path.exists(os.path.join(wd, "runtime.json")):
        return
    lock = os.path.join(wd, ".merge.lock")
    if not take_lock(lock):
        return
    try:
        if not os.path.exists(os.path.join(wd, "runtime.json")):
            merge_locked(ws, wd)
    finally:
        try:
            os.rmdir(lock)
        except OSError:
            pass


def merge_locked(ws, wd):
    cands = []  # (정렬키, 루트, 토큰, 그 루트의 remote.json)
    wc = read_json(os.path.join(wd, "credentials.json"))
    pre485 = isinstance(wc, dict) and bool(wc.get("runtime_token"))
    if pre485:
        r = wc.get("root")
        c = load_config(r) if isinstance(r, str) and r else None
        if c and c.get("workspace_id") == ws and c.get("runtime_id"):
            cands.append((0, r, wc["runtime_token"], c))
    else:
        base = os.path.join(wd, "roots")
        for k in sorted(os.listdir(base)) if os.path.isdir(base) else []:
            cr = read_json(os.path.join(base, k, "credentials.json"))
            r = cr.get("root") if isinstance(cr, dict) else None
            c = load_config(r) if isinstance(r, str) and r else None
            if c and c.get("workspace_id") == ws and c.get("runtime_id") and cr.get("runtime_token"):
                try:
                    mt = os.stat(os.path.join(base, k, "last-sync")).st_mtime
                except OSError:
                    mt = 0
                cands.append((mt, r, cr["runtime_token"], c))
        cands.sort(key=lambda x: -x[0])
    if not cands:
        return
    projs = [{"project": c.get("project"), "queue_root": r} for _, r, _, c in cands]
    win = None
    for cand in cands:
        try:
            send_signal(cand[3]["server"], cand[3]["runtime_id"], cand[2], ws, projs)
            win = cand
            break
        except Unauthorized:
            continue
    if not win:
        log("unauthorized " + ws)
        return
    rid, server = win[3]["runtime_id"], win[3]["server"]
    write_json(os.path.join(wd, "credentials.json"), {"runtime_token": win[2]}, 0o600)
    write_json(os.path.join(wd, "runtime.json"), {"server": server, "runtime_id": rid})
    for _, r, tok, c in cands:
        if c["runtime_id"] != rid:
            try:
                http(c["server"], "DELETE", "runtimes/" + str(c["runtime_id"]), None, tok)
            except (Unauthorized, OSError) as e:
                log("merge-delete %s" % e)
            write_json(os.path.join(r, "remote.json"), dict(c, runtime_id=rid))
        rd = root_dir(ws, r)
        try:
            os.unlink(os.path.join(rd, "credentials.json"))
        except FileNotFoundError:
            pass
        if pre485 and r == win[1]:  # 루트 소유 파일은 그 루트가 가져간다
            for n in ROOT_FILES:
                try:
                    os.makedirs(rd, exist_ok=True)
                    os.replace(os.path.join(wd, n), os.path.join(rd, n))
                except OSError:
                    pass
        write_json(os.path.join(rd, "root.json"), {"queue_root": r, "project": c.get("project")})


def merge_all():
    """이 컴퓨터의 모든 워크스페이스를 합친다. P491-2의 sync-all이 부른다."""
    home = cfg_home()
    for ws in sorted(os.listdir(home)) if os.path.isdir(home) else []:
        try:
            merge_legacy(ws)
        except (OSError, ValueError) as e:
            log("merge %s: %s" % (ws, e))


# ---- 컴퓨터 시계 (P491) ----

SIGNAL_INTERVAL = 10  # 초
LOG_MAX = 1 << 20


def child_timeout():
    return float(os.environ.get("DIRA_SYNC_TIMEOUT") or 20)


def rotate_log(home):
    p = os.path.join(home, "sync.log")
    try:
        if os.stat(p).st_size > LOG_MAX:
            os.replace(p, p + ".1")
    except OSError:
        pass


def prune_roots(ws):
    """root.json은 있는데 조건이 깨진 루트 디렉터리를 지운다. root.json 없는 디렉터리(합치기 전)는 둔다."""
    ok = {os.path.realpath(p["queue_root"]) for p in list_projects(ws)}
    base = os.path.join(ws_dir(ws), "roots")
    for k in os.listdir(base) if os.path.isdir(base) else []:
        r = read_json(os.path.join(base, k, "root.json"))
        if isinstance(r, dict) and os.path.realpath(str(r.get("queue_root"))) not in ok:
            shutil.rmtree(os.path.join(base, k), ignore_errors=True)


def run_child(ws, qr, flag=None):
    """루트 하나의 sync를 자식 프로세스로 돌리고 결과를 그 루트의 last-error에 적는다.
    flag(--now/--report)가 있고 rc 75(다른 sync가 돌고 있음)면 last-error를 안 건드리고 False (P497)."""
    import signal
    p = subprocess.Popen([sys.executable, os.path.abspath(__file__), "sync", "--root", qr] + ([flag] if flag else []),
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        out, err = p.communicate(timeout=child_timeout())
        if flag and p.returncode == 75:
            return False
        msg = "" if p.returncode == 0 else (
            ([l for l in err.splitlines() if l.strip()] or ["rc %d" % p.returncode])[-1])
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        out, err = p.communicate()
        msg = "timeout"
    for l in (out or "").splitlines():
        print(l, flush=True)
    path = os.path.join(root_dir(ws, qr), "last-error")
    if msg:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(one_line(msg) + "\n")
        log("sync-fail %s: %s" % (qr, one_line(msg)))
    else:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
    return True


def run_now(ws, qr, flag):
    return run_child(ws, qr, flag)


# ---- 원격 읽기 긴 대기 (P496) ----

READ_MARGIN = 1  # 다음 시계 시각 1초 전까지만 기다린다. 읽기 락이 sync 락과 달라 락 풀 여유가 필요 없다 (P500)
WAKE_GAP = 2  # 초. 같은 루트의 깨우기 sync는 시작 뒤 이 시간 안이면 건너뛴다
WAKE_CUTOFF = 3  # 초. 마감까지 이만큼이 안 남았으면 새 sync를 안 띄운다


def read_deadline():
    """긴 대기 마감(epoch 초). 환경변수 DIRA_READ_DEADLINE이 덮는다. 시계는 매분 0초와 30초."""
    env = os.environ.get("DIRA_READ_DEADLINE")
    if env:
        return float(env)
    t = time.time()
    return (t // 30 + 1) * 30 - READ_MARGIN


def answer_read(item, projs):
    """읽기 항목 하나의 답 본문."""
    import ontology_read
    names = [p for p in projs if p["project"] == item.get("project")] if item.get("project") else []
    pick = names[0] if names else (projs[0] if not item.get("project") and len(projs) == 1 else None)
    if pick is None:
        return {"error": "unknown project"}
    try:
        out = ontology_read.run(pick["queue_root"], item.get("op"), item.get("args") or {})
        body = {"result": out["result"]}
        if out.get("errors"):
            body["errors"] = out["errors"]
        return body
    except ValueError as e:
        return {"error": str(e)}
    except Exception as e:
        return {"error": "%s: %s" % (type(e).__name__, e)}


_wake_threads = {}  # 루트 -> 마지막 깨우기 sync 스레드


def handle_wake(ws, wake, last, deadline):
    """서버의 깨우기. 목록에 있는 프로젝트의 큐 루트를 --now로 돌린다. 같은 루트는 WAKE_GAP 안이면 건너뛴다."""
    for w in wake if isinstance(wake, list) else []:
        if not isinstance(w, dict):
            continue
        proj = str(w.get("project"))
        hit = [p for p in list_projects(ws) if p["project"] == w.get("project")]
        if not hit:
            log("wake-skip " + proj)
            continue
        qr = hit[0]["queue_root"]
        if (deadline is not None and deadline - time.time() < WAKE_CUTOFF) or time.time() - last.get(qr, 0) < WAKE_GAP:
            continue
        last[qr] = time.time()
        kinds = w.get("kinds") if isinstance(w.get("kinds"), list) else []
        log("wake %s %s" % (proj, ",".join(str(k) for k in kinds)))
        old = _wake_threads.get(qr)
        if old is not None and old.is_alive():
            continue  # 이 루트의 이전 깨우기 sync가 아직 돈다
        t = threading.Thread(target=run_now, args=(ws, qr, "--now"), daemon=True)
        _wake_threads[qr] = t
        t.start()  # 읽기를 막지 않는다 (P500)


def read_loop(ws, rt, token, deadline, stop=None):
    """GET reads를 연다. deadline이 None이면 마감 없이(상주, P504) stop이 켜질 때까지 돈다.
    돌려주는 값 (끝난 까닭, GET reads가 한 번이라도 200이었는지). 상주 모드는 로그를 호출한 쪽이 남긴다."""
    server, rid = rt.get("server") or "", rt["runtime_id"]
    resident = deadline is None
    last, ok, kind = {}, False, ""
    ex = concurrent.futures.ThreadPoolExecutor(max_workers=8)

    def answer(it, projs):
        http(server, "POST", "reads/%s" % urllib.parse.quote(str(it["read_id"]), safe=""),
             answer_read(it, projs), token)  # 410은 조용히 넘어간다

    def note(msg):
        if not resident:
            log(msg)
    try:
        while not (stop is not None and stop.is_set()):
            wait = 25 if resident else min(25, int(deadline - time.time() - 1))
            if wait < 1:
                break
            st, body = http(server, "GET", "reads?runtime_id=%s&wait=%d&wake=1" % (rid, wait), None, token,
                            timeout=wait + 10)
            if st in (404, 405):
                note("reads %s %d" % (ws, st))
                kind = "http %d" % st
                break
            if st != 200 or not isinstance(body, dict):
                if st >= 400:
                    note("reads %s %d" % (ws, st))
                    kind = "http %d" % st
                    break
                continue
            ok = True
            items = body.get("reads")
            if not items and not body.get("wake"):
                time.sleep(0.5)  # 서버가 기다리지 않고 빈 목록을 주면 바쁜 루프가 된다
            valid = [it for it in items if isinstance(it, dict) and it.get("read_id")] if isinstance(items, list) else []
            if valid:  # 항목마다 풀에 넘기고 기다리지 않고 다음 GET으로 간다 (P504)
                projs = list_projects(ws)
                for it in valid:
                    ex.submit(answer, it, projs)
            handle_wake(ws, body.get("wake"), last, deadline)
    except Unauthorized:
        note("unauthorized " + ws)
        kind = "unauthorized"
    except Exception as e:
        note("reads %s %s: %s" % (ws, type(e).__name__, e))
        kind = "%s: %s" % (type(e).__name__, e)
    finally:
        ex.shutdown(wait=True)
    return kind, ok


# ---- 로컬 작업 티켓 변화 바로 보고 (P497) ----

WATCH_LOG_GAP = 5  # 초. 세션 로그만 자랐을 때 같은 루트의 보고 sync 간격


def watch_sigs(ws):
    """루트마다 (티켓 서명, 로그 크기 합). 대상은 jobs_dir() 토큰 파일의 해시 중 그 루트 tickets/에 파일이 있는 것."""
    try:
        hashes = [n[:-5] for n in os.listdir(jobs_dir()) if re.fullmatch(r"[0-9a-f]{8}\.json", n)]
    except OSError:
        hashes = []
    out = {}
    for p in list_projects(ws):
        qr, tsig, lsize = p["queue_root"], [], 0
        for h in hashes:
            found = []
            for n in (h + ".md", h + ".wip.md", h + ".done.md"):
                try:
                    st = os.stat(os.path.join(qr, "tickets", n))
                    found.append((n, st.st_mtime_ns, st.st_size))
                except OSError:
                    pass
            if not found:
                continue
            tsig += found
            for lp in glob.glob(os.path.join(qr, "workers", "logs", "*-%s.log" % h)):
                try:
                    lsize += os.stat(lp).st_size
                except OSError:
                    pass
        out[qr] = (sorted(tsig), lsize, p["project"])
    return out


def watch_loop(ws, deadline, stop=None):
    """1초마다 서명을 다시 재서 바뀐 루트의 보고 단계만 바로 돈다. 마감에 멈춘다(None이면 stop까지, P504)."""
    try:
        base = watch_sigs(ws)  # 시작할 때는 보고하지 않는다 - 시계 sync가 방금 돌았다
        last = {}
        while deadline is None or deadline - time.time() > 1:
            if stop is not None:
                if stop.wait(1):
                    return
            else:
                time.sleep(1)
            if deadline is not None and deadline - time.time() < WAKE_CUTOFF:
                return
            for qr, cur in watch_sigs(ws).items():
                old = base.get(qr)
                if old is None:
                    base[qr] = cur
                    continue
                if cur[:2] == old[:2]:
                    continue
                if cur[0] == old[0] and time.time() - last.get(qr, 0) < WATCH_LOG_GAP:
                    continue
                last[qr] = time.time()
                log("report-now " + str(cur[2]))
                if run_now(ws, qr, "--report"):
                    base[qr] = cur
    except Exception as e:
        log("watch %s %s: %s" % (ws, type(e).__name__, e))


READ_LOCK_TRY = 3  # 초. 읽기 락을 이만큼 다시 시도한다


def read_session(ws, rt, token, deadline):
    """워크스페이스 하나의 긴 대기. 읽기 락 `.read-<ws>.lock` 안에서 read_loop와 watch_loop가 함께 돈다."""
    lock = os.path.join(cfg_home(), ".read-%s.lock" % ws)
    end = time.time() + READ_LOCK_TRY
    while not take_lock(lock):
        if time.time() >= end:
            log("read-busy " + ws)
            return
        time.sleep(0.2)
    try:
        ts = [threading.Thread(target=read_loop, args=(ws, rt, token, deadline)),
              threading.Thread(target=watch_loop, args=(ws, deadline))]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
    finally:
        try:
            os.rmdir(lock)
        except OSError:
            pass


def start_long_wait(workspaces):
    """긴 대기 스레드를 띄우고 바로 돌아온다. 마감까지 READ_MARGIN이 안 남았으면 빈 목록."""
    deadline = read_deadline()
    if deadline - time.time() < READ_MARGIN or reader_alive():  # 상주 프로세스가 받고 있다 (P504)
        return []
    ts = [threading.Thread(target=read_session, args=(ws, rt, token, deadline)) for ws, rt, token in workspaces]
    for t in ts:
        t.start()
    return ts


def finish_long_wait(ts):
    for t in ts:
        t.join()
    for t in list(_wake_threads.values()):
        t.join(child_timeout())


def long_wait(workspaces):
    finish_long_wait(start_long_wait(workspaces))


def sync_all():
    home = cfg_home()
    os.makedirs(home, exist_ok=True)
    lock = os.path.join(home, ".sync-all.lock")
    if not take_lock(lock):
        return 0
    locked = True
    try:
        rotate_log(home)
        merge_all()
        waiters, roots = [], []
        for ws in sorted(os.listdir(home)):
            if ws.startswith(".") or not os.path.isdir(os.path.join(home, ws)):
                continue
            rt, token = load_runtime(ws), load_token(ws)
            if not (rt and token):
                continue
            prune_roots(ws)
            stamp = os.path.join(home, ws, "last-heartbeat")
            share = ws_is_share(ws)
            try:
                fresh = time.time() - os.stat(stamp).st_mtime < (SHARE_SIGNAL if share else SIGNAL_INTERVAL)
            except OSError:
                fresh = False
            if not fresh:
                with open(stamp, "w") as f:
                    f.write(str(time.time()))
                try:
                    send_signal(rt.get("server") or "", rt["runtime_id"], token, ws)
                except Unauthorized:
                    log("unauthorized " + ws)
                    continue
                except Exception as e:  # 신호 실패는 루트 sync를 막지 않는다
                    log("signal %s %s: %s" % (ws, type(e).__name__, e))
            roots += [(ws, p["queue_root"]) for p in list_projects(ws)]
            if not share:
                waiters.append((ws, rt, token))
        waits = start_long_wait(waiters)  # 신호 직후 시작한다. 루트 sync는 옆 스레드에서 돈다 (P500)

        def sync_roots():
            for ws, qr in roots:
                run_child(ws, qr)
        st = threading.Thread(target=sync_roots)
        st.start()
        st.join()
        locked = False
        try:
            os.rmdir(lock)  # 다음 시계가 sync 락을 잡을 수 있게 긴 대기보다 먼저 푼다
        except OSError:
            pass
        finish_long_wait(waits)
        return 0
    finally:
        if locked:
            try:
                os.rmdir(lock)
            except OSError:
                pass


# ---- 읽기 전용 상주 프로세스 (P504) ----

def reader_pid_path():
    return os.path.join(cfg_home(), ".reads.pid")


def reader_alive():
    """상주 프로세스가 .reads.pid 락을 쥐고 있으면 True."""
    import fcntl
    try:
        fd = os.open(reader_pid_path(), os.O_RDONLY)
    except OSError:
        return False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except OSError:
            return True
        fcntl.flock(fd, fcntl.LOCK_UN)
        return False
    finally:
        os.close(fd)


def resident_reads(ws, stop):
    """한 워크스페이스의 읽기를 마감 없이 연다. 실패하면 2초부터 두 배씩(상한 30초) 쉬고 다시 연다."""
    delay, last = 2, None
    while not stop.is_set():
        rt, token = load_runtime(ws), load_token(ws)
        if not (rt and token):
            stop.wait(2)
            continue
        kind, ok = read_loop(ws, rt, token, None, stop)
        if stop.is_set():
            return
        if ok:
            delay = 2
        if kind != last:
            log("reads %s %s" % (ws, kind or "ended"))
            last = kind
        stop.wait(60 if kind == "unauthorized" else delay)
        delay = min(delay * 2, 30)


def resident_ws(ws, stop, held):
    """읽기 락 `.read-<ws>.lock` 안에서 읽기와 감시를 돌린다. 락 mtime을 10초마다 갱신한다."""
    lock = os.path.join(cfg_home(), ".read-%s.lock" % ws)
    while not take_lock(lock):
        if stop.wait(0.5):
            return
    held.add(lock)
    try:
        def watch():
            while not stop.is_set():
                watch_loop(ws, None, stop)
                stop.wait(2)
        for fn in (lambda: resident_reads(ws, stop), watch):
            threading.Thread(target=fn, daemon=True).start()
        while not stop.wait(10):
            try:
                os.utime(lock)
            except OSError:
                pass
    finally:
        held.discard(lock)
        try:
            os.rmdir(lock)
        except OSError:
            pass


def cmd_reads():
    import fcntl
    home = cfg_home()
    os.makedirs(home, exist_ok=True)
    fd = os.open(reader_pid_path(), os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return 0  # 다른 상주 프로세스가 있다
    os.ftruncate(fd, 0)
    os.write(fd, str(os.getpid()).encode())
    logp = os.path.join(home, "reads.log")

    def open_log():
        f = open(logp, "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = f
    open_log()
    here = os.path.dirname(os.path.abspath(__file__))
    watched = [os.path.join(here, n) for n in ("remote.py", "ontology_read.py")]

    def mtimes():
        out = []
        for w in watched:
            try:
                out.append(os.stat(w).st_mtime_ns)
            except OSError:
                out.append(0)
        return out
    base = mtimes()
    once = os.environ.get("DIRA_READS_ONCE")
    end = time.time() + float(once) if once else None
    import signal
    quit_ = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: quit_.set())  # launchd bootout. 락을 풀고 끝난다
    workers, held = {}, set()  # ws -> (stop, thread)
    log("reads start pid %d" % os.getpid())
    try:
        while True:
            if quit_.is_set():
                break
            if mtimes() != base:
                log("reads code changed")
                break
            if end is not None and time.time() >= end:
                break
            try:
                if os.stat(logp).st_size > LOG_MAX:
                    os.replace(logp, logp + ".1")
                    open_log()
            except OSError:
                pass
            live = set()
            for ws in sorted(os.listdir(home)):
                if ws.startswith(".") or not os.path.isdir(os.path.join(home, ws)):
                    continue
                if not (load_runtime(ws) and load_token(ws)) or ws_is_share(ws):
                    continue
                live.add(ws)
                cur = workers.get(ws)
                if cur is None or not cur[1].is_alive():
                    ev = threading.Event()
                    t = threading.Thread(target=resident_ws, args=(ws, ev, held), daemon=True)
                    workers[ws] = (ev, t)
                    t.start()
            for ws in [w for w in workers if w not in live]:
                workers.pop(ws)[0].set()
            quit_.wait(2)
    finally:
        for ev, _ in workers.values():
            ev.set()
        for _, t in workers.values():
            t.join(3)
        for lock in list(held):
            try:
                os.rmdir(lock)
            except OSError:
                pass
        sys.stdout.flush()
    os._exit(0)  # 답하기 스레드가 응답을 기다리고 있어도 기다리지 않는다


def cmd_tick(root):
    """시계 줄이 있으면 이 큐의 sync만, 못 넣었으면 신호가 끊기지 않게 sync-all."""
    try:
        ensure_reader()
    except OSError:
        pass
    if ensure_clock():
        return cmd_sync(root)
    return sync_all()


def main(argv=None):
    ap = argparse.ArgumentParser(prog="remote.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("sync-all")
    sub.add_parser("reads")
    for name in ("connect", "disconnect", "sync", "tick", "persona-install", "schema-install"):
        p = sub.add_parser(name)
        if name == "connect":
            p.add_argument("server")
            p.add_argument("--workspace")
            p.add_argument("--new", action="store_true")
        p.add_argument("--root", default=os.environ.get("TICKET_ROOT"))
        if name == "sync":
            p.add_argument("--now", action="store_true")
            p.add_argument("--report", action="store_true")
    p = sub.add_parser("share-accept")
    p.add_argument("--pending", required=True)
    p = sub.add_parser("notoken")
    p.add_argument("path")
    p = sub.add_parser("check-health")
    p.add_argument("--ws", required=True)
    p.add_argument("names", nargs="*")
    a = ap.parse_args(argv)
    if a.cmd == "sync-all":
        return sync_all()
    if a.cmd == "reads":
        return cmd_reads()
    if a.cmd == "share-accept":
        return cmd_share_accept(a.pending)
    if a.cmd == "notoken":
        return cmd_notoken(a.path)
    if a.cmd == "check-health":
        run_check(a.ws, [n for n in a.names if n in tool_names()])
        return 0
    if not a.root:
        ap.error("--root가 필요합니다")
    root = os.path.abspath(a.root)
    if a.cmd == "connect":
        return cmd_connect(a.server, root, a.workspace, a.new)
    if a.cmd == "disconnect":
        return cmd_disconnect(root)
    if a.cmd in ("persona-install", "schema-install"):
        return bundle_cmd(root, a.cmd)
    if a.cmd == "tick":
        return cmd_tick(root)
    return cmd_sync(root, a.now, a.report)


if __name__ == "__main__":
    sys.exit(main())
