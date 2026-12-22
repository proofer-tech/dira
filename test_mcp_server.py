"""mcp_server.py / mcp_tools.py 검증 (P476-1). 임시 큐에서 도구만으로 티켓 한 바퀴를 돈다."""
import glob
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "mcp_server.py")
SECRET = "s3cr3t-value-zq9"

tmp = tempfile.mkdtemp()
root = os.path.join(tmp, ".dira")
os.makedirs(os.path.join(root, "tickets"))
os.makedirs(os.path.join(root, "workers"))
env = dict(os.environ, TICKET_LOCAL=os.path.join(tmp, "local"))
env.pop("TICKET_ROOT", None)


_srvs = {}  # env 스냅샷 -> 살아 있는 서버. 호출마다 새 프로세스를 띄우는 비용(170회)을 한 번으로 줄인다.


def _server():
    key = (SERVER, *sorted(env.items()))
    if key not in _srvs:
        sp = subprocess.Popen([sys.executable, SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=dict(env))
        _srvs[key] = sp
    return _srvs[key]


def rpc(lines):
    """줄마다 응답이 하나인 요청(id가 있는 것)만 보낸다. 알림은 응답이 없으므로 센 수에서 뺀다."""
    sp = _server()
    sp.stdin.write("\n".join(json.dumps(x) for x in lines) + "\n")
    sp.stdin.flush()
    want = sum(1 for x in lines if isinstance(x, dict) and "id" in x)
    return [json.loads(sp.stdout.readline()) for _ in range(want)]


import atexit
atexit.register(lambda: [sp.kill() for sp in _srvs.values()])


INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}}
LIST = {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}

# 1. 첫 줄 수용조건
out = rpc([INIT, LIST])
assert len(out) == 2, out
names = {t["name"] for t in out[1]["result"]["tools"]}
NEED = {"projects", "queue_list", "dispatch", "dryrun", "reap", "unassign", "ticket_find", "ticket_read",
        "ticket_create", "ticket_append", "ticket_done", "interject", "graph_query", "env_list", "env_create",
        "env_replace", "env_delete", "engine_exec", "dispatch_now"}
assert NEED <= names, NEED - names
# instructions: initialize(새 버전과 옛 버전)와 server/discover
INS = set()
for v in ("2025-06-18", "2025-11-25", "2099-01-01"):
    INS.add(rpc([dict(INIT, params={"protocolVersion": v, "capabilities": {}})])[0]["result"]["instructions"])
INS.add(rpc([{"jsonrpc": "2.0", "id": 5, "method": "server/discover", "params": {}}])[0]["result"]["instructions"])
assert len(INS) == 1, INS
INS_TEXT = INS.pop()
assert all(k in INS_TEXT for k in ("ticket_create", "kind: request", "requires")), INS_TEXT
assert rpc([{"jsonrpc": "2.0", "id": 3, "method": "zzz"}])[0]["error"]["code"] == -32601


def call(tool, **args):
    args.setdefault("root", root)
    r = rpc([{"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": tool, "arguments": args}}])[0]
    return json.loads(r["result"]["content"][0]["text"]), r["result"]["isError"]


def files(h):
    return [os.path.basename(p) for p in glob.glob(os.path.join(root, "tickets", h + "*"))]


# 2. 티켓 한 바퀴
res, err = call("ticket_create", hash="abcd1234", fm={"title": "t", "kind": "work", "persona": "developer"},
                body="## Goal\nx")
assert not err, res
assert files("abcd1234") == ["abcd1234.md"], files("abcd1234")
assert call("ticket_create", hash="abcd1234")[1], "중복 생성은 실패해야 한다"
res, _ = call("queue_list")
assert "abcd1234" in res["stdout"], res
res, err = call("engine_exec", program="tickets.py", args=["handclaim", os.path.join(root, "tickets", "abcd1234.md")])
assert res["rc"] == 0, res
assert files("abcd1234") == ["abcd1234.wip.md"], files("abcd1234")
res, err = call("ticket_append", hash="abcd1234", text="## 결과\n끝")
assert not err, res
assert "## 결과" in call("ticket_read", hash="abcd1234")[0]["content"]
assert files("abcd1234") == ["abcd1234.wip.md"]
res, err = call("ticket_done", hash="abcd1234")
assert not err, res
assert files("abcd1234") == ["abcd1234.done.md"], files("abcd1234")

# 2b. 온톨로지 도구 여섯 (P496)
ONT = {"ontology_objects", "ontology_object", "ontology_search", "ontology_versions", "ontology_version",
       "ontology_schema"}
assert ONT <= names, ONT - names
os.makedirs(os.path.join(root, "ontology", "objects", "t"))
open(os.path.join(root, "ontology", "objects", "t", "o.md"), "w").write("---\nname: o\ntype: t\n---\n\n본문 zq\n")
sys.path.insert(0, HERE)
import ontology_read  # noqa: E402
res, err = call("ontology_object", name="o")
assert not err and res["result"]["object"]["name"] == "o", res
assert res == ontology_read.run(root, "object", {"name": "o"}), res
assert call("ontology_search", q="zq")[0] == ontology_read.run(root, "search", {"q": "zq"})
assert call("ontology_objects")[0] == ontology_read.run(root, "objects", {})
assert call("ontology_schema")[0] == ontology_read.run(root, "schema", {})
res, err = call("ontology_search", q="")
assert err and "rc" not in res, res  # ValueError -> 도구 오류

# 3. 허용목록
marker = os.path.join(tmp, "ran")
open(os.path.join(tmp, "x.sh"), "w").write("touch %s\n" % marker)
for prog in ("/bin/sh", "workers/../x.sh", "sh", "../x.sh"):
    res, err = call("engine_exec", program=prog, args=[])
    assert err and "rc" not in res, (prog, res)
assert not os.path.exists(marker)

# 4. env: 응답에 값이 없다(브리지가 없어 실패해도 값은 안 실린다)
for r in (call("env_create", name="FOO", value=SECRET), call("env_list"),
          call("env_replace", name="FOO", value=SECRET, revision=1)):
    assert SECRET not in json.dumps(r, ensure_ascii=False), r

