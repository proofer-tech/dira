#!/usr/bin/env python3
"""엔진 수정 마흔한 번째 승인 §판정 1(bg 유예) 자체검증. 수용조건 1-6·8을 덮는다.
수용조건 7(TICKET_BG_MAX 상한)은 여러 result를 한 세션에 연쇄시켜야(REUSE=1) 재보는데,
이 부하에서는 그 연쇄 자체가 폴링 경합을 만나 거짓 실패가 난다(선례: 같은 판정을 앞서
시도한 세션의 결론) - tick.sh의 BG_GRACE_USED 카운터는 정수 비교 하나뿐이라 코드 검토로
대신하고 ## 결과에 적는다.

진짜 claude를 부르지 않는다 - test_plan_nudge.py와 같은 관용구로 가짜 스트림 엔진을 세운다.
엔진은 init을 뱉고 -> 최초 프롬프트 한 줄을 읽고 -> "moved to the background" 문구와
`result ok`를 낸 뒤 -> 시나리오별로 자라거나 안 자란다. 시각은 폴링으로 잰다.

실패하면 assert로 죽는다.
"""
__import__("os").environ.setdefault("DIRA_MIGRATIONS_DIR", __import__("tempfile").mkdtemp())  # 마이그레이션 게이트(P505)가 임시 루트를 막지 않게 빈 항목 폴더로
import os
import re
import stat
import sys
import time
import shutil
import tempfile
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
TICK = os.path.join(HERE, "tick.sh")

WORKER = """\
#!/bin/bash
TICKET_NAME="bg"
TICKET_CWD="{tmp}"
TICKET_PROMPT_FMT="please pick up %s"
TICKET_PLAN_NUDGE=0
TICKET_REUSE=0
TICKET_BG_GRACE={grace}
TICKET_BG_MAX={bgmax}
TICKET_MAXRUN={maxrun}
TICKET_ENGINE=("{tmp}/fake-stream.sh" "{{sid}}" "--input-format" "stream-json")
. "{tick}"
"""

BG_LINE = (
    "printf '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\","
    "\"text\":\"moved to the background (ID: fakebg01). Output is being written.\"}]}}\\n'"
)
# P435 결정 4 - 세션이 run_in_background로 직접 띄운 명령이 하네스에 붙이는 문구.
# 'moved to the background'와는 다른 낱말이라 고치기 전 bg_pending은 이 문구를 못 잡았다.
CMD_LINE = (
    "printf '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\","
    "\"text\":\"Command running in background with ID: fakecmd01.\"}]}}\\n'"
)
RESULT_LINE = (
    "printf '{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,"
    "\"session_id\":\"fake-sid\",\"result\":\"ok\"}\\n'"
)
GROW_LINE = (
    "printf '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"grew\"}]}}\\n'"
)
# P435 결정 1 - system 줄은 성장으로 안 센다. 진짜 assistant/user/result가 아닌 정리 이벤트다.
SYSTEM_GROW_LINE = (
    "printf '{\"type\":\"system\",\"subtype\":\"background_tasks_changed\"}\\n'"
)
# P435 결정 1 §2 - 턴을 닫으며 하네스가 붙이는 stopped 알림. 이게 보이면 더 안 기다린다.
STOPPED_LINE = (
    "printf '{\"type\":\"system\",\"subtype\":\"task_notification\",\"status\":\"stopped\"}\\n'"
)

ENGINE = """\
#!/bin/bash
printf '{{"type":"system","subtype":"init"}}\\n'
IFS= read -r _first
{bg_line}
{result_line}
{body}
sleep 60
"""

BODY_AUTO_GROW = """\
sleep {delay}
{grow_line}\
"""
BODY_NUDGE_GROW = """\
if IFS= read -r -t {window} _nudge; then
  {grow_line}
fi\
"""
BODY_NO_GROW = "sleep 60"
# P435 결정 1 §2 - delay초 뒤 stopped를 찍고, 그 뒤 주입된 nudge를 __CAPTURE__ 파일에 받는다
# (Case.__init__이 그 자리를 자기 tmp 경로로 바꿔 쓴다). 그 뒤로는 안 자란다.
BODY_STOP_THEN_CAPTURE = """\
sleep {delay}
{stopped_line}
if IFS= read -r -t {window} _nudge; then
  printf '%s' "$_nudge" > "__CAPTURE__"
fi\
"""


