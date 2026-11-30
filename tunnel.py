#!/usr/bin/env python3
"""dira tunnel - 로컬 HTTP 서버를 dira.proofer.tech 중계로 외부에 연다 (P584-3).

  dira tunnel <port>        전경. 공개 URL을 찍고 Ctrl-C까지 돈다
  dira tunnel mcp           대상 = ~/.config/dira/run/mcp.json 의 url
  dira tunnel down <이름>   중계의 터널을 지우고 로컬 파일을 지운다
  dira tunnel status        JSON 한 줄

중계 주소는 env DIRA_RELAY_URL(기본 https://dira.proofer.tech). python3 표준 라이브러리만.
"""
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

DEFAULT_RELAY = "https://dira.proofer.tech"
HOP = {"host", "connection", "transfer-encoding", "content-length", "keep-alive"}


def cfg():
    return os.path.join(os.path.expanduser("~"), ".config", "dira")


def relay():
    return (os.environ.get("DIRA_RELAY_URL") or DEFAULT_RELAY).rstrip("/")


def tunnel_file(name):
    return os.path.join(cfg(), "tunnel", "%s.json" % name)


def run_file(name):
    return os.path.join(cfg(), "run", "tunnel-%s.json" % name)


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.tmp.%d" % (path, os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def call(method, url, body=None, token=None, timeout=35):
    """(status, 본문 bytes). 연결 실패는 (None, 사유)."""
    req = urllib.request.Request(url, data=body, method=method)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        return None, str(e).encode()


def gate(name, req):
    """접근제어 자리. 지금은 모두 통과다(None). P584-4가 OAuth를 끼운다.
    막을 때는 (status, headers, body bytes)를 돌려주면 그 응답이 중계로 간다."""
    return None


def mcp_target():
    run = read_json(os.path.join(cfg(), "run", "mcp.json")) or {}
    try:
        with open(os.path.join(cfg(), "mcp", "token")) as f:
            tok = f.read().strip()
    except OSError:
        tok = ""
    return run.get("url"), tok


def reply(status, body=b"", headers=None):
    return {"status": status, "headers": headers or {}, "body_b64": base64.b64encode(body).decode()}


def forward(name, target, req):
    """요청 하나를 대상에 보내 {status, headers, body_b64}를 돌려준다."""
    denied = gate(name, req)
    if denied:
        return reply(*denied)
    headers = {k: v for k, v in (req.get("headers") or {}).items() if k.lower() not in HOP}
    if name == "mcp":
        url, tok = mcp_target()
        if not url:
            return reply(502, b"mcp not running")
        for k in [k for k in headers if k.lower() in ("authorization", "origin")]:
            del headers[k]
        headers["Authorization"] = "Bearer " + tok
        u = urlsplit(url)
        full = "%s://%s%s" % (u.scheme, u.netloc, req["path"])
    else:
        full = "http://127.0.0.1:%s%s" % (target, req["path"])
    if req.get("query"):
        full += "?" + req["query"]
    data = base64.b64decode(req.get("body_b64") or "") or None
    r = urllib.request.Request(full, data=data, method=req["method"], headers=headers)
    try:
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                st, hd, body = resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            st, hd, body = e.code, e.headers, e.read()
    except (urllib.error.URLError, OSError) as e:
        if "timed out" in str(e):
            return reply(504)
        return reply(502, str(e).encode())
    return reply(st, body, {k: v for k, v in hd.items() if k.lower() not in HOP})


def ensure_tunnel(name, target):
    """처음 뜰 때만 만들고 그 뒤로는 같은 tunnel_id를 쓴다."""
    t = read_json(tunnel_file(name))
    if not (t and t.get("tunnel_id")):
        st, body = call("POST", relay() + "/api/tunnel/v1/tunnels", b"{}")
        if st not in (200, 201):
            raise SystemExit("dira tunnel: 터널을 만들지 못했습니다 (%s %s)" % (st, body[:200].decode("utf-8", "replace")))
        d = json.loads(body)
        t = {k: d[k] for k in ("tunnel_id", "agent_token", "public_url")}
    t["target"] = target
    write_json(tunnel_file(name), t)
    return t


def handle(t, name, req):
    res = forward(name, t["target"], req)
    url = "%s/api/tunnel/v1/tunnels/%s/responses/%s" % (relay(), t["tunnel_id"], req["req_id"])
    call("POST", url, json.dumps(res).encode(), t["agent_token"])


def poll_once(t, name, pool):
    st, body = call("GET", "%s/api/tunnel/v1/tunnels/%s/next?wait=25" % (relay(), t["tunnel_id"]),
                    token=t["agent_token"], timeout=40)
    if st != 200:
        return False
    for req in json.loads(body).get("requests", []):
        pool.submit(handle, t, name, req)
    return True


def serve(name, target):
    t = ensure_tunnel(name, target)
    write_json(run_file(name), {"pid": os.getpid(), "public_url": t["public_url"],
                                "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
    print(t["public_url"] + ("/mcp" if name == "mcp" else ""), flush=True)
    pool = ThreadPoolExecutor(max_workers=8)
    wait = 1
    try:
        while True:
            if poll_once(t, name, pool):
                wait = 1
            else:
                time.sleep(wait)
                wait = min(wait * 2, 30)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            os.unlink(run_file(name))
        except OSError:
            pass


def down(name):
    t = read_json(tunnel_file(name))
    if not t:
        print("dira tunnel: %s 터널이 없습니다" % name, file=sys.stderr)
        return 1
    st, _ = call("DELETE", "%s/api/tunnel/v1/tunnels/%s" % (relay(), t["tunnel_id"]), token=t["agent_token"])
    if st not in (204, 401, 404):
        print("dira tunnel: 중계가 지우지 못했습니다 (%s)" % st, file=sys.stderr)
        return 1
    for p in (tunnel_file(name), run_file(name)):
        try:
            os.unlink(p)
        except OSError:
            pass
    return 0


def status():
    d = os.path.join(cfg(), "tunnel")
    out = []
    for fn in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if not fn.endswith(".json") or fn == "oauth.json":
            continue
        name = fn[:-5]
        t = read_json(os.path.join(d, fn)) or {}
        r = read_json(run_file(name))
        up = False
        if r:
            try:
                os.kill(r["pid"], 0)
                up = True
            except (OSError, KeyError, TypeError):
                pass
        out.append({"name": name, "public_url": t.get("public_url"), "target": t.get("target"), "up": up})
    print(json.dumps({"tunnels": out}))
    return 0


def main(argv):
    if argv == ["status"]:
        return status()
    if len(argv) == 2 and argv[0] == "down":
        return down(argv[1])
    if argv == ["mcp"]:
        serve("mcp", "mcp")
        return 0
    if len(argv) == 1 and argv[0].isdigit():
        serve(argv[0], argv[0])
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