# 4b. dispatch_now와 요구 즉시 디스패치: 가짜 crontab + 워커 파일, 부하 상한은 크게
os.makedirs(os.path.join(tmp, "local"), exist_ok=True)
json.dump({"load_max": 1e9}, open(os.path.join(tmp, "local", "dispatch.json"), "w"))
worker = os.path.join(os.path.realpath(root), "workers", "w1.sh")
open(worker, "w").write('echo "$@" > "%s/ran"\n' % tmp)
os.makedirs(os.path.join(tmp, "bin"))
cron = os.path.join(tmp, "bin", "crontab")
open(cron, "w").write("#!/bin/sh\necho '* * * * * %s'\n" % worker)
os.chmod(cron, 0o755)
env["PATH"] = os.path.join(tmp, "bin") + os.pathsep + env["PATH"]
mk = {"title": "t", "kind": "work", "persona": "developer"}
call("ticket_create", hash="d1d1d1d1", fm=mk, body="## Goal\nx")
res, err = call("dispatch_now", hash="d1d1d1d1")
assert not err and res["go"] is True and res["worker"] == "w1", res
res, err = call("ticket_create", hash="e2e2e2e2", fm=mk, body="## Goal\nx")
assert not err and "dispatch" not in res, res
res, err = call("ticket_create", hash="f3f3f3f3", fm={**mk, "kind": "request"}, body="## Goal\nx")
assert not err and "dispatch" in res and res["dispatch"]["reason"] == "request", res
assert call("dispatch_now", worker="../x")[1], "worker 이름 검증"
# dispatch.py 없는 ENGINE_DIR(고정 경로 상황): 티켓은 생기고 why에 다음 틱 문장이 붙는다
import shutil
eng = os.path.join(tmp, "eng")
os.makedirs(eng)
for f in "mcp_server.py a2a.py mcp_tools.py tickets.py graph.py learn.py remote.py ontology_read.py".split():
    shutil.copy(os.path.join(HERE, f), eng)
SERVER_SAVED, SERVER = SERVER, os.path.join(eng, "mcp_server.py")
res, err = call("ticket_create", hash="a4a4a4a4", fm={**mk, "kind": "request"}, body="## Goal\nx")
SERVER = SERVER_SAVED
assert not err and os.path.exists(os.path.join(root, "tickets", "a4a4a4a4.md")), (res, err)
assert res["dispatch"]["go"] is False and "다음 틱" in res["dispatch"]["why"], res

# 4c. 답변 대기 (P516): 같은 질문 절 하나로 awaiting_list와 ticket_answer를 돈다
Q = ("## 질문 1\n\n### 1. 무엇부터\n\n- (a) 엔진만\n- (a-1) 한 벌\n- (b) 화면까지\n\n"
     "### 1-1. 고정인가\n\n- (a) 고정\n- (b) 프로젝트마다\n")
call("ticket_create", hash="a0a0a0a0", fm={"title": "물음", "kind": "request", "persona": "pm",
                                         "awaiting": "b1b1b1b1", "deps": "[b1b1b1b1]"}, body="## Goal\nx\n\n" + Q)
call("ticket_create", hash="a0a0a0a1", fm={"title": "답 있음", "kind": "request", "awaiting": "abcd1234",
                                         "deps": "[abcd1234]"}, body=Q)  # abcd1234.done이 이미 있다
call("ticket_create", hash="a0a0a0a3", fm={"title": "이름 충돌", "kind": "request", "awaiting": "d1d1d1d1",
                                         "deps": "[d1d1d1d1]"}, body=Q)  # d1d1d1d1이 열려 있어 stem이 이미 있다
call("ticket_create", hash="a0a0a0a2", fm={"title": "진행", "kind": "request", "awaiting": "b2b2b2b2",
                                         "deps": "[b2b2b2b2]"}, body=Q)
call("engine_exec", program="tickets.py", args=["handclaim", os.path.join(root, "tickets", "a0a0a0a2.md")])
res, err = call("awaiting_list")  # root 없이: gui-projects.json 두 프로젝트
root2 = os.path.join(tmp, "p2", ".dira")
os.makedirs(os.path.join(root2, "tickets"))
json.dump({"projects": [{"id": "p1", "name": "one", "root": root}, {"id": "p2", "name": "two", "root": root2},
                        {"id": "px", "name": "x", "root": os.path.join(tmp, "nope")}]},
          open(os.path.join(tmp, "local", "gui-projects.json"), "w"))
open(os.path.join(root2, "tickets", "c0c0c0c0.md"), "w").write(
    "---\nticket: c0c0c0c0\ntitle: 둘째\nawaiting: c9c9c9c9\ndeps: [c9c9c9c9]\n---\n\n## 질문 2\n\n자유\n")
res, err = call("awaiting_list", root=None)
assert not err, res
got = {r["hash"]: r for r in res["awaiting"]}
assert set(got) == {"a0a0a0a0", "a0a0a0a3", "c0c0c0c0"}, got.keys()  # .wip와 답이 달린 티켓은 없다
assert [s["project"] for s in res["skipped"]] == ["px"], res
a0 = got["a0a0a0a0"]
assert a0["round"] == 1 and a0["awaiting"] == "b1b1b1b1" and a0["question"].startswith("## 질문 1"), a0
assert a0["items"] == [
    {"number": "1.", "title": "무엇부터", "options": [{"letter": "a", "label": "엔진만"},
                                                      {"letter": "a-1", "label": "한 벌"},
                                                      {"letter": "b", "label": "화면까지"}]},
    {"number": "1-1.", "title": "고정인가", "options": [{"letter": "a", "label": "고정"},
                                                        {"letter": "b", "label": "프로젝트마다"}]}], a0["items"]
assert got["c0c0c0c0"]["round"] == 2 and got["c0c0c0c0"]["items"] == [], got["c0c0c0c0"]
assert {r["hash"] for r in call("awaiting_list", root=root2)[0]["awaiting"]} == {"c0c0c0c0"}

