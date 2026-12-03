#!/usr/bin/env python3
"""remote.py 테스트 - resident (P607-2: test_remote.py를 나눈 장). 공용은 remote_fixture.py."""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
import unittest
from unittest import mock

from remote_fixture import *  # noqa: F401,F403


class Resident(Base, unittest.TestCase):
    """P504-2: launchd 에이전트 설치-해제, 읽기 전용 상주 프로세스(remote.py reads)."""

    def setUp(self):
        super().setUp()
        self.q, self.enq, self.served, self.posted = [], {}, {}, {}
        self.procs = []
        self.addCleanup(self.stop_all)
        self.connect()
        ont = os.path.join(self.root, "ontology", "objects", "t")
        os.makedirs(ont)
        open(os.path.join(ont, "o1.md"), "w").write("---\nname: o1\ntype: t\n---\nbody\n")
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})

        def reads(_b):
            end = time.time() + 20
            while time.time() < end:
                if self.q:
                    it = self.q.pop(0)
                    self.served[it["read_id"]] = time.time()
                    return 200, {"reads": [it]}
                time.sleep(0.02)
            return 200, {"reads": []}
        self.fake.routes[("GET", "reads")] = reads

    def stop_all(self):
        for p in self.procs:
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(5)
                except subprocess.TimeoutExpired:
                    p.kill()

    def env(self, **kw):
        e = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron, **kw)
        e.pop("TICKET_ONTOLOGY", None)
        return e

    def start_reads(self, once=60):
        p = subprocess.Popen([sys.executable, os.path.join(self.engdir, "remote.py"), "reads"],
                             env=self.env(DIRA_READS_ONCE=str(once)), stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
        self.procs.append(p)
        return p

    def put(self, rid):
        self.fake.routes[("POST", "reads/" + rid)] = lambda b: (self.posted.__setitem__(rid, time.time()) or (200, {"ok": True}))
        self.enq[rid] = time.time()
        self.q.append({"read_id": rid, "op": "object", "args": {"name": "o1"}, "project": "proj"})

    def wait_for(self, cond, secs):
        end = time.time() + secs
        while time.time() < end and not cond():
            time.sleep(0.05)
        return cond()

    def lockdir(self):
        return os.path.join(self.home, ".config", "dira", "remote", ".read-ws1.lock")

    @unittest.skipUnless(sys.platform == "darwin", "launchd는 macOS만")
    def test_plist_install_and_remove(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        env = self.env(DIRA_LAUNCHD_DIR=d)
        run = lambda *a: subprocess.run([sys.executable, os.path.join(self.engdir, "remote.py"), *a],
                                        capture_output=True, text=True, env=env, timeout=30)
        self.assertEqual(run("tick", "--root", self.root).returncode, 0)
        import plistlib
        path = os.path.join(d, "dev.dira.remote-reads.plist")
        pl = plistlib.load(open(path, "rb"))
        self.assertEqual(pl["ProgramArguments"][-1], "reads")
        self.assertIs(pl["KeepAlive"], True)
        self.assertEqual(run("disconnect", "--root", self.root).returncode, 0)
        self.assertFalse(os.path.exists(path))

    def test_receives_within_1s_at_any_offset(self):
        self.start_reads(60)
        time.sleep(2)
        for off in (0, 7, 9):  # 시계 경계(0초 - 30초)와 무관해야 한다
            time.sleep(off)
            rid = "a%d" % off
            self.put(rid)
            self.assertTrue(self.wait_for(lambda: rid in self.posted, 5), rid)
            self.assertLess(self.served[rid] - self.enq[rid], 1)

    def test_second_read_not_blocked_by_slow_first(self):
        with open(os.path.join(self.engdir, "ontology_read.py"), "a") as f:
            f.write("\n_run = run\n\n\ndef run(root, op, args):\n    import time\n    time.sleep(8)\n    return _run(root, op, args)\n")
        self.start_reads(60)
        time.sleep(2)
        self.put("s1")
        time.sleep(1)
        self.put("s2")
        self.assertTrue(self.wait_for(lambda: "s2" in self.served, 10))
        self.assertLess(self.served["s2"] - self.enq["s2"], 3)  # s1을 기다렸다면 8초 가까이. 부하에서 1초는 흔들린다
        self.assertTrue(self.wait_for(lambda: "s1" in self.posted and "s2" in self.posted, 20))

    def test_sync_all_skips_long_wait_while_resident(self):
        rp = self.start_reads(60)
        time.sleep(2)
        run = lambda: subprocess.run([sys.executable, os.path.join(self.engdir, "remote.py"), "sync-all"],
                                     capture_output=True, text=True, timeout=60,
                                     env=self.env(DIRA_READ_DEADLINE=str(time.time() + 14)))
        t0 = time.time()
        r = run()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(time.time() - t0, 10)  # 긴 대기가 없다
        self.assertTrue([c for c in self.fake.calls if c[1] == "runtimes/rt1/heartbeat"])
        rp.terminate()
        rp.wait(5)
        self.assertFalse(os.path.exists(self.lockdir()))
        for ws_dir in os.listdir(os.path.join(self.home, ".config", "dira", "remote")):
            lk = os.path.join(self.home, ".config", "dira", "remote", ws_dir, "last-heartbeat")
            if os.path.exists(lk):
                os.utime(lk, (1, 1))  # 신호 간격을 비운다
        t0 = time.time()
        r = run()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertGreater(time.time() - t0, 10)  # 죽은 뒤에는 P500처럼 마감까지 기다린다

    def test_second_reads_exits_immediately(self):
        self.start_reads(60)
        time.sleep(1.5)
        py = [sys.executable, os.path.join(self.engdir, "remote.py")]
        t0 = time.time()
        subprocess.run(py + ["notoken", "/nonexistent"], env=self.env(), capture_output=True, timeout=30)
        base = time.time() - t0  # 파이썬 기동 시간. 부하가 큰 컴퓨터에서 절대값 1초는 흔들린다
        t0 = time.time()
        r = subprocess.run(py + ["reads"], env=self.env(), capture_output=True, timeout=30)
        self.assertEqual(r.returncode, 0)
        self.assertLess(time.time() - t0, base * 2 + 1)

    def test_code_change_exits_and_frees_lock(self):
        p = self.start_reads(60)
        self.assertTrue(self.wait_for(lambda: os.path.isdir(self.lockdir()), 20))
        os.utime(os.path.join(self.engdir, "remote.py"), (time.time() + 5, time.time() + 5))
        self.assertEqual(p.wait(30), 0)  # 부하에서 5초는 흔들린다
        self.assertFalse(os.path.exists(self.lockdir()))

class Gap(Base, unittest.TestCase):
    """P500-1: 읽기 락 분리 - 긴 대기 즉시 시작 - 깨우기 스레드 - 함께 답하기."""

    def spawn(self, secs):
        env = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron,
                   DIRA_READ_DEADLINE=str(time.time() + secs))
        env.pop("TICKET_ONTOLOGY", None)
        p = subprocess.Popen([sys.executable, os.path.join(self.engdir, "remote.py"), "sync-all"],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        self.addCleanup(lambda: (p.kill(), p.wait(), time.sleep(1)))
        return p

    def beats(self):
        return [t for t, c in self.stamped if c[1] == "runtimes/rt1/heartbeat"]

    def test_slow_root_sync_does_not_delay_reads_or_hold_lock(self):
        self.setup_jobs([])
        self.stamped = []
        self.reads_at = []
        self.claims = 0

        def claim(_b):
            self.claims += 1
            if self.claims == 1:
                time.sleep(10)  # 루트 sync가 10초 걸린다
            return 200, {"jobs": []}
        self.fake.routes[("POST", "jobs/claim")] = claim
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = lambda b: (self.stamped.append((time.time(), ("POST", "runtimes/rt1/heartbeat"))) or (200, {"ok": True}))
        self.fake.routes[("GET", "reads")] = lambda b: (self.reads_at.append(time.time()) or (200, {"reads": []}))
        p = self.spawn(18)
        lock = os.path.join(self.home, ".config", "dira", "remote", ".sync-all.lock")
        end = time.time() + 12
        while not self.reads_at and time.time() < end:
            time.sleep(0.1)
        self.assertTrue(self.reads_at, "읽기 요청이 안 왔다")
        self.assertLess(self.reads_at[0] - self.beats()[0], 5)  # 루트 sync 10초와 무관하게 신호 뒤 5초 안(막혔다면 10초 이상). 부하에서 2초는 흔들린다
        while os.path.isdir(lock) and time.time() < end + 8:
            time.sleep(0.1)
        self.assertFalse(os.path.isdir(lock))
        self.assertIsNone(p.poll(), "sync-all이 긴 대기보다 먼저 끝났다")  # 락은 풀렸는데 프로세스는 읽는 중이다
        n = len(self.beats())
        os.utime(os.path.join(self.wsdir(), "last-heartbeat"), (1, 1))
        r = self.run_remote("sync-all")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(len(self.beats()), n + 1)  # 두 번째 sync-all이 신호를 보냈다

    def test_read_deadline_is_boundary_minus_1(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("remote_d", os.path.join(self.engdir, "remote.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        self.assertEqual(m.READ_MARGIN, 1)
        os.environ.pop("DIRA_READ_DEADLINE", None)
        with mock.patch.object(m.time, "time", return_value=1000.5):
            self.assertEqual(m.read_deadline(), 1019)
        with mock.patch.object(m.time, "time", return_value=1019.5):  # 이미 마감 안쪽 1초 - 다음 경계로 넘어가지 않는다
            self.assertEqual(m.read_deadline(), 1019)

    def test_wake_sync_does_not_block_next_read(self):
        self.setup_jobs([])
        self.claims = 0
        self.wake_at = None
        self.reads_at = []

        def claim(_b):
            self.claims += 1
            if self.claims > 1:
                time.sleep(5)  # 깨우기 sync가 5초 걸린다
            return 200, {"jobs": []}

        def reads(_b):
            now = time.time()
            self.reads_at.append(now)
            if self.wake_at is None and self.claims >= 1:  # 루트 sync가 한 번 끝난 뒤에만 깨운다
                self.wake_at = now
                return 200, {"reads": [], "wake": [{"project": "proj", "kinds": ["jobs"]}]}
            return 200, {"reads": []}
        self.fake.routes[("POST", "jobs/claim")] = claim
        self.fake.routes[("GET", "reads")] = reads
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})
        p = self.spawn(14)
        end = time.time() + 12
        while time.time() < end and not (self.wake_at and [t for t in self.reads_at if t > self.wake_at]):
            time.sleep(0.1)
        self.assertIsNotNone(self.wake_at)
        nxt = [t for t in self.reads_at if t > self.wake_at]
        self.assertTrue(nxt, "다음 읽기 요청이 안 왔다")
        self.assertLess(nxt[0] - self.wake_at, 3)  # 막혔다면 5초 이상. 부하에서 1초는 흔들린다

    def test_four_reads_answered_together(self):
        self.setup_jobs([])
        import importlib.util
        spec = importlib.util.spec_from_file_location("remote_p", os.path.join(self.engdir, "remote.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        ids = ["r1", "r2", "r3", "r4"]
        self.posted = {}
        served = []

        def reads(_b):
            if served:
                return 200, {"reads": []}
            served.append(time.time())
            return 200, {"reads": [{"read_id": i, "op": "object", "args": {}, "project": "proj"} for i in ids]}
        self.fake.routes[("GET", "reads")] = reads
        for i in ids:
            self.fake.routes[("POST", "reads/" + i)] = \
                (lambda rid: lambda b: (self.posted.__setitem__(rid, time.time()) or (200, {"ok": True})))(i)
        old = os.environ.get("HOME")
        os.environ["HOME"] = self.home
        try:
            m.answer_read = lambda it, projs: (time.sleep(1), {"result": {}})[1]  # 항목마다 1초
            m.read_loop("ws1", m.load_runtime("ws1"), m.load_token("ws1"), time.time() + 6)
        finally:
            os.environ["HOME"] = old
        self.assertEqual(sorted(self.posted), ids)
        self.assertLess(max(self.posted.values()) - served[0], 2)


if __name__ == "__main__":
    unittest.main()
