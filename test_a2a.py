"""a2a.py - 카드, JSON-RPC 처리, 상태 변환 (P627-1). HTTP 없이 임시 큐에서 단언한다."""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import a2a
import mcp_tools as M

tmp = tempfile.mkdtemp()
root = os.path.realpath(os.path.join(tmp, ".dira"))
T = os.path.join(root, "tickets")
os.makedirs(T)
for p in ("pm", "developer", "ghost"):
    os.makedirs(os.path.join(root, "personas", p))
os.makedirs(os.path.join(root, "personas", ".trash", "old"))
with open(os.path.join(root, "personas", ".hidden"), "w") as f:
    f.write("ghost 20261006-124640\n")
os.makedirs(os.path.join(root, "team", "personas", "developer"))
with open(os.path.join(root, "team", "personas", "developer", "PROFILE.md"), "w") as f:
    f.write("# developer\n\n내 일은 티켓 하나를\n돌아가는 코드로 바꾸는 것이다.\n\n## 권한\n- x\n")
with open(os.path.join(root, "team", "personas", "developer", "skills.md"), "w") as f:
    f.write("## 스킬\n\n- `ponytail` - 가장 게으른 해법을 고른다.\n- `shadcn` - 컴포넌트를 더한다.\n")


def put(name, fm, body=""):
    with open(os.path.join(T, name), "w", encoding="utf-8") as f:
        f.write("---\n" + "".join("%s: %s\n" % kv for kv in fm.items()) + "---\n\n" + body)


def rpc(persona, method, params, ver="1.0", i=1):
    return a2a.handle(root, persona, {"jsonrpc": "2.0", "id": i, "method": method, "params": params}, ver)


def msg(text, **kw):
    return {"message": dict({"role": "ROLE_USER", "messageId": "m1", "parts": [{"text": text}]}, **kw)}


# 1. 카드
assert a2a.personas(root) == ["developer", "pm"], a2a.personas(root)
c = a2a.agent_card(root, "proj", "developer", "http://127.0.0.1:9/a2a/p1", "https://x/.well-known/oauth-authorization-server")
assert c["name"] == "proj / developer" and c["description"] == "내 일은 티켓 하나를 돌아가는 코드로 바꾸는 것이다.", c
assert [s["id"] for s in c["skills"]] == ["developer", "ponytail", "shadcn"], c["skills"]
assert c["supportedInterfaces"][0]["url"] == "http://127.0.0.1:9/a2a/p1/developer" == c["url"]
assert c["capabilities"] == {"streaming": False, "pushNotifications": False}
assert c["defaultInputModes"] == ["text/plain"]
assert c["securitySchemes"]["bearer"]["httpAuthSecurityScheme"]["scheme"] == "Bearer"
assert "oauth" in c["securitySchemes"]
assert "oauth" not in a2a.agent_card(root, "proj", "pm", "http://h/a2a/p1")["securitySchemes"]
assert a2a.agent_card(root, "proj", "pm", "http://h/a2a/p1")["description"] == "pm"  # PROFILE 없으면 이름

# 2. 새 메시지 -> 티켓. v1.0
r = rpc("developer", "SendMessage", msg("hello\n둘째 줄"))
t = r["result"]["task"]
h = t["id"]
assert t["status"]["state"] == "TASK_STATE_SUBMITTED" and t["contextId"] == h, r
fm = M._tickets().read_fm(os.path.join(T, h + ".md"))[0]
assert fm["kind"] == "work" and fm["persona"] == "developer" and fm["via"] == "a2a" and fm["title"] == "hello", fm
assert "## Goal\nhello\n둘째 줄" in open(os.path.join(T, h + ".md")).read()
# v0.3: 머리 없음, 결과가 Task 자체, 상태 표기 소문자
r = rpc("pm", "message/send", {"message": {"role": "user", "messageId": "m", "parts": [{"kind": "text", "text": "pm에게"}]}}, None)
t3 = r["result"]
assert t3["kind"] == "task" and t3["status"]["state"] == "submitted", r
assert M._tickets().read_fm(os.path.join(T, t3["id"] + ".md"))[0]["kind"] == "request"
# text 없음, parts 없음
assert rpc("developer", "SendMessage", {"message": {"parts": [{"url": "x"}]}})["error"]["code"] == -32602
assert rpc("developer", "SendMessage", {})["error"]["code"] == -32602