before = sorted(os.listdir(os.path.join(root, "tickets")))
bad = [dict(picks=[{"number": "9.", "letters": ["a"]}]),
       dict(picks=[{"number": "1.", "letters": ["z"]}]),
       dict(picks=[{"number": "1.", "letters": ["a-1"]}]),  # 부모 없는 하위 글자
       dict(picks=[{"number": "1.", "letters": []}], text="  "),  # 빈 답
       dict(text="x", hash="a0a0a0a1"),  # 이미 답이 있다
       dict(text="x", hash="a0a0a0a3"),  # stem 파일이 열려 있다
       dict(text="x", hash="a0a0a0a2")]  # .wip
for kw in bad:
    kw.setdefault("hash", "a0a0a0a0")
    res, err = call("ticket_answer", **kw)
    assert err and "path" not in res, (kw, res)
assert sorted(os.listdir(os.path.join(root, "tickets"))) == before, "오류인데 파일이 생겼다"
res, err = call("ticket_answer", hash="a0a0a0a0", picks=[{"number": "1.", "letters": ["a-1", "a"], "note": "메모"}],
                text="덧붙임")
assert not err and res["round"] == 1 and "dispatch" in res, res
ans = open(os.path.join(root, "tickets", "b1b1b1b1.done.md"), encoding="utf-8").read()
assert ans == ("---\nticket: b1b1b1b1\ntitle: 답변 \u2014 a0a0a0a0 #1\nkind: answer\n---\n\n## 답변 1\n\n"
               "1.(a)(a-1) 메모\n\n덧붙임\n"), ans
assert call("ticket_answer", hash="a0a0a0a0", text="again")[1], "이미 답한 티켓"
lst = subprocess.run([sys.executable, os.path.join(HERE, "tickets.py"), "list", root], capture_output=True,
                     text=True, env=dict(env, TICKET_ROOT=root)).stdout
line = next(x for x in lst.splitlines() if "a0a0a0a0" in x)
assert "deps 대기" not in line, line

# 5. HTTP
srv = subprocess.Popen([sys.executable, SERVER, "--http", "127.0.0.1:0"], stdout=subprocess.PIPE, text=True,
                       env=env)
try:
    ready = json.loads(srv.stdout.readline())
    url, token = ready["url"], ready["token"]

    def post(headers):
        req = urllib.request.Request(url, json.dumps(LIST).encode(), headers=dict(headers), method="POST")
        try:
            return urllib.request.urlopen(req, timeout=30).status
        except urllib.error.HTTPError as e:
            return e.code

    good = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
    assert post(good) == 200
    assert post({"Content-Type": "application/json"}) == 401
    assert post({"Authorization": "Bearer nope"}) == 401
    assert post({**good, "Origin": "http://evil.example"}) == 403
    assert post({**good, "Origin": "http://localhost:3000"}) == 200
    hreq = urllib.request.Request(url, json.dumps(INIT).encode(), headers=good, method="POST")
    hres = json.loads(urllib.request.urlopen(hreq, timeout=30).read())
    assert hres["result"]["instructions"] == INS_TEXT, hres
finally:
    srv.kill()

# 6. 프로젝트 레지스트리 (P543)
reg = os.path.join(tmp, "local", "gui-projects.json")
if os.path.exists(reg):
    os.remove(reg)  # 앞 절이 남긴 항목과 섞이지 않게 처음부터


def regbytes():
    return open(reg, "rb").read() if os.path.exists(reg) else None


def mkq(n):
    d = os.path.join(tmp, n, ".dira")
    os.makedirs(os.path.join(d, "tickets"))
    return d


qa_, qb_, qc_ = mkq("pa"), mkq("pb"), mkq("pc")
res, err = call("project_register", path=qa_, name="Alpha")
assert not err, res
assert res["project"] == {"id": "alpha", "name": "Alpha", "root": os.path.realpath(qa_)}, res
assert regbytes() == (json.dumps({"version": 1, "projects": res["projects"]}, indent=2) + "\n").encode()
assert ".dira" in open(os.path.join(tmp, "pa", ".gitignore")).read().split("\n")
bare = os.path.join(tmp, "bare")
os.makedirs(bare)
before = regbytes()
for bad in ({"path": "rel/x", "name": "X"}, {"path": os.path.join(tmp, "nope"), "name": "X"},
            {"path": bare, "name": "X"}, {"path": qa_, "name": "Other"}, {"path": qb_, "name": "Alpha"},
            {"path": qb_, "name": "  "}):
    assert call("project_register", **bad)[1], bad
    assert regbytes() == before, bad
call("project_register", path=qb_, name="Bravo")
call("project_register", path=qc_, name="Charlie")
# personaColors는 손으로 넣는다(화면이 쓰는 키) - rename/reorder 뒤에도 남아야 한다
data = json.load(open(reg))
data["projects"][0]["personaColors"] = {"developer": "blue"}
open(reg, "w").write(json.dumps(data, indent=2) + "\n")
res, err = call("project_rename", id="alpha", name=" Alpha2 ")
assert not err and res["projects"][0]["name"] == "Alpha2", res
assert call("project_rename", id="zzz", name="x")[1] and call("project_rename", id="alpha", name=" ")[1]
res, _ = call("project_reorder", ids=["bravo", "nope"])
assert [p["id"] for p in res["projects"]] == ["bravo", "alpha", "charlie"], res
assert next(p for p in res["projects"] if p["id"] == "alpha")["personaColors"] == {"developer": "blue"}
listing = sorted(os.listdir(qa_))
res, err = call("project_unregister", id="alpha")
assert not err and [p["id"] for p in res["projects"]] == ["bravo", "charlie"], res
assert sorted(os.listdir(qa_)) == listing and call("project_unregister", id="alpha")[1]

# 7. P543 설정 도구
LOCAL = os.path.join(tmp, "local")


def lf(n):
    return os.path.join(LOCAL, n)


