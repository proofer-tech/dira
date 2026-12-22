"""test_remote_*.py 공용 모듈 (P607-2): 가짜 서버 Fake와 Base, 모듈 상단 설정. test_로 시작하지 않아 러너가 돌리지 않는다."""
import importlib.util
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PREFIX = "/api/runtime/v1/"
# 테스트가 진짜 launchd 에이전트를 설치하지 않게 한다 (P504). 자식 프로세스가 물려받는다
os.environ.setdefault("DIRA_LAUNCHD_DIR", tempfile.mkdtemp())


class Fake:
    """요청 기록 + 라우트 표. routes[(METHOD, path)] = (status, body) 또는 f(body) -> (status, body)."""

    def __init__(self, workspace="ws1"):
        self.calls = []
        self.token_polls = 0
        self.routes = {
            ("POST", "device/code"): (200, {"device_code": "dc", "user_code": "ABCD-1234",
                                            "verification_uri": "http://x/verify", "interval": 0, "expires_in": 30}),
            ("POST", "device/token"): self._token,
            ("POST", "runtimes"): (200, {"runtime_id": "rt1"}),
            ("DELETE", "runtimes/rt1"): (204, None),
        }
        self.workspace = workspace
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def handle_any(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n)) if n else None
                path = self.path[len(PREFIX):]
                fake.calls.append((self.command, path, body, self.headers.get("Authorization")))
                r = fake.routes.get((self.command, path))
                if r is None and path.startswith("reads?"):  # wait 값이 시각마다 달라 접두사로 받는다
                    r = fake.routes.get((self.command, "reads"))
                r = r or (404, None)
                st, out = r(body) if callable(r) else r
                raw = b"" if out is None else json.dumps(out).encode()
                self.send_response(st)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_GET = do_POST = do_PUT = do_DELETE = handle_any

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.srv.server_port
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def _token(self, body):
        self.token_polls += 1
        if self.token_polls < 2:
            return 428, None
        return 200, {"workspace_id": self.workspace, "runtime_token": "tok-" + self.workspace}

    def close(self):
        self.srv.shutdown()


