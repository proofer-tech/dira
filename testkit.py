#!/usr/bin/env python3
"""엔진 테스트 공용 하네스와 러너 (P560-1). 표준 라이브러리만 쓴다.

import하면 워커 세션의 환경변수가 테스트로 새지 않도록 지운다. 실행하면 러너다:
    python3 testkit.py [-j N] [--timeout 초] [--list] [파일...]   (인자가 없으면 test_*.py 전량)

새 테스트 규칙 (P643, docs/DESIGN.md §P643):
- 고정 `time.sleep`으로 기다리지 않는다. 조건이 참이 될 때까지 `wait_for(pred, timeout)`로 확인한다.
- 엔진이 환경변수로 받는 시간 값(`TICKET_FEED_TIMEOUT`, `TICKET_BG_GRACE` 등)은 테스트에서 짧게 덮어쓴다.
  환경변수로 받지 않는 엔진 상수는 건드리지 않고, 남는 초를 티켓 `## 결과`에 적는다.
"""
import concurrent.futures
import glob
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TICK = os.path.join(HERE, "tick.sh")
LEAK = ("TICKET_ONTOLOGY", "TICKET_DONE", "TICKET_INPROGRESS", "DIRA_ENGINE")


# CI(CI=true)에서만 건너뛰는 파일: {파일 이름: 사유 한 줄}. 조용히 빠지는 파일이 없도록 끝 표에 이름과 사유가 찍힌다.
# 지금은 비어 있다: CI가 macOS 러너(ci.yml)이고 launchctl - crontab - pty 의존 테스트가 가짜 스텁이나 macOS 도구로 돈다.
# ponytail: 러너가 ubuntu로 바뀌거나 CI에서만 깨지는 파일이 나오면 여기에 이름과 사유를 적는다.
CI_SKIP = {}


# 예상 초 표 (P607-1): 오래 걸리는 파일부터 배정해 꼬리를 줄인다. 값은 CI 끝 표(`rc 초 파일`)의 실측이고 20초 이상만 적는다.
# 표에 없는 파일은 그 뒤에 알파벳 순서로 간다. 결과 출력 순서는 배정 순서와 무관하게 알파벳이다.
# ponytail: 고정 표라 낡으면 순서만 나빠진다. 어긋나면 CI 끝 표로 다시 옮기거나 실행 기록 캐시로 바꾼다.
EST = {
    "test_cooldown.py": 125.9,
    "test_limit.py": 116.4,
    "test_remote_tools.py": 105.9,
    "test_migrate.py": 105.4,
    "test_bg_grace.py": 103.6,
    "test_reuse.py": 91.3,
    "test_remote_core.py": 88.0,
    "test_remote_resident.py": 86.5,
    "test_polling.py": 77.2,
    "test_remote_wake.py": 74.9,
    "test_remote_workspace.py": 72.5,
    "test_unassign.py": 71.5,
    "test_remote_watch.py": 61.6,
    "test_plan_nudge.py": 55.7,
    "test_mcp_server.py": 53.4,
    "test_tunnel.py": 51.1,
    "test_squad.py": 50.0,
    "test_multiplay_slot.py": 49.8,
    "test_plan_kill.py": 48.7,
    "test_inbox.py": 44.5,
    "test_prompt.py": 37.9,
    "test_pre_max.py": 35.7,
    "test_claim_owner.py": 33.4,
    "test_dispatch_cleanup.py": 28.3,
    "test_wip_ref.py": 27.5,
    "test_plan_done_revert.py": 25.8,
    "test_health_log.py": 22.0,
    "test_plan_gate.py": 20.1,
}


def order(files):
    """표에 있는 파일은 예상 초 내림차순, 나머지는 그 뒤 알파벳 순서."""
    key = lambda f: (os.path.basename(f) not in EST, -EST.get(os.path.basename(f), 0), os.path.basename(f))
    return sorted(files, key=key)


def clean_env(env=None):
    e = dict(os.environ if env is None else env)
    for k in LEAK:
        e.pop(k, None)
    return e