res, err = call("settings_set", autonomy_level=5, autopilot=True)
assert not err and res["autonomy"] == {"level": 5, "autopilot": True}, res
assert json.load(open(lf("autonomy.json"))) == {"level": 5, "autopilot": True}
assert call("settings_get")[0]["autonomy"]["autopilot"] is True
res, err = call("settings_set", autonomy_level=3)
assert not err and res["autonomy"] == {"level": 3, "autopilot": False}, res
assert json.load(open(lf("autonomy.json"))) == {"level": 3, "autopilot": True}
assert call("settings_set", autopilot=True)[1], "level 3에서 autopilot은 오류"
assert call("settings_set", language="fr", multiplay=True)[1]
assert not os.path.exists(lf("multiplay")), "검사 실패 때 multiplay가 생겼다"
assert call("settings_set", session_limit=3)[0]["session_limit"] == {"limit": 3, "warn": False}
assert open(lf("session-limit")).read() == "3\n"
call("settings_set", session_limit=None)
assert not os.path.exists(lf("session-limit"))

res, err = call("project_settings_get")
assert not err and res["integration_branch"] is None, res
assert not os.path.exists(os.path.join(root, "integration-branch"))
open(os.path.join(root, "integration-branch"), "w").write("main\n")
open(os.path.join(root, "workers", "w1.sh"), "a").close()
res, _ = call("project_settings_get")
assert res["integration_branch"] == "main" and res["workers"] == ["w1"], res
call("project_slim", on=True)
assert open(os.path.join(root, "slim-checkout")).read().split("\n")[0] == "on"

# 8. P559-3 실행기 전달: 가짜 실행기(파이썬 스크립트)
base = len(rpc([INIT, LIST])[1]["result"]["tools"])
assert base == 38, base  # 35 + ops_status + ticket_status + ticket_wait
st, _ = call("ops_status")
assert st["available"] is False and "앱" in st["error"], st
assert call("nope_tool")[1]

FAKE = os.path.join(tmp, "fake_ops.py")
open(FAKE, "w").write("""import json, os, sys
mode = os.environ.get("FAKE_MODE", "ok")
if mode == "die":
    sys.stderr.write("boom"); sys.exit(3)
if mode == "hang":
    import time; time.sleep(60)
if sys.argv[1] == "list":
    print(json.dumps({"ok": True, "result": [
        {"name": "fake_echo", "description": "d", "inputSchema": {"type": "object", "properties": {}}},
        {"name": "projects", "description": "겹침", "inputSchema": {"type": "object"}}]}))
elif sys.argv[2] == "fake_echo":
    a = json.loads(sys.stdin.read())
    print(json.dumps({"ok": True, "result": {"got": a, "env": os.environ.get("FAKE_X")}}))
else:
    print(json.dumps({"ok": False, "error": "이런 op 없음 " + sys.argv[2]}))
""")


def write_ops(**extra):
    json.dump({"version": 1, "argv": [sys.executable, FAKE], "env": {"FAKE_X": "hello", **extra}},
              open(os.path.join(LOCAL, "ops.json"), "w"))


os.makedirs(LOCAL, exist_ok=True)
write_ops()
tools = rpc([INIT, LIST])[1]["result"]["tools"]
tn = [t["name"] for t in tools]
assert tn.count("fake_echo") == 1 and tn.count("projects") == 1 and len(tn) == base + 1, tn
res, err = call("fake_echo", k=1)
assert not err and res["got"]["k"] == 1 and res["env"] == "hello", res
res, err = call("fake_nope")
assert err and "이런 op 없음 fake_nope" in str(res), res
assert call("ops_status")[0]["available"] is True

write_ops(FAKE_MODE="die")
assert len(rpc([INIT, LIST])[1]["result"]["tools"]) == base
assert call("ops_status")[0]["available"] is False
write_ops(FAKE_MODE="hang")
import time
mcp_src = open(os.path.join(HERE, "mcp_tools.py")).read()
assert "LIST_TIMEOUT, CALL_TIMEOUT = 20, 300" in mcp_src

# P617-1: serverInfo 값 표(DESIGN.md P617)
SI = {"name": "dira-engine", "version": "1", "title": "dira", "websiteUrl": "https://dira.im",
      "icons": [{"src": "https://dira.im/icon.svg", "mimeType": "image/svg+xml", "sizes": ["any"]},
                {"src": "https://dira.im/apple-touch-icon.png", "mimeType": "image/png", "sizes": ["180x180"]}]}
# P571-1: 이전 규격 응답 불변 + 2026-07-28 경로
assert {k: v for k, v in out[0]["result"].items() if k != "instructions"} == {"protocolVersion": "2025-06-18", "capabilities": {"tools": {"listChanged": True},
                                             "resources": {"subscribe": True, "listChanged": True}},
                            "serverInfo": SI}, out[0]
