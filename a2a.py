"""페르소나마다 A2A 에이전트 (DESIGN.md P627 결정 2 - 6). 에이전트 카드, JSON-RPC 처리, 티켓-작업 상태 변환.

HTTP는 이 파일이 모른다. mcp_server.py가 경로를 받아 agent_card(...) - handle(...)을 부른다(P627-2).
티켓을 만들고 읽는 일은 mcp_tools.py의 함수를 그대로 쓴다. python3 표준 라이브러리만 쓴다.
대조한 정본: https://a2a-protocol.org/latest/specification/ (v1.0 - JSON-RPC 바인딩, 2026-12-17)
"""
import os
import re
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import mcp_tools as M

V1, V03 = "1.0", "0.3"
# v1.0 표기 -> v0.3 표기. 키가 두 판 공통의 내부 이름이다.
STATES = {"submitted": ("TASK_STATE_SUBMITTED", "submitted"), "working": ("TASK_STATE_WORKING", "working"),
          "input_required": ("TASK_STATE_INPUT_REQUIRED", "input-required"),
          "completed": ("TASK_STATE_COMPLETED", "completed")}
METHODS = {"SendMessage": "send", "message/send": "send", "GetTask": "get", "tasks/get": "get",
           "CancelTask": "cancel", "tasks/cancel": "cancel"}
STREAMING = ("SendStreamingMessage", "message/stream", "SubscribeToTask", "tasks/resubscribe")
PUSH = ("CreateTaskPushNotificationConfig", "GetTaskPushNotificationConfig", "ListTaskPushNotificationConfigs",
        "DeleteTaskPushNotificationConfig", "tasks/pushNotificationConfig/set", "tasks/pushNotificationConfig/get",
        "tasks/pushNotificationConfig/list", "tasks/pushNotificationConfig/delete")
SKILL_RE = re.compile(r"^- `([^`]+)` - (.+)$")


class RpcError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


def version_of(header):
    """머리 `A2A-Version`이 1.x면 v1.0 표기, 없거나 그 밖이면 v0.3 표기(규격: 머리 없으면 v0.3)."""
    return V1 if str(header or "").strip().startswith("1.") else V03


# ---------------------------------------------------------------- 에이전트 카드 (결정 1, 3)

def personas(root):
    """등록 큐의 페르소나 중 숨김(.hidden)이 아닌 것. 점 폴더(.trash)와 파일은 건너뛴다."""
    d = os.path.join(root, "personas")
    hidden = set()
    try:
        with open(os.path.join(d, ".hidden"), encoding="utf-8") as f:
            hidden = {ln.split()[0] for ln in f if ln.strip()}
    except OSError:
        pass
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return []
    return [n for n in names if M.NAME_RE.match(n) and n not in hidden and os.path.isdir(os.path.join(d, n))]


def _persona_file(root, persona, name):
    for base in (os.path.join(root, "team", "personas"), os.path.join(root, "personas")):
        p = os.path.join(base, persona, name)
        if os.path.isfile(p):
            with open(p, encoding="utf-8") as f:
                return f.read()
    return ""


def _profile(root, persona):
    """PROFILE.md의 첫 `# ` 제목과 그 다음 첫 문단. 문단이 없으면 제목을 설명으로 쓴다."""
    title, para = persona, []
    seen = False
    for line in _persona_file(root, persona, "PROFILE.md").split("\n"):
        if not seen:
            if line.startswith("# "):
                title, seen = line[2:].strip() or persona, True
            continue
        if line.strip():
            para.append(line.strip())
        elif para:
            break
    return title, (" ".join(para) or title)