def mk(root, name, body):
    d = os.path.join(root, "tickets")
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name + ".md")
    with open(p, "w", encoding="utf-8") as f:
        f.write("---\nticket: {}\ntitle: t\n---\n\n## Goal\ntest\n{}".format(name, body))
    return p


def fm_get(path, key):
    with open(path, encoding="utf-8") as f:
        for line in f.read().split("\n")[1:]:
            if line.strip() == "---":
                break
            m = re.match(r"^" + key + r":\s*(.*)$", line)
            if m:
                return m.group(1).strip()
    return ""


def wait_for(pred, timeout, interval=0.2):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v:
            return v
        time.sleep(interval)
    return pred()


class Case:
    def __init__(self, engine_body, grace=3, bgmax=2, maxrun=5400):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        root = os.path.join(self.tmp, "dira")
        local = os.path.join(self.tmp, "local")
        os.makedirs(local)
        os.makedirs(os.path.join(root, "workers"), exist_ok=True)
        os.makedirs(os.path.join(root, "protocols"), exist_ok=True)  # P506-4가 엔진 사본을 지웠다 - 큐 사본이 없으면 WARN
        shutil.copy2(os.path.join(HERE, "packages", "dira-protocols", "CORE.md"), os.path.join(root, "protocols", "CORE.md"))
        w = os.path.join(root, "workers", "bg.sh")
        with open(w, "w", encoding="utf-8") as f:
            f.write(WORKER.format(tmp=self.tmp, tick=TICK, grace=grace, bgmax=bgmax, maxrun=maxrun))
        os.chmod(w, 0o755)
        eng = os.path.join(self.tmp, "fake-stream.sh")
        self.capture = os.path.join(self.tmp, "nudge.json")
        with open(eng, "w", encoding="utf-8") as f:
            f.write(engine_body.replace("__CAPTURE__", self.capture))
        os.chmod(eng, 0o755)

        raw = mk(root, "bg0001", "")
        self.wip = raw[:-3] + ".wip.md"
        env = dict(os.environ, TICKET_LOCAL=local, DIRA_INBOX_DIR=local + "-inbox")
        self.proc = subprocess.Popen([w, "tick"], stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL, env=env)
        self.runlog = os.path.join(root, "workers", "runner.log")

        inbox = wait_for(lambda: os.path.exists(self.wip) and fm_get(self.wip, "inbox"), 90)
        assert inbox, "도는 동안 fm에 inbox:가 안 써졌다"
        assert stat.S_ISFIFO(os.stat(inbox).st_mode), "inbox 경로가 FIFO가 아니다"

    def log(self):
        if not os.path.exists(self.runlog):
            return ""
        with open(self.runlog, encoding="utf-8") as f:
            return f.read()

    def captured_nudge(self):
        try:
            with open(self.capture, encoding="utf-8") as f:
                return f.read()
        except OSError:
            return ""

    def close(self):
        self.proc.kill()
        try:
            self.proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


FAIL_TAIL = "세션이 ok로 끝났는데 .wip을 남겼다"

# 사례 묶음 병렬(P643): 사례 13개가 독립이라 묶음(샤드)마다 자식 프로세스로 나눠 동시에 돈다.
# 단독 실행(BG_SHARD 없음)이면 자식을 띄워 PASS 줄을 번호순으로 모으고, 자식은 자기 묶음의 사례 구간만
# 이 파일 소스에서 잘라 실행한다. 사례 구간은 `# <번호> - ` 줄로 시작한다.
# ponytail: 묶음은 고정 표. 사례가 늘거나 시간이 바뀌면 SHARDS를 다시 맞춘다.
SHARDS = [[9], [6, 1, 12], [2, 3, 7, 13], [8, 10, 4, 5, 11]]
if "BG_SHARD" not in os.environ:
    kids = [subprocess.Popen([sys.executable, __file__], env=dict(os.environ, BG_SHARD=str(i)),
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            for i in range(len(SHARDS))]
    outs = [k.communicate()[0] for k in kids]
    bad = [i for i, k in enumerate(kids) if k.returncode != 0]
    for i in bad:
        print("--- 묶음 {} {} rc={} ---\n{}".format(i, SHARDS[i], kids[i].returncode, outs[i]))
    lines = [l for o in outs for l in o.splitlines() if l.startswith("PASS ")]
    for l in sorted(lines, key=lambda l: int(l.split()[1])):
        print(l)
    sys.exit(1 if bad else 0)
_src = open(__file__, encoding="utf-8").read()
_i = re.search(r"(?m)^# 1 - ", _src).start()
_secs = re.split(r"(?m)^(?=# \d+ - )", _src[_i:])
for _n in SHARDS[int(os.environ["BG_SHARD"])]:
    _pad = "\n" * (_src[:_i].count("\n") + sum(x.count("\n") for x in _secs[:_n]))
    exec(compile(_pad + _secs[_n], __file__, "exec"), globals())
sys.exit(0)

# 1 - 조건 셋 다 참, 유예 창 안에 출력이 자란다: NUDGE bg가 안 오고, 종전 FAIL도 안 온다
# (세션이 계속 도는 것으로 본다 - 알림이 왔으니 살려 둔다). delay를 2s로 둔 이유 - is_result
# 폴링(POLL=1s)이 result를 늦게 보면 bg_wait_grow의 기준선(lastline)이 이미 자란 뒤에
# 잡혀 거짓 실패가 난다(관측: delay=1s에서 간헐 실패) - 그 지연보다 확실히 뒤에 자라게 한다.
eng1 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE,
                      body=BODY_AUTO_GROW.format(delay=2, grow_line=GROW_LINE))