assert set(out[1]["result"]) == {"tools"}, "이전 규격 tools/list에 새 키가 붙으면 안 된다"
V = lambda v: {"protocolVersion": v, "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}
assert rpc([dict(INIT, params=V("2025-11-25"))])[0]["result"]["protocolVersion"] == "2025-11-25"
assert rpc([dict(INIT, params=V("2099-01-01"))])[0]["result"]["protocolVersion"] == "2025-06-18"
M = "io.modelcontextprotocol/protocolVersion"
d = rpc([{"jsonrpc": "2.0", "id": 5, "method": "server/discover", "params": {}}])[0]["result"]
assert set(d["supportedVersions"]) == {"2026-07-28", "2025-11-25", "2025-06-18"} and d["resultType"] == "complete", d
assert "tools" in d["capabilities"] and d["serverInfo"] == SI, d
r = rpc([{"jsonrpc": "2.0", "id": 6, "method": "tools/list", "params": {"_meta": {M: "2026-07-28"}}}])[0]["result"]
assert r["resultType"] == "complete" and r["_meta"]["serverInfo"]["name"] == "dira-engine" and r["tools"], r
e = rpc([{"jsonrpc": "2.0", "id": 7, "method": "tools/list", "params": {"_meta": {M: "1999-01-01"}}}])[0]
assert e["error"]["code"] == -32022, e

# P571-3: 리소스
from urllib.parse import quote  # noqa: E402
call("ticket_create", hash="feed0001", fm={"title": "rt", "kind": "work", "persona": "developer"}, body="## Goal\nx")
call("project_register", path=mkq("pr"), name="Res")
prj = call("projects")[0]["projects"]
qroot = next(p["root"] for p in prj if p["name"] == "Res")
qurl = "dira://queue?root=" + quote(qroot, safe="")
turl = "dira://ticket/feed0001?root=" + quote(os.path.realpath(root), safe="")
for meta in (None, {M: "2026-07-28"}):
    def R(method, **pa):
        if meta:
            pa["_meta"] = meta
        return rpc([{"jsonrpc": "2.0", "id": 11, "method": method, "params": pa}])[0]
    lst = R("resources/list")["result"]["resources"]
    uris = [x["uri"] for x in lst]
    assert uris[:2] == ["dira://awaiting", "dira://projects"] and qurl in uris, uris
    assert all(x["mimeType"] == "application/json" for x in lst), lst
    tl = R("resources/templates/list")["result"]["resourceTemplates"]
    assert [t["uriTemplate"] for t in tl] == ["dira://ticket/{hash}{?root}"], tl

    def read(u):
        c = R("resources/read", uri=u)["result"]["contents"][0]
        assert c["uri"] == u and c["mimeType"] == "application/json", c
        return json.loads(c["text"])
    assert read("dira://projects") == call("projects", root=root)[0]
    assert read("dira://awaiting") == call("awaiting_list", root="")[0]
    assert read(qurl) == call("queue_list", root=qroot)[0]
    t = read(turl)
    ts = call("ticket_status", hash="feed0001")[0]
    assert {k: v for k, v in t.items() if k in ts} == ts and t["title"] == "rt" and t["kind"] == "work", t
    for bad in ("dira://nope", "http://x", "dira://ticket/zzzzzzzz?root=" + quote(root, safe=""), "dira://ticket/"):
        assert R("resources/read", uri=bad)["error"]["code"] == -32602, bad

# P571-4: 구독
import http.client  # noqa: E402
import queue  # noqa: E402
import threading  # noqa: E402
sys.path.insert(0, HERE)
import mcp_server  # noqa: E402
assert not [t for t in threading.enumerate() if t.name == "mcp-watch"], "구독 없이 감시 스레드가 돈다"
mcp_server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
assert not [t for t in threading.enumerate() if t.name == "mcp-watch"], "구독 없이 감시 스레드가 돈다"
LOCAL_ = os.path.join(tmp, "local")
senv = dict(env, DIRA_MCP_WATCH_S="0.5")


def next_note(q, method, timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        try:
            m = q.get(timeout=max(0.05, end - time.time()))
        except queue.Empty:
            break
        if m.get("method") == method:
            return m
    raise AssertionError("알림 %s 없음" % method)


def gather(q, methods, timeout=5):
    got, end = {}, time.time() + timeout
    while set(methods) - set(got) and time.time() < end:
        try:
            m = q.get(timeout=0.2)
        except queue.Empty:
            continue
        got[m.get("method")] = m
    assert set(methods) <= set(got), (methods, got)
    return got


def reader(stream):
    q = queue.Queue()

    def run():
        for ln in stream:
            ln = (ln.decode() if isinstance(ln, bytes) else ln).strip()
            if ln.startswith("data: "):
                ln = ln[6:]
            if ln.startswith("{"):
                q.put(json.loads(ln))
    threading.Thread(target=run, daemon=True).start()
    return q


def churn(tag):
    """티켓 rename, ops.json 생성, 등록부 변경을 한 번씩 낸다."""
    for n in os.listdir(os.path.join(root, "tickets")):
        if n.startswith("feed0001"):
            os.rename(os.path.join(root, "tickets", n), os.path.join(root, "tickets", "feed0001.wip.md" if n == "feed0001.md" else "feed0001.md"))
    open(os.path.join(LOCAL_, "ops.json"), "w").write(json.dumps({"tag": tag}))
    reg_ = os.path.join(LOCAL_, "gui-projects.json")
    d_ = json.load(open(reg_))
    d_["projects"][0]["name"] = "Renamed" + tag
    open(reg_, "w").write(json.dumps(d_))


for tag, first in (("old", dict(INIT)), ("new", None)):
    sp = subprocess.Popen([sys.executable, SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=senv)
    q = reader(sp.stdout)

    def send(m):
        sp.stdin.write(json.dumps(m) + "\n")
        sp.stdin.flush()
    try:
        if first:
            send(first)
            assert q.get(timeout=5)["result"]["capabilities"]["resources"]["subscribe"]
            send({"jsonrpc": "2.0", "id": 2, "method": "resources/subscribe", "params": {"uri": turl}})
            assert q.get(timeout=5)["result"] == {}
            send({"jsonrpc": "2.0", "id": 3, "method": "resources/subscribe", "params": {"uri": "dira://nope"}})
            assert q.get(timeout=5)["error"]["code"] == -32602
        else:
            send({"jsonrpc": "2.0", "id": 2, "method": "subscriptions/listen", "params": {
                "_meta": {M: "2026-07-28"}, "notifications": {
                    "toolsListChanged": True, "resourcesListChanged": True,
                    "resourceSubscriptions": [turl, "dira://nope"]}}})
            ack = q.get(timeout=5)
            assert ack["method"] == "notifications/subscriptions/acknowledged", ack
            assert ack["params"]["notifications"] == {"toolsListChanged": True, "resourcesListChanged": True,
                                                       "resourceSubscriptions": [turl]}, ack
            assert ack["params"]["_meta"][mcp_server.SUBID] == "2", ack
        time.sleep(1)
        churn(tag)
        got = gather(q, ["notifications/resources/updated", "notifications/tools/list_changed",
                         "notifications/resources/list_changed"])
        assert got["notifications/resources/updated"]["params"]["uri"] == turl, got
        for m in got.values():
            sid = m["params"].get("_meta", {}).get(mcp_server.SUBID)
            assert sid == (None if first else "2"), (tag, m)
        if not first:
            send({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 2}})
            send({"jsonrpc": "2.0", "id": 3, "method": "ping", "params": {"_meta": {M: "2026-07-28"}}})
            assert q.get(timeout=5)["id"] == 3
    finally:
        sp.stdin.close()
        sp.wait(timeout=10)

# HTTP SSE
srv = subprocess.Popen([sys.executable, SERVER, "--http", "127.0.0.1:0"], stdout=subprocess.PIPE, text=True, env=senv)
try:
    ready = json.loads(srv.stdout.readline())
    host, port = ready["url"].split("//")[1].split("/")[0].split(":")
    hdr = {"Authorization": "Bearer " + ready["token"], "Content-Type": "application/json"}
    c = http.client.HTTPConnection(host, int(port), timeout=10)
    c.request("POST", "/mcp", json.dumps({"jsonrpc": "2.0", "id": 7, "method": "subscriptions/listen", "params": {
        "_meta": {M: "2026-07-28"}, "notifications": {"resourcesListChanged": True, "resourceSubscriptions": [turl]}}}), hdr)
    resp = c.getresponse()
    assert resp.status == 200 and resp.getheader("Content-Type") == "text/event-stream", resp.getheaders()
    q = reader(resp)
    assert next_note(q, "notifications/subscriptions/acknowledged")["params"]["_meta"][mcp_server.SUBID] == "7"
    c2 = http.client.HTTPConnection(host, int(port), timeout=10)
    c2.request("POST", "/mcp", json.dumps({"jsonrpc": "2.0", "id": 8, "method": "tools/list"}), hdr)
    r2 = c2.getresponse()
    assert r2.status == 200 and r2.getheader("Content-Type") == "application/json" and json.loads(r2.read())["result"]["tools"]
    time.sleep(1)
    churn("http")
    got = gather(q, ["notifications/resources/updated", "notifications/resources/list_changed"])
    assert got["notifications/resources/updated"]["params"]["uri"] == turl
    c.close()
    h0 = http.client.HTTPConnection(host, int(port), timeout=10)
    h0.request("POST", "/mcp", json.dumps(dict(INIT)), hdr)
    assert "listChanged" not in json.dumps(json.loads(h0.getresponse().read())["result"]["capabilities"])
finally:
    srv.kill()

# P571-5: tasks 확장
TX = "io.modelcontextprotocol/tasks"
CC = "io.modelcontextprotocol/clientCapabilities"
DECL = {M: "2026-07-28", CC: {"extensions": {TX: {}}}}
UNDECL = {M: "2026-07-28", CC: {}}


def R5(method, meta=DECL, **pa):
    return rpc([{"jsonrpc": "2.0", "id": 21, "method": method, "params": dict(pa, _meta=meta)}])[0]


def tool5(name, meta=DECL, **args):
    args.setdefault("root", root)
    return R5("tools/call", meta, name=name, arguments=args)["result"]


def tu(h):
    return "dira://ticket/%s?root=%s" % (h, quote(os.path.realpath(root), safe=""))


# 3: 핸들 반환, 미선언이면 기존 결과
r = tool5("ticket_create", hash="7a5c0001", fm={"title": "h", "kind": "work", "persona": "developer"}, body="## Goal\nx")
assert r["resultType"] == "complete" and "task" not in r and r["content"][0]["type"] == "text", r
link = [c for c in r["content"] if c["type"] == "resource_link"]
assert link and link[0]["uri"] == tu("7a5c0001"), r
g = R5("tasks/get", taskId=link[0]["uri"])["result"]
assert g["status"] == "working" and g["taskId"] == link[0]["uri"], g
r = tool5("ticket_create", UNDECL, hash="7a5c0002", fm={"title": "h", "kind": "work", "persona": "developer"}, body="## Goal\nx")
assert r["resultType"] == "complete" and "task" not in r and r["content"][0]["type"] == "text", r
assert tool5("ticket_create", hash="7a5c0002")["isError"] is True  # 실패는 핸들 없이 오류
assert tool5("ticket_create", UNDECL, hash="7a5c0004", fm={"title": "h", "kind": "request"}, body="x")["resultType"] == "complete"
assert not mcp_server.declares_tasks({"_meta": {CC: {"extensions": {TX: {}}}}}), "2026 버전 표지가 없으면 선언이 아니다"

# 4: tasks/get 넷 + tasks/update + cancel
g = R5("tasks/get", taskId=tu("7a5c0001"))["result"]
assert g["status"] == "working" and g["taskId"] == tu("7a5c0001"), g
Q5 = "## 질문 1\n\n### 1. 무엇부터\n\n- (a) 엔진만\n- (b) 화면까지\n"
call("ticket_create", hash="7a5c0003", fm={"title": "물음", "kind": "request", "awaiting": "7a5c00b1",
                                         "deps": "[7a5c00b1]"}, body="## Goal\nx\n\n" + Q5)
g = R5("tasks/get", taskId=tu("7a5c0003"))["result"]
assert g["status"] == "input_required" and set(g["inputRequests"]) == {"q1"}, g
assert R5("tasks/update", taskId=tu("7a5c0003"), inputResponses={"q1": {"letters": ["a"], "note": "ok"}})["result"].keys() <= {"resultType", "_meta"}
assert files("7a5c00b1") == ["7a5c00b1.done.md"], files("7a5c00b1")
assert R5("tasks/get", taskId=tu("7a5c0003"))["result"]["status"] == "working"
assert R5("tasks/update", taskId=tu("7a5c0001"), inputResponses={"q1": {}})["error"]["code"] == -32602
before = files("7a5c0001")
assert R5("tasks/cancel", taskId=tu("7a5c0001"))["result"].keys() <= {"resultType", "_meta"} and files("7a5c0001") == before
assert R5("tasks/get", taskId=tu("7a5c9999"))["error"]["code"] == -32602
tk = os.path.join(root, "tickets")
open(os.path.join(tk, "7a5c0005.done.md"), "w").write("---\nticket: 7a5c0005\ntitle: d\n---\n\n## 결과\n\n끝\n")
g = R5("tasks/get", taskId=tu("7a5c0005"))["result"]
assert g["status"] == "completed" and "끝" in g["result"]["content"][0]["text"], g
# continued: 이어받기를 끝까지 따라간다
open(os.path.join(tk, "7a5c0006.done.md"), "w").write("---\nticket: 7a5c0006\ncontinued: 7a5c0007\n---\n\n## 결과\n\n절반\n")
open(os.path.join(tk, "7a5c0007.md"), "w").write("---\nticket: 7a5c0007\n---\n\n## Goal\n\nx\n")
assert R5("tasks/get", taskId=tu("7a5c0006"))["result"]["status"] == "working"
os.rename(os.path.join(tk, "7a5c0007.md"), os.path.join(tk, "7a5c0007.done.md"))
assert R5("tasks/get", taskId=tu("7a5c0006"))["result"]["status"] == "completed"
# discover
d5 = rpc([{"jsonrpc": "2.0", "id": 5, "method": "server/discover", "params": {}}])[0]["result"]
assert TX in d5["capabilities"]["extensions"], d5

# 7: taskIds 구독 - 선언했을 때 notifications/tasks, 안 했을 때 -32021
sp = subprocess.Popen([sys.executable, SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=senv)
q = reader(sp.stdout)
try:
    def send5(m):
        sp.stdin.write(json.dumps(m) + "\n")
        sp.stdin.flush()
    nt = {"taskIds": [tu("7a5c0001")]}
    send5({"jsonrpc": "2.0", "id": 30, "method": "subscriptions/listen", "params": {"_meta": UNDECL, "notifications": nt}})
    assert q.get(timeout=5)["error"]["code"] == -32021
    send5({"jsonrpc": "2.0", "id": 31, "method": "subscriptions/listen", "params": {"_meta": DECL, "notifications": nt}})
    ack = q.get(timeout=5)
    assert ack["params"]["notifications"] == {"taskIds": [tu("7a5c0001")]}, ack
    time.sleep(1)
    os.rename(os.path.join(tk, "7a5c0001.md"), os.path.join(tk, "7a5c0001.wip.md"))
    n = next_note(q, "notifications/tasks")
    assert n["params"]["taskId"] == tu("7a5c0001") and n["params"]["status"] == "working", n
    assert "진행 중" in n["params"]["statusMessage"] and n["params"]["_meta"][mcp_server.SUBID] == "31", n
finally:
    sp.stdin.close()
    sp.wait(timeout=10)

# 구독을 지우면 감시 스레드도 끝난다
sub_ = mcp_server.add_sub({"id": "x", "sink": lambda m: None, "tools": True, "list": True, "uris": []})
assert [t for t in threading.enumerate() if t.name == "mcp-watch"]
mcp_server.drop(sub_)
time.sleep(mcp_server.WATCH_S + 1)
assert not [t for t in threading.enumerate() if t.name == "mcp-watch"], "구독이 없는데 스레드가 남았다"

# P571 결정 5: 나머지 도구의 resource_link
def links(tool, **args):
    args.setdefault("root", root)
    r = rpc([{"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": tool, "arguments": args}}])[0]["result"]
    return r["content"], r["isError"]


from urllib.parse import quote as _q  # noqa: E402
call("ticket_create", hash="5c5c5c01", fm={"title": "t", "kind": "work", "persona": "developer"}, body="## Goal\nx")
call("engine_exec", program="tickets.py", args=["handclaim", os.path.join(root, "tickets", "5c5c5c01.md")])
for tool, extra in (("ticket_append", {"text": "## 결과\nx"}), ("unassign", {}), ("ticket_done", {})):
    c, e = links(tool, hash="5c5c5c01", **extra)
    rl = [x for x in c if x["type"] == "resource_link"]
    assert len(rl) == 1 and rl[0]["uri"] == "dira://ticket/5c5c5c01?root=" + _q(os.path.realpath(root), safe=""), (tool, c)
    assert c[0]["type"] == "text", c
    if tool == "ticket_append":
        assert not e and set(json.loads(c[0]["text"])) == {"path"}, c
c, e = links("queue_list")
assert [x["uri"] for x in c if x["type"] == "resource_link"] == ["dira://queue?root=" + _q(os.path.realpath(root), safe="")], c
c, e = links("awaiting_list")
assert [x["uri"] for x in c if x["type"] == "resource_link"] == ["dira://awaiting"], c
c, e = links("ticket_append", hash="ffffffff", text="x")
assert e and not [x for x in c if x["type"] == "resource_link"], c

diff = subprocess.run(["git", "diff", "master", "--", "tickets.py"], cwd=HERE, capture_output=True,
                      text=True).stdout
assert diff == "", "tickets.py가 바뀌었다"
print("OK")


# P613-1: ticket_create kind 필수 - 목록 밖 반려 - 스키마
def _n():
    return len(os.listdir(os.path.join(root, "tickets")))
n = _n()
for i, fmx in enumerate(({"title": "x"}, {"title": "x", "kind": "  "}), 1):
    r, err = call("ticket_create", hash="613a000%d" % i, fm=fmx)
    assert err and "kind" in r["error"] and "request" in r["error"], (r, err)
for i, kv in enumerate(("answer", "Request", "tc"), 3):
    r, err = call("ticket_create", hash="613a000%d" % i, fm={"title": "x", "kind": kv})
    assert err and kv in r["error"], (r, err)
assert _n() == n, "반려는 파일을 만들지 않는다"
r, err = call("ticket_create", hash="613b0001", fm={"title": "x", "kind": " request "})
assert not err and r["defaulted"] == {"persona": "pm"} and "dispatch" in r, (r, err)
txt = open(os.path.join(root, "tickets", "613b0001.md"), encoding="utf-8").read()
assert "kind: request" in txt and "persona: pm" in txt, txt
r, err = call("ticket_create", hash="613b0002", fm={"title": "x", "kind": "work", "persona": "developer"})
assert not err and "defaulted" not in r, (r, err)
r, err = call("ticket_create", hash="613b0007", fm={"title": "x", "kind": "request"})
assert not err and "hint" in r and "trigger:<id>" in r["hint"] and "webhook:<URL>" in r["hint"], r
r, err = call("ticket_create", hash="613b0005", fm={"title": "x", "kind": "request"}, notify=["webhook:https://example.com/h"])
assert not err and "hint" not in r, (r, err)
assert "hint" not in call("ticket_create", hash="613b0006", fm={"title": "x", "kind": "work", "persona": "developer"})[0]
assert "poke-only trigger" in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "mcp_server.py"), encoding="utf-8").read()
r, err = call("ticket_create", hash="613b0003", fm={"title": "x", "kind": "work"})
assert err and "persona" in r["error"], (r, err)
r, err = call("ticket_create", hash="613b0004", fm={"kind": "request"})
assert err, (r, err)
sch = next(t for t in out[1]["result"]["tools"] if t["name"] == "ticket_create")
fmp = sch["inputSchema"]["properties"]["fm"]
assert {"title", "kind", "persona"} <= set(fmp["properties"]) and fmp["required"] == ["title", "kind"], fmp
d = sch["description"]
assert "필수" in d and all(k in d for k in ("request", "work", "feedback")), d
assert "kind는 필수" in INS_TEXT or "kind는 필수" in open(os.path.join(HERE, "mcp_server.py"), encoding="utf-8").read()
print("P613-1 ok")