def agent_card(root, project_name, persona, base_url, oauth_metadata_url=None):
    """결정 3. base_url은 요청을 받은 주소의 `.../a2a/<프로젝트 id>`까지(끝 슬래시 없이). 끝점은 거기에 /<페르소나>.
    v1.0(supportedInterfaces - securityRequirements)과 v0.3(url - security) 필드를 한 카드에 같이 싣는다.
    ponytail: 한 장 카드. 두 판이 같은 이름에 다른 모양을 쓰는 필드가 생기면 머리로 가른다."""
    title, desc = _profile(root, persona)
    skills = [{"id": persona, "name": persona, "description": desc, "tags": [persona]}]
    for line in _persona_file(root, persona, "skills.md").split("\n"):
        m = SKILL_RE.match(line.strip())
        if m:
            skills.append({"id": m.group(1), "name": m.group(1), "description": m.group(2), "tags": [persona]})
    url = "%s/%s" % (base_url.rstrip("/"), persona)
    # 보안 체계 한 벌. v1.0은 httpAuthSecurityScheme 안에, v0.3은 같은 객체의 type - scheme에 있다.
    schemes = {"bearer": {"type": "http", "scheme": "bearer", "httpAuthSecurityScheme": {"scheme": "Bearer"}}}
    reqs = [{"schemes": {"bearer": {"list": []}}}]
    if oauth_metadata_url:
        schemes["oauth"] = {"oauth2SecurityScheme": {"oauth2MetadataUrl": oauth_metadata_url, "flows": {}}}
        reqs.append({"schemes": {"oauth": {"list": []}}})
    return {"name": "%s / %s" % (project_name, persona), "description": desc, "version": "1.0.0",
            "url": url, "preferredTransport": "JSONRPC", "protocolVersion": "0.3.0",
            "supportedInterfaces": [{"url": url, "protocolBinding": "JSONRPC", "protocolVersion": V1}],
            "capabilities": {"streaming": False, "pushNotifications": False},
            "defaultInputModes": ["text/plain"], "defaultOutputModes": ["text/plain"],
            "securitySchemes": schemes, "securityRequirements": reqs,
            "security": [{"bearer": []}], "skills": skills}


# ---------------------------------------------------------------- 작업 = 티켓 (결정 4, 5)

def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _message(ver, text):
    v1 = ver == V1
    part = {"text": text} if v1 else {"kind": "text", "text": text}
    m = {"messageId": "m-" + os.urandom(4).hex(), "role": "ROLE_AGENT" if v1 else "agent", "parts": [part]}
    if not v1:
        m["kind"] = "message"
    return m


def _tail(root, h):
    """continued:를 끝까지 따라간 마지막 티켓 (접미사, 해시, 줄, fm끝)."""
    ch = M._chain(root, h)
    if not ch:
        return None
    sfx, path, fm, lines, end = ch[-1]
    return sfx, M._tickets().ticket_hash(path, fm), lines, end


def _result_text(root, h):
    t = _tail(root, h)
    sec = M._section(t[2], t[3], "결과") if t else None
    return "\n".join(sec).strip() if sec else ""


def _question(root, h):
    t = _tail(root, h)
    secs = M.question_sections("\n".join(t[2][t[3] + 1:])) if t else []
    return (secs[-1][1] if secs else "").strip()


def _in_tree(root, persona, h):
    """h가 이 페르소나가 `via: a2a`로 받은 뿌리의 트리 안에 있는가. 있으면 그 뿌리 해시."""
    T = M._tickets()
    for p in T.tickets_in(root):
        try:
            fm = T.read_fm(p)[0]
        except (OSError, UnicodeDecodeError):
            continue
        if M._unq(fm.get("via")) != "a2a" or T.persona_of(fm) != persona:
            continue
        r = T.ticket_hash(p, fm)
        if any(M.nfc(h) in (M.nfc(n["hash"]), M.nfc((_tail(root, n["hash"]) or ("", ""))[1]))
               for n in M.ticket_tree(root, r, commits=False)["nodes"]):
            return r
    return None


def _root_of(root, h):
    """req:를 끝까지 거슬러 올라간 뿌리 해시. 없으면 h."""
    T, seen = M._tickets(), set()
    while M.nfc(h) not in seen and len(seen) < M.TREE_MAX:
        seen.add(M.nfc(h))
        try:
            fm = T.read_fm(M._ticket_state(root, h)[1])[0]
        except (M.ToolError, OSError, UnicodeDecodeError):
            break
        r = M._unq(fm.get("req"))
        if not r or r == h:
            break
        h = r
    return h


def _owned(root, persona, h):
    """결정 6: 이 큐에 있고, 티켓 persona가 경로의 페르소나이거나 그 페르소나 트리 안이어야 한다. -> 뿌리 해시."""
    try:
        _, path = M._ticket_state(root, h)
        fm = M._tickets().read_fm(path)[0]
    except (M.ToolError, OSError, UnicodeDecodeError):
        raise RpcError(-32001, "작업이 없습니다: %s" % h)
    if M._tickets().persona_of(fm) == persona:
        return _root_of(root, h)
    r = _in_tree(root, persona, h)
    if r:
        return r
    raise RpcError(-32001, "작업이 없습니다: %s" % h)


