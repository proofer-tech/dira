#!/usr/bin/env python3
"""dira 패키지(APM) 보조: ensure-cli | install | sync | check | resolve | materialize | skills | team. 표준 라이브러리만."""
import hashlib, os, re, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MARK = "<!-- dira_apm materialize: 고치지 말고 .dira/team/protocols 또는 packages/dira-protocols를 고친다 -->"
SKILL_LINE = re.compile(r"^\s*-\s*`([^`]+)`")


def version():
    return (HERE / "apm-version").read_text().split()[0]


def ensure_cli():
    if os.environ.get("DIRA_APM_BIN"):  # 테스트용 가짜 apm 끼우는 자리
        return os.environ["DIRA_APM_BIN"]
    dest = Path.home() / ".config/dira/tools/apm" / version()
    bin_ = dest / "bin/apm"
    if bin_.exists():
        return str(bin_)
    dest.mkdir(parents=True, exist_ok=True)
    spec = "apm-cli==" + version()
    uv = shutil.which("uv") or str(Path.home() / ".local/bin/uv")
    if os.path.exists(uv):
        env = dict(os.environ, UV_TOOL_DIR=str(dest / "tools"), UV_TOOL_BIN_DIR=str(dest / "bin"))
        r = subprocess.run([uv, "tool", "install", "--python", "3.12", spec], env=env,
                           stdout=sys.stderr, stderr=sys.stderr)
    else:
        py = None
        for v in range(15, 9, -1):
            py = shutil.which("python3.%d" % v)
            if py:
                break
        if not py:
            sys.exit("apm 설치 실패: uv도 python3.10 이상도 없다")
        subprocess.run([py, "-m", "venv", str(dest / "venv")], check=True)
        r = subprocess.run([str(dest / "venv/bin/pip"), "install", spec],
                           stdout=sys.stderr, stderr=sys.stderr)
        (dest / "bin").mkdir(exist_ok=True)
        if r.returncode == 0:
            (dest / "bin/apm").symlink_to(dest / "venv/bin/apm")
    if r.returncode or not bin_.exists():
        sys.exit("apm 설치 실패: rc %s" % r.returncode)
    return str(bin_)


# ponytail: apm.yml 전체 YAML이 아니라 name, version, dependencies.apm 문자열 항목만 읽는다. dict 항목은 무시한다.
def read_yml(path):
    d = {"name": None, "version": None, "deps": []}
    sect = sub = None
    for line in Path(path).read_text().splitlines():
        m = re.match(r"^(\w+):\s*(.*)$", line)
        if m:
            sect, sub = m.group(1), None
            if sect in ("name", "version"):
                d[sect] = m.group(2).strip().strip("'\"")
            continue
        m = re.match(r"^  (\w+):", line)
        if m:
            sub = m.group(1)
            continue
        m = re.match(r"^\s+-\s+([^\s{][^#]*?)\s*(#.*)?$", line)
        if m and sect == "dependencies" and sub == "apm":
            d["deps"].append(m.group(1).strip("'\""))
    return d


def packages(base):
    """base 아래 apm.yml이 있는 디렉터리 -> yml. apm_modules, .claude, 숨은 디렉터리는 안 들어간다."""
    out = []
    for dp, dn, fn in os.walk(base):
        dn[:] = [x for x in dn if x not in ("apm_modules", ".claude", ".agents", ".git", "node_modules")]
        if "apm.yml" in fn:
            out.append(Path(dp))
    return out


def digest(d):
    h = hashlib.sha256()
    for p in sorted(Path(d).rglob("*")):
        if p.is_file():
            h.update(str(p.relative_to(d)).encode() + b"\0" + p.read_bytes())
    return h.hexdigest()


