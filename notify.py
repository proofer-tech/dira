#!/usr/bin/env python3
"""P626 트리 알림. `notify.py tick <큐 루트>`가 fm notify:가 있는 티켓(뿌리)의 트리를 보고
끝났거나 답을 기다리면 웹훅/trigger로 보낸다. 시도 기록은 <루트>/notify/<뿌리>.log 한 곳이다(티켓 파일엔 안 쓴다).
의존성 0. 시각 주입: DIRA_NOTIFY_NOW(ISO 8601 또는 유닉스 초). claude 바꾸기: DIRA_NOTIFY_CLAUDE."""
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import mcp_tools as M  # noqa: E402

DELAYS = (60, 300, 1800, 7200)  # n번째 실패 뒤 다시 보내기까지(초). 다섯 번째 실패는 giveup
MAX_TRIES = 5
WEBHOOK_TIMEOUT, TRIGGER_TIMEOUT = 10, 180


def now():
    v = os.environ.get("DIRA_NOTIFY_NOW")
    if not v:
        return time.time()
    try:
        return float(v)
    except ValueError:
        return datetime.fromisoformat(v).timestamp()


def iso(t):
    return datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds")


def secret():
    p = os.path.join(os.path.expanduser("~"), ".config", "dira", "notify.json")
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)["secret"]
    except (OSError, ValueError, KeyError):
        pass
    os.makedirs(os.path.dirname(p), exist_ok=True)
    s = secrets.token_hex(32)
    try:
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"secret": s}, f)
    except FileExistsError:  # 동시에 만든 쪽 것을 쓴다
        with open(p, encoding="utf-8") as f:
            return json.load(f)["secret"]
    return s


def display(target):
    if target.startswith("webhook:"):
        return "webhook:" + (urlparse(target[8:]).hostname or "?")
    return target


def send_webhook(url, event, did, body):
    ts = str(int(now()))
    sig = hmac.new(secret().encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "X-Dira-Event": event, "X-Dira-Delivery": did,
        "X-Dira-Timestamp": ts, "X-Dira-Signature": "sha256=" + sig})
    try:
        with urllib.request.urlopen(req, timeout=WEBHOOK_TIMEOUT) as r:
            return 200 <= r.status < 300, "HTTP %d" % r.status
    except urllib.error.HTTPError as e:
        return False, "HTTP %d" % e.code
    except Exception as e:  # 연결 실패 - 시간 초과 등. 사유만 남기고 재시도
        return False, type(e).__name__


def message_text(p):
    """P634 결정 1: 고정 형식. 노드 줄과 payload JSON은 안 싣는다."""
    one = lambda v: " ".join(str(v or "").split())[:200]
    h = p["root"]["hash"]
    lines = ["dira ticket %s in %s: %s" % (h, one(p["queue"]["project"]), p["event"]), "title: " + one(p["root"]["title"])]
    if p.get("input"):
        lines += ["input: " + p["input"]["hash"], "question: " + one(p["input"]["question"])]
    return "\n".join(lines + ["delivery: " + p["id"], "next: ticket_status tree " + h])


def _blocks(stdout):
    """stream-json에서 (tool_use 목록, {tool_use_id: tool_result 글})."""
    uses, results = [], {}
    for line in stdout.splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        c = (ev.get("message") or {}).get("content") if isinstance(ev, dict) else None
        for b in c if isinstance(c, list) else []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use" and b.get("name") == "RemoteTrigger":
                uses.append(b)
            elif b.get("type") == "tool_result":
                v = b.get("content")
                if isinstance(v, list):
                    v = "\n".join(x.get("text", "") for x in v if isinstance(x, dict))
                results[b.get("tool_use_id")] = v if isinstance(v, str) else ""
    return uses, results


def _http_ok(txt):
    first = next((x.strip() for x in txt.splitlines() if x.strip()), "")
    m = re.match(r"HTTP (\d{3})\b", first)
    return bool(m and m.group(1).startswith("2")), first[:40] or "no_output"


def judge(stdout, tid, text):
    """P634 결정 2, 3, P635 결정 1, 2: 도구 입력과 도구 결과 원문으로 판정. (성공, 사유)"""
    uses, res = _blocks(stdout)
    run = next((u for u in uses if (u.get("input") or {}).get("action") == "run"
                and (u["input"].get("trigger_id") == tid)), None)
    if run is None:
        return False, "no_call"
    ok, first = _http_ok(res.get(run.get("id"), ""))
    if not ok:
        return False, first
    # P635 결정 1: run이 2xx로 끝난 뒤에는 어떤 불일치도 재시도하지 않는다("ok mismatch" 계열)
    body = run["input"].get("body")
    if not isinstance(body, dict) or body.get("text") != text:
        return True, "body_mismatch"
    log = next((res.get(u.get("id"), "") for u in uses
                if (u.get("input") or {}).get("action") == "get_run_log"), None)
    if log is None or not _http_ok(log)[0]:
        return True, "unverified"
    # P635 결정 2: 요약본 기록은 줄바꿈을 공백 하나로 보여 주므로 연속 공백을 맞춰 비교한다
    norm = lambda v: " ".join(v.split())
    return True, ("" if norm(text) in norm(log) else "mismatch")


