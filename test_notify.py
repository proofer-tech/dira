"""notify.py 검증 (P626-2): 로컬 HTTP 서버, 500 재시도와 giveup, 가짜 claude."""
import glob
import hashlib
import hmac
import json
import shutil
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
tmp = tempfile.mkdtemp()
home = os.path.join(tmp, "home")
root = os.path.join(tmp, "q", ".dira")
os.makedirs(home)
os.makedirs(os.path.join(root, "tickets"))
got, code = [], [200]


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        got.append((dict(self.headers), self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(code[0])
        self.end_headers()

    def log_message(self, *a):
        pass


srv = HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = "webhook:http://127.0.0.1:%d/h" % srv.server_port
T0 = 1_800_000_000


def tick(at, rc=0, **extra):
    env = dict(os.environ, HOME=home, DIRA_NOTIFY_NOW=str(at), **extra)
    r = subprocess.run([sys.executable, os.path.join(HERE, "notify.py"), "tick", root], env=env,
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == rc, r
    return r.stdout


def put(name, fm, body=""):
    with open(os.path.join(root, "tickets", name + ".md"), "w", encoding="utf-8") as f:
        f.write("---\n" + "".join("%s: %s\n" % kv for kv in fm.items()) + "---\n\n" + body + "\n")


def mv(a, b):
    os.rename(os.path.join(root, "tickets", a + ".md"), os.path.join(root, "tickets", b + ".md"))


def snap():
    return {p: open(p, "rb").read() for p in glob.glob(os.path.join(root, "tickets", "*"))}


def log(h="aaaaaaa1"):
    try:
        return open(os.path.join(root, "notify", h + ".log"), encoding="utf-8").read().splitlines()
    except OSError:
        return []


put("aaaaaaa1.wip", {"ticket": "aaaaaaa1", "title": "R", "kind": "request", "persona": "pm", "notify": URL})
tick(T0)
assert not got, "트리가 안 끝났으니 안 보낸다"
mv("aaaaaaa1.wip", "aaaaaaa1.done")
tick(T0)
tick(T0 + 5)
assert len(got) == 1, got
hd, body = got[0]
sec = json.load(open(os.path.join(home, ".config", "dira", "notify.json")))["secret"]
assert len(sec) == 64 and oct(os.stat(os.path.join(home, ".config", "dira", "notify.json")).st_mode & 0o777) == "0o600"
want = hmac.new(sec.encode(), hd["X-Dira-Timestamp"].encode() + b"." + body, hashlib.sha256).hexdigest()
assert hd["X-Dira-Signature"] == "sha256=" + want, hd
assert hd["X-Dira-Event"] == "tree.completed" and hd["X-Dira-Delivery"] == "aaaaaaa1-done", hd
p = json.loads(body)
assert {"id", "event", "queue", "root", "status", "nodes", "input", "at"} <= set(p) and p["status"] == "completed", p
assert len(log()) == 1 and log()[0].split()[1:4] == ["aaaaaaa1-done", "webhook:127.0.0.1", "ok"], log()

# input_required: (노드, awaiting)마다 한 번, awaiting이 바뀌면 다시
del got[:]
put("bbbbbbb1.wip", {"ticket": "bbbbbbb1", "title": "R2", "kind": "request", "persona": "pm", "notify": URL})
mv("bbbbbbb1.wip", "bbbbbbb1")
put("ccccccc1", {"ticket": "ccccccc1", "title": "C", "kind": "work", "persona": "developer", "req": "bbbbbbb1",
                 "awaiting": "ddddddd1", "deps": "ddddddd1"}, "## 질문 1\n\n### 1. 뭘 할까\n- (a) 가\n- (b) 나")
put("ddddddd1", {"ticket": "ddddddd1", "title": "X", "kind": "work", "persona": "developer"})
tick(T0 + 10)
tick(T0 + 20)
assert len(got) == 1 and got[0][0]["X-Dira-Event"] == "tree.input_required", got
assert got[0][0]["X-Dira-Delivery"] == "bbbbbbb1-input-ccccccc1-ddddddd1"
assert json.loads(got[0][1])["input"] == {"hash": "ccccccc1", "question": "질문 1"}, got[0][1]
put("ccccccc1", {"ticket": "ccccccc1", "title": "C", "kind": "work", "persona": "developer", "req": "bbbbbbb1",
                 "awaiting": "ddddddd2", "deps": "ddddddd2"}, "## 질문 1\n\n### 1. 뭘 할까\n- (a) 가")
put("ddddddd2", {"ticket": "ddddddd2", "title": "X", "kind": "work", "persona": "developer"})
tick(T0 + 30)
assert len(got) == 2 and got[1][0]["X-Dira-Delivery"] == "bbbbbbb1-input-ccccccc1-ddddddd2", got

# 500: 재시도 간격과 giveup. 티켓 파일은 안 바뀐다
put("eeeeeee1.done", {"ticket": "eeeeeee1", "title": "E", "kind": "work", "persona": "developer", "notify": URL})
code[0] = 500
before, n0 = snap(), len(got)
L = lambda: log("eeeeeee1")
tick(T0 + 100)
assert len(got) == n0 + 1 and L()[-1].split()[3:5] == ["fail", "1/5"], L()
tick(T0 + 130)
assert len(got) == n0 + 1, "1분 전엔 안 보낸다"
for dt, want_n in ((161, "2/5"), (161 + 299, None), (161 + 301, "3/5"), (161 + 301 + 1801, "4/5")):
    tick(T0 + 100 + dt)
    if want_n:
        assert L()[-1].split()[4] == want_n, (dt, L())
    else:
        assert len(L()) == 2, L()
tick(T0 + 100 + 161 + 301 + 1801 + 7201)
assert L()[-1].split()[3] == "giveup" and len(L()) == 5, L()
n = len(got)
tick(T0 + 10_000_000)
assert len(got) == n and len(L()) == 5, "giveup 뒤로는 안 보낸다"
assert snap() == before, "티켓 파일이 바뀌었다"

# trigger: 가짜 claude. P634: stream-json을 낸다. 모드는 스크립트에 박는다(env -i)
FAKE = r"""#!/usr/bin/env python3
import json, sys
mode = "%s"
prompt = sys.stdin.read()
open("%s/stdin", "w").write(prompt)
if mode == "auth":
    sys.stderr.write("Failed to authenticate: OAuth session expired\n"); sys.exit(1)
i = prompt.index("\nbody=") + 6
body = json.JSONDecoder().raw_decode(prompt[i:])[0]
tid = prompt.split("trigger_id=")[1].split(",")[0].split(".")[0].strip()
text = body["text"]
sent = {"text": text + "x"} if mode == "mismatch" else body
def use(n, **inp): print(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t%%d" %% n, "name": "RemoteTrigger", "input": inp}]}}))
def res(n, t): print(json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t%%d" %% n, "content": [{"type": "text", "text": t}]}]}}))
print(json.dumps({"type": "system", "subtype": "init"}))
if mode != "nocall":
    use(1, action="run", trigger_id=tid if mode != "othertid" else "trig_other", body=sent)
    res(1, "HTTP 401 denied" if mode == "401" else "HTTP 500" if mode == "500" else "HTTP 200\n{}")
    if mode in ("ok", "spaced", "textmiss", "mismatch"):
        use(2, action="list_runs", trigger_id=tid); res(2, "HTTP 200\n[]")
        use(3, action="get_run_log", trigger_id=tid, session_id="s")
        if mode == "textmiss": res(3, "HTTP 200\n" + json.dumps({"text": "다른 글"}))
        elif mode == "spaced": res(3, "HTTP 200\n" + json.dumps({"events": [{"text": " ".join(text.split())}]}))
        else: res(3, "HTTP 200\n" + text)
    elif mode == "unverified":
        use(2, action="list_runs", trigger_id=tid); res(2, "HTTP 401 oauth_scope_insufficient")
print(json.dumps({"type": "result", "result": "HTTP 200"}))
"""
def fakeclaude(mode):
    f = os.path.join(tmp, "fake-" + mode)
    open(f, "w").write(FAKE % (mode, tmp))
    os.chmod(f, 0o755)
    return f
CASES = (("nocall", "fail 1/5 no_call", 0), ("othertid", "fail 1/5 no_call", 0), ("mismatch", "ok body_mismatch", 5),
         ("401", "fail 1/5 HTTP 401 denied", 0), ("500", "fail 1/5 HTTP 500", 0), ("textmiss", "ok mismatch", 5), ("auth", "fail 1/5 auth_expired", 4),
         ("ok", "ok", 0), ("spaced", "ok", 0), ("unverified", "ok unverified", 0))
for i, (mode, want, rc) in enumerate(CASES):
    h = "fffffff%d" % (i + 1)
    put(h + ".done", {"ticket": h, "title": "F\n제목 " + "가" * 300, "kind": "work", "persona": "developer",
                      "notify": "trigger:trig_abc12345"})
    out = tick(T0 + 200 + i, rc=rc, DIRA_NOTIFY_CLAUDE=fakeclaude(mode))
    assert ("mismatch %s-done" % h in out) == (rc == 5), (mode, out)
    assert " ".join(log(h)[-1].split()[3:]) == want, (mode, log(h))
    stdin = open(os.path.join(tmp, "stdin"), encoding="utf-8").read()
    assert "trig_abc12345" in stdin and "delivery: %s-done" % h in stdin, stdin
# P635: ok mismatch는 다음 tick에 다시 보내지 않고 종료 코드도 0이다
for h in ("fffffff3", "fffffff6"):
    n = len(log(h))
    assert tick(T0 + 300, DIRA_NOTIFY_CLAUDE=fakeclaude("ok")) == "" and len(log(h)) == n
# 본문 형식: 두 이벤트, 600자 이하, payload JSON 없음
sys.path.insert(0, HERE)
import notify
base = {"queue": {"root": "/q", "project": "dira"}, "root": {"hash": "abc12345", "title": "T\n" + "가" * 300, "kind": "request"},
        "nodes": [{"hash": "abc12345"}], "status": "x"}
for ev, inp in (("tree.completed", None), ("tree.input_required", {"hash": "dddddddd", "question": "Q\n" + "나" * 300})):
    m = notify.message_text(dict(base, id="abc12345-x", event=ev, input=inp))
    assert len(m) <= 600 and '{"id":' not in m and "\n- " not in m, (len(m), m)
    assert m.split("\n")[0] == "dira ticket abc12345 in dira: " + ev and m.endswith("next: ticket_status tree abc12345"), m
    assert ("input: dddddddd" in m) == bool(inp) and "\n" not in m.split("title: ")[1].split("\ndelivery")[0].split("\ninput")[0], m
# 429가 아니라 재시도: fail 뒤 ok면 살아난다
tick(T0 + 200 + 4000, DIRA_NOTIFY_CLAUDE=fakeclaude("ok"))
assert " ".join(log("fffffff1")[-1].split()[3:]) == "ok", log("fffffff1")

# P630: 앱 프로세스와 같은 최소 PATH, DIRA_NOTIFY_CLAUDE 없음
MIN = "/usr/bin:/bin:/usr/sbin:/sbin"
env0 = {k: v for k, v in os.environ.items() if k != "DIRA_NOTIFY_CLAUDE"}
os.environ.pop("DIRA_NOTIFY_CLAUDE", None)
put("ggggggg1.done", {"ticket": "ggggggg1", "title": "G", "kind": "work", "persona": "developer",
                      "notify": "trigger:trig_abc12345"})
G = lambda: log("ggggggg1")
tick(T0 + 400, rc=3, PATH=MIN)
assert G()[-1].split()[2:6] == ["trigger:trig_abc12345", "fail", "1/5", "no_claude"], G()
pin = os.path.join(home, ".config", "dira", "bin", "engines")
os.makedirs(pin)
shutil.copy(fakeclaude("ok"), os.path.join(pin, "claude"))
tick(T0 + 400 + 1801, PATH=MIN)  # 재시도 규칙 그대로, 고정 엔진이 생기면 살아난다
assert G()[-1].split()[3] == "ok", G()
print("P626-2 ok")