def lock_dirs(site):
    """P576: lock 항목이 가리키는 apm_modules 설치 자리 집합. lock 이 없으면 None(전부 센다)."""
    lock = site / "apm.lock.yaml"
    if not lock.exists():
        return None
    out, cur = [], None
    for line in lock.read_text().splitlines():
        if line.startswith("- "):
            cur = {}
            out.append(cur)
        m = re.match(r"^\s*-?\s*(repo_url|virtual_path|declaring_parent):\s*(.+?)\s*$", line)
        if m and cur is not None:
            cur[m.group(1)] = m.group(2).strip("'\"")
    base = site / "apm_modules"
    res = set()
    for c in out:
        if c.get("repo_url"):
            res.add(base / c["repo_url"])
            if c.get("virtual_path"):
                res.add(base / c["repo_url"] / c["virtual_path"])
            # 로컬 패키지의 형제 의존성은 lock에는 _local/<이름>인데 설치 자리는 _local/<해시>/<이름>이다 (apm 0.33.0).
            if c.get("declaring_parent") and c["repo_url"].startswith("_local/"):
                res.update(base.glob("_local/*/" + c["repo_url"][len("_local/"):]))
    return res


def installed(site):
    """site/apm_modules 안 패키지들: {name: [dir...]} (내용이 같은 사본은 하나로 센다).
    lock 이 있으면 lock 항목이 가리키는 디렉터리만 센다(고아 사본 무시, 지우지는 않는다)."""
    byname = {}
    want = lock_dirs(site)
    for d in packages(site / "apm_modules") if (site / "apm_modules").is_dir() else []:
        if want is not None and d not in want:
            continue
        n = read_yml(d / "apm.yml")["name"]
        if n:
            lst = byname.setdefault(n, {})
            lst.setdefault(digest(d), d)
    return {n: list(v.values()) for n, v in byname.items()}


def skills_of(d):
    s = Path(d) / ".apm/skills"
    return [p.name for p in sorted(s.iterdir()) if p.is_dir()] if s.is_dir() else []


def dep_dir(pkg_dir, dep, site):
    ref = dep.split("#")[0]
    if ref.startswith((".", "/")):
        p = (Path(pkg_dir) / ref).resolve()
    else:
        p = site / "apm_modules" / ref
    return p if (p / "apm.yml").exists() else None


def closure(d, site, seen=None):
    seen = seen if seen is not None else set()
    d = Path(d).resolve()
    if d in seen:
        return seen
    seen.add(d)
    for dep in read_yml(d / "apm.yml")["deps"]:
        p = dep_dir(d, dep, site)
        if p:
            closure(p, site, seen)
    return seen


def team_dir(root):
    """P509 결정 3: <루트>/.dira/team -> <루트>/dira-team(마이그레이션 전 읽기 경유지) -> None."""
    for t in (root / ".dira/team", root / "dira-team"):
        if (t / "apm.yml").exists():
            return t
    return None


def sites(root):
    r = []
    if (root / "apm.yml").exists():
        r.append(root)
    t = team_dir(root)
    if t:
        r.append(t)
    return r


def skill_names(md):
    p = Path(md)
    return [m.group(1) for l in p.read_text().splitlines() if (m := SKILL_LINE.match(l))] if p.exists() else []


# ponytail: lock 은 줄 단위로만 읽는다. 로컬 경로 의존성(source: local)의 원본 디렉터리와 apm_modules 사본의 내용 해시만 견준다.
def lock_locals(site):
    lock = site / "apm.lock.yaml"
    out, cur = [], {}
    for line in (lock.read_text().splitlines() if lock.exists() else []):
        if line.startswith("- "):
            cur = {}
            out.append(cur)
        m = re.match(r"^\s*-?\s*(name|anchored_local_path|local_path):\s*(.+?)\s*$", line)
        if m and cur is not None:
            cur[m.group(1)] = m.group(2)
    res = []
    for c in out:
        src = c.get("anchored_local_path") or c.get("local_path")
        if c.get("name") and src:
            res.append((c["name"], Path(site) / src))  # 상대경로는 site 기준(anchored_local_path가 그렇다), 절대경로는 그대로
    return res


