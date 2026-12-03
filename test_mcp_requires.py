"""ticket_create requires (P608-2): 로컬 통합 브랜치 조상 검사. 임시 git 저장소 + 큐."""
import os, subprocess, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mcp_tools as m

proj = tempfile.mkdtemp()
root = os.path.join(proj, ".dira")
os.makedirs(os.path.join(root, "tickets"))
def git(*a):
    return subprocess.run(["git", "-C", proj, "-c", "user.name=t", "-c", "user.email=t@t", *a],
                          capture_output=True, text=True, check=True).stdout.strip()
git("init", "-q", "-b", "master")
git("commit", "-q", "--allow-empty", "-m", "a")
on = git("rev-parse", "HEAD")
git("checkout", "-q", "-b", "other")
git("commit", "-q", "--allow-empty", "-m", "b")
off = git("rev-parse", "HEAD")
git("checkout", "-q", "master")

def create(h, **kw):
    try:
        return m.t_ticket_create({"root": root, "hash": h, "fm": {"title": "t", "kind": "work", "persona": "developer"}, **kw}), None
    except m.ToolError as e:
        return None, str(e)
def tickets():
    return sorted(os.listdir(os.path.join(root, "tickets")))

res, err = create("aaaaaaaa", requires=[on, on[:8]])
assert not err, err
assert "requires: %s %s" % (on, on[:8]) in open(os.path.join(root, "tickets", "aaaaaaaa.md")).read()
before = tickets()
for bad in (off, "f" * 40):
    res, err = create("bbbbbbbb", requires=[bad])
    assert err and "master" in err and bad in err, err
    assert tickets() == before, tickets()
calls = []
orig = m.run
m.run = lambda *a, **k: calls.append(a) or orig(*a, **k)
for bad in ("main; rm", "-x1234567", "abc", "ABCDEF1"):
    res, err = create("cccccccc", requires=[bad])
    assert err and not calls and tickets() == before, (bad, err)
m.run = orig
res, err = create("dddddddd")
assert not err and "requires" not in open(os.path.join(root, "tickets", "dddddddd.md")).read()
open(os.path.join(root, "integration-branch"), "w").write("other\n")
res, err = create("eeeeeeee", requires=[off])
assert not err, err
print("OK")
