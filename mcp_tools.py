"""엔진 MCP 도구 표 (DESIGN.md P476). 프로토콜 층은 mcp_server.py가 맡는다.

엔진 파일(tick.sh-tickets.py 등)은 고치지 않고 부르기만 한다. python3 표준 라이브러리만 쓴다.
모든 도구는 `root`(큐 루트 = <프로젝트>/.dira) 인자를 받고, 없으면 $TICKET_ROOT를 쓴다.
"""
import glob
import json
import os
import re
import subprocess
import sys
import unicodedata
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import parse_qs, quote, unquote, urlparse

ENGINE_DIR = os.path.dirname(os.path.realpath(__file__))
IN_PROGRESS = os.environ.get("TICKET_INPROGRESS") or ".wip"
DONE = os.environ.get("TICKET_DONE") or ".done"
NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
WORKER_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*\Z")
ENGINE_SCRIPTS = ("tickets.py", "graph.py", "learn.py", "dira_env.py")
HOOKS = ("push.sh", "token-rotate.sh")
DEFAULT_TIMEOUT = 600


class ToolError(Exception):
    pass


def nfc(s):
    return unicodedata.normalize("NFC", s)


# ---------------------------------------------------------------- 큐와 실행

def get_root(a):
    root = a.get("root") or os.environ.get("TICKET_ROOT")
    if not root:
        raise ToolError("root가 필요합니다")
    root = os.path.realpath(os.path.expanduser(root))
    if not os.path.isdir(os.path.join(root, "tickets")):
        raise ToolError("큐 루트가 아닙니다(tickets/ 없음): " + root)
    return root


