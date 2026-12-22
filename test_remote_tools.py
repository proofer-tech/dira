#!/usr/bin/env python3
"""remote.py 테스트 - tools (P607-2: test_remote.py를 나눈 장). 공용은 remote_fixture.py."""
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


class Tools(Base, unittest.TestCase):
    """가짜 엔진 실행 파일과 가짜 시계로 런타임-로그인 점검-heartbeat를 본다."""

    def setUp(self):
        super().setUp()
        d = os.path.join(self.home, ".config", "dira", "bin", "engines")
        os.makedirs(d)
        for n in ("claude", "codex"):
            p = os.path.join(d, n)
            open(p, "w").write('#!/bin/bash\n[ "$1" = --version ] && { echo "%s 1.2.3"; exit 0; }\n'
                               'echo "$0" >> "%s/logins.log"; [ -e "%s/fail-%s" ] && exit 1; exit 0\n'
                               % (n, self.home, self.home, n))
            os.chmod(p, 0o755)
        os.makedirs(os.path.join(self.root, "workers"))
        for w in ("w1", "w2"):
            open(os.path.join(self.root, "workers", w + ".sh"), "w").write("#!/bin/bash\n")
        open(os.path.join(self.root, "tickets", "abcd1234.wip.md"), "w").write(
            "---\nticket: abcd1234\nowner: developer / w2-2124f3e8\n---\n")
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})
        os.environ["HOME"] = self.home
        self.addCleanup(os.environ.__setitem__, "HOME", self.orig_home)
        spec = importlib.util.spec_from_file_location("remote", os.path.join(HERE, "remote.py"))
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        self.clock = time.time()
        self.m.now = lambda: self.clock

    orig_home = os.environ["HOME"]

    def logins(self):
        p = os.path.join(self.home, "logins.log")
        return len(open(p).read().split()) if os.path.exists(p) else 0

    def hb(self):
        return [c for c in self.fake.calls if c[1] == "runtimes/rt1/heartbeat"][-1][2]

    def test_connect_reports_tools_with_version(self):
        self.assertEqual(self.connect().returncode, 0)
        reg = [c for c in self.fake.calls if c[1] == "runtimes"][0][2]
        self.assertEqual(reg["tools"], [{"name": "claude", "version": "claude 1.2.3", "health": "ok"},
                                        {"name": "codex", "version": "codex 1.2.3", "health": "ok"}])

    def test_failed_login_is_needs_check_and_not_claimed(self):
        open(os.path.join(self.home, "fail-codex"), "w").close()
        self.connect()
        reg = [c for c in self.fake.calls if c[1] == "runtimes"][0][2]
        self.assertEqual({t["name"]: t["health"] for t in reg["tools"]},
                         {"claude": "ok", "codex": "needs_check"})
        self.assertEqual(self.m.claim_tools("ws1"), ["claude"])

    def test_heartbeat_workers(self):
        self.connect()
        self.run_remote("sync-all")
        w = {x["name"]: x for x in self.hb()["projects"][0]["workers"]}
        self.assertEqual(w["w2"]["busy"], "abcd1234")
        self.assertIsNone(w["w1"]["busy"])
        import datetime
        t = datetime.datetime.fromisoformat(w["w1"]["next_dispatch_at"])
        self.assertIn(t.second, (0, 30))
        self.assertIsNotNone(t.utcoffset())

    def test_login_check_schedule(self):
        self.connect()
        self.m.spawn_check = self.m.run_check  # 백그라운드 자식 대신 그 자리에서 돌려 횟수를 센다
        self.assertEqual(self.logins(), 2)  # 연결 때
        h = json.load(open(self.m.health_path("ws1")))["tools"]
        self.clock = max(v["checked_at"] for v in h.values())  # 가짜 시계를 기록 시각에 맞춘다
        self.m.refresh_health("ws1")
        self.assertEqual(self.logins(), 2)  # 곧바로는 안 돈다
        self.clock += 6 * 3600 - 1
        self.m.refresh_health("ws1")
        self.assertEqual(self.logins(), 2)
        self.clock += 1
        self.m.refresh_health("ws1")  # 6시간
        self.assertEqual(self.logins(), 4)
        self.m.mark_auth_error("ws1", "codex")
        self.m.refresh_health("ws1")  # 인증 오류 직후 - 그 도구만
        self.assertEqual(self.logins(), 5)
        self.m.refresh_health("ws1")
        self.assertEqual(self.logins(), 5)
        self.run_remote("sync", "--root", self.root)  # 일반 sync도 점검을 늘리지 않는다
        self.assertEqual(self.logins(), 5)

    def test_failed_check_rechecks_fast_and_keeps_reason(self):
        """needs_check는 짧은 주기로 다시 점검하고, ok는 6시간 그대로다. 실패 이유가 health.json에 남는다."""
        p = os.path.join(self.home, ".config", "dira", "bin", "engines", "codex")
        open(p, "w").write('#!/bin/bash\n[ "$1" = --version ] && { echo "codex 1.2.3"; exit 0; }\n'
                           'echo "first" >&2; echo "boom sk-%s tail" >&2; exit 3\n' % ("a" * 40))
        self.connect()
        e = json.load(open(self.m.health_path("ws1")))["tools"]
        self.assertEqual(e["claude"]["health"], "ok")
        self.assertNotIn("reason", e["claude"])
        self.assertEqual(e["codex"]["health"], "needs_check")
        self.assertTrue(e["codex"]["reason"].startswith("exit 3: boom"), e["codex"]["reason"])
        self.assertNotIn("a" * 32, e["codex"]["reason"])
        self.assertLessEqual(len(e["codex"]["reason"]), 200)
        self.assertEqual(self.m.short_reason("x" * 500), "***")
        self.assertEqual(len(self.m.short_reason("y " * 300)), 200)
        self.assertLessEqual(self.m.LOGIN_RECHECK_EVERY, 15 * 60)
        self.assertEqual(self.m.LOGIN_CHECK_EVERY, 6 * 3600)
        t = 1000.0
        for h, age, due in (("ok", 6 * 3600 - 1, False), ("ok", 6 * 3600, True),
                            ("needs_check", self.m.LOGIN_RECHECK_EVERY - 1, False),
                            ("needs_check", self.m.LOGIN_RECHECK_EVERY, True)):
            self.assertEqual(self.m.check_due({"health": h, "checked_at": t - age}, t), due, (h, age))
        self.assertIn("--skip-git-repo-check", self.m.LOGIN_ARGS["codex"])

    def test_stale_check_does_not_block_heartbeat(self):
        """6시간 지난 점검이 sync의 timeout 20 안에서 하트비트를 막지 않고, 결과는 health.json에 남는다."""
        self.connect()
        d = os.path.join(self.home, ".config", "dira", "bin", "engines")
        for n in ("claude", "codex"):  # 점검 한 번이 timeout 20을 넘기는 도구(실측 166초, 여기서는 6초로 줄여 흉내낸다)
            open(os.path.join(d, n), "w").write(
                '#!/bin/bash\n[ "$1" = --version ] && { echo "%s 1.2.3"; exit 0; }\n'
                'sleep 6; echo "$0" >> "%s/logins.log"; exit 0\n' % (n, self.home))
        hp = self.m.health_path("ws1")
        st = json.load(open(hp))
        for v in st["tools"].values():
            v["checked_at"] -= 7 * 3600
        json.dump(st, open(hp, "w"))
        before = self.logins()
        to = ["timeout", "20"] if shutil.which("timeout") else []
        env = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron,
                   DIRA_READ_DEADLINE=str(time.time() - 1))  # 긴 대기를 빼고 루트 sync 시간만 잰다 (시각에 안 흔들린다)
        env.pop("TICKET_ONTOLOGY", None)
        t0 = time.time()
        r = subprocess.run(to + [sys.executable, os.path.join(HERE, "remote.py"), "sync-all"],
                           capture_output=True, text=True, env=env, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(time.time() - t0, 5)
        self.assertEqual({t["health"] for t in self.hb()["tools"]}, {"ok"})  # 직전 값으로 보냈다
        os.utime(os.path.join(os.path.dirname(self.cred()), "last-sync"), (1, 1))
        os.utime(os.path.join(self.home, ".config", "dira", "remote", "ws1", "last-heartbeat"), (1, 1))
        self.run_remote("sync-all")  # 점검 중인 동안 다음 신호는 다시 띄우지 않는다
        deadline = time.time() + 45
        while time.time() < deadline and "checking_since" in json.load(open(hp)):
            time.sleep(0.5)
        st = json.load(open(hp))
        self.assertNotIn("checking_since", st)
        self.assertEqual(self.logins() - before, 2)  # 도구당 한 번
        self.assertTrue(all(time.time() - v["checked_at"] < 60 for v in st["tools"].values()))
        os.utime(os.path.join(os.path.dirname(self.cred()), "last-sync"), (1, 1))
        os.utime(os.path.join(self.home, ".config", "dira", "remote", "ws1", "last-heartbeat"), (1, 1))
        self.run_remote("sync-all")  # 새로 써졌으니 더 돌지 않는다
        time.sleep(1)
        self.assertNotIn("checking_since", json.load(open(hp)))

    # ---- 온톨로지 올리기-원격 쓰기 ----
    def ont_setup(self):
        self.connect()
        self.ont = os.path.join(self.root, "ontology")
        os.makedirs(os.path.join(self.ont, "objects", "t"))
        self.puts = []
        self.fake.routes[("PUT", "objects?project=proj")] = lambda b: (self.puts.append(b) or (204, None))
        self.stamp = os.path.join(os.path.dirname(self.cred()), "last-sync")

    def osync(self):
        if os.path.exists(self.stamp):
            os.utime(self.stamp, (1, 1))
        r = self.run_remote("sync", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("Error", r.stdout)

    def test_sync_does_not_push_objects(self):
        # P496: O4 올리기를 껐다 - 객체를 고쳐도 PUT objects가 안 간다
        self.ont_setup()
        open(os.path.join(self.ont, "objects", "t", "o1.md"), "w").write("a")
        self.osync()
        open(os.path.join(self.ont, "objects", "t", "o1.md"), "w").write("edited")
        self.osync()
        self.assertEqual(self.puts, [])
        self.assertFalse([c for c in self.fake.calls if c[0] == "PUT"])

    # ---- 원격 읽기 긴 대기 (P496) ----
    def read_setup(self, reads):
        self.ont_setup()
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})
        open(os.path.join(self.ont, "objects", "t", "o1.md"), "w").write("---\nname: o1\ntype: t\n---\nbody\n")
        self.answers = {}
        queue = list(reads)
        self.fake.routes[("GET", "reads")] = lambda _b: (200, {"reads": [queue.pop(0)] if queue else []})
        for r in reads:
            self.fake.routes[("POST", "reads/" + r["read_id"])] = \
                (lambda rid: lambda b: (self.answers.__setitem__(rid, b) or (200, {"ok": True})))(r["read_id"])

    def sync_all_deadline(self, secs):
        os.environ["DIRA_READ_DEADLINE"] = str(time.time() + secs)
        self.addCleanup(os.environ.pop, "DIRA_READ_DEADLINE", None)
        t0 = time.time()
        r = self.run_remote("sync-all")
        return r, time.time() - t0

    def test_read_answered_within_deadline(self):
        self.read_setup([{"read_id": "r1", "op": "object", "args": {"name": "o1"}, "project": "proj"},
                         {"read_id": "r2", "op": "object", "args": {"name": "o1"}, "project": "nope"},
                         {"read_id": "r3", "op": "bogus", "args": {}}])
        r, dt = self.sync_all_deadline(6)  # 감시 스레드가 마감까지 돈다 - 응답 셋이 나가기에 충분한 최소로 둔다
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(dt, 14)
        self.assertEqual(self.answers["r1"]["result"]["object"]["name"], "o1")
        self.assertNotIn("errors", self.answers["r1"])
        self.assertEqual(self.answers["r2"], {"error": "unknown project"})  # 모르는 프로젝트
        self.assertIn("error", self.answers["r3"])  # 모르는 op
        self.assertFalse([c for c in self.fake.calls if c[0] == "PUT"])
        hb = [c for c in self.fake.calls if c[1] == "runtimes/rt1/heartbeat"][-1][2]
        self.assertIs(hb["reads"], True)
        self.assertIs(hb["read_names"], True)

    def test_reads_404_does_not_wait(self):
        self.ont_setup()
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})
        r, dt = self.sync_all_deadline(5)
        self.assertEqual(r.returncode, 0, r.stderr)
        # P497: 감시 스레드는 마감까지 돌므로 시간은 재지 않고, 읽기 요청을 되풀이하지 않는지만 본다
        self.assertEqual(len([c for c in self.fake.calls if c[0] == "GET" and c[1].startswith("reads?")]), 1)

    def write_op(self, writes):
        self.posts = {}
        self.fake.routes[("GET", "writes?runtime_id=rt1&project=proj")] = (200, {"writes": writes})
        for w in writes:
            self.fake.routes[("POST", "writes/" + w["op_id"])] = \
                (lambda b, o=w["op_id"]: (self.posts.__setitem__(o, b) or (204, None)))
        self.osync()

    def actionlog(self):
        d = os.path.join(self.ont, "action-log")
        return "".join(open(os.path.join(d, n)).read() for n in os.listdir(d)) if os.path.isdir(d) else ""

    def test_remote_write_apply_and_conflict(self):
        self.ont_setup()
        f = os.path.join(self.ont, "objects", "t", "n1.md")
        self.write_op([{"op_id": "op1", "path": "objects/t/n1.md", "base_sha256": None, "content": "v1"}])
        self.assertEqual(self.posts["op1"], {"result": "applied"})
        self.assertEqual(open(f).read(), "v1")
        self.assertRegex(self.actionlog(), r"- \d\d:\d\d 새객체: n1 - 원격 편집 \(op op1\)\n")
        import hashlib
        h = hashlib.sha256(b"v1").hexdigest()
        self.write_op([{"op_id": "op2", "path": "objects/t/n1.md", "base_sha256": h, "content": "v2"}])
        self.assertEqual(open(f).read(), "v2")
        self.assertIn("값갱신: n1 - 원격 편집 (op op2)", self.actionlog())
        self.write_op([{"op_id": "op3", "path": "objects/t/n1.md", "base_sha256": h, "content": "v3"}])
        self.assertEqual(self.posts["op3"]["result"], "conflict")
        self.assertEqual(open(f).read(), "v2")
        self.assertNotIn("op op3", self.actionlog())
        self.write_op([{"op_id": "op4", "path": "objects/t/n1.md", "base_sha256": None, "content": "v4"}])
        self.assertEqual(self.posts["op4"]["result"], "conflict")

    def test_remote_write_rejects_escape(self):
        self.ont_setup()
        outside = os.path.join(self.tmp.name, "outside")
        os.makedirs(outside)
        os.symlink(outside, os.path.join(self.ont, "objects", "link"))
        os.symlink(os.path.join(outside, "x.md"), os.path.join(self.ont, "objects", "t", "sl.md"))
        bad = ["../x.md", "objects/../x.md", "/etc/x.md", "objects/link/x.md", "objects/t/sl.md",
               "SCHEMA.md", "objects/t/x.txt", "action-log/x.md"]
        self.write_op([{"op_id": "b%d" % i, "path": p, "base_sha256": None, "content": "z"}
                       for i, p in enumerate(bad)])
        for i in range(len(bad)):
            self.assertEqual(self.posts["b%d" % i]["result"], "conflict", bad[i])
        self.assertEqual(os.listdir(outside), [])
        self.assertFalse(os.path.exists(os.path.join(self.ont, "x.md")))
        self.assertEqual(self.actionlog(), "")

    def test_remote_write_creates_missing_parents_and_quotes_op(self):
        # 새 프로젝트: objects/-versions/ 가 아예 없다. 한글 op_id 는 quote 해서 보고한다
        self.connect()
        self.ont = os.path.join(self.root, "ontology")
        self.fake.routes[("PUT", "objects?project=proj")] = (204, None)
        self.stamp = os.path.join(os.path.dirname(self.cred()), "last-sync")
        import urllib.parse
        ws = [{"op_id": "글감-1", "path": "objects/글감/a1-첫글.md", "base_sha256": None, "content": "본"},
              {"op_id": "판-1", "path": "versions/글감/a1-첫글/1.md", "base_sha256": None, "content": "지난"}]
        self.posts = {}
        self.fake.routes[("GET", "writes?runtime_id=rt1&project=proj")] = (200, {"writes": ws})
        for w in ws:
            self.fake.routes[("POST", "writes/" + urllib.parse.quote(w["op_id"], safe=""))] = \
                (lambda b, o=w["op_id"]: (self.posts.__setitem__(o, b) or (204, None)))
        self.osync()
        self.assertEqual(self.posts, {"글감-1": {"result": "applied"}, "판-1": {"result": "applied"}})
        self.assertEqual(open(os.path.join(self.ont, "objects", "글감", "a1-첫글.md")).read(), "본")
        self.assertEqual(open(os.path.join(self.ont, "versions", "글감", "a1-첫글", "1.md")).read(), "지난")
        # objects/ 가 있어도 처음 생기는 하위 폴더(새 타입, 판 폴더)는 만든다
        self.write_op([{"op_id": "o2", "path": "objects/시리즈/s1.md", "base_sha256": None, "content": "s"},
                       {"op_id": "o3", "path": "versions/원고/b1-x/1.md", "base_sha256": None, "content": "v"}])
        self.assertEqual(self.posts, {"o2": {"result": "applied"}, "o3": {"result": "applied"}})
        # 깨진 심링크 폴더를 거쳐 밖으로 나가는 경로는 막는다
        outside = os.path.join(self.tmp.name, "outside2")
        os.symlink(os.path.join(outside, "gone"), os.path.join(self.ont, "objects", "dl"))
        self.write_op([{"op_id": "o4", "path": "objects/dl/x.md", "base_sha256": None, "content": "z"}])
        self.assertEqual(self.posts["o4"]["result"], "conflict")
        self.assertFalse(os.path.exists(outside))

    # ---- 묶음 설치 (P478-6) ----

    def serve(self, route, bundle, good=True):
        raw = json.dumps(bundle, ensure_ascii=False)
        sha = hashlib.sha256(raw.encode()).hexdigest()
        self.fake.routes[("GET", route)] = (200, {"version": bundle["version"], "sha256": sha if good else "0" * 64, "bundle": raw})

    def tree(self, d):
        out = {}
        for r, _, fs in os.walk(d):
            for f in fs:
                p = os.path.join(r, f)
                out[p] = open(p, "rb").read()
        return out

    def test_persona_bundle(self):
        self.connect()
        pd = os.path.join(self.root, "personas")
        os.makedirs(os.path.join(pd, "mine"))
        open(os.path.join(pd, "mine", "PROFILE.md"), "w").write("내 것")
        os.makedirs(os.path.join(pd, "rem"))
        open(os.path.join(pd, "rem", ".remote"), "w").write("{}")
        open(os.path.join(pd, "rem", "PROFILE.md"), "w").write("옛 판")
        b = {"version": "3", "personas": {"mine": {"PROFILE.md": "새"}, "rem": {"PROFILE.md": "새 판"},
                                           "fresh": {"PROFILE.md": "신규", "skills.md": "s"}}}
        self.serve("personas/bundle", b)
        r = self.run_remote("persona-install", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("REMOTE persona-skip mine", r.stdout)
        self.assertEqual(open(os.path.join(pd, "mine", "PROFILE.md")).read(), "내 것")
        self.assertEqual(open(os.path.join(pd, "rem", "PROFILE.md")).read(), "새 판")
        mark = json.load(open(os.path.join(pd, "fresh", ".remote")))
        self.assertEqual((mark["workspace_id"], mark["version"]), ("ws1", "3"))

    def test_persona_bundle_rejected(self):
        self.connect()
        base = {"version": "3", "personas": {"a": {"PROFILE.md": "x"}}}
        bad_paths = [{"a": {"../x": "x"}}, {"a": {"/etc/x": "x"}}, {"a": {"b/../../x": "x"}}, {"..": {"x": "x"}}]
        cases = [(base, False)] + [({"version": "3", "personas": p}, True) for p in bad_paths]
        for bundle, good in cases:
            self.serve("personas/bundle", bundle, good)
            r = self.run_remote("persona-install", "--root", self.root)
            self.assertEqual(r.returncode, 1, bundle)
            self.assertFalse(os.path.exists(os.path.join(self.root, "personas")), bundle)
            self.assertFalse(os.path.exists(os.path.join(self.root, "..", "x")))

    SCHEMA = {"version": "5", "files": {"object-types/글.md": "글 정의\n"},
              "schema_lines": ["| 글 | 한 줄 뜻 | [[글]] |", "| 인용한다 | 글 -> 글 | [[인용한다]] |"]}

    def test_schema_install(self):
        self.connect()
        ont = os.path.join(self.root, "ontology", "_ontology")
        os.makedirs(ont)
        open(os.path.join(ont, "SCHEMA.md"), "w").write("# 지도\n")
        self.serve("schema/bundle", self.SCHEMA)
        r = self.run_remote("schema-install", "--root", self.root)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(open(os.path.join(ont, "object-types", "글.md")).read(), "글 정의\n")
        self.assertIn("| 인용한다 | 글 -> 글 | [[인용한다]] |", open(os.path.join(ont, "SCHEMA.md")).read())
        logd = os.path.join(self.root, "ontology", "action-log")
        text = open(os.path.join(logd, os.listdir(logd)[0])).read()
        lines = [l for l in text.splitlines() if "스키마개정:" in l]
        self.assertEqual(len(lines), 2)
        self.assertIn("스키마개정: 인용한다(중량, 글 -> 글) - 원격 스키마 묶음 v5", text)
        self.run_remote("schema-install", "--root", self.root)  # 두 번째는 변화 없음
        self.assertEqual(open(os.path.join(logd, os.listdir(logd)[0])).read(), text)

    def test_schema_conflict_changes_nothing(self):
        self.connect()
        ont = os.path.join(self.root, "ontology", "_ontology")
        os.makedirs(os.path.join(ont, "object-types"))
        open(os.path.join(ont, "object-types", "글.md"), "w").write("다른 내용")
        open(os.path.join(ont, "SCHEMA.md"), "w").write("# 지도\n")
        bundle = dict(self.SCHEMA, files={"link-types/새.md": "n", "object-types/글.md": "글 정의\n"})
        self.serve("schema/bundle", bundle)
        before = self.tree(os.path.join(self.root, "ontology"))
        r = self.run_remote("schema-install", "--root", self.root)
        self.assertEqual(r.returncode, 2)
        self.assertIn("object-types/글.md", r.stderr)
        self.assertEqual(self.tree(os.path.join(self.root, "ontology")), before)

    def test_schema_rejects_bad_sha_and_dotdot(self):
        self.connect()
        ont = os.path.join(self.root, "ontology")
        self.serve("schema/bundle", self.SCHEMA, good=False)
        self.assertEqual(self.run_remote("schema-install", "--root", self.root).returncode, 1)
        self.serve("schema/bundle", dict(self.SCHEMA, files={"../../evil.md": "x"}))
        self.assertEqual(self.run_remote("schema-install", "--root", self.root).returncode, 1)
        self.assertFalse(os.path.exists(ont))


if __name__ == "__main__":
    unittest.main()