class Base:
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(self.tmp.name, "home")
        os.makedirs(self.home)
        self.root = os.path.join(self.tmp.name, "proj", ".dira")
        os.makedirs(os.path.join(self.root, "tickets"))
        self.cron = os.path.join(self.tmp.name, "crontab")
        # remote.py 옆 dispatch.py가 진짜면 워커가 뜬다 - 엔진 사본 디렉터리에 부른 인자만 적는 가짜를 둔다
        self.engdir = os.path.join(self.tmp.name, "eng")
        os.makedirs(self.engdir)
        for f in ("remote.py", "migrate.py", "ontology_read.py", "graph.py"):
            shutil.copy(os.path.join(HERE, f), self.engdir)
        # 마이그레이션 게이트(P505)는 빈 항목 폴더로 통과시킨다 - 항목이 필요한 시험이 이 폴더를 채운다
        self.migdir = os.path.join(self.tmp.name, "mig")
        os.makedirs(self.migdir)
        self.dlog = os.path.join(self.tmp.name, "dispatch.log")
        with open(os.path.join(self.engdir, "dispatch.py"), "w") as f:
            f.write("import json, sys\nopen(%r, 'a').write(json.dumps(sys.argv[1:]) + '\\n')\n"
                    "print(json.dumps({'go': True, 'why': None}))\n" % self.dlog)
        self.fake = Fake()
        self.addCleanup(self.fake.close)
        self.addCleanup(self.tmp.cleanup)

    def run_remote(self, *args):
        env = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron, TICKET_LOCAL=getattr(self, "local", None) or os.path.join(self.home, ".config", "dira"),
                   DIRA_MIGRATIONS_DIR=self.migdir)  # slot_env가 local을 정했으면 슬롯 락이 거기 있다
        env.pop("TICKET_ONTOLOGY", None)

        env.pop("TICKET_ONTOLOGY", None)  # 실제 온톨로지를 건드리지 않는다
        return subprocess.run([sys.executable, os.path.join(self.engdir, "remote.py"), *args],
                              capture_output=True, text=True, env=env, timeout=30)

    def dispatched(self):
        try:
            return [json.loads(l) for l in open(self.dlog)]
        except OSError:
            return []

    def set_slots(self, n):
        path = os.path.join(self.root, "remote.json")
        cfg = json.load(open(path))
        json.dump(dict(cfg, slots=n), open(path, "w"))

    def connect(self):
        return self.run_remote("connect", self.fake.url, "--root", self.root)

    def cred(self, ws="ws1", root=None):
        key = hashlib.sha256(os.path.realpath(root or self.root).encode()).hexdigest()[:16]
        return os.path.join(self.home, ".config", "dira", "remote", ws, "roots", key, "root.json")

    def wsdir(self, ws="ws1"):
        return os.path.join(self.home, ".config", "dira", "remote", ws)

    def wscred(self, ws="ws1"):
        return os.path.join(self.wsdir(ws), "credentials.json")

    # P607-2: 여러 장이 쓰는 잡 도우미 - test_remote.py의 T에서 옮겼다
    def sync(self):
        stamp = os.path.join(os.path.dirname(self.cred()), "last-sync")
        if os.path.exists(stamp):
            os.utime(stamp, (1, 1))  # 10초 간격을 건너뛴다
        r = self.run_remote("sync", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r

    def setup_jobs(self, jobs, slots=0):  # 기본 0: P492 길(dispatch.py direct)을 본다
        eng = os.path.join(self.home, ".config", "dira", "bin", "engines")
        os.makedirs(eng, exist_ok=True)
        open(os.path.join(eng, "claude"), "w").write("#!/bin/sh\necho 1.0\n")  # 로그인 점검 통과
        os.chmod(os.path.join(eng, "claude"), 0o755)
        self.connect()  # 점검은 연결 때만 그 자리에서 돈다 - 도구를 먼저 둔다
        self.set_slots(slots)
        os.makedirs(os.path.join(self.root, "workers"), exist_ok=True)
        for w in ("w1", "w2"):
            open(os.path.join(self.root, "workers", w + ".sh"), "w").write("#!/bin/bash\n")
        self.fake.routes[("POST", "jobs/claim")] = lambda b: (200, {"jobs": jobs.pop(0) if jobs else []})
        self.fake.routes[("POST", "jobs/J1/status")] = (204, None)

    def job(self):
        return {"job_id": "J1", "title": "원고 쓰기", "persona": "writer", "priority": 2,
                "duedate": "2026-12-01", "body": "## Goal\n\n써라\n", "job_token": "SECRET-JT",
                "job_token_expires_at": "2027-01-01T00:00:00+00:00"}

    def tickets(self):
        return sorted(os.listdir(os.path.join(self.root, "tickets")))

    def wip_job(self, extra=""):
        self.setup_jobs([[self.job()]])
        self.fake.routes[("POST", "jobs/J1/events")] = (204, None)
        self.fake.routes[("POST", "jobs/J1/questions")] = (204, None)
        self.sync()
        tdir = os.path.join(self.root, "tickets")
        h = self.tickets()[0][:-3]
        p = os.path.join(tdir, h + ".wip.md")
        os.rename(os.path.join(tdir, h + ".md"), p)
        if extra:
            text = open(p).read()
            open(p, "w").write(text.replace("remote_job: J1", "remote_job: J1\n" + extra))
        return tdir, h, p


def main_parallel():
    """파일의 테스트를 하나씩 별도 프로세스로 동시에 돌린다(P643-6). 테스트마다 임시 홈 - 가짜 서버를
    따로 쓰지만 일부가 os.environ을 바꾸므로 스레드가 아니라 프로세스로 나눈다. 인자가 있으면 그것만 돈다.
    ponytail: 전부 동시에 띄운다. 파일의 테스트가 수십 개로 늘면 동시 수에 상한."""
    import __main__
    from concurrent.futures import ThreadPoolExecutor
    if len(sys.argv) > 1:
        unittest.main(module=__main__)
        return

    def ids(s):
        for t in s:
            yield from ids(t) if isinstance(t, unittest.TestSuite) else [t.id().split(".", 1)[1]]
    names = list(ids(unittest.defaultTestLoader.loadTestsFromModule(__main__)))

    def one(n):
        r = subprocess.run([sys.executable, __main__.__file__, n], capture_output=True, text=True, timeout=300)
        return n, r.returncode, r.stderr
    with ThreadPoolExecutor(max_workers=len(names)) as ex:
        res = list(ex.map(one, names))
    bad = [r for r in res if r[1]]
    for n, _, err in bad:
        print("FAIL", n, "\n", err, file=sys.stderr)
    print("Ran %d tests, %d failed" % (len(names), len(bad)))
    sys.exit(1 if bad else 0)