# 3. GetTask: working - completed + 아티팩트
os.rename(os.path.join(T, h + ".md"), os.path.join(T, h + ".wip.md"))
assert rpc("developer", "GetTask", {"id": h})["result"]["task"]["status"]["state"] == "TASK_STATE_WORKING"
os.rename(os.path.join(T, h + ".wip.md"), os.path.join(T, h + ".done.md"))
with open(os.path.join(T, h + ".done.md"), "a") as f:
    f.write("\n## 결과\n\n끝냈다.\n둘째 줄\n")
t = rpc("developer", "GetTask", {"id": h})["result"]["task"]
assert t["status"]["state"] == "TASK_STATE_COMPLETED", t
assert t["artifacts"][0]["name"] == h + " developer" and t["artifacts"][0]["parts"][0]["text"] == "끝냈다.\n둘째 줄", t
t = rpc("developer", "tasks/get", {"id": h}, None)["result"]
assert t["status"]["state"] == "completed" and t["kind"] == "task", t
# request가 .done이어도 req:로 가리키는 열린 티켓이 있으면 working
put("aaaa0001.done.md", {"ticket": "aaaa0001", "kind": "request", "persona": "pm", "via": "a2a"}, "## 결과\n쪼갰다 -> bbbb0002 (developer)\n")
put("bbbb0002.md", {"ticket": "bbbb0002", "persona": "developer", "req": "aaaa0001"}, "## Goal\nx\n")
assert rpc("pm", "GetTask", {"id": "aaaa0001"})["result"]["task"]["status"]["state"] == "TASK_STATE_WORKING"

# 4. input-required와 답
Q = "## 질문 1\n\n### 1. 어느 쪽\n\n- (a) 엔진만\n- (b) 화면까지\n"
put("cccc0003.md", {"ticket": "cccc0003", "persona": "developer", "req": "aaaa0001", "awaiting": "dddd0004", "deps": "[dddd0004]"}, "## Goal\nx\n\n" + Q)
os.remove(os.path.join(T, "bbbb0002.md"))
t = rpc("pm", "GetTask", {"id": "aaaa0001"})["result"]["task"]
assert t["status"]["state"] == "TASK_STATE_INPUT_REQUIRED", t
mt = t["status"]["message"]["parts"][0]["text"]
assert mt.startswith("cccc0003\n") and "어느 쪽" in mt, mt
# 노드 해시로 GetTask - pm 트리 안이라 허용, developer persona라 developer 끝점에서도 허용
assert rpc("developer", "GetTask", {"id": "cccc0003"})["result"]["task"]["status"]["state"] == "TASK_STATE_INPUT_REQUIRED"
before = sorted(os.listdir(T))
# 대기가 아닌 티켓의 taskId는 오류, 파일 불변
e = rpc("developer", "SendMessage", msg("답", taskId=h))
assert e["error"]["code"] == -32004 and sorted(os.listdir(T)) == before, e
e = rpc("developer", "SendMessage", msg("답", taskId="ffffffff"))
assert e["error"]["code"] == -32001, e
r = rpc("pm", "SendMessage", msg("(a) 엔진만으로 가자", taskId="cccc0003"))
assert "result" in r, r  # pm 트리 안 노드이므로 pm 끝점에서도 답할 수 있다
ans = os.path.join(T, "dddd0004.done.md")
assert os.path.isfile(ans) and "(a) 엔진만으로 가자" in open(ans).read()

