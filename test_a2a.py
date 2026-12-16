"""a2a.py - 카드, JSON-RPC 처리, 상태 변환 (P627-1). HTTP 없이 임시 큐에서 단언한다."""
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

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
assert r["result"]["task"]["contextId"] == "aaaa0001", r  # 결정 4: contextId는 뿌리
ans = os.path.join(T, "dddd0004.done.md")
assert os.path.isfile(ans) and "(a) 엔진만으로 가자" in open(ans).read()

# 4b. 노드 페르소나가 끝점 페르소나와 같아도 contextId는 뿌리, id도 뿌리다(GetTask(뿌리)와 같은 작업)
put("gggg0007.wip.md", {"ticket": "gggg0007", "persona": "developer"}, "## Goal\nx\n")
put("hhhh0008.md", {"ticket": "hhhh0008", "persona": "developer", "req": "gggg0007", "awaiting": "abcd0009", "deps": "[abcd0009]"}, "## Goal\nx\n\n" + Q)
r = rpc("developer", "SendMessage", msg("(b)", taskId="hhhh0008"))
assert "result" in r, r
r = r["result"]["task"]
assert r["contextId"] == "gggg0007" and r["id"] == "gggg0007", r
assert rpc("developer", "GetTask", {"id": "gggg0007"})["result"]["task"]["contextId"] == "gggg0007"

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

# 6. HTTP (P627-2): mcp_server.py가 /a2a를 /mcp와 같은 Bearer 뒤에서 받는다
local = os.path.join(tmp, "local")
os.makedirs(local)
with open(os.path.join(local, "gui-projects.json"), "w") as f:
    json.dump({"version": 1, "projects": [{"id": "proj", "name": "Proj", "root": root}]}, f)
env = dict(os.environ, TICKET_LOCAL=local)
env.pop("TICKET_ROOT", None)
srv = subprocess.Popen([sys.executable, os.path.join(HERE, "mcp_server.py"), "--http", "127.0.0.1:0"],
                       stdout=subprocess.PIPE, text=True, env=env)
try:
    ready = json.loads(srv.stdout.readline())
    base, tok = ready["url"][:-len("/mcp")], ready["token"]

    def http(method, path, body=None, auth=True, hdr=None):
        h = dict(hdr or {})
        if auth:
            h["Authorization"] = "Bearer " + tok
        req = urllib.request.Request(base + path, json.dumps(body).encode() if body is not None else None,
                                     headers=h, method=method)
        try:
            r = urllib.request.urlopen(req, timeout=30)
            return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, None

    cu = "/a2a/proj/developer/.well-known/agent-card.json"
    code, card = http("GET", cu)
    assert code == 200 and card["name"] == "Proj / developer" and card["skills"][0]["id"] == "developer", card
    assert card["url"].endswith("/a2a/proj/developer"), card["url"]
    assert http("GET", cu, auth=False)[0] == 401 and http("GET", "/a2a", auth=False)[0] == 401
    code, lst = http("GET", "/a2a")
    assert code == 200 and sorted(x["persona"] for x in lst) == ["developer", "pm"], lst
    assert lst[0]["card_url"].endswith("/a2a/proj/developer/.well-known/agent-card.json") or lst[0]["persona"] == "developer"
    ph = {"X-Dira-Public-Url": "https://pub.example/t/abc123"}
    code, card = http("GET", cu, hdr=ph)
    assert card["url"] == "https://pub.example/t/abc123/a2a/proj/developer", card["url"]
    assert card["supportedInterfaces"][0]["url"] == card["url"], card
    assert card["securitySchemes"]["oauth"]["oauth2SecurityScheme"]["oauth2MetadataUrl"] == "https://pub.example/.well-known/oauth-authorization-server/t/abc123", card
    assert http("GET", "/a2a", hdr=ph)[1][0]["card_url"].startswith("https://pub.example/t/abc123/a2a/proj/"), "list"
    assert card["url"] != http("GET", cu)[1]["url"] and "oauth" not in http("GET", cu)[1]["securitySchemes"]
    assert http("GET", "/a2a/nope/developer/.well-known/agent-card.json")[0] == 404
    assert http("GET", "/a2a/proj/ghost/.well-known/agent-card.json")[0] == 404
    assert http("GET", "/a2a/proj/developer")[0] == 405 and http("GET", "/mcp")[0] == 405 and http("GET", "/x")[0] == 405
    rq = {"jsonrpc": "2.0", "id": 1, "method": "SendMessage", "params": msg("http 안녕")}
    assert http("POST", "/a2a/proj/developer", rq, auth=False)[0] == 401
    assert http("POST", "/a2a/nope/developer", rq)[0] == 404 and http("POST", "/a2a/proj/ghost", rq)[0] == 404
    code, r = http("POST", "/a2a/proj/developer", rq, hdr={"A2A-Version": "1.0"})
    t = r["result"]["task"]
    assert code == 200 and t["status"]["state"] == "TASK_STATE_SUBMITTED", r
    assert os.path.isfile(os.path.join(T, t["id"] + ".md"))
    code, r = http("POST", "/a2a/proj/developer", {"jsonrpc": "2.0", "id": 2, "method": "tasks/get", "params": {"id": t["id"]}})
    assert r["result"]["status"]["state"] == "submitted" and r["result"]["kind"] == "task", r
finally:
    srv.kill()
print("test_a2a OK")