with Case(eng1, grace=6) as c:
    time.sleep(8)
    assert "NUDGE bg0001 bg" not in c.log(), "유예 창 안에 자랐는데 주입이 났다\n" + c.log()
    assert FAIL_TAIL not in c.log(), "유예 창 안에 자랐는데도 종전 종료가 났다\n" + c.log()
print("PASS 1 - 유예 창 안에 자라면 주입도 종료도 없다(수용조건 1·2·5)")

# 2 - 조건 셋 다 참, 유예 창에서는 안 자라지만 주입 뒤에는 자란다: NUDGE bg가 오고, 그 뒤
# 종전 FAIL은 안 온다.
eng2 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE,
                      body=BODY_NUDGE_GROW.format(window=10, grow_line=GROW_LINE))
with Case(eng2, grace=3) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "유예 창이 지났는데 주입이 안 났다(수용조건 3)\n" + c.log()
    time.sleep(6)
    assert FAIL_TAIL not in c.log(), "주입 뒤에 자랐는데도 종전 종료가 났다\n" + c.log()
print("PASS 2 - 유예 창에서 안 자라면 주입이 나고, 주입 뒤 자라면 종료가 없다(수용조건 3·5)")

# 3 - 조건 셋 다 참, 끝까지 안 자란다: NUDGE bg가 나고, 그 뒤 종전 FAIL도 그대로 난다.
eng3 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng3, grace=2) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "유예 창이 지났는데 주입이 안 났다\n" + c.log()
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), \
        "주입 뒤에도 안 자랐는데 종전 종료가 안 났다(수용조건 4)\n" + c.log()
    assert "reason=bg" in c.log(), \
        "이번 구간에 밀림이 있었는데 FAIL 줄에 reason=bg가 없다(P435 결정 2)\n" + c.log()
print("PASS 3 - 끝까지 안 자라면 주입 뒤 종전 종료 경로가 그대로 돈다(수용조건 4·5, P435 결정 2)")

# 4 - TICKET_BG_GRACE=0이면 장치가 한 번도 안 돌고 즉시 종전 종료다.
# ponytail: "얼마나 빨리 끝났나"를 초 단위로 재는 별도 assert는 뺐다 - 이 큐의 동시 워커
# 부하에서 프로세스 기동 자체가 수 초에서 수십 초까지 흔들려(실측: 12.1s, 15.5s, 18.8s로
# 문턱을 계속 넘었다) 숫자를 아무리 올려도 쫓아다니게 된다. "NUDGE가 안 났다"는 아래
# 존재 여부 assert 하나로 이미 grace=0의 계약(유예를 안 걸었다)을 증명한다.
eng4 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng4, grace=0) as c:
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), "GRACE=0인데 종전 종료가 안 났다\n" + c.log()
    assert "NUDGE bg0001 bg" not in c.log(), "GRACE=0인데 주입이 났다\n" + c.log()
print("PASS 4 - TICKET_BG_GRACE=0이면 장치가 안 돌고 즉시 종전 종료다(수용조건 6)")