def drift(site):
    bad = []
    have = installed(site)
    for name, src in lock_locals(site):
        if not src.is_dir():
            bad.append("원본 없음: %s (%s)" % (name, src))
        elif digest(src) not in {digest(d) for d in have.get(name, [])}:
            bad.append("apm_modules 사본이 원본과 다르다: %s" % name)
    return bad


def check(root):
    bad = []
    apm = None
    for site in sites(root):
        apm = apm or ensure_cli()
        r = subprocess.run([apm, "audit"], cwd=site, capture_output=True, text=True)
        if r.returncode:
            last = (r.stdout + r.stderr).strip().splitlines()[-1:] or ["?"]
            bad.append("%s: apm audit rc %d: %s" % (site.name if site != root else ".", r.returncode, last[0]))
        bad.extend(drift(site))
        owners = {}
        locs = [d for d in packages(site) if "apm_modules" not in d.parts]
        if site == root:  # 루트는 팀 디렉터리(dira-team, .dira)를 자기 패키지로 세지 않는다
            locs = [d for d in locs if not {"dira-team", ".dira"} & set(d.relative_to(site).parts)]
        for d in locs:
            for s in skills_of(d):
                owners.setdefault(s, set()).add(read_yml(d / "apm.yml")["name"])
        for n, dirs in installed(site).items():
            for d in dirs:
                for s in skills_of(d):
                    owners.setdefault(s, set()).add(n)
        for s, o in sorted(owners.items()):
            if len(o) > 1:
                bad.append("스킬 이름 충돌: %s <- %s" % (s, ", ".join(sorted(o))))
        if site != root:
            for pd in sorted((site / "personas").glob("*/")) if (site / "personas").is_dir() else []:
                if not (pd / "apm.yml").exists():
                    continue
                have = set()
                for c in closure(pd, site):
                    have.update(skills_of(c))
                for s in skill_names(pd / "skills.md"):
                    # 어느 패키지에도 없는 이름(이 기계에 안 깔린 스킬)은 지금처럼 텍스트로만 남는다. 깔려 있는데 폐포에 없을 때만 오류다.
                    if s not in have and s in owners:
                        bad.append("페르소나 %s: skills.md의 %s가 패키지 폐포에 없다" % (pd.name, s))
    for b in bad:
        print(b)
    return 1 if bad else 0


def resolve(root, kind, name=None):
    team = team_dir(root)
    if not team:
        return 3, "옛 배치: .dira/team/apm.yml - dira-team/apm.yml 없음"
    if kind == "protocols":
        local, pname = team / "protocols", "dira-protocols"
    elif name:
        local, pname = team / (kind + "s") / name, "%s-%s" % (kind, name)
    else:
        return 2, "이름이 필요하다"
    if local.is_dir():
        return 0, str(local)
    found = installed(team).get(pname, [])
    if len(found) > 1:
        return 1, "같은 이름 패키지 %d개: %s" % (len(found), pname)
    if found:
        return 0, str(found[0])
    return 2, "패키지 없음: %s" % pname


def materialize(root):
    team = team_dir(root)
    if not team:
        return 3
    out = Path(os.environ.get("TICKET_ROOT") or root / ".dira") / "protocols"
    out.mkdir(parents=True, exist_ok=True)
    srcs = []
    for kind_src in (installed(team).get("dira-protocols", [None])[:1], [team / "protocols"]):
        srcs.append(kind_src[0])
    for src in srcs:
        if not src or not Path(src).is_dir():
            continue
        for f in sorted(Path(src).iterdir()):
            if not f.is_file() or f.name.startswith(".") or f.name in ("apm.yml", "AGENTS.template.md"):
                continue
            data = f.read_bytes()
            if f.suffix == ".md" and not data.startswith(MARK.encode()):
                data = MARK.encode() + b"\n" + data
            t = out / f.name
            if not t.exists() or t.read_bytes() != data:
                t.write_bytes(data)
    return 0