# P626-1: notify 검사, ticket_tree, tree_status
n = _n()
for bad in (["webhook:http://example.com/h"], ["ftp://x"], ["trigger:abc"], ["webhook:https://a/h"] * 5, [], "x"):
    r, err = call("ticket_create", hash="626a0001", fm={"title": "x", "kind": "work", "persona": "developer"}, notify=bad)
    assert err, (bad, r)
assert _n() == n and not files("626a0001"), "반려는 파일을 만들지 않는다"
good = ["trigger:trig_abc12345", "webhook:https://example.com/h", "webhook:http://localhost:8080/h"]
r, err = call("ticket_create", hash="626a0002", fm={"title": "x", "kind": "work", "persona": "developer"}, notify=good)
assert not err and r["notify"] == good, (r, err)
assert "\nnotify: " + " ".join(good) + "\n" in open(os.path.join(root, "tickets", "626a0002.md"), encoding="utf-8").read()

root2 = os.path.join(tmp, "q2", ".dira")
os.makedirs(os.path.join(root2, "tickets"))
os.makedirs(os.path.join(root2, "notify"))


def put(name, fm, body=""):
    with open(os.path.join(root2, "tickets", name + ".md"), "w", encoding="utf-8") as f:
        f.write("---\n" + "".join("%s: %s\n" % kv for kv in fm.items()) + "---\n\n" + body + "\n")