def send_trigger(tid, p):
    env = {"HOME": os.path.expanduser("~"), "PATH": os.environ.get("PATH", ""), "USER": os.environ.get("USER", ""),
           "LANG": "en_US.UTF-8"}
    # P630: 앱 프로세스의 GUI 기본 PATH엔 ~/.local/bin이 없다. 환경변수, 고정 엔진, PATH 순서
    pinned = os.path.join(env["HOME"], ".config", "dira", "bin", "engines", "claude")
    exe = os.environ.get("DIRA_NOTIFY_CLAUDE") or (
        pinned if os.path.isfile(pinned) and os.access(pinned, os.X_OK) else shutil.which("claude", path=env["PATH"]))
    if not exe:
        return False, "no_claude"
    text = message_text(p)
    prompt = ("RemoteTrigger 도구를 차례로 부르세요. 1) action=run, trigger_id=%s, body는 아래 줄의 JSON 그대로. "
              "2) action=list_runs, trigger_id=%s. 3) list_runs의 가장 최근 세션으로 action=get_run_log. "
              "3이 안 되면 건너뛰세요. 다른 도구와 설명은 쓰지 마세요.\nbody=%s\n"
              % (tid, tid, json.dumps({"text": text}, ensure_ascii=False)))
    try:
        r = subprocess.run([exe, "-p", "--model", "haiku", "--allowedTools", "RemoteTrigger",
                            "--output-format", "stream-json", "--verbose"], input=prompt,
                           capture_output=True, text=True, env=env, timeout=TRIGGER_TIMEOUT)
    except subprocess.TimeoutExpired:
        return False, "timeout"
    except (FileNotFoundError, PermissionError):
        return False, "no_claude"
    except OSError as e:
        return False, type(e).__name__
    if "Failed to authenticate" in r.stdout + r.stderr:
        return False, "auth_expired"
    return judge(r.stdout, tid, text)


def read_log(path):
    """{(배달 id, 대상 표시): (마지막 줄의 시각, 판정, 실패 횟수)}"""
    st = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                w = line.split()
                if len(w) < 4:
                    continue
                try:
                    t = datetime.fromisoformat(w[0]).timestamp()
                except ValueError:
                    continue
                prev = st.get((w[1], w[2]), (0, "", 0))
                st[(w[1], w[2])] = (t, w[3], prev[2] + (w[3] == "fail"))
    except OSError:
        pass
    return st


def due(entry, t):
    """이 (id, 대상)을 지금 보내야 하나. 다섯 번째 시도 번호는 실패 횟수 + 1."""
    if entry is None:
        return True
    last, verdict, fails = entry
    return verdict == "fail" and fails < MAX_TRIES and t >= last + DELAYS[min(fails, len(DELAYS)) - 1]


def deliveries(root, h, tree):
    """(배달 id, 이벤트, input) 목록. 결정 3."""
    if tree["status"] == "completed":
        return [(h + "-done", "tree.completed", None)]
    out = []
    for n in tree["nodes"]:
        if n["status"] != "input_required":
            continue
        q = ""
        try:
            _s, _p, _fm, lines, end = M._chain(root, n["hash"])[-1]
            secs = M.question_sections("\n".join(lines[end + 1:]))
            q = secs[-1][0] if secs else ""
        except (IndexError, OSError, M.ToolError):
            pass
        out.append(("%s-input-%s-%s" % (h, n["hash"], n["awaiting"]), "tree.input_required",
                    {"hash": n["hash"], "question": q}))
    return out


def tick(root):
    root = os.path.abspath(root)
    ndir = os.path.join(root, "notify")
    os.makedirs(ndir, exist_ok=True)
    lock = open(os.path.join(ndir, ".lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return 0
    T = M._tickets()
    t = now()
    no_claude = expired = False
    mismatched = False  # P630 결정 4: 한 번이라도 나면 종료 코드 3. P634: auth_expired는 4
    for p in T.tickets_in(root):
        try:
            fm = T.read_fm(p)[0]
        except (OSError, UnicodeDecodeError):
            continue
        targets = M._unq(fm.get("notify")).split()
        if not targets:
            continue
        h = T.ticket_hash(p, fm)
        log = os.path.join(ndir, h + ".log")
        st = read_log(log)
        done_ok = all((st.get((h + "-done", display(x))) or (0, "", 0))[1] in ("ok", "giveup") for x in targets)
        if done_ok:  # tree.completed가 끝난 뿌리는 더 안 본다
            continue
        try:
            tree = M.ticket_tree(root, h)
        except (M.ToolError, OSError):
            continue
        for did, event, inp in deliveries(root, h, tree):
            payload = {"id": did, "event": event, "queue": {"root": root, "project": os.path.basename(os.path.dirname(root))},
                       "root": {"hash": h, "title": M._unq(fm.get("title")), "kind": M._unq(fm.get("kind"))},
                       "status": tree["status"], "nodes": tree["nodes"], "input": inp, "at": iso(t)}
            body = json.dumps(payload, ensure_ascii=False).encode()
            for x in targets:
                key = (did, display(x))
                if not due(st.get(key), t):
                    continue
                if x.startswith("webhook:"):
                    ok, why = send_webhook(x[8:], event, did, body)
                elif x.startswith("trigger:"):
                    ok, why = send_trigger(x[8:], payload)
                else:
                    continue
                fails = (st.get(key) or (0, "", 0))[2]
                why = " ".join(why.split()) or "-"
                no_claude = no_claude or (not ok and why == "no_claude")
                expired = expired or (not ok and why == "auth_expired")
                if ok and why in ("mismatch", "body_mismatch"):
                    mismatched = True
                    print("mismatch " + did)
                if ok:
                    row = "ok" + (" " + why if why in ("unverified", "mismatch", "body_mismatch") else "")
                elif fails + 1 >= MAX_TRIES:
                    row = "giveup " + why
                else:
                    row = "fail %d/%d %s" % (fails + 1, MAX_TRIES, why)
                with open(log, "a", encoding="utf-8") as f:
                    f.write("%s %s %s %s\n" % (iso(t), did, display(x), row))
    return 3 if no_claude else 4 if expired else 5 if mismatched else 0


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "tick":
        sys.exit("usage: notify.py tick <큐 루트>")
    sys.exit(tick(sys.argv[2]))