# 5. 다른 페르소나의 티켓과 오류
put("eeee0005.md", {"ticket": "eeee0005", "persona": "qa"}, "x\n")
assert rpc("developer", "GetTask", {"id": "eeee0005"})["error"]["code"] == -32001
assert rpc("developer", "GetTask", {"id": "zzzzzzzz"})["error"]["code"] == -32001
assert rpc("developer", "CancelTask", {"id": h})["error"]["code"] == -32002
assert rpc("developer", "tasks/cancel", {"id": h}, None)["error"]["code"] == -32002
assert rpc("developer", "Nope", {})["error"]["code"] == -32601
assert rpc("developer", "SendStreamingMessage", msg("x"))["error"]["code"] == -32004
assert rpc("developer", "tasks/pushNotificationConfig/set", {})["error"]["code"] == -32003
assert a2a.handle(root, "developer", {"id": 1}, "1.0")["error"]["code"] == -32600

# 6. 바깥 에이전트 CLI (결정 8): 가짜 서버 v1.0 / v0.3, 토큰, 500, 시간 초과
import io
import json
import threading
import time
from contextlib import redirect_stdout, redirect_stderr
from http.server import BaseHTTPRequestHandler, HTTPServer

seen = []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _j(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        port = self.server.server_port
        if self.path == "/v1/card":
            self._j({"supportedInterfaces": [{"url": "http://127.0.0.1:%d/v1/rpc" % port, "protocolBinding": "JSONRPC",
                                              "protocolVersion": "1.0"}]})
        elif self.path == "/v03/card":
            self._j({"url": "http://127.0.0.1:%d/v03/rpc" % port, "protocolVersion": "0.3.0"})
        elif self.path == "/500/card":
            self._j({"url": "http://127.0.0.1:%d/500/rpc" % port})
        elif self.path == "/slow/card":
            time.sleep(3)
            try:
                self._j({})
            except OSError:
                pass
        else:
            self._j({}, 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        seen.append((self.path, body["method"], self.headers.get("Authorization"), self.headers.get("A2A-Version")))
        if self.path.startswith("/500"):
            return self._j({}, 500)
        v1 = self.path.startswith("/v1")
        if body["method"] in ("SendMessage", "message/send"):
            st = "TASK_STATE_WORKING" if v1 else "working"
            t = {"id": "t1", "contextId": "c1", "status": {"state": st}}
        else:
            part = {"text": "끝"} if v1 else {"kind": "text", "text": "끝"}
            t = {"id": body["params"]["id"], "contextId": "c1",
                 "status": {"state": "TASK_STATE_COMPLETED" if v1 else "completed"}, "artifacts": [{"parts": [part]}]}
        self._j({"jsonrpc": "2.0", "id": 1, "result": {"task": t} if v1 else t})


srv = HTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d" % srv.server_port


def run(*argv):
    o, er = io.StringIO(), io.StringIO()
    with redirect_stdout(o), redirect_stderr(er):
        rc = a2a.cli(list(argv))
    return rc, o.getvalue(), er.getvalue()


os.environ["TOK"] = "s3cret"
rc, out, _ = run("send", base + "/v1/card", "안녕", "--token-env", "TOK")
assert rc == 0 and json.loads(out) == {"task_id": "t1", "context_id": "c1", "state": "working", "text": ""}, out
assert seen[-1] == ("/v1/rpc", "SendMessage", "Bearer s3cret", "1.0"), seen[-1]
rc, out, _ = run("send", base + "/v03/card", "안녕")
assert rc == 0 and json.loads(out)["state"] == "working" and out.count("\n") == 1, out
assert seen[-1] == ("/v03/rpc", "message/send", None, None), seen[-1]
rc, out, _ = run("get", base + "/v1/card", "t9")
assert json.loads(out) == {"task_id": "t9", "context_id": "c1", "state": "completed", "text": "끝"}, out
rc, out, _ = run("get", base + "/v03/card", "t9")
assert seen[-1][1] == "tasks/get" and json.loads(out)["text"] == "끝", out
rc, out, err = run("get", base + "/500/card", "t9")
assert rc == 1 and out == "" and err.count("\n") == 1 and "500" in err, (rc, err)
a2a.TIMEOUT = 1
rc, out, err = run("get", base + "/slow/card", "t9")
assert rc == 1 and err.count("\n") == 1, (rc, err)
srv.shutdown()
print("test_a2a OK")
