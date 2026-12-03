#!/usr/bin/env python3
"""remote.py 테스트 - watch (P607-2: test_remote.py를 나눈 장). 공용은 remote_fixture.py."""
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


class Watch(Base, unittest.TestCase):
    """P497-2: 긴 대기 중 감시 스레드가 원격 작업 티켓 변화를 바로 보고한다."""

    def start(self, reads_ok):
        tdir, h, p = self.wip_job()
        self.fake.routes[("POST", "runtimes/rt1/heartbeat")] = (200, {"ok": True})
        if reads_ok:
            self.fake.routes[("GET", "reads")] = (200, {"reads": []})
        self.times = {}
        for key, route in (("status", "jobs/J1/status"), ("events", "jobs/J1/events")):
            self.fake.routes[("POST", route)] = (lambda k: lambda b: (
                self.times.setdefault(k, []).append((time.time(), b)) or (204, None)))(key)
        self.claims = 0

        def claim(_b):
            self.claims += 1
            return 200, {"jobs": []}
        self.fake.routes[("POST", "jobs/claim")] = claim
        env = dict(os.environ, HOME=self.home, DIRA_CRONTAB_FILE=self.cron,
                   DIRA_READ_DEADLINE=str(time.time() + 40))
        env.pop("TICKET_ONTOLOGY", None)
        self.proc = subprocess.Popen([sys.executable, os.path.join(self.engdir, "remote.py"), "sync-all"],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        self.addCleanup(lambda: (self.proc.kill(), self.proc.wait(), time.sleep(3)))  # 자식 sync가 끝난 뒤 임시 디렉터리를 지운다
        end = time.time() + 30
        while not [c for c in self.fake.calls if c[1].startswith("reads?")]:  # 긴 대기가 시작됐다 - 감시 스레드도 같이 뜬다
            self.assertLess(time.time(), end)
            time.sleep(0.2)
        time.sleep(1)  # 기준 서명을 잰다
        self.claims0 = self.claims
        return tdir, h, p

    def waitfor(self, key, secs):
        end = time.time() + secs
        while time.time() < end and not self.times.get(key):
            time.sleep(0.1)

    def done_flow(self, reads_ok):
        tdir, h, p = self.start(reads_ok)
        t0 = time.time()
        os.rename(p, os.path.join(tdir, h + ".done.md"))
        self.waitfor("status", 10)
        got = self.times.get("status")
        self.assertTrue(got, "status 보고가 안 왔다")
        self.assertEqual(got[0][1]["state"], "done")
        self.assertLess(got[0][0] - t0, 6)  # 수용조건은 3초 - 자식 sync 시작이 느린 환경을 감안해 넉넉히 둔다
        self.assertEqual(self.claims, self.claims0)  # 바로 보고는 작업을 다시 잡지 않는다

    def test_done_rename_reported_fast_without_claim(self):
        self.done_flow(True)

    def test_watch_runs_when_reads_404(self):
        self.done_flow(False)

    def test_log_growth_reported_and_rate_limited(self):
        tdir, h, p = self.start(True)
        logs = os.path.join(self.root, "workers", "logs")
        os.makedirs(logs, exist_ok=True)
        lp = os.path.join(logs, "20261011-000000-w1-%s.log" % h)
        t0 = time.time()
        for i in range(8):  # 1초마다 다른 Bash 명령 - 줄마다 이벤트가 된다
            with open(lp, "a") as f:
                f.write(json.dumps({"type": "assistant", "message": {"content": [
                    {"type": "tool_use", "name": "Bash", "input": {"command": "echo %d" % i}}]}}) + "\n")
            if i == 0:
                self.waitfor("events", 8)
                self.assertTrue(self.times.get("events"), "events 보고가 안 왔다")
                self.assertLess(self.times["events"][0][0] - t0, 8)  # 수용조건은 6초
            else:
                time.sleep(1)
        out, _ = self.proc.communicate(timeout=60)
        n = out.count("REMOTE report-now proj")
        self.assertGreaterEqual(n, 1, out)
        self.assertLessEqual(n, 3, out)  # 약 8초 동안 5초에 한 번

class Share(Base, unittest.TestCase):
    """P585-6: share-accept부터 잡기 - 세션 대역 - done 보고까지 한 바퀴."""

    SESSION = """#!/bin/bash
# 세션 대역: 환경과 cwd를 적고, 작업 브랜치에 커밋-push하고, handoff 티켓과 결과를 쓰고 .done으로 닫는다
R=$(cd "$(dirname "$0")/.." && pwd)
H8=$(python3 -c 'import hashlib,sys;print(hashlib.sha1(sys.argv[1].encode()).hexdigest()[:8])' "$R")
cd "$TICKET_LOCAL/run/remote-cwd/$H8/$TICKET_NAME" || exit 1  # tick.sh가 하는 cd
echo "$SECRET_X|$(pwd -P)|$TICKET_NAME" > "$OUT/session.env"
echo work > result.txt
bash .dira/push.sh ship "$2" "공유 작업" >> "$OUT/ship.log" 2>&1
T=$(dirname "$0")/../tickets
printf -- '---\\nticket: abcd1234\\ntitle: 후속\\nkind: work\\npersona: qa\\n---\\n\\n후속 본문\\n' > "$T/abcd1234.md"
printf '\\n## 결과\\n\\n끝\\n' >> "$T/$2.md"
mv "$T/$2.md" "$T/$2.done.md"
"""

    def setUp(self):
        super().setUp()
        self.bare = os.path.join(self.tmp.name, "origin.git")

    def git(self, *a, cwd=None):
        subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True,
                       env=dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t"))

    def setup_origin(self):
        seed = os.path.join(self.tmp.name, "seed")
        self.git("init", "-q", "--bare", "-b", "master", self.bare)
        self.git("init", "-q", "-b", "master", seed)
        open(os.path.join(seed, "a.txt"), "w").write("a")
        self.git("add", "-A", cwd=seed)
        self.git("commit", "-q", "-m", "init", cwd=seed)
        self.git("push", "-q", self.bare, "master", cwd=seed)

    def pending(self, **kw):
        d = os.path.join(self.home, ".config", "dira", "share", "pending")
        os.makedirs(d)
        p = os.path.join(d, "c1.json")
        rec = {"conn_id": "c1", "host_name": "호스트", "project_name": "pj", "server": self.fake.url,
               "runtime_token": "drt_abc", "git_url": self.bare, "base_branch": "master", "worker_name": "bw"}
        rec.update(kw)
        json.dump(rec, open(p, "w"))
        return p

    def sroot(self):
        return os.path.join(self.home, ".config", "dira", "shared", "c1")

    def test_accept_claim_session_done(self):
        self.setup_origin()
        eng = os.path.join(self.home, ".config", "dira", "bin", "engines")
        os.makedirs(eng)
        open(os.path.join(eng, "claude"), "w").write("#!/bin/sh\necho 1.0\n")
        os.chmod(os.path.join(eng, "claude"), 0o755)
        r = self.run_remote("share-accept", "--pending", self.pending())
        self.assertEqual(r.returncode, 0, r.stderr)
        root = self.sroot()
        cfg = json.load(open(os.path.join(root, "remote.json")))
        self.assertEqual((cfg["kind"], cfg["workspace_id"], cfg["runtime_id"], cfg["slots"]), ("share", "share-c1", "rt1", 1))
        self.assertTrue(os.path.isdir(os.path.join(root, "repo", ".git")))
        self.assertEqual(json.load(open(self.wscred("share-c1"))), {"runtime_token": "drt_abc"})
        self.assertIn("sync-all", open(self.cron).read())
        # 호스트 서버: 잡기 응답에 env, 상태 수신
        job = {"job_id": "J1", "title": "원격", "persona": "developer", "body": "## Goal\n\n해라\n",
               "job_token": "JT", "job_token_expires_at": "2027-01-01T00:00:00+00:00", "env": {"SECRET_X": "v123-secret", "PATH": "/evil"}}
        queue = [[job]]
        self.fake.routes[("POST", "jobs/claim")] = lambda b: (200, {"jobs": queue.pop(0) if queue else []})
        self.fake.routes[("POST", "jobs/J1/status")] = (204, None)
        out = os.path.join(self.tmp.name, "out")
        os.makedirs(out)
        sh = os.path.join(root, "workers", "s1.sh")
        open(sh, "w").write(self.SESSION)
        self.local = os.path.join(self.home, ".config", "dira")
        os.makedirs(os.path.join(self.local, "run"), exist_ok=True)
        os.environ["OUT"] = out
        self.addCleanup(os.environ.pop, "OUT", None)
        stamp = os.path.join(os.path.dirname(self.cred("share-c1", root)), "last-sync")
        r = self.run_remote("sync", "--root", root, "--now")
        self.assertEqual(r.returncode, 0, r.stderr)
        for _ in range(100):
            if any(n.endswith(".done.md") for n in os.listdir(os.path.join(root, "tickets"))):
                break
            time.sleep(0.1)
        env, cwd, name = open(os.path.join(out, "session.env")).read().strip().split("|")
        self.assertEqual(env, "v123-secret")  # 세션 환경에 있다
        self.assertEqual(name, "remote1")
        self.assertEqual(cwd, os.path.realpath(os.path.join(root, "wt", "remote1")))
        r = self.run_remote("sync", "--root", root, "--now")
        self.assertEqual(r.returncode, 0, r.stderr)
        st = [c[2] for c in self.fake.calls if c[1] == "jobs/J1/status"]
        done = [x for x in st if x["state"] == "done"][0]
        self.assertEqual(done["branch"], "shared/bw/J1")
        self.assertIn("## 결과", done["body"])
        self.assertNotIn("## Goal", done["body"])
        self.assertEqual(done["handoffs"][0]["body"], "후속 본문")
        self.assertEqual(done["handoffs"][0]["fm"]["persona"], "qa")
        # 브랜치가 호스트 원격에 올라갔고 커밋에 result.txt가 있다
        files = subprocess.run(["git", "-C", self.bare, "ls-tree", "--name-only", "shared/bw/J1"], capture_output=True, text=True).stdout
        self.assertIn("result.txt", files)
        self.assertNotIn(".dira", files)
        # 끝난 뒤 값이 남지 않는다
        for d in (os.path.join(self.home, ".config", "dira", "run", "remote-jobs"), os.path.join(root, "tickets")):
            for n in os.listdir(d):
                self.assertNotIn("v123-secret", open(os.path.join(d, n)).read())
        # 원격 읽기는 끈다
        sig = importlib.util.spec_from_file_location("rm", os.path.join(HERE, "remote.py"))
        m = importlib.util.module_from_spec(sig)
        sig.loader.exec_module(m)
        with mock.patch.dict(os.environ, {"HOME": self.home}):
            self.assertTrue(m.ws_is_share("share-c1"))

    def test_accept_clone_failure_cleans_up(self):
        r = self.run_remote("share-accept", "--pending", self.pending(git_url=os.path.join(self.tmp.name, "nope.git")))
        self.assertEqual(r.returncode, 1)
        self.assertFalse(os.path.exists(self.sroot()))
        self.assertFalse(os.path.exists(self.wsdir("share-c1")))

    def test_accept_rejects_bad_pending(self):
        for kw in ({"git_url": "--upload-pack=x"}, {"base_branch": "-x"}, {"conn_id": "../x"}):
            r = self.run_remote("share-accept", "--pending", self.pending(**kw))
            self.assertEqual(r.returncode, 1, kw)
            shutil.rmtree(os.path.join(self.home, ".config", "dira", "share"))


if __name__ == "__main__":
    unittest.main()