def st(h, **kw):
    r, err = call("ticket_status", root=root2, hash=h, **kw)
    assert not err, r
    return r


put("aaaaaaa1.done", {"ticket": "aaaaaaa1", "title": "R", "kind": "request", "persona": "pm"}, "## 결과\n쪼갬")
put("bbbbbbb1.done", {"ticket": "bbbbbbb1", "title": "A", "kind": "work", "persona": "developer", "req": "aaaaaaa1"}, "## 결과\n\nA 끝")
put("bbbbbbb2.wip", {"ticket": "bbbbbbb2", "title": "B", "kind": "work", "persona": "developer", "req": "aaaaaaa1"})
put("bbbbbbb3.done", {"ticket": "bbbbbbb3", "title": "arch", "kind": "work", "persona": "archive-manager", "req": "aaaaaaa1"})
t = st("aaaaaaa1", tree=True)["tree"]
assert t["status"] == "working" and sorted(x["hash"] for x in t["nodes"]) == ["aaaaaaa1", "bbbbbbb1", "bbbbbbb2"], t
assert t["notify"] == [] and next(x for x in t["nodes"] if x["hash"] == "bbbbbbb1")["result"] == "A 끝", t
assert st("aaaaaaa1")["tree_status"] == "working"
assert "tree_status" not in st("bbbbbbb1")
os.rename(os.path.join(root2, "tickets", "bbbbbbb2.wip.md"), os.path.join(root2, "tickets", "bbbbbbb2.done.md"))
put("bbbbbbb2.done", {"ticket": "bbbbbbb2", "title": "B", "kind": "work", "persona": "developer", "req": "aaaaaaa1"},
    "## 결과\n-> ccccccc1 (developer) 이어서 + 순환 -> aaaaaaa1 + 없는 것 -> deadbeef")