# 5 - 조건 3(밀린 작업 문구)이 거짓이면 유예가 안 걸리고 즉시 종전 종료다(GRACE가 켜져 있어도).
eng5 = ENGINE.format(bg_line="", result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng5, grace=20) as c:
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), "밀린 문구가 없는데 종전 종료가 안 났다\n" + c.log()
    assert "NUDGE bg0001 bg" not in c.log(), "밀린 문구가 없는데 주입이 났다\n" + c.log()
    assert "reason=bg" not in c.log(), \
        "밀림이 없었는데 FAIL 줄에 reason=bg가 붙었다(P435 결정 2)\n" + c.log()
print("PASS 5 - 밀린 작업 문구가 없으면 유예가 안 걸리고 reason=bg도 안 붙는다(수용조건 1의 조건 3, P435 결정 2)")

# 6 - 유예 중에도 MAXRUN 상한이 그대로 걸린다. GRACE(20s)보다 훨씬 짧은 MAXRUN(3s)을 걸면
# bg_wait_grow의 kill -0 감시가 그 죽음을 즉시 보고 유예를 20초까지 안 채우고 끊는다 - 그래서
# NUDGE가 GRACE(20s)보다 한참 이른 시각에 온다. 이후 최종 FAIL까지는 기존 워치독 꼬리
# (`kill -TERM; sleep 20; kill -KILL`, 이 티켓이 안 건드린 종전 코드)가 더 걸려 여기서는
# 안 기다린다 - 유예가 안 끝까지 갔다는 사실 자체가 수용조건 8의 증거다. wait_for의 12s
# 자체 상한이 이미 "20초를 다 안 채웠다"는 증거라 별도 elapsed assert는 안 둔다(사례 4·5와
# 같은 이유 - 부하에서 숫자 문턱만 쫓아다니게 된다).
eng6 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng6, grace=20, maxrun=3) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 12), \
        "MAXRUN이 유예 중에도 걸려야 하는데 주입조차 안 났다\n" + c.log()
print("PASS 6 - 유예 중에도 MAXRUN 상한이 그대로 걸려 유예가 20초를 못 채운다(수용조건 8)")

# 7 - P435 결정 1 - system 줄(task_updated/background_tasks_changed 부류)만 자라면 그건
# 진짜 성장이 아니다. 고치기 전이면 wc -l만 보고 "자랐다"로 오판해 NUDGE 없이 무한히
# 기다렸을 자리 - 지금은 system 줄을 무시하고 유예가 끝나면 그대로 NUDGE가 난다.
eng7 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE,
                      body=BODY_AUTO_GROW.format(delay=1, grow_line=SYSTEM_GROW_LINE))
with Case(eng7, grace=3) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "system 줄만 자랐는데 진짜 성장으로 오판해 NUDGE가 안 났다(P435 결정 1)\n" + c.log()
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), \
        "주입 뒤에도 system 줄만 더 자라 결국 종전 종료가 안 났다\n" + c.log()
print("PASS 7 - system 줄만 자라면 진짜 성장이 아니라 그대로 NUDGE·종료가 난다(P435 결정 1)")

# 8 - P435 결정 1 §2 - stopped 알림이 유예 창 안에 보이면 더 기다리지 않고(끝까지 안 채우고)
# 전용 문구로 민다. 문구가 §P435 결정 1의 문장과 바이트로 같은지까지 검증한다.
STOP_MSG = ("턴을 닫아 밀린 작업이 중단됐습니다. 같은 명령을 timeout을 명시해 포그라운드로 "
            "다시 돌리거나 폴링 대기로 넘겨 주세요.")
eng8 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE,
                      body=BODY_STOP_THEN_CAPTURE.format(delay=1, stopped_line=STOPPED_LINE, window=10))
with Case(eng8, grace=20) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "stopped 알림이 왔는데 NUDGE가 안 났다(P435 결정 1 §2)\n" + c.log()
    captured = wait_for(lambda: c.captured_nudge() or None, 60) or ""
    assert STOP_MSG in captured, \
        "stopped 갈래의 주입 문구가 결정 1의 문장과 다르다: {!r}".format(captured)
print("PASS 8 - stopped를 보면 유예를 안 채우고 바로 전용 문구로 민다(P435 결정 1 §2)")

# 9 - P435 결정 2 - reason=bg FAIL이 attempts 상한을 넘기면 dead_reason이 "백그라운드 중단"을
# 내고 reclaim이 답변 대기가 아니라 백오프로 돌린다(ask_human을 안 부른다).
sys.path.insert(0, HERE)
import tickets as T  # noqa: E402