def skills(root, persona):
    rc, p = resolve(root, "persona", persona)
    if rc:
        print(p, file=sys.stderr)
        return rc
    for s in skill_names(Path(p) / "skills.md"):
        d = team_dir(root) / ".claude/skills" / s
        if (d / "SKILL.md").exists():
            print(d)
    return 0


def install(root, frozen, keep_root_lock=None):
    """frozen(과 sync)은 이미 있는 루트 lock을 안 바꾼다(P520 결정 3 개정): 추적 파일이라 바뀌면 통합 게이트가 디스패치를 멈춘다."""
    keep = frozen if keep_root_lock is None else keep_root_lock
    apm = ensure_cli()
    rc = 0
    for site in sites(root):
        cmd = [apm, "install"]
        if frozen and (site / "apm.lock.yaml").exists():
            cmd.append("--frozen")
        lockf = site / "apm.lock.yaml"
        old = lockf.read_bytes() if keep and site == root and lockf.exists() else None
        try:
            r = subprocess.run(cmd, cwd=site, stdout=sys.stderr, stderr=sys.stderr)
        finally:  # apm은 --frozen이어도 로컬 의존성의 version 줄을 다시 쓴다
            if old is not None and (not lockf.exists() or lockf.read_bytes() != old):
                lockf.write_bytes(old)
        rc = rc or r.returncode
    if rc:
        return rc
    rc = check(root)
    if team_dir(root):
        materialize(root)
    return rc


DEP_PIN = re.compile(r"(proofer-tech/dira/packages/([\w.-]+)#\2-v)(\d+)\.(\d+)\.(\d+)")
SYNC_BACKOFF = 1800


def sync(root):
    """P520 결정 3: 큐 apm.yml의 공용 패키지 고정값이 엔진 번들 버전보다 낮으면 올리고 --no-frozen 으로 설치한다. 실패해도 rc 0."""
    team = team_dir(root)
    if not team or os.environ.get("DIRA_APM_NO_INSTALL") == "1":
        return 0
    yml = team / "apm.yml"
    text = yml.read_text()
    pkgs = Path(os.environ.get("DIRA_APM_PACKAGES") or HERE / "packages")
    ups = []

    def bump(m):
        y = pkgs / m.group(2) / "apm.yml"
        v = read_yml(y)["version"] if y.exists() else None
        if not v or not re.fullmatch(r"\d+\.\d+\.\d+", v):
            return m.group(0)
        have = tuple(int(m.group(i)) for i in (3, 4, 5))
        if tuple(int(x) for x in v.split(".")) <= have:
            return m.group(0)
        ups.append((m.group(2), "%s.%s.%s" % have, v))
        return m.group(1) + v

    new = DEP_PIN.sub(bump, text)
    if not ups:
        return 0
    top = max(v for _, _, v in ups)
    fail, lock = team / ".apm-sync-fail", team / ".apm-sync.lock"
    try:
        f = fail.read_text().split()
        if f[0] == top and time.time() - float(f[1]) < SYNC_BACKOFF:
            return 0
    except (OSError, ValueError, IndexError):
        pass
    try:
        lock.mkdir()
    except FileExistsError:
        try:
            os.kill(int((lock / "pid").read_text()), 0)
            return 0  # 다른 tick이 돌고 있다
        except (OSError, ValueError):
            shutil.rmtree(lock, ignore_errors=True)
            try:
                lock.mkdir()
            except OSError:
                return 0
    (lock / "pid").write_text(str(os.getpid()))
    lockf = team / "apm.lock.yaml"
    old_lock = lockf.read_bytes() if lockf.exists() else None
    try:
        yml.write_text(new)
        try:
            rc = install(root, False, keep_root_lock=True)
            err = "install rc %d" % rc if rc else ""
        except (SystemExit, OSError) as e:
            err = str(e) or "install 실패"
        if err:
            yml.write_text(text)
            if old_lock is None:
                lockf.unlink(missing_ok=True)
            else:
                lockf.write_bytes(old_lock)
            fail.write_text("%s %d\n" % (top, time.time()))
            print("SKIP apm-sync %s: %s" % (", ".join(n for n, _, _ in ups), err))
        else:
            fail.unlink(missing_ok=True)
            for n, a, b in ups:
                print("APM-SYNC %s v%s -> v%s" % (n, a, b))
    finally:
        shutil.rmtree(lock, ignore_errors=True)
    return 0