put("ccccccc1", {"ticket": "ccccccc1", "title": "C", "kind": "work", "persona": "developer"})
t = st("aaaaaaa1", tree=True)["tree"]
assert t["status"] == "working" and len(t["nodes"]) == 5, t
assert next(x for x in t["nodes"] if x["hash"] == "deadbeef")["status"] == "unknown", t
open(os.path.join(root2, "notify", "aaaaaaa1.log"), "w").write("L1\nL2\n")
assert st("aaaaaaa1", tree=True)["tree"]["notify"] == ["L1", "L2"]
os.rename(os.path.join(root2, "tickets", "ccccccc1.md"), os.path.join(root2, "tickets", "ccccccc1.done.md"))
assert st("aaaaaaa1", tree=True)["tree"]["status"] == "completed"
os.rename(os.path.join(root2, "tickets", "ccccccc1.done.md"), os.path.join(root2, "tickets", "ccccccc1.md"))
put("ccccccc1", {"ticket": "ccccccc1", "title": "C", "kind": "work", "persona": "developer", "awaiting": "ddddddd9", "deps": "ddddddd9"},
    "## 질문 1\n\n### 1. 뭘 할까\n- (a) 가\n- (b) 나")
put("ddddddd9", {"ticket": "ddddddd9", "title": "X", "kind": "work", "persona": "developer"})
t = st("aaaaaaa1", tree=True)["tree"]
assert t["status"] == "input_required", t
assert next(x for x in t["nodes"] if x["hash"] == "ccccccc1")["awaiting"] == "ddddddd9", t
# wait: tree 상태가 since와 같으면 시간 초과, 다르면 즉시
r, _ = call("ticket_wait", root=root2, hash="aaaaaaa1", tree=True, since="working", timeout_s=0)
assert r["changed"] and r["tree"]["status"] == "input_required", r
print("P626-1 ok")
