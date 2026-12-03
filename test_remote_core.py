#!/usr/bin/env python3
"""remote.py 테스트 - core (P607-2: test_remote.py를 나눈 장). 공용은 remote_fixture.py."""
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


class T(Base, unittest.TestCase):
    def test_sync_without_config_is_noop(self):
        r = self.run_remote("sync", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.fake.calls, [])

    def test_connect(self):
        r = self.connect()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("ABCD-1234", r.stdout)
        cfg = json.load(open(os.path.join(self.root, "remote.json")))
        self.assertEqual(cfg, {"server": self.fake.url, "workspace_id": "ws1",
                               "runtime_id": "rt1", "project": "proj", "slots": 2})
        self.assertEqual(stat.S_IMODE(os.stat(self.wscred()).st_mode), 0o600)
        self.assertEqual(json.load(open(self.wscred())), {"runtime_token": "tok-ws1"})
        self.assertEqual(json.load(open(os.path.join(self.wsdir(), "runtime.json"))),
                         {"server": self.fake.url, "runtime_id": "rt1"})
        self.assertEqual(json.load(open(self.cred())),
                         {"queue_root": os.path.realpath(self.root), "project": "proj"})
        self.assertFalse(os.path.exists(os.path.join(os.path.dirname(self.cred()), "credentials.json")))
        self.assertNotIn("tok-ws1", open(os.path.join(self.root, "remote.json")).read())
        self.assertTrue(os.access(os.path.join(self.root, "workers", "w1.sh"), os.X_OK))
        lines = [l for l in open(self.cron) if l.strip()]
        self.assertEqual(len([l for l in lines if "sync-all" in l]), 2)  # 컴퓨터 시계 두 줄
        self.assertEqual(len(lines) - 2, 2)  # 워커 줄
        reg = [c for c in self.fake.calls if c[1] == "runtimes"][0]
        self.assertEqual(reg[3], "Bearer tok-ws1")

    def test_connect_keeps_existing_worker(self):
        os.makedirs(os.path.join(self.root, "workers"))
        open(os.path.join(self.root, "workers", "w9.sh"), "w").write("#!/bin/bash\n")
        self.assertEqual(self.connect().returncode, 0)
        self.assertFalse(os.path.exists(os.path.join(self.root, "workers", "w1.sh")))
        self.assertNotIn("w1.sh", open(self.cron).read())  # 워커 줄은 없고 시계 줄만 있다

    def test_reconnect_same_workspace_does_not_duplicate_cron(self):
        self.connect()
        self.fake.token_polls = 0
        self.assertEqual(self.connect().returncode, 0)
        self.assertEqual(len([l for l in open(self.cron) if l.strip()]), 4)  # 시계 2 + 워커 2, 늘지 않는다

    def test_other_workspace_rejected(self):
        self.connect()
        self.fake.workspace, self.fake.token_polls = "ws2", 0
        r = self.run_remote("connect", self.fake.url, "--root", self.root, "--new")
        self.assertEqual(r.returncode, 2)
        self.assertIn("이 프로젝트는 이미 다른 워크스페이스에 연결돼 있습니다", r.stderr)
        self.assertEqual(json.load(open(os.path.join(self.root, "remote.json")))["workspace_id"], "ws1")
        self.assertFalse(os.path.exists(self.cred("ws2")))

    def test_disconnect(self):
        self.connect()
        r = self.run_remote("disconnect", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(("DELETE", "runtimes/rt1", None, "Bearer tok-ws1"), self.fake.calls)
        self.assertFalse(os.path.exists(os.path.join(self.root, "remote.json")))
        self.assertFalse(os.path.exists(self.cred()))
        self.assertFalse(os.path.exists(self.wscred()))

    def second_root(self):
        r2 = os.path.join(self.tmp.name, "proj2", ".dira")
        os.makedirs(os.path.join(r2, "tickets"))
        return r2

    def test_device_code_body(self):
        self.connect()
        body = [c for c in self.fake.calls if c[1] == "device/code"][0][2]
        self.assertEqual(set(body), {"machine_name", "project", "queue_root", "tools"})
        self.assertEqual(body["project"], "proj")
        self.assertEqual(body["queue_root"], os.path.realpath(self.root))
        self.assertEqual(body["tools"], [])

    def test_two_roots_same_workspace_isolated(self):
        r2 = self.second_root()
        self.connect()
        r = self.run_remote("connect", self.fake.url, "--root", r2)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotEqual(self.cred(), self.cred(root=r2))
        stamp1 = os.path.join(os.path.dirname(self.cred()), "last-sync")
        self.run_remote("sync", "--root", self.root)
        self.assertTrue(os.path.exists(stamp1))
        self.assertFalse(os.path.exists(os.path.join(os.path.dirname(self.cred(root=r2)), "last-sync")))
        self.assertTrue(self.run_remote("sync", "--root", r2).returncode == 0)
        self.assertTrue(os.path.exists(os.path.join(os.path.dirname(self.cred(root=r2)), "last-sync")))
        self.assertEqual(self.run_remote("disconnect", "--root", r2).returncode, 0)
        self.assertFalse(os.path.exists(os.path.dirname(self.cred(root=r2))))
        self.assertTrue(os.path.exists(self.cred()))
        self.assertTrue(os.path.exists(os.path.join(self.wsdir(), "health.json")))

    def test_sync_interval_and_lock(self):
        self.connect()
        stamp = os.path.join(os.path.dirname(self.cred()), "last-sync")
        r = self.run_remote("sync", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        first = os.stat(stamp).st_mtime
        time.sleep(0.05)
        self.run_remote("sync", "--root", self.root)  # 10초 안 -> 빠진다
        self.assertEqual(os.stat(stamp).st_mtime, first)
        os.utime(stamp, (first - 60, first - 60))  # 간격을 지난 것처럼
        old = os.stat(stamp).st_mtime
        os.mkdir(os.path.join(self.root, ".remote-sync.lock"))
        self.run_remote("sync", "--root", self.root)  # 락 -> 빠진다
        self.assertEqual(os.stat(stamp).st_mtime, old)
        os.rmdir(os.path.join(self.root, ".remote-sync.lock"))
        self.run_remote("sync", "--root", self.root)
        self.assertGreater(os.stat(stamp).st_mtime, old)
        self.assertFalse(os.path.exists(os.path.join(self.root, ".remote-sync.lock")))

    def test_unauthorized_stops_sync(self):
        self.connect()
        import importlib.util
        spec = importlib.util.spec_from_file_location("remote", os.path.join(HERE, "remote.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        self.fake.routes[("GET", "ping")] = (401, None)
        with self.assertRaises(m.Unauthorized):
            m.http(self.fake.url, "GET", "ping", token="bad")

    # ---- P478-3: 작업 잡기-상태 보고-작업 토큰 ----

    def statuses(self, job="J1"):
        return [c[2]["state"] for c in self.fake.calls if c[1] == "jobs/%s/status" % job]

    ITEM = ('import os\nID = "0001-touch"; DESC = "d"; DESC_EN = "e"; SCOPE = "project"; REVERSIBLE = True\n'
            'def targets(ctx): return [os.path.join(ctx.root, "m.txt")]\n'
            'def apply(ctx):\n    if os.path.exists(os.path.join(ctx.root, "FAIL")): raise RuntimeError("boom")\n'
            '    open(targets(ctx)[0], "w").write("x")\n'
            'def verify(ctx): assert os.path.exists(targets(ctx)[0])\n')

    def claims(self):
        return [c for c in self.fake.calls if c[1] == "jobs/claim"]

    def test_claim_applies_pending_migration_first(self):
        open(os.path.join(self.migdir, "0001_touch.py"), "w").write(self.ITEM)
        self.setup_jobs([[self.job()]])
        r = self.sync()
        self.assertTrue(os.path.exists(os.path.join(self.root, "m.txt")), r.stdout)
        self.assertEqual(len(self.claims()), 1)
        self.assertNotIn("claim-skip migration", r.stdout)

    def test_claim_skipped_when_migration_apply_fails(self):
        open(os.path.join(self.migdir, "0001_touch.py"), "w").write(self.ITEM)
        open(os.path.join(self.root, "FAIL"), "w").close()
        self.setup_jobs([[self.job()]])
        r = self.sync()
        self.assertEqual(self.claims(), [])
        self.assertIn("claim-skip migration 마이그레이션 미적용 0001-touch", r.stdout)
        self.assertEqual(self.tickets(), [])

    def test_failed_migration_not_retried_headless(self):
        open(os.path.join(self.migdir, "0001_touch.py"), "w").write(self.ITEM)
        open(os.path.join(self.root, "FAIL"), "w").close()
        mig = os.path.join(self.engdir, "migrate.py")
        env = dict(os.environ, TICKET_LOCAL=os.path.join(self.home, ".config", "dira"), DIRA_MIGRATIONS_DIR=self.migdir)
        run = lambda *a: subprocess.run([sys.executable, mig, *a], capture_output=True, text=True, env=env)
        self.assertEqual(run("apply", "--root", self.root).returncode, 1)
        mdir = os.path.join(self.root, "migrations")
        starts = lambda: open(os.path.join(mdir, "migrate.log")).read().count("START")
        backups = lambda: sum(len(d) for _, d, _ in os.walk(os.path.join(mdir, "backup")))
        n, b = starts(), backups()
        spec = importlib.util.spec_from_file_location("remote_t", os.path.join(self.engdir, "remote.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        old = dict(os.environ)
        os.environ.update(env)
        try:
            for _ in range(2):
                self.assertIn("마이그레이션 미적용 0001-touch", mod.migration_block(self.root))
        finally:
            os.environ.clear(); os.environ.update(old)
        self.assertEqual((starts(), backups()), (n, b))
        self.assertEqual(run("apply", "--root", self.root).returncode, 1)  # 직접 부르면 다시 돈다
        self.assertEqual(starts(), n + 1)

    def test_claim_skipped_when_migrate_broken(self):
        self.setup_jobs([[self.job()]])
        open(os.path.join(self.engdir, "migrate.py"), "w").write("raise SystemExit(2)\n")
        r = self.sync()
        self.assertEqual(self.claims(), [])
        self.assertIn("claim-skip migration 마이그레이션 게이트 실패", r.stdout)

    def test_claim_creates_ticket_once_with_token_file(self):
        self.setup_jobs([[self.job()], [self.job()]])
        self.sync()
        self.sync()  # 같은 job_id 를 다시 줘도 둘이 되지 않는다
        names = self.tickets()
        self.assertEqual(len(names), 1, names)
        h = names[0][:-3]
        self.assertRegex(h, r"^[0-9a-f]{8}$")
        text = open(os.path.join(self.root, "tickets", names[0])).read()
        for want in ("ticket: " + h, "kind: work", "persona: writer", "remote_job: J1", "duedate: 2026-12-01"):
            self.assertIn(want, text)
        self.assertIn("## Goal\n\n써라", text)
        self.assertNotIn("SECRET-JT", text)
        tok = os.path.join(self.home, ".config", "dira", "run", "remote-jobs", h + ".json")
        self.assertEqual(stat.S_IMODE(os.stat(tok).st_mode), 0o600)
        self.assertEqual(json.load(open(tok))["job_token"], "SECRET-JT")
        claim = [c for c in self.fake.calls if c[1] == "jobs/claim"][0]
        self.assertEqual(claim[2]["max"], 2)

    def two_jobs(self):
        return [dict(self.job(), job_id="J1"), dict(self.job(), job_id="J2")]

    def test_claimed_jobs_dispatch_direct_on_distinct_workers(self):
        self.setup_jobs([self.two_jobs()])
        self.sync()
        hs = [n[:-3] for n in self.tickets()]
        calls = self.dispatched()
        self.assertEqual(len(calls), 2, calls)
        for c in calls:
            self.assertEqual(c[:2], ["run", self.root])
            self.assertEqual(c[c.index("--reason") + 1], "direct")
        self.assertEqual(sorted(c[c.index("--hash") + 1] for c in calls), sorted(hs))
        self.assertEqual(sorted(c[c.index("--worker") + 1] for c in calls), ["w1", "w2"])

    # ---- P499-2: 원격 슬롯 ----

    def slot_env(self):
        """슬롯 락이 TICKET_LOCAL 아래로 가고, 기준 워커 w1.sh는 부른 인자와 TICKET_NAME을 적는 가짜가 된다."""
        self.local = os.path.join(self.tmp.name, "local")
        os.makedirs(os.path.join(self.local, "run"))
        self.llog = os.path.join(self.tmp.name, "launch.log")
        with open(os.path.join(self.root, "workers", "w1.sh"), "w") as f:
            f.write('#!/bin/bash\necho "$TICKET_NAME $*" >> %s\n' % self.llog)
        patcher = mock.patch.dict(os.environ, {"TICKET_LOCAL": self.local})
        patcher.start()
        self.addCleanup(patcher.stop)

    def lock_slot(self, n, pid):
        rm = importlib.util.spec_from_file_location("remote_mod", os.path.join(HERE, "remote.py"))
        mod = importlib.util.module_from_spec(rm)
        rm.loader.exec_module(mod)
        d = mod.slot_lock(self.root, n)
        os.makedirs(d)
        open(os.path.join(d, "pid"), "w").write(str(pid))

    def launched_lines(self):
        for _ in range(50):
            try:
                lines = open(self.llog).read().splitlines()
                if lines:
                    time.sleep(0.2)
                    return sorted(open(self.llog).read().splitlines())
            except OSError:
                pass
            time.sleep(0.1)
        return []

    def claim_max(self):
        return [c[2]["max"] for c in self.fake.calls if c[1] == "jobs/claim"]

    def test_slots_claim_max_and_launch_ignore_busy_workers(self):
        self.setup_jobs([self.two_jobs()], slots=2)
        self.slot_env()
        for n in (1, 2):  # 워커 락 대신 .wip 둘 - free_workers 는 0
            open(os.path.join(self.root, "tickets", "0000000%d.wip.md" % n), "w").write("x")
        r = self.sync()
        self.assertEqual(self.claim_max(), [2])
        hs = sorted(n[:-3] for n in self.tickets() if not n.endswith(".wip.md"))
        got = sorted(l.split()[2:] for l in r.stdout.splitlines() if l.startswith("REMOTE launch "))
        self.assertEqual(sorted(g[0] for g in got), hs)
        self.assertEqual(sorted(g[1] for g in got), ["remote1", "remote2"])
        self.assertEqual(self.dispatched(), [])
        lines = self.launched_lines()
        self.assertEqual(len(lines), 2, lines)
        self.assertEqual(sorted(l.split()[0] for l in lines), ["remote1", "remote2"])
        self.assertTrue(all(l.split()[1] == "remote" for l in lines))

    def test_live_slot_lock_lowers_max_and_remote_slots(self):
        self.setup_jobs([[self.job()]], slots=2)
        self.slot_env()
        self.lock_slot(1, os.getpid())
        r = self.sync()
        self.assertEqual(self.claim_max(), [1])
        self.assertIn("launch", r.stdout)
        self.assertIn("remote2", r.stdout)
        self.assertNotIn("remote1", r.stdout)
        body = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
            "rm2", os.path.join(HERE, "remote.py")))
        body.__spec__.loader.exec_module(body)
        self.assertEqual(len(body.free_slots(self.root)[1]), 1)

    def test_heartbeat_carries_remote_slots(self):
        self.setup_jobs([], slots=2)
        self.slot_env()
        self.lock_slot(1, os.getpid())
        mod = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
            "rm3", os.path.join(HERE, "remote.py")))
        mod.__spec__.loader.exec_module(mod)
        with mock.patch.object(mod, "tools_payload", return_value=[]), \
                mock.patch.object(mod, "refresh_health", return_value={}):
            body = mod.signal_body("ws1", [{"project": "proj", "queue_root": self.root}])
        self.assertEqual(body["projects"][0]["remote_slots"], 1)
        self.set_slots(0)
        with mock.patch.object(mod, "tools_payload", return_value=[]), \
                mock.patch.object(mod, "refresh_health", return_value={}):
            body = mod.signal_body("ws1", [{"project": "proj", "queue_root": self.root}])
        self.assertNotIn("remote_slots", body["projects"][0])

    def test_slots_zero_is_p492(self):
        self.setup_jobs([self.two_jobs()], slots=0)
        self.slot_env()
        r = self.sync()
        self.assertEqual(self.claim_max(), [2])  # free_workers
        self.assertEqual(len(self.dispatched()), 2)
        self.assertNotIn("launch", r.stdout)

    def test_answered_open_remote_ticket_launches_same_sync(self):
        self.setup_jobs([[]], slots=2)
        self.slot_env()
        h = "abcdef01"
        open(os.path.join(self.root, "tickets", h + ".md"), "w").write(
            "---\nticket: %s\nkind: work\nremote_job: J9\nawaiting: q1\n---\n\n본문\n" % h)
        self.fake.routes[("GET", "answers?runtime_id=rt1&project=proj")] = (200, {"answers": [
            {"job_id": "J9", "stem": "q1", "markdown": "응"}]})
        r = self.sync()
        self.assertIn("REMOTE launch %s remote1" % h, r.stdout)
        self.assertTrue(os.path.exists(os.path.join(self.root, "tickets", "q1.done.md")))

    def test_launch_failure_without_base_worker_does_not_raise(self):
        self.setup_jobs([[self.job()]], slots=2)
        self.slot_env()
        os.unlink(os.path.join(self.root, "workers", "w1.sh"))
        os.unlink(os.path.join(self.root, "workers", "w2.sh"))
        r = self.sync()
        self.assertIn("기준 워커 없음", r.stdout)
        self.assertEqual(len(self.tickets()), 1)

    def test_no_new_job_no_dispatch(self):
        self.setup_jobs([[], [self.job()], [self.job()]])
        self.sync()
        self.assertEqual(self.dispatched(), [])
        self.sync()
        self.assertEqual(len(self.dispatched()), 1)
        self.sync()  # 이미 있는 job_id
        self.assertEqual(len(self.dispatched()), 1)

    def test_missing_dispatch_py_still_creates_ticket(self):
        self.setup_jobs([[self.job()]])
        os.unlink(os.path.join(self.engdir, "dispatch.py"))
        r = self.sync()
        self.assertEqual(len(self.tickets()), 1)
        self.assertIn("REMOTE dispatch-missing", r.stdout)

    def test_not_candidate_skips_hash_other_failure_tries_next_worker(self):
        self.setup_jobs([self.two_jobs()])
        with open(os.path.join(self.engdir, "dispatch.py"), "w") as f:
            f.write("import json, sys\nopen(%r, 'a').write(json.dumps(sys.argv[1:]) + '\\n')\n"
                    "print(json.dumps({'go': False, 'why': '워커가 바쁘다'}))\nsys.exit(1)\n" % self.dlog)
        self.sync()
        ws = [c[c.index("--worker") + 1] for c in self.dispatched()]
        self.assertEqual(ws, ["w1", "w2"])  # 첫 해시가 w1 w2 를 다 써서 둘째는 워커가 없다

    def test_status_transitions_reported_once_and_token_removed(self):
        self.setup_jobs([[self.job()]])
        self.sync()
        tdir = os.path.join(self.root, "tickets")
        h = self.tickets()[0][:-3]
        tok = os.path.join(self.home, ".config", "dira", "run", "remote-jobs", h + ".json")
        self.sync()
        self.assertEqual(self.statuses(), [])  # 아직 아무도 안 잡았다
        os.rename(os.path.join(tdir, h + ".md"), os.path.join(tdir, h + ".wip.md"))
        self.sync()
        self.sync()
        self.assertEqual(self.statuses(), ["running"])
        self.assertTrue(os.path.exists(tok))
        os.rename(os.path.join(tdir, h + ".wip.md"), os.path.join(tdir, h + ".done.md"))
        self.sync()
        self.sync()
        self.assertEqual(self.statuses(), ["running", "done"])
        self.assertFalse(os.path.exists(tok))
        last = [c for c in self.fake.calls if c[1] == "jobs/J1/status"][-1][2]
        self.assertEqual(last["hash"], h)
        self.assertIn("at", last)

    def test_block_then_awaiting_keeps_token_until_done(self):
        self.setup_jobs([[self.job()]])
        self.fake.routes[("POST", "jobs/J1/questions")] = (204, None)
        self.sync()
        tdir = os.path.join(self.root, "tickets")
        h = self.tickets()[0][:-3]
        p = os.path.join(tdir, h + ".wip.md")
        os.rename(os.path.join(tdir, h + ".md"), p)
        tok = os.path.join(self.home, ".config", "dira", "run", "remote-jobs", h + ".json")
        open(p, "a").write("\n## 블록\n막힘\n")
        self.sync()
        self.assertEqual(self.statuses(), ["running"])  # 블록만 있는 .wip 은 running
        text = open(p).read()
        open(p, "w").write(text.replace("remote_job: J1", "remote_job: J1\nawaiting: abcd1234") + "\n## 질문 1\n\n어느 쪽?\n")
        self.sync()
        self.assertEqual(self.statuses(), ["running", "awaiting"])
        self.assertEqual([c[1] for c in self.fake.calls].count("jobs/J1/questions"), 1)
        self.assertTrue(os.path.exists(tok))
        open(os.path.join(tdir, "abcd1234.done.md"), "w").write("x")
        self.sync()
        self.assertEqual(self.statuses(), ["running", "awaiting", "running"])
        self.assertTrue(os.path.exists(tok))
        os.rename(p, os.path.join(tdir, h + ".done.md"))
        self.sync()
        self.assertEqual(self.statuses(), ["running", "awaiting", "running", "done"])
        self.assertFalse(os.path.exists(tok))

    def test_notoken_closes_ticket_and_reports_failed_with_reason(self):
        self.setup_jobs([[self.job()]])
        self.sync()
        tdir = os.path.join(self.root, "tickets")
        h = self.tickets()[0][:-3]
        p = os.path.join(tdir, h + ".wip.md")
        os.rename(os.path.join(tdir, h + ".md"), p)
        text = open(p).read()
        open(p, "w").write(text.replace("remote_job: J1", "remote_job: J1\npid: 1\nsession_id: s\nowner: o\ninbox: i\nassigned_at: a"))
        r = subprocess.run([sys.executable, os.path.join(HERE, "remote.py"), "notoken", p], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertFalse(os.path.exists(p))
        done = open(os.path.join(tdir, h + ".done.md")).read()
        self.assertIn("remote_failed: no-token", done)
        for k in ("pid:", "session_id:", "owner:", "inbox:", "assigned_at:"):
            self.assertNotIn(k, done)
        self.assertEqual(done.count("## 결과"), 1)
        self.assertIn("작업 토큰 파일이 없어", done)
        self.sync()
        last = [c for c in self.fake.calls if c[1] == "jobs/J1/status"][-1][2]
        self.assertEqual((last["state"], last["reason"]), ("failed", "no-token"))
        r = subprocess.run([sys.executable, os.path.join(HERE, "remote.py"), "notoken", p], capture_output=True, text=True)
        self.assertEqual(r.returncode, 1)

    def test_410_marks_revoked_and_stops(self):
        self.setup_jobs([[self.job()]])
        self.sync()
        tdir = os.path.join(self.root, "tickets")
        h = self.tickets()[0][:-3]
        os.rename(os.path.join(tdir, h + ".md"), os.path.join(tdir, h + ".wip.md"))
        self.fake.routes[("POST", "jobs/J1/status")] = (410, None)
        self.sync()
        text = open(os.path.join(tdir, h + ".wip.md")).read()
        self.assertIn("remote_revoked: true", text)
        self.assertNotIn("## 블록", text)
        self.sync()
        os.rename(os.path.join(tdir, h + ".wip.md"), os.path.join(tdir, h + ".done.md"))
        self.sync()
        self.assertEqual(len(self.statuses()), 1)

    # ---- P478-5: 진행 기록-질문-답 ----

    def events(self):
        return [e for c in self.fake.calls if c[1] == "jobs/J1/events" for e in c[2]["events"]]

    def test_events_from_session_log(self):
        tdir, h, p = self.wip_job()
        logs = os.path.join(self.root, "workers", "logs")
        os.makedirs(logs)

        def tu(name, **inp):
            return {"type": "assistant", "message": {"content": [
                {"type": "text", "text": "SECRET-MODEL-TEXT"},
                {"type": "tool_use", "name": name, "input": inp}]}}
        lines = [tu("Read", file_path="/x"), tu("Grep", pattern="p"), tu("Edit", file_path="/y"),
                 tu("Bash", command="ls -la"), tu("Bash", command="é" * 1500),
                 tu("Write", file_path="/r/tickets/deadbeef.md"),
                 {"type": "user", "message": {"content": [{"type": "tool_result", "content": "SECRET-RESULT"}]}}]
        lp = os.path.join(logs, "20261011-000000-w1-%s.log" % h)
        with open(lp, "w") as f:
            for l in lines:
                f.write(json.dumps(l) + "\n")
            f.write('{"type":"assistant","mess')  # 덜 쓰인 끝줄은 다음에
        self.sync()
        evs = self.events()
        self.assertEqual([e["step"] for e in evs if e["step"]], ["read", "wrote", "handoff"])
        cmds = [e["command"] for e in evs if e["command"]]
        self.assertEqual(cmds[0], "ls -la")
        self.assertEqual(len(cmds[1].encode()), 2000)
        raw = json.dumps([c[2] for c in self.fake.calls if c[1] == "jobs/J1/events"])
        self.assertNotIn("SECRET", raw)
        n = len(evs)
        self.sync()
        self.assertEqual(len(self.events()), n)  # 같은 줄을 두 번 안 올린다
        with open(lp, "a") as f:
            f.write(json.dumps(tu("Read", file_path="/z")) + "\n")
        self.sync()
        self.assertEqual(len(self.events()), n)  # read는 첫 사용만

    def test_question_once_and_answer_written_not_overwritten(self):
        tdir, h, p = self.wip_job("awaiting: abcd1234")
        with open(p, "a") as f:
            f.write("\n## 질문 1\n\n### 1. 뭐부터\n\n- (a) 이거\n- (b) 저거\n\n## 질문 2\n\n### 1. 둘째\n\n- (a) 예\n")
        self.sync()
        self.sync()
        qs = [c[2] for c in self.fake.calls if c[1] == "jobs/J1/questions"]
        self.assertEqual(len(qs), 1)
        self.assertEqual(qs[0]["stem"], "abcd1234")
        self.assertTrue(qs[0]["markdown"].startswith("## 질문 2"))
        self.assertNotIn("질문 1", qs[0]["markdown"])
        self.assertIn("awaiting", [e["step"] for e in self.events()])
        ans = {"job_id": "J1", "stem": "abcd1234", "markdown": "(a)로 가세요"}
        self.fake.routes[("GET", "answers?runtime_id=rt1&project=proj")] = (200, {"answers": [ans]})
        self.sync()
        text = open(os.path.join(tdir, "abcd1234.done.md")).read()
        self.assertTrue(text.startswith("---\nkind: answer\nticket: abcd1234\n---\n"))
        self.assertIn("(a)로 가세요", text)
        open(os.path.join(tdir, "abcd1234.done.md"), "w").write("사람이 먼저")
        self.sync()
        self.assertEqual(open(os.path.join(tdir, "abcd1234.done.md")).read(), "사람이 먼저")

    def test_answer_for_unknown_stem_rejected(self):
        tdir, h, p = self.wip_job("awaiting: abcd1234")
        bad = [{"job_id": "J1", "stem": "../evil", "markdown": "x"},
               {"job_id": "J1", "stem": "ffffffff", "markdown": "x"}]
        self.fake.routes[("GET", "answers?runtime_id=rt1&project=proj")] = (200, {"answers": bad})
        self.sync()
        self.assertEqual([n for n in os.listdir(tdir) if "answer" in n or n.startswith("ffff")], [])
        self.assertFalse(os.path.exists(os.path.join(self.root, "evil.done.md")))

    # ---- P478-4: tick.sh 연결 ----

    def worker(self, engine="fake"):
        """<루트>/workers/w1.sh. fake 엔진은 환경과 인자를 파일로 떨군다."""
        self.local = os.path.join(self.tmp.name, "local")
        os.makedirs(self.local, exist_ok=True)
        self.eng = os.path.join(self.tmp.name, "fake-engine.sh")
        open(self.eng, "w").write('#!/bin/bash\nenv > "%s/env.txt"\nprintf \'%%s\\n\' "$@" > "%s/argv.txt"\n'
                                  'printf \'{"session_id":"x"}\\n\'\n' % (self.tmp.name, self.tmp.name))
        os.chmod(self.eng, 0o755)
        wdir = os.path.join(self.root, "workers")
        os.makedirs(wdir, exist_ok=True)
        eng = 'TICKET_ENGINE=("%s" "{prompt}")\n' % self.eng if engine == "fake" else ""
        w = os.path.join(wdir, "w1.sh")
        open(w, "w").write('#!/bin/bash\nTICKET_NAME="w1"\nTICKET_CWD="%s"\n%s. "%s"\n'
                           % (self.tmp.name, eng, os.path.join(HERE, "tick.sh")))
        os.chmod(w, 0o755)
        return w

    def wrun(self, w, cmd):
        # PATH에 진짜 claude가 없어야 tick이 가짜 엔진 자리를 구워 덮지 않는다
        env = dict(os.environ, HOME=self.home, TICKET_LOCAL=self.local, DIRA_CRONTAB_FILE=self.cron, DIRA_MIGRATIONS_DIR=self.migdir,
                   PATH=os.path.dirname(sys.executable) + ":/usr/bin:/bin:/usr/sbin:/sbin")
        r = subprocess.run([w, cmd], capture_output=True, text=True, env=env, timeout=60)
        return r.stdout + r.stderr

    def test_dryrun_without_remote_json_has_no_remote(self):
        w = self.worker()
        open(os.path.join(self.root, "tickets", "aaaa0001.md"), "w").write("---\nticket: aaaa0001\ntitle: t\n---\n\n## Goal\nx\n")
        out = self.wrun(w, "dryrun")
        self.assertIn("선정: aaaa0001", out)
        self.assertNotIn("REMOTE", out)
        self.wrun(w, "tick")
        self.assertEqual(self.fake.calls, [])
        self.assertNotIn("DIRA_REMOTE", open(os.path.join(self.tmp.name, "env.txt")).read())

    def test_tick_syncs_then_dispatches_with_job_token_env(self):
        self.setup_jobs([[self.job()]])
        os.makedirs(os.path.join(self.root, "personas", "writer"))
        open(os.path.join(self.root, "personas", "writer", "mcp.json"), "w").write("{}")
        w = self.worker()
        out = self.wrun(w, "tick")
        env = open(os.path.join(self.tmp.name, "env.txt")).read()
        self.assertIn("DIRA_REMOTE_TOKEN=SECRET-JT", env)
        self.assertIn("DIRA_REMOTE_URL=" + self.fake.url + "\n", env)
        self.assertIn("MCPSKIP", open(os.path.join(self.root, "workers", "runner.log")).read())
        # 토큰 값은 티켓-로그 어디에도 없다
        for base, _, files in os.walk(self.tmp.name):
            for n in files:
                if n in ("env.txt",) or base.startswith(os.path.join(self.home, ".config", "dira", "run", "remote-jobs")):
                    continue
                try:
                    self.assertNotIn("SECRET-JT", open(os.path.join(base, n), errors="ignore").read(), n)
                except IsADirectoryError:
                    pass
        # remote_job 없는 티켓의 세션에는 두 변수가 없다
        tdir = os.path.join(self.root, "tickets")
        for n in os.listdir(tdir):
            os.rename(os.path.join(tdir, n), os.path.join(tdir, n.replace(".wip", "").replace(".md", ".done.md") if ".done" not in n else n))
        open(os.path.join(tdir, "bbbb0001.md"), "w").write("---\nticket: bbbb0001\ntitle: t\n---\n\n## Goal\nx\n")
        self.wrun(w, "tick")
        self.assertNotIn("DIRA_REMOTE", open(os.path.join(self.tmp.name, "env.txt")).read())

    def test_tick_closes_remote_ticket_without_token_file(self):
        tdir = os.path.join(self.root, "tickets")
        self.setup_jobs([])
        w = self.worker()
        text = "---\nticket: dddd0001\ntitle: t\nremote_job: JX\n---\n\n## Goal\nx\n"
        open(os.path.join(tdir, "dddd0001.md"), "w").write(text)
        self.wrun(w, "tick")
        log = open(os.path.join(self.root, "workers", "runner.log")).read()
        self.assertIn("REMOTE-NOTOKEN dddd0001", log)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "env.txt")))  # 세션이 안 떴다
        self.assertIn("remote_failed: no-token", open(os.path.join(tdir, "dddd0001.done.md")).read())
        # remote.json이 없으면 검사가 안 돈다
        os.unlink(os.path.join(self.root, "remote.json"))
        open(os.path.join(tdir, "dddd0002.md"), "w").write(text.replace("dddd0001", "dddd0002"))
        self.wrun(w, "tick")
        self.assertNotIn("REMOTE-NOTOKEN dddd0002", open(os.path.join(self.root, "workers", "runner.log")).read())
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "env.txt")))

    def test_claude_argv_has_mcp_config_only_for_persona_with_file(self):
        self.setup_jobs([])
        os.makedirs(os.path.join(self.root, "personas", "writer"))
        open(os.path.join(self.root, "personas", "writer", "mcp.json"), "w").write("{}")
        w = self.worker(engine=None)
        tdir = os.path.join(self.root, "tickets")
        for h, per in (("cccc0001", "writer"), ("cccc0002", "plain")):
            open(os.path.join(tdir, h + ".md"), "w").write("---\nticket: %s\ntitle: t\npersona: %s\n---\n\n## Goal\nx\n" % (h, per))
        out = self.wrun(w, "dryrun")
        self.assertIn("--mcp-config " + os.path.join(os.path.realpath(self.root), "personas", "writer", "mcp.json"), out)
        os.rename(os.path.join(tdir, "cccc0001.md"), os.path.join(tdir, "cccc0001.done.md"))
        out = self.wrun(w, "dryrun")
        self.assertIn("선정: cccc0002", out)
        self.assertNotIn("--mcp-config", out)

    def test_heartbeat_goes_even_when_worker_lock_held(self):
        self.setup_jobs([])
        w = self.worker()
        import hashlib
        h = hashlib.sha1((os.path.join(os.path.realpath(self.root), "workers")  + "/w1").encode()).hexdigest()[:8]
        run = os.path.join(self.local, "run")
        os.makedirs(os.path.join(run, "w1-%s.lock" % h))
        open(os.path.join(run, "w1-%s.lock" % h, "pid"), "w").write(str(os.getpid()))
        self.wrun(w, "tick")
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "env.txt")))  # 세션은 안 떴다
        self.assertEqual(open(self.cron).read().count("sync-all"), 2)  # 워커 락과 무관하게 tick이 시계 줄을 넣었다

    def test_launcher_remote_help(self):
        r = subprocess.run([sys.executable, os.path.join(HERE, "remote.py"), "connect", "--help"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0)
        self.assertIn("server", r.stdout)


if __name__ == "__main__":
    unittest.main()