def listing(root, kind):
    """<이름>\t<디렉터리> 줄들. 로컬(<팀>/<kind>s/*)이 같은 이름의 설치본을 가린다."""
    team = team_dir(root)
    rows = {}
    if not team:
        return 3
    base = team / (kind + "s")
    for d in sorted(base.iterdir()) if base.is_dir() else []:
        if d.is_dir():
            rows[d.name] = d
    for n, dirs in sorted(installed(team).items()):
        if n.startswith(kind + "-") and n[len(kind) + 1:] not in rows:
            rows[n[len(kind) + 1:]] = dirs[0]
    for n, d in sorted(rows.items()):
        print("%s\t%s" % (n, d))
    return 0


def gate_key(root):
    h = hashlib.sha256()
    for site in sites(root):
        for p in [site / "apm.lock.yaml", site / "apm.yml"] + sorted((site / "apm_modules").rglob("*")):
            try:
                st = p.stat()
                h.update(("%s %d %d\n" % (p, st.st_mtime_ns, st.st_size)).encode())
            except OSError:
                h.update(("%s -\n" % p).encode())
    return h.hexdigest()


def gate(root):
    """tick 이 claim 전에 부른다. rc 0 통과, 1 불일치(요약 한 줄을 stdout 에). 같은 키로는 성공을 캐시하고 설치는 한 번만 시도한다."""
    if not sites(root):
        return 0
    local = Path(os.environ.get("TICKET_LOCAL") or Path.home() / ".config/dira") / "run"
    local.mkdir(parents=True, exist_ok=True)
    state = local / ("apm-gate-" + hashlib.sha256(str(root).encode()).hexdigest()[:12])
    key = gate_key(root)
    old = state.read_text().split() if state.exists() else []
    if old[:2] == [key, "ok"]:
        return 0
    import io, contextlib
    def quiet(f, *a):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = f(*a)
        return rc, buf.getvalue().strip().splitlines()
    rc, lines = quiet(check, root)
    if rc and os.environ.get("DIRA_APM_NO_INSTALL") != "1" and old[:2] != [key, "tried"]:
        state.write_text(key + " tried")
        if install(root, True) == 0:
            rc, lines = quiet(check, root)
            key = gate_key(root)
    if rc:
        print(lines[0] if lines else "check 실패")
        return 1
    state.write_text(key + " ok")
    return 0


def main(a):
    if not a:
        sys.exit(__doc__)
    cmd, rest = a[0], a[1:]
    if cmd == "ensure-cli":
        print(ensure_cli())
        return 0
    flags = [x for x in rest if x.startswith("--")]
    pos = [x for x in rest if not x.startswith("--")]
    root = Path(pos[0]).resolve() if pos else None
    if cmd == "install":
        return install(root, "--no-frozen" not in flags)
    if cmd == "sync":
        return sync(root)
    if cmd == "list":
        return listing(root, pos[1])
    if cmd == "gate":
        return gate(root)
    if cmd == "check":
        return check(root)
    if cmd == "team":
        t = team_dir(root)
        if t:
            print(t)
        return 0 if t else 3
    if cmd == "materialize":
        return materialize(root)
    if cmd == "resolve":
        rc, msg = resolve(root, *pos[1:3])
        print(msg, file=sys.stdout if rc == 0 else sys.stderr)
        return rc
    if cmd == "skills":
        return skills(root, pos[1])
    sys.exit("모르는 명령: " + cmd)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