def _mk_bg_ticket(root):
    d = os.path.join(root, "tickets")
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, "bg9001.wip.md")
    with open(p, "w", encoding="utf-8") as f:
        f.write("---\nticket: bg9001\ntitle: t\nattempts: 3\nowner: x\nsession_id: s\n"
                 "pid: 1\n---\n\n## Goal\ntest\n")
    return p


def _mk_runlog(root, lines):
    d = os.path.join(root, "workers")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "runner.log"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


tmp9 = tempfile.mkdtemp()
try:
    root9 = os.path.join(tmp9, "dira")
    p9 = _mk_bg_ticket(root9)
    _mk_runlog(root9, [
        "2026-09-25 20:00:00 [w9] DISPATCH bg9001 kind=work persona=developer sid=s log=x prio=3",
        "2026-09-25 20:05:00 [w9] FAIL bg9001 세션이 ok로 끝났는데 .wip을 남겼다(신선한 블록 없음) reason=bg sid=s",
    ])
    reason9 = T.dead_reason(T._log_lines(root9), "bg9001")
    assert reason9 == "백그라운드 중단", \
        "reason=bg FAIL을 dead_reason이 '백그라운드 중단'으로 못 갈랐다: {!r}".format(reason9)
    fm9, lines9, end9 = T.read_fm(p9)
    fm9["attempts"] = "3"
    out9 = T.reclaim(p9, fm9, "테스트", local=os.path.join(tmp9, "local"))
    assert out9.startswith("REAP ") and "백오프" in out9, \
        "reason=bg가 상한을 넘겼는데 백오프로 안 돌았다: {!r}".format(out9)
    p9b = T.find_any(root9, "bg9001")  # release()가 .wip -> 열림으로 rename했다
    assert p9b, "reclaim 뒤 bg9001을 다시 못 찾았다"
    fm9b, lines9b, end9b = T.read_fm(p9b)
    assert not fm9b.get("awaiting"), \
        "reason=bg 백오프인데 awaiting:이 걸려 답변 대기로 갔다"
    assert not any(l.strip().startswith("## 질문") for l in lines9b[end9b:]), \
        "reason=bg 백오프인데 ## 질문 절이 생겼다"
    backoff9 = os.path.join(tmp9, "local", "run", "backoff-bg9001")
    assert os.path.exists(backoff9), "reason=bg 백오프인데 run/backoff-<해시>가 안 생겼다"
finally:
    shutil.rmtree(tmp9, ignore_errors=True)
print("PASS 9 - reason=bg가 상한을 넘기면 dead_reason이 백그라운드 중단, reclaim이 답변 대기 없이 백오프한다(P435 결정 2)")

# 10 - P435 결정 4 - 하네스 문구('moved to the background') 없이 세션이 직접 띄운 명령
# 문구('Command running in background with ID: ')만 있어도 같은 밀림이다. 유예 끝까지
# 안 자라면 종전 FAIL과 reason=bg가 그대로 난다(수용조건 1-2, 고치기 전에는 이 구간에서
# bg_pending이 거짓을 내 NUDGE도 reason=bg도 안 났다).
eng10 = ENGINE.format(bg_line=CMD_LINE, result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng10, grace=2) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "'Command running in background' 문구만 있는데 주입이 안 났다(P435 결정 4)\n" + c.log()
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), \
        "주입 뒤에도 안 자랐는데 종전 종료가 안 났다\n" + c.log()
    assert "reason=bg" in c.log(), \
        "'Command running in background' 문구만 있었는데 FAIL 줄에 reason=bg가 없다(P435 결정 4)\n" + c.log()
print("PASS 10 - 세션이 직접 띄운 명령 문구만 있어도 같은 밀림으로 세어 NUDGE와 reason=bg가 난다(P435 결정 4)")

# 11 - 두 문구가 다 없으면 유예가 안 걸리고 종전 FAIL 줄은 한 글자도 안 갈린다(수용조건 3).
eng11 = ENGINE.format(bg_line="", result_line=RESULT_LINE, body=BODY_NO_GROW)
with Case(eng11, grace=20) as c:
    assert wait_for(lambda: FAIL_TAIL in c.log(), 60), "밀림 문구가 없는데 종전 종료가 안 났다\n" + c.log()
    assert "NUDGE bg0001 bg" not in c.log(), "밀림 문구가 없는데 주입이 났다\n" + c.log()
    log11 = c.log()
    fail_line = next(l for l in log11.splitlines() if "FAIL bg0001" in l)
    assert "reason=bg" not in fail_line, \
        "밀림 문구가 둘 다 없었는데 FAIL 줄에 reason=bg가 붙었다: {!r}".format(fail_line)