def run(argv, root, cwd=None, stdin=None, timeout=DEFAULT_TIMEOUT, scrub=()):
    env = dict(os.environ, TICKET_ROOT=root)
    try:
        p = subprocess.run(argv, cwd=cwd or root, env=env, input=stdin, capture_output=True,
                           text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ToolError("시간 초과(%ss): %s" % (timeout, os.path.basename(argv[-1] if len(argv) < 3 else argv[1])))
    out, err = p.stdout, p.stderr
    for s in scrub:
        if s:
            out, err = out.replace(s, "***"), err.replace(s, "***")
    return {"rc": p.returncode, "stdout": out, "stderr": err}


def worker_script(root, name):
    if not isinstance(name, str) or not WORKER_RE.match(name):
        raise ToolError("worker 이름이 올바르지 않습니다")
    return safe_file(root, "workers/%s.sh" % name)


def safe_file(root, rel):
    """큐 루트 안 실재 파일만. `..`-심링크-절대경로로 나가는 것은 거절한다."""
    if os.path.isabs(rel) or ".." in rel.split("/") or "\x00" in rel:
        raise ToolError("허용되지 않는 경로: " + rel)
    p = os.path.realpath(os.path.join(root, rel))
    if not p.startswith(root + os.sep) or not os.path.isfile(p):
        raise ToolError("큐 루트 안의 실재 파일이 아닙니다: " + rel)
    return p


def worker_of(root, a):
    """worker 인자가 없으면 workers/ 의 첫 .sh. 그것도 없으면 None."""
    if a.get("worker"):
        return worker_script(root, a["worker"])
    c = sorted(glob.glob(os.path.join(root, "workers", "*.sh")))
    return c[0] if c else None


# ---------------------------------------------------------------- 티켓 파일

def stems(root, h):
    """해시에 맞는 티켓 파일들: {접미사: 경로}. 접미사 "" = 열림."""
    if not NAME_RE.match(h or ""):
        raise ToolError("hash가 올바르지 않습니다: %r" % (h,))
    want = nfc(h)
    found = {}
    for p in glob.glob(os.path.join(root, "tickets", "*.md")):
        stem = nfc(os.path.basename(p))[:-3]
        for sfx in ("", IN_PROGRESS, DONE):
            if stem == want + nfc(sfx):
                found[sfx] = p
    return found


def exactly_one(root, h):
    f = stems(root, h)
    if len(f) != 1:
        raise ToolError("티켓 파일이 %d개입니다(1개여야 함): %s" % (len(f), h))
    return next(iter(f.items()))


def check_line(k, v):
    s = str(v)
    if "\n" in s or "\r" in s or "\x00" in s:
        raise ToolError("fm 값에 개행을 쓸 수 없습니다: " + k)
    return s


def _integration_branch(root):
    try:
        with open(os.path.join(root, "integration-branch"), encoding="utf-8") as f:
            first = f.readline().strip()
    except FileNotFoundError:
        first = ""
    return first if re.fullmatch(r"[A-Za-z0-9._/-]+", first) and not first.startswith("-") else "master"


def _check_requires(root, req):
    """requires의 각 SHA가 로컬 통합 브랜치의 조상인지 본다(P608 결정 6). fetch 안 함."""
    if not isinstance(req, list) or not all(isinstance(x, str) for x in req):
        raise ToolError("requires는 커밋 SHA 문자열 배열이어야 합니다")
    for x in req:
        if not re.fullmatch(r"[0-9a-f]{7,40}", x):
            raise ToolError("requires 값이 커밋 SHA(16진수 7-40자)가 아닙니다: %r" % (x,))
    branch = _integration_branch(root)
    proj = os.path.dirname(root)
    for x in req:
        try:
            rc = run(["git", "-C", proj, "merge-base", "--is-ancestor", x, branch], root, timeout=10)["rc"]
        except ToolError:
            rc = 1
        if rc != 0:
            raise ToolError("로컬 통합 브랜치 %s에 %s가 아직 없습니다. 프로젝트 주인이 origin을 로컬 %s에 병합한 뒤 다시 부르세요"
                            % (branch, x, branch))
    return req


KINDS = ("request", "work", "feedback")
NOTIFY_MAX = 4
TRIGGER_RE = re.compile(r"trigger:trig_[A-Za-z0-9_-]+\Z")


def check_notify(v):
    """P626 결정 1. 대상 문자열 배열을 검사해 fm 한 줄 값으로 돌려준다."""
    if not isinstance(v, list) or not v or not all(isinstance(x, str) for x in v):
        raise ToolError("notify는 대상 문자열의 비어 있지 않은 배열이어야 합니다")
    if len(v) > NOTIFY_MAX:
        raise ToolError("notify 대상은 최대 %d개입니다" % NOTIFY_MAX)
    for x in v:
        if re.search(r"\s", x) or not x:
            raise ToolError("notify 대상에 공백을 쓸 수 없습니다: %r" % (x,))
        if x.startswith("trigger:"):
            if not TRIGGER_RE.match(x):
                raise ToolError("trigger 대상은 trigger:trig_<id> 형식이어야 합니다: %r" % (x,))
        elif x.startswith("webhook:"):
            u = urlparse(x[len("webhook:"):])
            try:
                host = u.hostname
            except ValueError:
                host = None
            local = host in ("localhost", "127.0.0.1")
            if not host or not (u.scheme == "https" or (u.scheme == "http" and local)):
                raise ToolError("webhook은 https://만 받습니다(http://는 localhost - 127.0.0.1만): %r" % (x,))
        else:
            raise ToolError("notify 대상은 trigger:<id> 또는 webhook:<URL>이어야 합니다: %r" % (x,))
    return " ".join(v)


def t_ticket_create(a):
    root = get_root(a)
    fm = dict(a.get("fm") or {})
    h = a.get("hash") or fm.get("ticket") or uuid.uuid4().hex[:8]
    if stems(root, h):
        raise ToolError("이미 있는 티켓입니다: " + h)
    if not str(fm.get("title") or "").strip():
        raise ToolError("title이 필요합니다. 보드와 목록이 제목으로 티켓을 보여 줍니다")
    # P613 결정 1 - 3: kind는 필수이고 세 값만 받는다(MCP 입구 검사. 엔진 fm 문법은 그대로)
    kind = fm.get("kind")
    if kind is None or not str(kind).strip():
        raise ToolError("kind가 필요합니다. 사람이 맡기는 요구는 request(pm이 쪼갭니다), 페르소나에게 바로 시키는 일은 work, "
                        "보고와 비평은 feedback입니다")
    kind = str(kind).strip()
    if kind not in KINDS:
        raise ToolError("kind 값이 올바르지 않습니다: %r. request, work, feedback 중에서 고르세요" % (kind,))
    fm["kind"] = kind
    defaulted = {}
    if not str(fm.get("persona") or "").strip():
        if kind != "request":
            raise ToolError("persona가 필요합니다. request가 아닌 kind(work, feedback)는 맡길 페르소나를 적어야 합니다")
        fm["persona"] = defaulted["persona"] = "pm"
    fm["ticket"] = h
    if a.get("notify") is not None:
        fm["notify"] = check_notify(a["notify"])
    req = a.get("requires")
    if req:
        fm["requires"] = " ".join(_check_requires(root, req))
    lines = ["---"]
    for k, v in fm.items():
        if not re.match(r"[A-Za-z_][A-Za-z0-9_]*\Z", str(k)):
            raise ToolError("fm 키가 올바르지 않습니다: %r" % (k,))
        lines.append("%s: %s" % (k, check_line(k, v)))
    lines += ["---", ""]
    body = a.get("body") or ""
    path = os.path.join(root, "tickets", h + ".md")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n" + body.rstrip("\n") + "\n")
    res = {"hash": h, "path": path}
    if defaulted:
        res["defaulted"] = defaulted
    if "notify" in fm and a.get("notify") is not None:
        res["notify"] = a["notify"]
    if kind == "request" and a.get("notify") is None:
        res["hint"] = ("No notify was set, so nobody will be told when this request finishes or asks a question; "
                       "add notify with trigger:<id> or webhook:<URL> to be notified.")
    if str(fm.get("kind", "")).strip() == "request":
        try:  # 즉시 디스패치는 최적화다(P489 결정 3). 실패해도 티켓 생성은 성공이다
            res["dispatch"] = dispatch_run(root, "request", hash=h)
        except ToolError as e:
            res["dispatch"] = {"go": False, "worker": None, "hash": h, "reason": "request",
                               "why": "티켓은 만들어졌고 cron 다음 틱에 배정됩니다. 사람이 할 일은 없습니다. " + str(e)}
    return res


def dispatch_run(root, reason, hash=None, worker=None):
    """dispatch.py run의 한 줄 JSON. rc 1(안 띄움)은 정상 응답이다."""
    argv = [sys.executable, os.path.join(ENGINE_DIR, "dispatch.py"), "run", root, "--reason", reason]
    if hash:
        argv += ["--hash", str(hash)]
    if worker:
        if not isinstance(worker, str) or not WORKER_RE.match(worker):
            raise ToolError("worker 이름이 올바르지 않습니다")
        argv += ["--worker", worker]
    r = run(argv, root)
    try:
        return json.loads(r["stdout"])
    except ValueError:
        raise ToolError("dispatch.py 실패(rc=%s): %s" % (r["rc"], r["stderr"].strip()[:200]))


def t_dispatch_now(a):
    return dispatch_run(get_root(a), "direct", a.get("hash"), a.get("worker"))


def t_ticket_read(a):
    root = get_root(a)
    f = stems(root, a.get("hash"))
    for sfx in (DONE, IN_PROGRESS, ""):
        if sfx in f:
            with open(f[sfx], encoding="utf-8") as fh:
                return {"path": f[sfx], "content": fh.read()}
    raise ToolError("티켓을 못 찾음: %s" % a.get("hash"))


def t_ticket_append(a):
    root = get_root(a)
    text = a.get("text")
    if not isinstance(text, str) or not text.strip():
        raise ToolError("text가 필요합니다")
    _, path = exactly_one(root, a.get("hash"))
    fd = os.open(path, os.O_WRONLY | os.O_APPEND)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n" + text.strip("\n") + "\n")
    return {"path": path}


def t_ticket_done(a):
    root = get_root(a)
    sfx, path = exactly_one(root, a.get("hash"))
    if sfx != IN_PROGRESS:
        raise ToolError("진행중(.wip) 티켓만 완료로 바꿉니다")
    dst = path[: -len(IN_PROGRESS + ".md")] + DONE + ".md"
    os.link(path, dst)  # 이미 있으면 FileExistsError - 덮어쓰지 않는다
    os.unlink(path)
    return {"path": dst}


def t_interject(a):
    root = get_root(a)
    text = (a.get("text") or "").replace("\r\n", "\n").strip()
    if not text:
        raise ToolError("참견 내용이 비어 있습니다")
    sfx, path = exactly_one(root, a.get("hash"))
    if sfx != IN_PROGRESS:
        raise ToolError("진행중(.wip) 티켓에만 참견합니다")
    inbox = ""
    with open(path, encoding="utf-8") as f:
        for ln in f.read().split("\n")[1:]:
            if ln.strip() == "---":
                break
            if ln.startswith("inbox:"):
                inbox = ln[6:].strip().strip("\"'")
    if not inbox:
        raise ToolError("inbox가 없는 티켓입니다")
    if not os.path.isabs(inbox):
        raise ToolError("inbox가 상대경로입니다: " + inbox)
    try:
        fd = os.open(inbox, os.O_WRONLY | os.O_NONBLOCK)
    except OSError as e:
        raise ToolError("inbox를 열지 못했습니다(%s): %s" % (e.strerror, inbox))
    try:
        import stat
        if not stat.S_ISFIFO(os.fstat(fd).st_mode):
            raise ToolError("inbox가 FIFO가 아닙니다: " + inbox)
        line = json.dumps({"type": "user", "message": {"role": "user", "content": text}},
                          ensure_ascii=False) + "\n"
        try:
            os.write(fd, line.encode("utf-8"))
        except OSError as e:
            raise ToolError("참견을 쓰지 못했습니다: " + e.strerror)
    finally:
        os.close(fd)
    try:  # 사람 참견 표지. 실패해도 참견은 나갔다.
        h = os.open(inbox + ".human", os.O_WRONLY | os.O_CREAT, 0o600)
        os.write(h, ("%d\n" % int(__import__("time").time() * 1000)).encode())
        os.close(h)
    except OSError:
        pass
    return {"sent": True}


# ---------------------------------------------------------------- 워커 명령

def worker_cmd(a, *args, tool="worker"):
    root = get_root(a)
    w = worker_of(root, a)
    if not w:
        raise ToolError("workers/<w>.sh가 없습니다")
    return run(["bash", w, *args], root, timeout=a.get("timeout") or DEFAULT_TIMEOUT)


def t_queue_list(a):
    root = get_root(a)
    w = worker_of(root, a)
    if w:
        return run(["bash", w, "list"], root)
    return run([sys.executable, os.path.join(ENGINE_DIR, "tickets.py"), "list", root], root)


def t_unassign(a):
    h = a.get("hash")
    if not NAME_RE.match(h or ""):
        raise ToolError("hash가 올바르지 않습니다")
    return worker_cmd(a, "unassign", h, *(["--force"] if a.get("force") else []))


def t_graph_query(a):
    root = get_root(a)
    q = a.get("question")
    if not isinstance(q, str) or not q:
        raise ToolError("question이 필요합니다")
    return run([sys.executable, os.path.join(ENGINE_DIR, "graph.py"), "query", root, q], root)


def t_ticket_find(a):
    root = get_root(a)
    h = a.get("hash")
    if not NAME_RE.match(h or ""):
        raise ToolError("hash가 올바르지 않습니다")
    return run([sys.executable, os.path.join(ENGINE_DIR, "tickets.py"), "find", root, h], root)


def t_projects(a):
    local = os.environ.get("TICKET_LOCAL") or os.path.expanduser("~/.config/dira")
    try:
        with open(os.path.join(local, "gui-projects.json"), encoding="utf-8") as f:
            return {"projects": json.load(f).get("projects", [])}
    except FileNotFoundError:
        return {"projects": []}


# ---------------------------------------------------------------- 프로젝트 레지스트리 (P543)

def _local():
    return os.environ.get("TICKET_LOCAL") or os.path.expanduser("~/.config/dira")


def read_registry():
    """화면 readProjects와 같다: 새 파일이 없으면 옛 gui-tenants.json(키 tenants). 깨진 JSON은 던진다."""
    raw = ""
    for name in ("gui-projects.json", "gui-tenants.json"):
        try:
            with open(os.path.join(_local(), name), encoding="utf-8") as f:
                raw = f.read()
            break
        except FileNotFoundError:
            continue
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except ValueError as e:
        raise ToolError("레지스트리 JSON이 깨졌습니다: %s" % e)
    lst = parsed.get("projects", parsed.get("tenants")) if isinstance(parsed, dict) else None
    if not isinstance(lst, list):
        raise ToolError("레지스트리 모양이 올바르지 않습니다")
    return lst


def write_registry(projects):
    """화면 writeProjects와 같은 바이트. 임시 파일 + os.replace."""
    local = _local()
    os.makedirs(local, exist_ok=True)
    dst = os.path.join(local, "gui-projects.json")
    tmp = "%s.%d.tmp" % (dst, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps({"version": 1, "projects": projects}, indent=2, ensure_ascii=False) + "\n")
    os.replace(tmp, dst)


def slugify(name):
    s = re.sub(r"[^a-z0-9]+", "-", nfc(name).lower()).strip("-")[:40]
    return s.strip("-")


def ensure_gitignore_line(project):
    f = os.path.join(project, ".gitignore")
    try:
        with open(f, encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        text = None
    if text is not None and any(re.match(r"/?\.dira/?\Z", ln.strip()) for ln in text.split("\n")):
        return
    prefix = (text if text.endswith("\n") else text + "\n") if text else ""
    try:
        with open(f, "w", encoding="utf-8") as fh:
            fh.write(prefix + ".dira\n")
    except OSError:
        pass  # 화면과 같다: 이 한 줄이 등록을 막지 않는다


def _str(a, k):
    v = a.get(k)
    if not isinstance(v, str):
        raise ToolError("%s가 필요합니다" % k)
    return v


def t_project_register(a):
    name, given = _str(a, "name"), _str(a, "path").strip()
    if not name.strip():
        raise ToolError("이름이 비었습니다")
    given = os.path.expanduser(given)
    if not os.path.isabs(given):
        raise ToolError("절대경로가 아닙니다: %s" % (given or "(빈 값)"))
    if not os.path.exists(given):
        raise ToolError("경로가 없습니다: %s" % given)
    root = os.path.realpath(given)
    if not os.path.isdir(root):
        raise ToolError("디렉터리가 아닙니다: " + root)
    if not any(os.path.exists(os.path.join(root, x)) for x in ("tickets", "workers")):
        raise ToolError("큐가 아닙니다(tickets/ 나 workers/ 가 없음): " + root)
    ensure_gitignore_line(os.path.dirname(root))
    projects = read_registry()
    dup = next((p for p in projects if p.get("root") == root), None)
    if dup:
        raise ToolError("이미 등록된 큐입니다: %s" % dup.get("name"))
    pid = a.get("id") or slugify(name)
    if not re.match(r"[a-z0-9-]+\Z", pid) or len(pid) > 40:
        raise ToolError(("id 형식이 올바르지 않습니다: " + pid) if a.get("id")
                        else "이름에서 id를 만들 수 없습니다. id를 직접 주세요")
    if any(p.get("id") == pid for p in projects):
        raise ToolError("이미 쓰는 id입니다: " + pid)
    proj = {"id": pid, "name": name.strip(), "root": root}
    projects.append(proj)
    write_registry(projects)
    return {"projects": projects, "project": proj}


def t_project_rename(a):
    pid, name = _str(a, "id"), _str(a, "name")
    if not name.strip():
        raise ToolError("이름이 비었습니다")
    projects = read_registry()
    p = next((x for x in projects if x.get("id") == pid), None)
    if not p:
        raise ToolError("없는 프로젝트 id: " + pid)
    p["name"] = name.strip()
    write_registry(projects)
    return {"projects": projects}


def t_project_reorder(a):
    ids = a.get("ids")
    if not isinstance(ids, list):
        raise ToolError("ids가 필요합니다")
    projects = read_registry()
    ordered = [p for i in ids for p in projects if p.get("id") == i]
    ordered = [p for n, p in enumerate(ordered) if p not in ordered[:n]]
    rest = [p for p in projects if not any(p is o for o in ordered)]
    projects = ordered + rest
    write_registry(projects)
    return {"projects": projects}


def t_project_unregister(a):
    pid = _str(a, "id")
    projects = read_registry()
    if not any(x.get("id") == pid for x in projects):
        raise ToolError("없는 프로젝트 id: " + pid)
    projects = [x for x in projects if x.get("id") != pid]
    write_registry(projects)
    return {"projects": projects}


# ---------------------------------------------------------------- 답변 대기 (P516)

HASH8_RE = re.compile(r"[0-9a-f]{8}\Z")
Q_HEADING_RE = re.compile(r"^###\s+(\d+(?:-\d+)*)\.(?:\s|$)")
Q_OPTION_RE = re.compile(r"^\s*(?:[-*]|\d+\.)\s+\**\(([a-z](?:-\d+)*)\)")


def _tickets():
    import tickets  # 엔진 판정(read_fm, deps_unmet, find_any)을 그대로 쓴다. 의미를 복제하지 않는다
    return tickets


def _unq(v):
    return (v or "").strip().strip("\"'")


def question_sections(body):
    """lib/queue.ts questionsOf와 같다: `## 질문` 절들의 (제목, 본문)."""
    out, cur = [], None
    for line in body.split("\n"):
        if re.match(r"^#{1,2}\s", line):
            if cur:
                out.append((cur[0], "\n".join(cur[1]).strip()))
            cur = None
            if re.match(r"^##\s*질문", line):
                cur = (re.sub(r"^#+\s*", "", line).strip(), [])
            continue
        if cur:
            cur[1].append(line)
    if cur:
        out.append((cur[0], "\n".join(cur[1]).strip()))
    return out


def question_items(text):
    """lib/queue.ts optionsOf와 같다. 하위 문항은 평평하게 펴서 [{number, title, options}]로 낸다."""
    items, path, cur, opt_depth = [], [], None, 0
    for line in text.split("\n"):
        h = Q_HEADING_RE.match(line)
        if h:
            depth = h.group(1).count("-") + 1
            if depth > 1 and len(path) < depth - 1:
                cur = None  # 부모 문항이 없는 하위 문항은 버린다
                continue
            cur = {"number": h.group(1) + ".", "title": re.sub(r"^###\s+\d+(?:-\d+)*\.\s*", "", line).strip(),
                   "options": []}
            items.append(cur)
            del path[depth - 1:]
            path.append(cur)
            opt_depth = 0
            continue
        m = Q_OPTION_RE.match(line)
        if not m or cur is None:
            continue
        depth = m.group(1).count("-") + 1
        if depth > 1 and opt_depth < depth - 1:
            continue  # 부모 선택지가 없는 하위 선택지는 버린다
        cur["options"].append({"letter": m.group(1), "label": line[m.end():].replace("**", "").strip()})
        opt_depth = depth
    return items


def awaiting_rows(root):
    T = _tickets()
    rows = []
    for p in T.tickets_in(os.path.join(root)):
        if not T.is_open_name(os.path.basename(p)):
            continue
        try:
            fm, lines, end = T.read_fm(p)
        except (OSError, UnicodeDecodeError):
            continue
        a = _unq(fm.get("awaiting"))
        if end < 0 or not a:
            continue
        if nfc(a) not in [nfc(d) for d in T.deps_unmet(root, T.deps_of(lines, end))]:
            continue
        rows.append((os.path.getmtime(p), p, fm, lines, end, a))
    rows.sort(key=lambda r: (r[0], r[1]))
    return rows


def t_awaiting_list(a):
    if a.get("root"):
        targets = [{"id": "", "name": "", "root": a["root"]}]
    else:
        targets = t_projects({})["projects"]
    T, out, skipped = _tickets(), [], []
    for pr in targets:
        label = pr.get("id") or pr.get("name") or pr.get("root")
        try:
            root = get_root({"root": pr.get("root")})
            for _, p, fm, lines, end, aw in awaiting_rows(root):
                secs = question_sections("\n".join(lines[end + 1:]))
                head, text = secs[-1] if secs else ("", "")
                m = re.search(r"질문\s*(\d+)", head)
                out.append({"project": label, "root": root, "hash": T.ticket_hash(p, fm), "title": _unq(fm.get("title")),
                            "persona": T.persona_of(fm), "awaiting": aw, "round": int(m.group(1)) if m else 0,
                            "question": ("## " + head + "\n\n" + text).strip() if head else "",
                            "items": question_items(text)})
        except (ToolError, OSError) as e:
            skipped.append({"project": label, "why": str(e)})
    return {"awaiting": out, "skipped": skipped}


def compose_answer(picks):
    """lib/urls.ts composeAnswer와 같다."""
    out = []
    for p in picks:
        marks = "".join("(%s)" % l for l in sorted(p["letters"]))
        note = p["note"].strip()
        if marks or note:
            out.append(p["number"] + marks + (" " + note if note else ""))
    return "\n".join(out)


def t_ticket_answer(a):
    root = get_root(a)
    T = _tickets()
    h = a.get("hash")
    sfx, path = exactly_one(root, h)
    row = next((r for r in awaiting_rows(root) if r[1] == path), None) if sfx == "" else None
    if not row:
        raise ToolError("답변 대기 티켓이 아닙니다(열림 + awaiting + 미충족 dep): %s" % h)
    _, _, fm, lines, end, stem = row
    if not HASH8_RE.match(stem):
        raise ToolError("awaiting 값이 8자 소문자 16진이 아닙니다: %r" % stem)
    if T.find_any(root, stem):
        raise ToolError("%s 파일이 이미 큐에 있습니다(이미 답했거나 이름 충돌)" % stem)
    secs = question_sections("\n".join(lines[end + 1:]))
    items = {i["number"]: {o["letter"] for o in i["options"]} for i in question_items(secs[-1][1])} if secs else {}
    picks = a.get("picks") or []
    if not isinstance(picks, list):
        raise ToolError("picks는 배열이어야 합니다")
    norm = []
    for p in picks:
        if not isinstance(p, dict) or not isinstance(p.get("letters") or [], list):
            raise ToolError("picks 항목이 올바르지 않습니다: %r" % (p,))
        num, letters = str(p.get("number")), [str(l) for l in p.get("letters") or []]
        if num not in items:
            raise ToolError("마지막 질문 절에 없는 문항 번호입니다: " + num)
        for l in letters:
            if l not in items[num]:
                raise ToolError("문항 %s에 없는 선택지 글자입니다: %s" % (num, l))
            if "-" in l and l.rsplit("-", 1)[0] not in letters:
                raise ToolError("하위 선택지 %s는 부모 글자도 같이 골라야 합니다" % l)
        norm.append({"number": num, "letters": letters, "note": str(p.get("note") or "")})
    text = str(a.get("text") or "").replace("\r\n", "\n").strip()
    answer = "\n\n".join(x for x in (compose_answer(norm), text) if x)
    if not answer:
        raise ToolError("답이 비어 있습니다(picks나 text가 필요)")
    n = 1
    for d in T.deps_of(lines, end):
        dp = T.find_any(root, d)
        if dp and _unq(T.read_fm(dp)[0].get("kind")) == "answer":
            n += 1
    r_stem = T.ticket_hash(path, fm)
    dst = os.path.join(root, "tickets", stem + DONE + ".md")
    body = "\n".join(["---", "ticket: " + stem, "title: 답변 \u2014 %s #%d" % (r_stem, n), "kind: answer", "---", "",
                      "## 답변 %d" % n, "", answer, ""])
    try:
        fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError:
        raise ToolError("답변 파일이 이미 있습니다: " + os.path.basename(dst))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(body)
    try:  # 즉시 디스패치는 최적화다. 실패해도 답 파일 생성은 성공이다
        d = dispatch_run(root, "direct", hash=r_stem)
    except ToolError as e:
        d = {"go": False, "worker": None, "hash": r_stem, "reason": "direct", "why": str(e)}
    return {"path": dst, "round": n, "body": body, "dispatch": d}


# ---------------------------------------------------------------- 온톨로지 읽기 (P496)

def ontology_tool(op):
    def f(a):
        import ontology_read
        root = get_root(a)
        args = {k: v for k, v in a.items() if k != "root"}
        try:
            return ontology_read.run(root, op, args)
        except ValueError as e:
            raise ToolError(str(e))
    return f


# ---------------------------------------------------------------- 환경변수 (값은 stdin으로만)

def env_run(a, args, value=None):
    root = get_root(a)
    r = run([sys.executable, os.path.join(ENGINE_DIR, "dira_env.py"), *args], root,
            stdin=value, scrub=(value,) if value else ())
    return r


def t_env_list(a):
    return env_run(a, ["list"])


def t_env_create(a):
    return env_run(a, ["create", str(a.get("name")), "--stdin"], str(a.get("value", "")))


def t_env_replace(a):
    return env_run(a, ["replace", str(a.get("name")), "--revision", str(a.get("revision")), "--stdin"],
                   str(a.get("value", "")))


def t_env_delete(a):
    return env_run(a, ["delete", str(a.get("name")), "--revision", str(a.get("revision"))])


# ---------------------------------------------------------------- engine_exec

def t_engine_exec(a):
    root = get_root(a)
    prog, args = a.get("program"), a.get("args") or []
    if not isinstance(prog, str):
        raise ToolError("program이 필요합니다")
    if not isinstance(args, list) or not all(isinstance(x, str) and "\x00" not in x for x in args):
        raise ToolError("args는 문자열 배열이어야 합니다")
    cwd = None
    if prog in ENGINE_SCRIPTS:
        argv = [sys.executable, os.path.join(ENGINE_DIR, prog)]
    elif prog.startswith("workers/") and prog.endswith(".sh"):
        argv = ["bash", safe_file(root, prog)]
    elif prog in HOOKS:
        argv = ["bash", safe_file(root, prog)]
        if prog == "push.sh" and a.get("cwd"):
            wt = os.path.realpath(os.path.join(root, "worktrees"))
            cwd = os.path.realpath(a["cwd"] if os.path.isabs(a["cwd"]) else os.path.join(root, a["cwd"]))
            if not cwd.startswith(wt + os.sep) or not os.path.isdir(cwd):
                raise ToolError("cwd는 큐 루트 worktrees/ 아래 실재 디렉터리여야 합니다")
    else:
        raise ToolError("허용목록에 없는 program: " + prog)
    return run(argv + args, root, cwd=cwd, timeout=a.get("timeout") or DEFAULT_TIMEOUT)


# ---------------------------------------------------------------- 머신 설정과 프로젝트 설정 (P543)

def _local():
    return os.environ.get("TICKET_LOCAL") or os.path.expanduser("~/.config/dira")


def _read(name):
    try:
        with open(os.path.join(_local(), name), encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None


def _autonomy_file():
    """lib/projects.ts readAutonomyFile과 같다: (level, 파일의 autopilot이 JSON true인가)."""
    raw = _read("autonomy.json")
    try:
        o = json.loads(raw)
    except (TypeError, ValueError):
        return 4, False
    o = o if isinstance(o, dict) else {}
    lv = o.get("level")
    ok = type(lv) is int and 1 <= lv <= 5
    return (lv if ok else 4), o.get("autopilot") is True


def t_settings_get(a):
    lang = "en" if _lang_en() else "ko"
    level, flag = _autonomy_file()
    mt = (_read("multitoken") or "").strip()
    sl = _read("session-limit")
    if sl is None:
        limit = {"limit": None, "warn": False}
    elif re.fullmatch(r"[0-9]+", sl.strip()):
        limit = {"limit": int(sl.strip()), "warn": False}
    else:
        limit = {"limit": 0, "warn": True}
    return {"language": lang, "autonomy": {"level": level, "autopilot": level == 5 and flag},
            "multiplay": _read("multiplay") is not None,
            "multitoken": {"1": True, "0": False}.get(mt), "session_limit": limit}


def _lang_en():
    try:
        return json.loads(_read("language.json")).get("locale") == "en"
    except (TypeError, ValueError, AttributeError):
        return False


def _atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.tmp.%d" % (path, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, path)


def t_settings_set(a):
    level, flag = _autonomy_file()
    new_level, new_flag = level, flag
    if "language" in a and a["language"] not in ("ko", "en"):
        raise ToolError("language는 ko 또는 en이어야 합니다")
    if "autonomy_level" in a:
        v = a["autonomy_level"]
        if type(v) is not int or not 1 <= v <= 5:
            raise ToolError("autonomy_level은 1~5 정수여야 합니다")
        new_level = v
    if "autopilot" in a:
        if not isinstance(a["autopilot"], bool):
            raise ToolError("autopilot은 true 또는 false여야 합니다")
        new_flag = a["autopilot"]
        if new_flag and new_level != 5:
            raise ToolError("autopilot은 autonomy_level이 5일 때만 켤 수 있습니다")
    for k in ("multiplay", "multitoken"):
        if k in a and not isinstance(a[k], bool):
            raise ToolError("%s는 true 또는 false여야 합니다" % k)
    if "session_limit" in a:
        v = a["session_limit"]
        if v is not None and (type(v) is not int or v < 0):
            raise ToolError("session_limit은 0 이상의 정수 또는 null이어야 합니다")
    # 검사 끝 - 아래부터 쓴다
    L = _local()
    if "language" in a:
        _atomic(os.path.join(L, "language.json"), json.dumps({"locale": a["language"]}, indent=2) + "\n")
    if "autonomy_level" in a or "autopilot" in a:
        o = {"level": new_level}
        if new_flag:
            o["autopilot"] = True
        _atomic(os.path.join(L, "autonomy.json"), json.dumps(o, indent=2) + "\n")
    if "multiplay" in a:
        if a["multiplay"]:
            _atomic(os.path.join(L, "multiplay"), "")
        elif os.path.exists(os.path.join(L, "multiplay")):
            os.remove(os.path.join(L, "multiplay"))
    if "multitoken" in a:
        _atomic(os.path.join(L, "multitoken"), "1" if a["multitoken"] else "0")
    if "session_limit" in a:
        if a["session_limit"] is None:
            if os.path.exists(os.path.join(L, "session-limit")):
                os.remove(os.path.join(L, "session-limit"))
        else:
            _atomic(os.path.join(L, "session-limit"), "%d\n" % a["session_limit"])
    return t_settings_get({})


def _queue_dir(a):
    root = a.get("root") or os.environ.get("TICKET_ROOT")
    if not root:
        raise ToolError("root가 필요합니다")
    return os.path.realpath(os.path.expanduser(root))


def _slim_status(root):
    r = run([sys.executable, os.path.join(ENGINE_DIR, "slim.py"), "status", root], root)
    try:
        return json.loads(r["stdout"])
    except ValueError:
        return {"rc": r["rc"], "out": r["stdout"].strip()}


def t_project_settings_get(a):
    root = _queue_dir(a)
    try:
        with open(os.path.join(root, "integration-branch"), encoding="utf-8") as f:
            first = f.readline().strip()
    except FileNotFoundError:
        first = ""
    ib = first if re.fullmatch(r"[A-Za-z0-9._/-]+", first) else None
    workers = sorted(os.path.splitext(os.path.basename(p))[0] for p in glob.glob(os.path.join(root, "workers", "*.sh")))
    return {"integration_branch": ib, "slim": _slim_status(root), "workers": workers}


def t_project_slim(a):
    root = _queue_dir(a)
    if not isinstance(a.get("on"), bool):
        raise ToolError("on은 true 또는 false여야 합니다")
    _atomic(os.path.join(root, "slim-checkout"), "on\n" if a["on"] else "off\n")
    r = run([sys.executable, os.path.join(ENGINE_DIR, "slim.py"), "empty" if a["on"] else "fill", root], root)
    view = _slim_status(root)
    if r["rc"] != 0:
        msg = r["stdout"].strip()
        try:
            msg = json.loads(r["stdout"]).get("reason") or msg
        except (ValueError, AttributeError):
            pass
        view = dict(view, message=msg or "slim rc %d" % r["rc"])
    return view


# ---------------------------------------------------------------- 티켓 작업 상태 (P571 결정 2, 3, 5, 7)

POLL_MS = 5000
HANDOFF_RE = re.compile(r"->\s*([0-9a-f]{8})\b")


def ticket_uri(root, h):
    return "dira://ticket/%s?root=%s" % (quote(h, safe=""), quote(root, safe=""))


def parse_uri(uri):
    """dira:// URI -> (종류, 해시 또는 None, 루트 또는 None). 종류: ticket - queue - awaiting - projects."""
    u = urlparse(str(uri))
    if u.scheme != "dira" or u.netloc not in ("ticket", "queue", "awaiting", "projects"):
        raise ToolError("모르는 URI입니다: %s" % (uri,))
    q = parse_qs(u.query)
    root = q["root"][0] if q.get("root") else None
    h = unquote(u.path.lstrip("/")) or None
    if u.netloc == "ticket" and not h:
        raise ToolError("ticket URI에 해시가 없습니다: %s" % (uri,))
    return u.netloc, h, root


def _section(lines, end, head):
    """`## <head>` 절의 본문 줄들. 다음 `## `에서 끝난다."""
    out, on = [], False
    for line in lines[end + 1:]:
        if re.match(r"^##\s", line):
            if on:
                break
            on = line.startswith("## " + head)
            continue
        if on:
            out.append(line)
    return out if on or out else None


def _ticket_state(root, h):
    """해시 -> (접미사, 경로). 같은 해시에 파일이 여럿이면 .done - .wip - 열림 순."""
    f = stems(root, h)
    for sfx in (DONE, IN_PROGRESS, ""):
        if sfx in f:
            return sfx, f[sfx]
    raise ToolError("티켓을 못 찾음: %s" % h)


def _iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def input_requests(items):
    out = {}
    for it in items:
        opts = [o["letter"] for o in it["options"]]
        msg = it["title"] + "".join("\n(%s) %s" % (o["letter"], o["label"]) for o in it["options"])
        out["q" + it["number"].rstrip(".")] = {
            "method": "elicitation/create",
            "params": {"message": msg, "requestedSchema": {"type": "object", "properties": {
                "letters": {"type": "array", "items": {"type": "string", "enum": opts}},
                "note": {"type": "string"}}}}}
    return out


def responses_to_picks(responses):
    """tasks/update의 inputResponses -> ticket_answer의 picks. 키 q<번호> -> 번호 `<번호>.`"""
    if not isinstance(responses, dict):
        raise ToolError("inputResponses는 객체여야 합니다")
    picks = []
    for k, v in responses.items():
        m = re.match(r"q(\d+(?:-\d+)*)\Z", str(k))
        if not m or not isinstance(v, dict):
            raise ToolError("inputResponses 키가 올바르지 않습니다: %r" % (k,))
        picks.append({"number": m.group(1) + ".", "letters": v.get("letters") or [], "note": v.get("note") or ""})
    return picks


def _result_of(root, h, path, lines, end):
    sec = _section(lines, end, "결과")
    text = "\n".join(sec).strip() if sec is not None else ""
    T = _tickets()
    follow = []
    for p in T.tickets_in(root):
        try:
            fm = T.read_fm(p)[0]
        except (OSError, UnicodeDecodeError):
            continue
        t = T.ticket_hash(p, fm)
        if _unq(fm.get("req")) == h and t != h and t not in follow:
            follow.append(t)
    for t in HANDOFF_RE.findall(text):
        if t != h and t not in follow:
            follow.append(t)
    uris = [ticket_uri(root, t) for t in follow]
    state = {"hash": h, "state": "done", "result": text, "followups": uris}
    return {"content": [{"type": "text", "text": text}] +
                       [{"type": "resource_link", "uri": u, "name": u.split("?")[0].rsplit("/", 1)[-1]} for u in uris],
            "structuredContent": state, "isError": False}


def ticket_task(root, h):
    """티켓 하나의 작업 상태. 파일만 읽는다(작업 표 없음). continued:는 끝까지 따라간다(순환은 멈춘다).
    경로를 찾은 뒤 읽기 전에 워커가 이름을 바꾸면(.wip -> .done) 그 경로가 사라진다. 그때는 다시 찾는다."""
    for _ in range(4):
        try:
            return _ticket_task_once(root, h)
        except FileNotFoundError:
            continue
    return _ticket_task_once(root, h)


def _ticket_task_once(root, h):
    T = _tickets()
    sfx, path = _ticket_state(root, h)
    first_path, seen, mtime = path, {nfc(h)}, os.path.getmtime(path)
    while True:
        fm, lines, end = T.read_fm(path)
        nxt = _unq(fm.get("continued"))
        if sfx != DONE or not nxt or nfc(nxt) in seen:
            break
        try:
            sfx, path = _ticket_state(root, nxt)
        except ToolError:
            break
        seen.add(nfc(nxt))
        mtime = max(mtime, os.path.getmtime(path))
    last = T.ticket_hash(path, fm)
    task = {"taskId": ticket_uri(root, h), "ticketHash": h}
    if sfx == DONE:
        task.update(status="completed", statusMessage="완료", result=_result_of(root, last, path, lines, end))
    elif sfx == IN_PROGRESS:
        blk = _section(lines, end, "블록")
        first = next((x.strip() for x in blk or [] if x.strip()), "")
        task.update(status="working", statusMessage=("막힘 - " + first) if first else "진행 중 - " + _unq(fm.get("owner")))
    else:
        row = next((r for r in awaiting_rows(root) if r[1] == path), None)
        if row:
            secs = question_sections("\n".join(lines[end + 1:]))
            task.update(status="input_required", statusMessage=secs[-1][0] if secs else "질문",
                        inputRequests=input_requests(question_items(secs[-1][1])) if secs else {})
        else:
            task.update(status="working", statusMessage="대기 - 아직 워커가 안 잡았다")
    created = _unq(fm.get("assigned_at")) if path == first_path else ""
    if not created:
        st = os.stat(first_path)
        created = _iso(getattr(st, "st_birthtime", st.st_mtime))
    task.update(createdAt=created, lastUpdatedAt=_iso(mtime), ttlMs=None, pollIntervalMs=POLL_MS)
    return task

TREE_MAX = 200
TREE_RESULT_CHARS = 120


def _chain(root, h):
    """h에서 continued:를 따라간 파일들의 (경로, fm, 줄, fm끝). 순환은 멈춘다."""
    T = _tickets()
    out, seen, cur = [], set(), h
    while cur and nfc(cur) not in seen:
        seen.add(nfc(cur))
        try:
            sfx, path = _ticket_state(root, cur)
            fm, lines, end = T.read_fm(path)
        except (ToolError, OSError, UnicodeDecodeError):
            break
        out.append((sfx, path, fm, lines, end))
        cur = _unq(fm.get("continued")) if sfx == DONE else ""
    return out


def _commits(root, h):
    try:
        r = subprocess.run(["git", "-C", os.path.dirname(root), "log", "--all", "--format=%h",
                            "--grep", "^Ticket: %s$" % h], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return []
    return r.stdout.split()[:5] if r.returncode == 0 else []


def ticket_tree(root, h, commits=True):
    """P626 결정 2. 뿌리 h의 후속(req: + ## 결과의 -> 해시)을 모은 트리. {status, nodes}.
    ponytail: 노드마다 ticket_task가 큐를 다시 훑는다(200개 상한). 느려지면 한 번 훑은 색인을 넘긴다."""
    T = _tickets()
    kids = {}
    for p in T.tickets_in(root):
        try:
            fm = T.read_fm(p)[0]
        except (OSError, UnicodeDecodeError):
            continue
        r, t = _unq(fm.get("req")), T.ticket_hash(p, fm)
        if r and t != r and t not in kids.setdefault(r, []):
            kids[r].append(t)
    nodes, seen, queue = [], set(), [h]
    while queue and len(nodes) < TREE_MAX:
        cur = queue.pop(0)
        if nfc(cur) in seen:
            continue
        seen.add(nfc(cur))
        ch = _chain(root, cur)
        if not ch:
            nodes.append({"hash": cur, "title": "", "kind": "", "persona": "", "status": "unknown",
                          "result": "", "commits": []})
            continue
        fm0 = ch[0][2]
        if _unq(fm0.get("persona")) == "archive-manager":
            continue
        task = ticket_task(root, cur)
        _, _, fmL, linesL, endL = ch[-1]
        sec = _section(linesL, endL, "결과")
        first = next((x.strip() for x in sec or [] if x.strip()), "")
        node = {"hash": cur, "title": _unq(fm0.get("title")), "kind": _unq(fm0.get("kind")),
                "persona": _unq(fm0.get("persona")), "status": task["status"],
                "result": first[:TREE_RESULT_CHARS], "commits": _commits(root, cur) if commits else []}
        if task["status"] == "input_required":
            node["awaiting"] = _unq(fmL.get("awaiting"))
        nodes.append(node)
        nxt = list(kids.get(cur, []))
        for _s_, _p, _f, lines, end in ch:
            sec = _section(lines, end, "결과")
            nxt += HANDOFF_RE.findall("\n".join(sec or []))
        for t in nxt:
            if t != cur and nfc(t) not in seen:
                queue.append(t)
    sts = [n["status"] for n in nodes]
    status = ("input_required" if "input_required" in sts else
              "completed" if all(x in ("completed", "unknown") for x in sts) else "working")
    return {"status": status, "nodes": nodes}


def _notify_log(root, h):
    try:
        with open(os.path.join(root, "notify", nfc(h) + ".log"), encoding="utf-8") as f:
            return [x.rstrip("\n") for x in f][-TREE_MAX:]
    except (OSError, UnicodeDecodeError):
        return []


def _with_tree(root, h, task, want):
    """task에 tree(want) 또는 tree_status(request이거나 후속이 있을 때)를 싣는다."""
    if "error" in task:
        return task
    if want:
        tr = ticket_tree(root, h)
        task["tree"] = {"status": tr["status"], "nodes": tr["nodes"], "notify": _notify_log(root, h)}
        return task
    tr = ticket_tree(root, h, commits=False)
    if len(tr["nodes"]) > 1 or (tr["nodes"] and tr["nodes"][0]["kind"] == "request"):
        task["tree_status"] = tr["status"]
    return task


def _target(a):
    """hash 또는 uri -> (root, hash)."""
    if a.get("uri"):
        kind, h, r = parse_uri(a["uri"])
        if kind != "ticket":
            raise ToolError("ticket URI가 아닙니다: %s" % a["uri"])
        return get_root({"root": r or a.get("root")}), h
    return get_root(a), a.get("hash")


def t_ticket_status(a):
    if a.get("hashes"):
        root, out = get_root(a), []
        for h in a["hashes"]:
            try:
                out.append(_with_tree(root, h, ticket_task(root, h), a.get("tree")))
            except ToolError as e:
                out.append({"ticketHash": h, "error": str(e)})
        return {"tasks": out}
    root, h = _target(a)
    return _with_tree(root, h, ticket_task(root, h), a.get("tree"))


def t_ticket_wait(a):
    root, h = _target(a)
    since = a.get("since")
    try:
        limit = min(max(float(a.get("timeout_s", 50)), 0), 300)
    except (TypeError, ValueError):
        raise ToolError("timeout_s가 숫자가 아닙니다")
    end = time.monotonic() + limit
    while True:
        t = _with_tree(root, h, ticket_task(root, h), a.get("tree"))
        cur = t["tree"]["status"] if a.get("tree") else t["status"]
        if since is None or cur != since or time.monotonic() >= end:
            return {"changed": since is None or cur != since, **t}
        time.sleep(1)


# ---------------------------------------------------------------- 도구 표

def _s(desc, props=None, req=()):
    p = {"root": {"type": "string", "description": "큐 루트(<프로젝트>/.dira). 없으면 $TICKET_ROOT"}}
    p.update(props or {})
    return {"type": "object", "properties": p, "required": list(req)}


STR, BOOL, INT = {"type": "string"}, {"type": "boolean"}, {"type": "integer"}
def _o(props, req=()):
    return {"type": "object", "properties": props, "required": list(req)}


H = {"hash": STR}
W = {"worker": {"type": "string", "description": "workers/<이름>.sh 의 이름"}}

TOOLS = {
    "projects": ("GUI에 등록된 프로젝트와 큐 루트 목록", {"type": "object", "properties": {}}, t_projects),
    # P543 프로젝트
    "project_register": ("이미 있는 큐를 GUI 레지스트리에 등록한다(화면 등록과 같은 검증 순서). 쓴 뒤의 projects와 project",
                         _o({"path": STR, "name": STR, "id": STR}, ["path", "name"]), t_project_register),
    "project_rename": ("프로젝트 이름 바꾸기. 쓴 뒤의 projects", _o({"id": STR, "name": STR}, ["id", "name"]),
                       t_project_rename),
    "project_reorder": ("ids 순서대로 앞에 놓고 나머지는 원래 순서로 뒤에. 모르는 id는 무시",
                        _o({"ids": {"type": "array", "items": STR}}, ["ids"]), t_project_reorder),
    "project_unregister": ("레지스트리에서만 지운다(큐 파일은 안 건드린다)", _o({"id": STR}, ["id"]),
                           t_project_unregister),
    "awaiting_list": ("답변 대기 티켓(열림 + awaiting + 미충족 dep)과 마지막 질문 절-문항-선택지. "
                      "root가 없으면 GUI 등록 프로젝트 전체", _s("", {}), t_awaiting_list),
    "ticket_answer": ("답변 대기 티켓에 답을 단다(화면 답변 쓰기와 같은 파일). picks=[{number, letters, note?}], "
                      "text=직접 쓴 답. 만든 뒤 그 티켓을 디스패치한다",
                      _s("", {**H, "picks": {"type": "array", "items": {"type": "object"}}, "text": STR},
                         ["hash"]), t_ticket_answer),
    "queue_list": ("열린 티켓 목록(<w>.sh list)", _s("", W), t_queue_list),
    "dispatch": ("워커를 1회 돌린다(<w>.sh)", _s("", W, ["worker"]), lambda a: worker_cmd(a)),
    "dispatch_now": ("지금 워커를 띄운다(dispatch.py run --reason direct). 해시가 있으면 그 티켓을 지목. "
                     "{go, worker, hash, reason, why}", _s("", {**H, **W}), t_dispatch_now),
    "dryrun": ("실행 없이 선정 결과만(<w>.sh dryrun)", _s("", W), lambda a: worker_cmd(a, "dryrun")),
    "reap": ("스테일 티켓 회수(<w>.sh reap)", _s("", W), lambda a: worker_cmd(a, "reap")),
    "unassign": ("티켓 할당 풀기", _s("", {**H, **W, "force": BOOL}, ["hash"]), t_unassign),
    "ticket_find": ("해시로 티켓 경로 찾기(tickets.py find)", _s("", H, ["hash"]), t_ticket_find),
    "ticket_status": ("티켓 작업 상태(working-input_required-completed). hash 또는 uri 또는 hashes",
                      _s("", {**H, "uri": STR, "hashes": {"type": "array", "items": STR},
                           "tree": {"type": "boolean", "description": "true면 후속 티켓 트리 {status, nodes, notify}를 싣는다"}}),
                      t_ticket_status),
    "ticket_wait": ("since 상태에서 바뀔 때까지(기본 50초, 상한 300) 기다려 {changed, ...작업 상태}",
                    _s("", {**H, "uri": STR, "since": STR, "timeout_s": {"type": "number"},
                                  "tree": {"type": "boolean", "description": "true면 트리 상태가 since와 달라질 때 돌아온다"}}),
                    t_ticket_wait),
    "ticket_read": ("티켓 본문 전문", _s("", H, ["hash"]), t_ticket_read),
    "ticket_create": ("kind는 필수다. 빠지면 반려한다. request(사람이 맡기는 일 - pm이 쪼개고 qa가 판정한다), "
                      "work(페르소나에게 바로 시키는 일), feedback(보고와 비평) 중 하나이고 그 밖의 값도 반려한다. "
                      "새 티켓 파일 만들기. 이미 있으면 실패. request에 persona가 없으면 pm을 "
                      "채우고 응답 defaulted에 알린다. request가 아닌데 persona가 없거나 title이 비면 거절한다. "
                      "원격에서 막 병합된 PR - 커밋을 기준으로 삼으면 그 병합 커밋 SHA를 "
                      "requires에 넣는다: 로컬 통합 브랜치에 없으면 티켓을 만들지 않고 알린다(엔진은 origin을 받지 않는다). "
                      "When a Claude remote session delegates work, create a poke-only trigger and attach it as trigger:<id> in notify; "
                      "a request without notify gets a hint in the result",
                      _s("", {"hash": STR, "body": STR, "fm": _o({
                          "title": {"type": "string", "description": "티켓 제목(필수)"},
                          "kind": {"type": "string", "enum": ["request", "work", "feedback"],
                                   "description": "필수. request=사람이 맡기는 요구(pm이 쪼갬), work=페르소나에게 바로 시키는 일, feedback=보고와 비평"},
                          "persona": {"type": "string",
                                      "description": "기본 pm. kind가 request가 아니면 필수"}}, ["title", "kind"]),
                              "notify": {"type": "array", "items": STR, "description":
                                         "끝나거나 답을 기다릴 때 알릴 곳(최대 4개). trigger:trig_<id> 또는 webhook:https://..."},
                              "requires": {"type": "array", "items": STR,
                                           "description": "기준 커밋 SHA(16진수 7-40자). 로컬 통합 브랜치의 조상이 아니면 거절"}}),
                      t_ticket_create),
    "ticket_append": ("현재 파일명을 다시 찾아 끝에 절을 더한다. 0개-2개 이상이면 실패",
                      _s("", {**H, "text": STR}, ["hash", "text"]), t_ticket_append),
    "ticket_done": ("`.wip`을 `.done`으로 rename", _s("", H, ["hash"]), t_ticket_done),
    "interject": ("진행중 세션에 참견 한 줄", _s("", {**H, "text": STR}, ["hash", "text"]), t_interject),
    "graph_query": ("graph.py query", _s("", {"question": STR}, ["question"]), t_graph_query),
    "ontology_objects": ("온톨로지 객체 목록(본문 없음, path 순, cursor로 쪽 넘김)",
                         _s("", {"types": {"type": "array", "items": STR}, "cursor": STR, "limit": INT}),
                         ontology_tool("objects")),
    "ontology_object": ("온톨로지 객체 하나(본문-원문 포함). backlinks: true면 이 객체를 가리키는 관계도",
                        _s("", {"name": STR, "backlinks": BOOL}, ["name"]), ontology_tool("object")),
    "ontology_search": ("온톨로지 객체를 이름-제목-속성-본문에서 부분 일치로 검색",
                        _s("", {"q": STR, "types": {"type": "array", "items": STR}, "limit": INT}, ["q"]),
                        ontology_tool("search")),
    "ontology_versions": ("객체의 버전 목록", _s("", {"name": STR}, ["name"]), ontology_tool("versions")),
    "ontology_version": ("객체의 버전 하나", _s("", {"name": STR, "version": STR}, ["name", "version"]),
                         ontology_tool("version")),
    "ontology_schema": ("온톨로지 ObjectType-LinkType 정의", _s(""), ontology_tool("schema")),
    "env_list": ("프로젝트 환경변수 이름 목록(값 없음)", _s(""), t_env_list),
    "env_create": ("환경변수 만들기. 값은 응답에 안 실린다",
                   _s("", {"name": STR, "value": STR}, ["name", "value"]), t_env_create),
    "env_replace": ("환경변수 값 교체", _s("", {"name": STR, "value": STR, "revision": INT},
                                          ["name", "value", "revision"]), t_env_replace),
    "env_delete": ("환경변수 삭제", _s("", {"name": STR, "revision": INT}, ["name", "revision"]), t_env_delete),
    # P543 설정
    "settings_get": ("머신 설정 읽기(language-autonomy-multiplay-multitoken-session_limit)", _s("", {}), t_settings_get),
    "settings_set": ("머신 설정 바꾸기. 준 키만, 하나라도 틀리면 아무것도 안 쓴다. autopilot: true는 autonomy_level 5일 때만. "
                     "session_limit: null은 상한 해제",
                     _s("", {"language": STR, "autonomy_level": INT, "autopilot": BOOL, "multiplay": BOOL,
                             "multitoken": BOOL, "session_limit": {"type": ["integer", "null"]}}), t_settings_set),
    "project_settings_get": ("프로젝트 설정 읽기 {integration_branch, slim, workers}", _s("", {}), t_project_settings_get),
    "project_slim": ("슬림 체크아웃 켜고 끄기(slim-checkout + slim.py empty|fill)", _s("", {"on": BOOL}, ["on"]),
                     t_project_slim),
    "engine_exec": ("허용목록 프로그램 실행(tickets.py-graph.py-learn.py-dira_env.py-workers/<w>.sh-"
                    "push.sh-token-rotate.sh). 셸을 안 거친다. {rc,stdout,stderr}",
                    _s("", {"program": STR, "args": {"type": "array", "items": STR}, "cwd": STR,
                            "timeout": INT}, ["program"]), t_engine_exec),
}


# ---------------------------------------------------------------- 실행기 전달 (P559-3)
# ponytail: 목록 호출마다 실행기를 새로 띄운다(node 기동 비용). 느려지면 ops.json mtime 기준 캐시.

LIST_TIMEOUT, CALL_TIMEOUT = 20, 300


def _ops_cfg():
    """(cfg, 사유). 파일이 없거나 깨졌으면 cfg는 None."""
    path = os.path.join(_local(), "ops.json")
    if not os.path.exists(path):
        return None, "ops.json이 없다. dira 앱을 한 번 켜면 생긴다"
    try:
        cfg = json.load(open(path))
        argv = cfg["argv"]
        if not (isinstance(argv, list) and argv and all(isinstance(x, str) for x in argv)):
            raise ValueError("argv 형식")
        if not isinstance(cfg.get("env", {}), dict):
            raise ValueError("env 형식")
        return cfg, None
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        return None, "ops.json을 읽지 못했다: %s" % e


def _ops_run(cfg, args, stdin, timeout):
    env = dict(os.environ, **{str(k): str(v) for k, v in (cfg.get("env") or {}).items()})
    try:
        p = subprocess.run(cfg["argv"] + args, input=stdin, capture_output=True, text=True, env=env,
                           timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ToolError("실행기가 %d초 안에 끝나지 않았다" % timeout)
    except OSError as e:
        raise ToolError("실행기를 못 띄웠다: %s" % e)
    if p.returncode != 0:
        raise ToolError("실행기가 비정상 종료했다(rc %d): %s" % (p.returncode, (p.stderr or "").strip()[-500:]))
    try:
        out = json.loads(p.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise ToolError("실행기 출력을 읽지 못했다")
    if not isinstance(out, dict) or "ok" not in out:
        raise ToolError("실행기 출력 형식이 다르다")
    return out


def _ops_tools():
    cfg, _ = _ops_cfg()
    if not cfg:
        return {}
    try:
        out = _ops_run(cfg, ["list"], None, LIST_TIMEOUT)
    except ToolError as e:
        sys.stderr.write("ops: %s\n" % e)
        return {}
    if out.get("ok") is not True or not isinstance(out.get("result"), list):
        sys.stderr.write("ops: list 실패\n")
        return {}
    res = {}
    for t in out["result"]:
        n = t.get("name") if isinstance(t, dict) else None
        if not isinstance(n, str):
            continue
        if n in TOOLS:
            sys.stderr.write("ops: 파이썬 도구와 이름이 겹쳐 건너뜀: %s\n" % n)
            continue
        res[n] = t
    return res


def t_ops_status(a):
    cfg, err = _ops_cfg()
    if not cfg:
        return {"available": False, "argv": None, "error": err}
    try:
        out = _ops_run(cfg, ["list"], None, LIST_TIMEOUT)
        if out.get("ok") is not True:
            raise ToolError(out.get("error") or "list 실패")
        return {"available": True, "argv": cfg["argv"], "error": None}
    except ToolError as e:
        return {"available": False, "argv": cfg["argv"], "error": str(e)}


TOOLS["ops_status"] = ("실행기(ops.json) 상태 {available, argv, error}. 없으면 dira 앱을 한 번 켠다",
                       {"type": "object", "properties": {}}, t_ops_status)


def list_tools():
    py = [{"name": n, "description": d, "inputSchema": s} for n, (d, s, _) in TOOLS.items()]
    return py + [{"name": n, "description": t.get("description", ""),
                  "inputSchema": t.get("inputSchema") or {"type": "object", "properties": {}}}
                 for n, t in _ops_tools().items()]


LINKING = ("ticket_create", "ticket_answer", "dispatch_now")
ARGS_LINKING = ("ticket_append", "ticket_done", "unassign")  # 결과에 해시가 없어 인자의 hash를 쓴다


def _with_links(name, args, out):
    """결정 5: 티켓을 만들거나 건드린 도구의 결과에 그 티켓 URI를 `_links`로 싣는다(mcp_server가 resource_link로 바꾼다).
    queue_list는 그 큐 URI, awaiting_list는 dira://awaiting."""
    if not isinstance(out, dict) or "error" in out:
        return out
    if name in LINKING and out.get("hash"):
        out["_links"] = [ticket_uri(get_root(args), out["hash"])]
    elif name in ARGS_LINKING and args.get("hash"):
        out["_links"] = [ticket_uri(get_root(args), args["hash"])]
    elif name == "queue_list":
        out["_links"] = ["dira://queue?root=" + quote(get_root(args), safe="")]
    elif name == "awaiting_list":
        out["_links"] = ["dira://awaiting"]
    return out


def call_tool(name, args):
    if name in TOOLS:
        args = args or {}
        return _with_links(name, args, TOOLS[name][2](args))
    cfg, _ = _ops_cfg()
    if cfg:
        out = _ops_run(cfg, ["call", str(name)], json.dumps(args or {}), CALL_TIMEOUT)
        if out.get("ok") is True:
            return out.get("result")
        raise ToolError(str(out.get("error") or "실행기 오류"))
    raise ToolError("모르는 도구: %s" % name)


# 엔진 서브커맨드 -> 그것에 닿는 도구. test_mcp_parity.py가 소스에서 긁은 이름과 이 표를 맞춘다.
# 엔진에 서브커맨드가 늘면 여기에 한 줄 더해야 테스트가 통과한다(닿는 도구가 없으면 engine_exec).
_X = "engine_exec"
COVERS = {
    "tickets.py": {"select": _X, "wips": _X, "list": "queue_list", "reap": "reap", "find": "ticket_find",
                   "claim": _X, "handclaim": _X, "release": _X, "reapclear": _X, "assign": _X,
                   "setpid": _X, "setpersona": _X, "setinbox": _X, "askhuman": _X, "pollrows": _X,
                   "pollstart": _X, "pollplan": _X, "pollresult": _X, "clear": _X},
    "tick.sh": {"list": "queue_list", "unassign": "unassign", "reap": "reap", "poll": _X, "preempt": _X,
                "dryrun": "dryrun", "tick": "dispatch"},
    "dispatch.py": {"run": "dispatch_now"},
    "graph.py": {"build": _X, "query": "graph_query", "path": _X, "explain": _X},
    "dira_env.py": {"list": "env_list", "create": "env_create", "replace": "env_replace",
                    "delete": "env_delete", "run": _X, "context": _X},
}
