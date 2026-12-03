#!/usr/bin/env python3
"""remote.py 테스트 - workspace (P607-2: test_remote.py를 나눈 장). 공용은 remote_fixture.py."""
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


class WorkspaceRuntime(Base, unittest.TestCase):
    """P491-1: 런타임은 (컴퓨터, 워크스페이스)마다 하나다."""

    def setUp(self):
        super().setUp()
        spec = importlib.util.spec_from_file_location("remote", os.path.join(HERE, "remote.py"))
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})

    def new_root(self, name):
        r = os.path.join(self.tmp.name, name, ".dira")
        os.makedirs(os.path.join(r, "tickets"))
        return r

    def conn(self, root, *extra):
        return self.run_remote("connect", self.fake.url, "--root", root, *extra)

    def calls(self, method, path):
        return [c for c in self.fake.calls if c[0] == method and c[1] == path]

    def test_second_root_reuses_token(self):
        b = self.new_root("proj2")
        self.assertEqual(self.conn(self.root).returncode, 0)
        r = self.conn(b)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(r.stdout.startswith("이미 연결된 워크스페이스 ws1에"), r.stdout)
        self.assertEqual(len(self.calls("POST", "device/code")), 1)
        self.assertEqual(os.listdir(self.wsdir()).count("credentials.json"), 1)
        reg = self.calls("POST", "runtimes")[-1]
        self.assertEqual([p["project"] for p in reg[2]["projects"]], ["proj", "proj2"])
        self.assertEqual(reg[2]["project"], "proj2")
        self.assertEqual(reg[3], "Bearer tok-ws1")

    def test_conflicts_and_choice(self):
        self.assertEqual(self.conn(self.root).returncode, 0)
        dup = self.new_root(os.path.join("x", "proj"))
        r = self.conn(dup)
        self.assertEqual(r.returncode, 2)
        self.assertIn("같은 이름의 프로젝트가 이 워크스페이스에 이미 연결돼 있습니다: " + os.path.realpath(self.root), r.stderr)
        self.assertFalse(os.path.exists(os.path.join(dup, "remote.json")))
        # 워크스페이스가 둘이면 --workspace 없이는 rc 2
        c = self.new_root("c")
        self.fake.workspace, self.fake.token_polls = "ws2", 0
        self.fake.routes[("POST", "runtimes")] = (200, {"runtime_id": "rt2"})
        self.assertEqual(self.conn(c, "--new").returncode, 0)
        d = self.new_root("d")
        r = self.conn(d)
        self.assertEqual(r.returncode, 2)
        self.assertIn("ws1", r.stderr)
        self.assertIn("ws2", r.stderr)
        self.assertEqual(len(self.calls("POST", "device/code")), 2)
        self.assertEqual(self.conn(d, "--workspace", "ws1").returncode, 0)
        self.assertEqual(json.load(open(os.path.join(d, "remote.json")))["workspace_id"], "ws1")

    def test_new_deletes_old_runtime_after_register(self):
        self.assertEqual(self.conn(self.root).returncode, 0)
        b = self.new_root("proj2")
        self.fake.token_polls = 0
        self.fake.routes[("POST", "runtimes")] = (200, {"runtime_id": "rt9"})
        self.assertEqual(self.conn(b, "--new").returncode, 0)
        dels = self.calls("DELETE", "runtimes/rt1")
        self.assertEqual(len(dels), 1)
        self.assertEqual(json.load(open(os.path.join(self.wsdir(), "runtime.json")))["runtime_id"], "rt9")
        self.assertEqual(json.load(open(os.path.join(self.root, "remote.json")))["runtime_id"], "rt9")
        self.assertEqual(len(self.calls("POST", "runtimes")), 2)
        self.assertLess(self.fake.calls.index(self.calls("POST", "runtimes")[-1]), self.fake.calls.index(dels[0]))

    def test_signal_and_per_root_calls(self):
        eng = os.path.join(self.home, ".config", "dira", "bin", "engines")
        os.makedirs(eng)
        open(os.path.join(eng, "claude"), "w").write("#!/bin/sh\necho 1.0\n")
        os.chmod(os.path.join(eng, "claude"), 0o755)
        b = self.new_root("pro j2")
        self.fake.routes[("POST", "jobs/claim")] = (200, {"jobs": []})
        self.assertEqual(self.conn(self.root).returncode, 0)
        self.assertEqual(self.conn(b).returncode, 0)
        err = os.path.join(os.path.dirname(self.cred(root=b)), "last-error")
        open(err, "w").write("boom\n" + "x" * 900)
        for r in (self.root, b):
            os.makedirs(os.path.join(r, "ontology", "objects", "t"))
            open(os.path.join(r, "ontology", "objects", "t", "o.md"), "w").write("a")
            self.assertEqual(self.run_remote("sync", "--root", r).returncode, 0)
        t = time.time() + 3600  # 느린 실행에서도 루트 sync 간격 안으로 고정한다
        for d, _, fs in os.walk(self.wsdir()):
            if "last-sync" in fs:
                os.utime(os.path.join(d, "last-sync"), (t, t))
        self.assertEqual(self.run_remote("sync-all").returncode, 0)
        hb = self.calls("POST", "runtimes/rt1/heartbeat")[-1][2]
        self.assertEqual(set(hb), {"tools", "projects", "reads", "read_names"})
        byname = {p["project"]: p for p in hb["projects"]}
        self.assertEqual(set(byname), {"proj", "pro j2"})
        self.assertNotIn("error", byname["proj"])
        self.assertTrue(byname["pro j2"]["error"].startswith("boom xxx"))
        self.assertLessEqual(len(byname["pro j2"]["error"]), 500)
        self.assertIn("workers", byname["proj"])
        import datetime
        for p in hb["projects"]:
            c = datetime.datetime.fromisoformat(p["next_claim_at"])
            self.assertIn(c.second, (0, 30))
            self.assertIsNotNone(c.utcoffset())
            self.assertLessEqual(abs(c.timestamp() - time.time()), 35)
        claims = [c[2]["project"] for c in self.calls("POST", "jobs/claim")]
        self.assertEqual(claims, ["proj", "pro j2"])
        paths = [c[1] for c in self.fake.calls]
        for p in ("proj", "pro%20j2"):
            for base in ("writes?runtime_id=rt1&project=", "answers?runtime_id=rt1&project="):
                self.assertIn(base + p, paths)

    def test_disconnect_last_root_releases_runtime(self):
        b = self.new_root("proj2")
        self.conn(self.root)
        self.conn(b)
        self.assertEqual(self.run_remote("disconnect", "--root", b).returncode, 0)
        self.assertEqual(self.calls("DELETE", "runtimes/rt1"), [])
        self.assertTrue(os.path.exists(self.cred()))
        self.assertTrue(os.path.exists(os.path.join(self.root, "remote.json")))
        self.assertEqual([p["project"] for p in self.m_list()], ["proj"])
        self.assertEqual(self.run_remote("disconnect", "--root", self.root).returncode, 0)
        self.assertEqual(len(self.calls("DELETE", "runtimes/rt1")), 1)
        self.assertFalse(os.path.exists(os.path.join(self.wsdir(), "runtime.json")))
        self.assertFalse(os.path.exists(self.wscred()))

    def m_list(self):
        with mock.patch.dict(os.environ, {"HOME": self.home}):
            return self.m.list_projects("ws1")

    # ---- P491-2: 컴퓨터 시계 ----

    def expire(self):
        """10초 신호 간격과 루트 sync 간격을 건너뛴다."""
        base = os.path.join(self.wsdir())
        p = os.path.join(base, "last-heartbeat")
        if os.path.exists(p):
            os.utime(p, (1, 1))
        for d, _, fs in os.walk(base):
            if "last-sync" in fs:
                os.utime(os.path.join(d, "last-sync"), (1, 1))

    def two_roots(self):
        eng = os.path.join(self.home, ".config", "dira", "bin", "engines")
        os.makedirs(eng)
        with open(os.path.join(eng, "claude"), "w") as f:
            f.write("#!/bin/sh\necho 1.0\n")
        os.chmod(os.path.join(eng, "claude"), 0o755)
        b = self.new_root("proj2")
        self.fake.routes[("POST", "jobs/claim")] = (200, {"jobs": []})
        self.assertEqual(self.conn(self.root).returncode, 0)
        self.assertEqual(self.conn(b).returncode, 0)
        for r in (self.root, b):  # 이 절의 테스트는 P492 길(워커 수가 상한)을 본다
            c = json.load(open(os.path.join(r, "remote.json")))
            json.dump(dict(c, slots=0), open(os.path.join(r, "remote.json"), "w"))
        return b

    def test_sync_all_one_heartbeat_with_both_projects(self):
        b = self.two_roots()
        n = len(self.calls("POST", "runtimes/rt1/heartbeat"))
        r = self.run_remote("sync-all")
        self.assertEqual(r.returncode, 0, r.stderr)
        hbs = self.calls("POST", "runtimes/rt1/heartbeat")
        self.assertEqual(len(hbs) - n, 1)
        self.assertEqual(sorted(p["project"] for p in hbs[-1][2]["projects"]), ["proj", "proj2"])
        self.assertEqual(len(self.calls("POST", "jobs/claim")), 2)
        stamp = os.path.join(self.wsdir(), "last-heartbeat")
        t = time.time() + 3600  # 시간에 기대지 않고 방금 보낸 것으로 고정한다
        os.utime(stamp, (t, t))
        self.run_remote("sync-all")  # 신호 간격 안 - 신호는 건너뛴다
        self.assertEqual(len(self.calls("POST", "runtimes/rt1/heartbeat")) - n, 1)

    def test_failing_root_gets_error_and_does_not_block_other(self):
        b = self.two_roots()
        self.run_remote("sync-all")
        shutil.rmtree(os.path.join(b, "tickets"))  # B의 sync가 예외를 낸다
        self.expire()
        self.run_remote("sync-all")
        err = os.path.join(os.path.dirname(self.cred(root=b)), "last-error")
        self.assertIn("FileNotFoundError", open(err).read())
        self.assertFalse(os.path.exists(os.path.join(os.path.dirname(self.cred()), "last-error")))
        claims = len(self.calls("POST", "jobs/claim"))
        self.assertEqual(claims, 3)  # A는 두 번, B는 첫 번만
        self.expire()
        self.run_remote("sync-all")
        by = {p["project"]: p for p in self.calls("POST", "runtimes/rt1/heartbeat")[-1][2]["projects"]}
        self.assertIn("error", by["proj2"])
        self.assertNotIn("error", by["proj"])
        os.makedirs(os.path.join(b, "tickets"))  # 고치면 error가 사라진다
        self.expire()
        self.run_remote("sync-all")
        self.assertFalse(os.path.exists(err))

    def test_child_timeout_kills_and_records(self):
        b = self.two_roots()
        self.fake.routes[("GET", "writes?runtime_id=rt1&project=proj2")] = lambda body: (time.sleep(15), (200, {"writes": []}))[1]
        self.expire()
        env = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron, DIRA_SYNC_TIMEOUT="1",
                   DIRA_READ_DEADLINE=str(time.time() + 3))  # 시계 위상과 무관하게 긴 대기를 고정한다
        t0 = time.time()
        subprocess.run([sys.executable, os.path.join(HERE, "remote.py"), "sync-all"], env=env,
                       capture_output=True, text=True, timeout=30)
        self.assertLess(time.time() - t0, 12)
        err = os.path.join(os.path.dirname(self.cred(root=b)), "last-error")
        self.assertEqual(open(err).read().strip(), "timeout")

    def test_tick_places_clock_once_and_last_disconnect_removes_it(self):
        self.assertEqual(self.conn(self.root).returncode, 0)
        sa = lambda: len([l for l in open(self.cron) if "sync-all" in l])
        self.assertEqual(sa(), 2)  # connect도 넣는다
        os.unlink(self.cron)
        for _ in range(2):
            self.assertEqual(self.run_remote("tick", "--root", self.root).returncode, 0)
        self.assertEqual(sa(), 2)
        self.assertIn('python3 "%s" sync-all' % os.path.join(self.engdir, "remote.py"), open(self.cron).read())
        self.assertEqual(self.run_remote("disconnect", "--root", self.root).returncode, 0)
        self.assertEqual(sa(), 0)

    def test_tick_without_clock_falls_back_to_sync_all(self):
        self.two_roots()
        n = len(self.calls("POST", "runtimes/rt1/heartbeat"))
        os.chmod(self.cron, 0o444)
        self.assertEqual(self.run_remote("tick", "--root", self.root).returncode, 0)  # 줄이 이미 있어 sync만
        self.assertEqual(len(self.calls("POST", "runtimes/rt1/heartbeat")) - n, 0)
        os.chmod(self.cron, 0o644)
        os.unlink(self.cron)
        os.mkdir(self.cron)  # 파일로 못 쓰니 줄을 못 넣는다
        self.expire()
        self.run_remote("tick", "--root", self.root)
        self.assertEqual(len(self.calls("POST", "runtimes/rt1/heartbeat")) - n, 1)

    # ---- 옛 배치 합치기 ----

    def legacy_root(self, name, rid, tok, age, p485=True):
        r = self.new_root(name)
        json.dump({"server": self.fake.url, "workspace_id": "ws1", "runtime_id": rid, "project": name},
                  open(os.path.join(r, "remote.json"), "w"))
        rd = os.path.join(self.wsdir(), "roots", hashlib.sha256(os.path.realpath(r).encode()).hexdigest()[:16])
        os.makedirs(rd)
        json.dump({"runtime_token": tok, "root": os.path.realpath(r)}, open(os.path.join(rd, "credentials.json"), "w"))
        open(os.path.join(rd, "last-sync"), "w").write("1")
        os.utime(os.path.join(rd, "last-sync"), (age, age))
        return r

    def merge(self):
        with mock.patch.dict(os.environ, {"HOME": self.home}):
            self.m.merge_all()

    def test_merge_p485_layout(self):
        a = self.legacy_root("pa", "rtA", "tok-A", 2000)
        b = self.legacy_root("pb", "rtB", "tok-B", 1000)
        self.fake.routes[("POST", "runtimes/rtA/heartbeat")] = (401, None)
        self.fake.routes[("POST", "runtimes/rtB/heartbeat")] = (200, {"ok": True})
        self.fake.routes[("DELETE", "runtimes/rtA")] = (204, None)
        self.merge()
        self.assertEqual(json.load(open(os.path.join(self.wsdir(), "runtime.json")))["runtime_id"], "rtB")
        self.assertEqual(json.load(open(self.wscred())), {"runtime_token": "tok-B"})
        dels = self.calls("DELETE", "runtimes/rtA")
        self.assertEqual(len(dels), 1)
        self.assertEqual(dels[0][3], "Bearer tok-A")
        for r in (a, b):
            self.assertEqual(json.load(open(os.path.join(r, "remote.json")))["runtime_id"], "rtB")
        self.assertEqual(sorted(p["project"] for p in self.m_list()), ["pa", "pb"])
        self.assertEqual(self.calls("DELETE", "runtimes/rtB"), [])
        n = len(self.fake.calls)
        self.merge()
        self.assertEqual(len(self.fake.calls), n)

    def test_merge_all_unauthorized_changes_nothing(self):
        self.legacy_root("pa", "rtA", "tok-A", 2000)
        self.fake.routes[("POST", "runtimes/rtA/heartbeat")] = (401, None)
        self.merge()
        self.assertFalse(os.path.exists(os.path.join(self.wsdir(), "runtime.json")))
        self.assertEqual(self.m_list(), [])

    def test_merge_pre_p485_layout(self):
        r = self.new_root("pa")
        json.dump({"server": self.fake.url, "workspace_id": "ws1", "runtime_id": "rt1", "project": "pa"},
                  open(os.path.join(r, "remote.json"), "w"))
        os.makedirs(self.wsdir())
        json.dump({"runtime_token": "tok-old", "root": os.path.realpath(r)}, open(self.wscred(), "w"))
        open(os.path.join(self.wsdir(), "manifest.json"), "w").write("{}")
        self.merge()
        self.assertEqual(json.load(open(os.path.join(self.wsdir(), "runtime.json")))["runtime_id"], "rt1")
        self.assertEqual(json.load(open(self.wscred())), {"runtime_token": "tok-old"})
        self.assertEqual([p["project"] for p in self.m_list()], ["pa"])
        self.assertTrue(os.path.exists(os.path.join(os.path.dirname(self.cred(root=r)), "manifest.json")))
        self.assertFalse(os.path.exists(os.path.join(self.wsdir(), "manifest.json")))


if __name__ == "__main__":
    unittest.main()