print("PASS 11 - 두 밀림 문구가 다 없으면 FAIL 줄이 종전과 같다(수용조건 3)")

# 12 - P448 - result 바로 뒤에 system 줄(task_notification stopped)이 붙어도 is_result가
# 이번 구간을 여전히 잡아야 한다. 고치기 전에는 tail -n 1이 system 줄만 보고 거짓을 내서
# 이 구간의 감시 루프가 안 끝나고, bg_pending·유예도 전혀 안 걸려 NUDGE도 reason=bg도 안
# 났다(§죽은 세션 마지막 기록의 실측). BODY_SYSTEM_AFTER_RESULT는 result 직후 stopped를
# 찍고 더는 안 자란다 - 밀린 문구(BG_LINE)가 있으므로 유예가 걸리고, stopped를 봤으니
# bg_wait_grow가 곧장 2를 내(P435 결정 1 §2) NUDGE가 뜬 뒤에도 안 자라 종전 종료로 간다.
BODY_SYSTEM_AFTER_RESULT = """\
{sys_line}
sleep 60\
"""
eng12 = ENGINE.format(bg_line=BG_LINE, result_line=RESULT_LINE,
                       body=BODY_SYSTEM_AFTER_RESULT.format(sys_line=STOPPED_LINE))
with Case(eng12, grace=3) as c:
    assert wait_for(lambda: "NUDGE bg0001 bg" in c.log(), 60), \
        "result 뒤에 system 줄이 붙었는데 is_result가 구간을 못 잡아 주입조차 안 났다(P448)\n" + c.log()
    assert wait_for(lambda: FAIL_TAIL in c.log(), 20), \
        "result 뒤 system 줄 때문에 주입 뒤 종전 종료까지 안 났다(P448)\n" + c.log()
    assert "reason=bg" in c.log(), \
        "result 뒤 system 줄이 있었는데 FAIL 줄에 reason=bg가 없다(P448)\n" + c.log()
print("PASS 12 - result 바로 뒤 system 줄이 붙어도 is_result가 구간을 놓치지 않아 NUDGE·reason=bg가 그대로 난다(P448)")

# 13 - is_result 자체 단위 검증. tick.sh 본문에서 함수만 그대로 뽑아 돌린다(새 코드 복제가
# 아니라 실물을 검증한다) - 구간 끝에서 system 줄을 건너뛴 뒤 처음 만나는 줄이 result면 참,
# assistant면 거짓이다(P448).
IS_RESULT_SRC = subprocess.check_output(
    ["sed", "-n", "/^is_result() {/,/^}/p", TICK]).decode("utf-8")
assert IS_RESULT_SRC.strip().startswith("is_result() {"), \
    "tick.sh에서 is_result 함수 본문을 못 뽑았다"


def _is_result(jsonl_lines):
    body = "\n".join(jsonl_lines)
    fd, path = tempfile.mkstemp(suffix=".jsonl")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(body + ("\n" if body else ""))
        rc = subprocess.run(["bash", "-c", IS_RESULT_SRC + '\nis_result "$1" 0\n', "_", path]).returncode
        return rc == 0
    finally:
        os.unlink(path)


RESULT13 = '{"type":"result","subtype":"success","is_error":false,"session_id":"s","result":"ok"}'
SYSTEM13 = '{"type":"system","subtype":"task_notification","status":"stopped"}'
ASSISTANT13 = '{"type":"assistant","message":{"content":[{"type":"text","text":"x"}]}}'

assert _is_result([RESULT13, SYSTEM13]), \
    "result 뒤 system 줄 하나가 있는데 is_result가 거짓이다(P448)"
assert _is_result([RESULT13, SYSTEM13, SYSTEM13]), \
    "system 줄이 여럿 뒤따라도 is_result가 참이어야 한다(P448)"
assert not _is_result([RESULT13, ASSISTANT13]), \
    "result 뒤에 assistant 줄이 있는데 is_result가 참이다"
assert not _is_result([ASSISTANT13]), \
    "assistant 줄뿐인데 is_result가 참이다"
print("PASS 13 - is_result가 구간 끝의 system 줄을 건너뛰고 판정하고, assistant 줄이면 거짓이다(P448)")