def task_of(root, h, ver, context=None):
    """티켓 해시 -> A2A Task. 상태는 §P626 트리 상태 기준이다."""
    tree = M.ticket_tree(root, h, commits=False)
    nodes = tree["nodes"]
    sfx = M._ticket_state(root, h)[0]
    state, text = tree["status"], ""
    if state == "input_required":
        n = next(n for n in nodes if n["status"] == "input_required")
        tl = _tail(root, n["hash"])
        text = "%s\n%s" % (tl[1], _question(root, n["hash"]))
    elif state == "working" and sfx == "" and len(nodes) == 1:
        state = "submitted"
    v1 = ver == V1
    status = {"state": STATES[state][0 if v1 else 1], "timestamp": _now()}
    if text:
        status["message"] = _message(ver, text)
    arts = []
    for n in nodes:
        r = _result_text(root, n["hash"]) if n["status"] == "completed" else ""
        if r:
            part = {"text": r} if v1 else {"kind": "text", "text": r}
            arts.append({"artifactId": n["hash"], "name": "%s %s" % (n["hash"], n["persona"]), "parts": [part]})
    task = {"id": h, "contextId": context or h, "status": status}
    if arts:
        task["artifacts"] = arts
    if not v1:
        task["kind"] = "task"
    return task


def _texts(message):
    parts = message.get("parts") if isinstance(message, dict) else None
    if not isinstance(parts, list):
        raise RpcError(-32602, "message.parts가 필요합니다")
    return "\n".join(p["text"] for p in parts if isinstance(p, dict) and isinstance(p.get("text"), str)
                     and p.get("kind", "text") == "text").strip()


def send(root, persona, params, ver):
    message = params.get("message") if isinstance(params, dict) else None
    if not isinstance(message, dict):
        raise RpcError(-32602, "message가 필요합니다")
    text = _texts(message)
    if not text:
        raise RpcError(-32602, "text 부분이 하나도 없습니다")
    tid = message.get("taskId")
    if tid:
        if not isinstance(tid, str) or not M.NAME_RE.match(tid):
            raise RpcError(-32602, "taskId가 올바르지 않습니다")
        ctx = _owned(root, persona, tid)
        tl = _tail(root, tid)
        # 답변 대기가 아니면 t_ticket_answer가 던지고, 그 전에 아무것도 쓰지 않는다.
        try:
            M.t_ticket_answer({"root": root, "hash": tl[1], "text": text})
        except M.ToolError as e:
            raise RpcError(-32004, "답변 대기(input-required) 작업이 아닙니다: %s" % e)
        return task_of(root, ctx, ver, ctx)
    first = text.split("\n", 1)[0][:80]
    fm = {"title": first, "kind": "request" if persona == "pm" else "work", "persona": persona, "via": "a2a"}
    body = text if persona == "pm" else ("## Goal\n%s\n\n## Done when\n- [ ] 요청한 일을 마치고 `## 결과`에 답을 적는다\n" % text)
    try:
        h = M.t_ticket_create({"root": root, "fm": fm, "body": body})["hash"]
    except M.ToolError as e:
        raise RpcError(-32603, str(e))
    return task_of(root, h, ver)


def get(root, persona, params, ver):
    h = params.get("id") if isinstance(params, dict) else None
    if not isinstance(h, str) or not M.NAME_RE.match(h):
        raise RpcError(-32602, "id가 필요합니다")
    ctx = _owned(root, persona, h)
    return task_of(root, h, ver, ctx)


# ---------------------------------------------------------------- JSON-RPC (결정 6)

def handle(root, persona, body, version_header=None):
    """JSON-RPC 요청(dict) 하나 -> 응답(dict). version_header는 `A2A-Version` 머리 값(없으면 None)."""
    ver = version_of(version_header)
    rid = body.get("id") if isinstance(body, dict) else None

    def err(code, msg):
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": msg}}
    if not isinstance(body, dict) or body.get("jsonrpc") != "2.0" or not isinstance(body.get("method"), str):
        return err(-32600, "JSON-RPC 요청이 아닙니다")
    method = body["method"]
    try:
        kind = METHODS.get(method)
        if kind == "cancel":
            raise RpcError(-32002, "취소할 수 없습니다. 티켓 상태는 사람과 pm이 정합니다")
        if method in STREAMING:
            raise RpcError(-32004, "스트리밍은 지원하지 않습니다")
        if method in PUSH:
            raise RpcError(-32003, "푸시 알림은 지원하지 않습니다")
        if not kind:
            raise RpcError(-32601, "없는 메서드입니다: %s" % method)
        params = body.get("params") or {}
        if not isinstance(params, dict):
            raise RpcError(-32602, "params는 객체여야 합니다")
        task = (send if kind == "send" else get)(root, persona, params, ver)
        return {"jsonrpc": "2.0", "id": rid, "result": {"task": task} if ver == V1 else task}
    except RpcError as e:
        return err(e.code, e.msg)
    except M.ToolError as e:
        return err(-32603, str(e))