for _k in LEAK:
    os.environ.pop(_k, None)

WORKER = """\
#!/bin/bash
TICKET_NAME="{name}"
TICKET_CWD="{tmp}"
TICKET_PROMPT_FMT="please pick up %s"
TICKET_ENGINE=("{tmp}/{engine}" "{{prompt}}")
. "{tick}"
"""


def mkfile(path, body, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(body)
    os.chmod(path, mode)
    return path


def mk(root, name, fm=""):
    d = os.path.join(root, "tickets")
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name + ".md")
    with open(p, "w", encoding="utf-8") as f:
        f.write("---\nticket: {}\ntitle: t\n{}---\n\n## Goal\ntest\n".format(name, fm))
    return p


def mkworker(root, name, tmp, engine="claude", tick=TICK):
    return mkfile(os.path.join(root, "workers", name + ".sh"),
                  WORKER.format(name=name, engine=engine, tmp=tmp, tick=tick), 0o755)


def dryrun(worker, local, home=None, ontology=None, stderr=True):
    """`w.sh dryrun` 출력. gate-<UUID>는 회차마다 달라 고정 문자열로 바꾼다."""
    env = clean_env(dict(os.environ, TICKET_LOCAL=local))
    if home is not None:
        env["HOME"] = home  # 엔진 사본 동기화가 진짜 ~/.config 를 두고 다른 tick 과 경합한다
    if ontology is not None:
        env["TICKET_ONTOLOGY"] = ontology
    r = subprocess.run([worker, "dryrun"], capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, "dryrun rc={}\n{}{}".format(r.returncode, r.stdout, r.stderr)
    out = r.stdout + (r.stderr if stderr else "")  # stderr를 빼면 동시 tick의 *.tmp.<pid> 청소 경합 traceback이 안 낀다
    return re.sub(r"gate-[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}", "gate-UUID", out)


def wait_for(pred, timeout, interval=0.2):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v:
            return v
        time.sleep(interval)
    return pred()


def _run(path, timeout):
    t = time.time()
    try:
        r = subprocess.run([sys.executable, path], cwd=HERE, env=clean_env(),
                           capture_output=True, text=True, timeout=timeout)
        rc, out = r.returncode, r.stdout + r.stderr
    except subprocess.TimeoutExpired as e:
        rc, out = 124, "timeout {}s\n{}".format(timeout, (e.stdout or b"") if isinstance(e.stdout, str) else "")
    return path, rc, time.time() - t, out


def main(argv):
    jobs, timeout, files, lst = 4, 600, [], False
    it = iter(argv)
    for a in it:
        if a == "-j":
            jobs = int(next(it))
        elif a == "--timeout":
            timeout = float(next(it))
        elif a == "--list":
            lst = True
        else:
            files.append(a)
    if not files:
        files = sorted(os.path.basename(p) for p in glob.glob(os.path.join(HERE, "test_*.py")))
    if lst:
        print("\n".join(os.path.basename(f) for f in order(files)))
        return 0
    skipped = {}
    if os.environ.get("CI") == "true":
        skipped = {f: why for f, why in CI_SKIP.items() if f in {os.path.basename(x) for x in files}}
        files = [f for f in files if os.path.basename(f) not in skipped]
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, jobs)) as ex:
        res = list(ex.map(lambda f: _run(f if os.path.isabs(f) else os.path.join(HERE, f), timeout), order(files)))
    res.sort(key=lambda r: os.path.basename(r[0]))
    bad = 0
    for path, rc, sec, out in res:
        if rc != 0:
            bad += 1
            print("--- {} rc={} ---\n{}".format(os.path.basename(path), rc, out[-3000:]))
    print("{:>4} {:>7}  {}".format("rc", "초", "파일"))
    for path, rc, sec, _ in res:
        print("{:>4} {:>7.1f}  {}".format(rc, sec, os.path.basename(path)))
    for f, why in sorted(skipped.items()):
        print("건너뜀(CI) {}: {}".format(f, why))
    print("실패 {} / {}".format(bad, len(res)))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