# ---------------------------------------------------------------- 바깥 에이전트에게 맡기기 (결정 8)

TIMEOUT = 30


class CliError(Exception):
    pass


def _http(url, body, token, ver):
    import json
    import urllib.error
    import urllib.request
    h = {"Accept": "application/json"}
    if body is not None:
        h["Content-Type"] = "application/json"
    if ver == V1:
        h["A2A-Version"] = V1
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, None if body is None else json.dumps(body).encode(), h)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise CliError("HTTP %s: %s" % (e.code, url))
    except (urllib.error.URLError, OSError) as e:
        raise CliError("응답이 없습니다(%s초 제한): %s" % (TIMEOUT, getattr(e, "reason", e)))
    except ValueError:
        raise CliError("JSON이 아닌 응답입니다: %s" % url)


def _endpoint(card):
    """카드 -> (끝점 URL, 판). v1.0 JSONRPC 끝점이 있으면 v1.0, 아니면 `url`과 v0.3."""
    for i in card.get("supportedInterfaces") or []:
        if isinstance(i, dict) and i.get("url") and str(i.get("protocolBinding", "JSONRPC")).upper() == "JSONRPC" \
                and str(i.get("protocolVersion", "")).startswith("1."):
            return i["url"], V1
    if card.get("url"):
        return card["url"], V03
    raise CliError("카드에 끝점이 없습니다")


def _norm(task):
    """Task(dict) -> {task_id, context_id, state, text}. 상태는 v0.3 표기(input-required)로 맞춘다."""
    if not isinstance(task, dict) or "id" not in task:
        raise CliError("작업이 아닌 응답입니다")
    st = task.get("status") or {}
    state = str(st.get("state", "")).replace("TASK_STATE_", "").lower().replace("_", "-")

    def txt(parts):
        return "\n".join(p["text"] for p in parts or [] if isinstance(p, dict) and isinstance(p.get("text"), str))
    texts = [txt(a.get("parts")) for a in task.get("artifacts") or [] if isinstance(a, dict)]
    text = "\n".join(t for t in texts if t) or txt((st.get("message") or {}).get("parts"))
    return {"task_id": task["id"], "context_id": task.get("contextId", ""), "state": state, "text": text}


def call(card_url, method_v1, method_v03, params, token):
    card = _http(card_url, None, token, V03)
    url, ver = _endpoint(card)
    body = {"jsonrpc": "2.0", "id": 1, "method": method_v1 if ver == V1 else method_v03, "params": params(ver)}
    res = _http(url, body, token, ver)
    if isinstance(res, dict) and res.get("error"):
        raise CliError("A2A 오류 %s: %s" % (res["error"].get("code"), res["error"].get("message")))
    r = res.get("result") if isinstance(res, dict) else None
    return _norm(r.get("task") if isinstance(r, dict) and "task" in r else r)


def cli(argv):
    import argparse
    import json
    ap = argparse.ArgumentParser(prog="a2a.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("send")
    s.add_argument("card")
    s.add_argument("text")
    s.add_argument("--task")
    g = sub.add_parser("get")
    g.add_argument("card")
    g.add_argument("task")
    for p in (s, g):
        p.add_argument("--token-env")
    a = ap.parse_args(argv)
    token = None
    if a.token_env:
        token = os.environ.get(a.token_env)
        if not token:
            print("환경변수 %s가 비어 있습니다" % a.token_env, file=sys.stderr)
            return 1
    try:
        if a.cmd == "send":
            def params(ver):
                v1 = ver == V1
                m = {"messageId": "m-" + os.urandom(4).hex(), "role": "ROLE_USER" if v1 else "user",
                     "parts": [{"text": a.text} if v1 else {"kind": "text", "text": a.text}]}
                if not v1:
                    m["kind"] = "message"
                if a.task:
                    m["taskId"] = a.task
                return {"message": m}
            out = call(a.card, "SendMessage", "message/send", params, token)
        else:
            out = call(a.card, "GetTask", "tasks/get", lambda ver: {"id": a.task}, token)
    except CliError as e:
        print(str(e), file=sys.stderr)
        return 1
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(cli(sys.argv[1:]))
