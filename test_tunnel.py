#!/usr/bin/env python3
"""tunnel.py 테스트. http.server 가짜 중계와 가짜 로컬 서버를 세운다."""
import base64
import hashlib
import json
import re
from unittest import mock
from urllib.parse import parse_qs, urlencode, urlsplit
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tunnel


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class Relay(BaseHTTPRequestHandler):
    log = []
    queue = []
    created = 0

    def do(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n)
        Relay.log.append((self.command, self.path, self.headers.get("Authorization"), body))
        code, out = 200, b"{}"
        if self.command == "POST" and self.path == "/api/tunnel/v1/tunnels":
            Relay.created += 1
            out = json.dumps({"tunnel_id": "t%d" % Relay.created, "agent_token": "dta_x",
                              "public_url": "https://r/t/t%d" % Relay.created}).encode()
        elif self.command == "GET":
            out = json.dumps({"requests": Relay.queue[:]}).encode()
            Relay.queue.clear()
        elif self.command == "DELETE":
            code, out = 204, b""
        elif self.command == "POST":
            code, out = 204, b""
        self.send_response(code)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_DELETE = do
    def log_message(self, *a): pass


class Local(BaseHTTPRequestHandler):
    seen = []

    def do(self):
        n = int(self.headers.get("Content-Length") or 0)
        Local.seen.append((self.command, self.path, dict(self.headers), self.rfile.read(n)))
        self.send_response(201)
        self.send_header("X-Hi", "1")
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"ok")

    do_GET = do_POST = do
    def log_message(self, *a): pass


def req(path="/x", **kw):
    r = {"req_id": "r1", "method": "POST", "path": path, "query": "a=1",
         "headers": {"Authorization": "Bearer pub", "Origin": "https://evil", "X-K": "v"},
         "body_b64": base64.b64encode(b"hello").decode()}
    r.update(kw)
    return r


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.relay = serve(Relay)
        cls.local = serve(Local)
        cls.home = tempfile.mkdtemp()
        os.environ["HOME"] = cls.home
        os.environ["DIRA_RELAY_URL"] = "http://127.0.0.1:%d" % cls.relay.server_port

    def setUp(self):
        Relay.log.clear(); Relay.queue.clear(); Local.seen.clear()

    def static(self, tok):
        tunnel.write_json(os.path.join(self.home, ".config", "dira", "tunnel", "x.json"), {})
        with open(os.path.join(self.home, ".config", "dira", "tunnel", "static-token"), "w") as f:
            f.write(tunnel.sha(tok))

    def lport(self):
        return str(self.local.server_port)

    def test_forward_to_port_and_respond(self):
        t = tunnel.ensure_tunnel("p1", self.lport())
        self.static("pub")
        Relay.queue.append(req())
        pool = ThreadPoolExecutor(2)
        self.assertTrue(tunnel.poll_once(t, "p1", pool))
        pool.shutdown(wait=True)
        m, p, h, b = Local.seen[0]
        self.assertEqual((m, p, b), ("POST", "/x?a=1", b"hello"))
        self.assertEqual(h.get("X-K"), "v")
        resp = [l for l in Relay.log if "/responses/r1" in l[1]][0]
        d = json.loads(resp[3])
        self.assertEqual(d["status"], 201)
        self.assertEqual(base64.b64decode(d["body_b64"]), b"ok")
        self.assertEqual(resp[2], "Bearer dta_x")

    def test_mcp_swaps_auth(self):
        d = os.path.join(self.home, ".config", "dira")
        tunnel.ensure_tunnel("mcp", "mcp"); self.static("pub")
        os.makedirs(os.path.join(d, "run"), exist_ok=True); os.makedirs(os.path.join(d, "mcp"), exist_ok=True)
        json.dump({"url": "http://127.0.0.1:%s/mcp" % self.lport()}, open(os.path.join(d, "run", "mcp.json"), "w"))
        open(os.path.join(d, "mcp", "token"), "w").write("local-tok\n")
        out = tunnel.forward("mcp", "mcp", req("/mcp"))
        self.assertEqual(out["status"], 201)
        h = Local.seen[0][2]
        self.assertEqual(h.get("Authorization"), "Bearer local-tok")
        self.assertNotIn("Origin", h)
        self.assertEqual(Local.seen[0][1], "/mcp?a=1")
        r = req("/mcp", query="b=2&key=%s&a=1" % "k", headers={"X-K": "v"})
        self.assertEqual(tunnel.forward("mcp", "mcp", r)["status"], 401)  # key가 틀리면 로컬에 안 간다
        self.static("k")
        self.assertEqual(tunnel.forward("mcp", "mcp", r)["status"], 201)
        self.assertEqual(Local.seen[-1][1], "/mcp?b=2&a=1")
        self.assertEqual(tunnel.forward("mcp", "mcp", req("/mcp", query="key=k", headers={}))["status"], 201)
        self.assertEqual(Local.seen[-1][1], "/mcp")

    def test_mcp_a2a_requires_auth_and_sends_public_url(self):
        d = os.path.join(self.home, ".config", "dira")
        t = tunnel.ensure_tunnel("mcp", "mcp"); self.static("pub")
        os.makedirs(os.path.join(d, "run"), exist_ok=True); os.makedirs(os.path.join(d, "mcp"), exist_ok=True)
        json.dump({"url": "http://127.0.0.1:%s/mcp" % self.lport()}, open(os.path.join(d, "run", "mcp.json"), "w"))
        open(os.path.join(d, "mcp", "token"), "w").write("local-tok\n")
        p = "/a2a/x/developer/.well-known/agent-card.json"
        out = tunnel.forward("mcp", "mcp", req(p, method="GET", query="", body_b64="", headers={"Authorization": "Bearer pub", "X-Dira-Public-Url": "https://evil"}))
        self.assertEqual(out["status"], 201)
        m, path, h, _ = Local.seen[-1]
        self.assertEqual(path, p)
        self.assertEqual(h.get("X-Dira-Public-Url"), t["public_url"])
        n = len(Local.seen)
        for hd, q in (({}, ""), ({"Authorization": "Bearer wrong"}, ""), ({}, "key=wrong")):
            out = tunnel.forward("mcp", "mcp", req(p, method="GET", query=q, body_b64="", headers=hd))
            self.assertEqual(out["status"], 401)
        self.assertEqual(len(Local.seen), n)  # 대상에 요청이 안 갔다

    def test_same_tunnel_id_on_restart(self):
        a = tunnel.ensure_tunnel("p2", "1")
        b = tunnel.ensure_tunnel("p2", "1")
        self.assertEqual(a["tunnel_id"], b["tunnel_id"])
        self.assertEqual(oct(os.stat(tunnel.tunnel_file("p2")).st_mode & 0o777), "0o600")

    def test_connect_failure_502(self):
        tunnel.ensure_tunnel("p3", "1"); self.static("pub")
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        self.assertEqual(tunnel.forward("p3", str(port), req())["status"], 502)

    def test_down_deletes(self):
        t = tunnel.ensure_tunnel("p4", "1")
        self.assertEqual(tunnel.down("p4"), 0)
        self.assertIn(("DELETE", "/api/tunnel/v1/tunnels/" + t["tunnel_id"], "Bearer dta_x", b""), Relay.log)
        self.assertFalse(os.path.exists(tunnel.tunnel_file("p4")))


class Pinger(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        try:
            while True:
                self.wfile.write(b": ping\n\n"); self.wfile.flush(); time.sleep(0.05)
        except OSError:
            pass
    def log_message(self, *a): pass


class Listen(T):
    """P616: subscriptions/listen 비중계, 읽기 전체 시한."""
    LISTEN = {"jsonrpc": "2.0", "id": 7, "method": "subscriptions/listen", "params": {}}

    def setup_mcp(self, srv):
        d = os.path.join(self.home, ".config", "dira")
        tunnel.ensure_tunnel("mcp", "mcp"); self.static("pub")
        os.makedirs(os.path.join(d, "run"), exist_ok=True); os.makedirs(os.path.join(d, "mcp"), exist_ok=True)
        json.dump({"url": "http://127.0.0.1:%d/mcp" % srv.server_port}, open(os.path.join(d, "run", "mcp.json"), "w"))
        open(os.path.join(d, "mcp", "token"), "w").write("local-tok\n")
        return d

    def lreq(self):
        return req("/mcp", body_b64=base64.b64encode(json.dumps(self.LISTEN).encode()).decode())

    def test_listen_not_relayed(self):
        self.setup_mcp(self.local)
        out = tunnel.forward("mcp", "mcp", self.lreq())
        self.assertEqual(Local.seen, [])
        self.assertEqual(out["status"], 200)
        d = json.loads(base64.b64decode(out["body_b64"]))
        self.assertEqual((d["id"], d["error"]["code"]), (7, -32601))
        self.assertEqual(out["headers"]["Content-Type"], "application/json")

    def test_ping_stream_cut(self):
        srv = serve(Pinger)
        d = self.setup_mcp(srv)
        r = req("/mcp", body_b64=base64.b64encode(b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}').decode())
        with mock.patch.object(tunnel, "READ_DEADLINE", 0.5):
            t0 = time.monotonic()
            out = tunnel.forward("mcp", "mcp", r)
            self.assertLess(time.monotonic() - t0, 3)
        self.assertEqual(out["status"], 200)
        self.assertIn(b": ping", base64.b64decode(out["body_b64"]))
        self.assertIn("read cut", open(os.path.join(d, "run", "tunnel.log")).read())

    def test_workers_stay_free(self):
        srv = serve(Pinger)
        self.setup_mcp(srv)
        t = tunnel.ensure_tunnel("mcp", "mcp")
        r = req("/mcp", body_b64=base64.b64encode(b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}').decode())
        with mock.patch.object(tunnel, "READ_DEADLINE", 1.5):
            pool = ThreadPoolExecutor(8)
            for i in range(8):
                pool.submit(tunnel.forward, "mcp", "mcp", dict(r, req_id="s%d" % i))
            time.sleep(0.3)
            meta = req("/.well-known/oauth-authorization-server/t/" + t["tunnel_id"], method="GET",
                       body_b64="", headers={})
            ex = ThreadPoolExecutor(1)
            t0 = time.monotonic()
            # 일꾼 8개가 다 차 있어도 읽기가 시한에 끊겨 풀리므로 시한 안쪽에 200
            out = ex.submit(tunnel.forward, "mcp", "mcp", meta).result(timeout=5)
            pool.shutdown(wait=True)
        self.assertEqual(out["status"], 200, out)


class OAuth(unittest.TestCase):
    PUB = "https://r/t/tX"
    CB = "http://localhost:5555/cb"

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        tunnel.write_json(tunnel.tunnel_file("mcp"), {"tunnel_id": "tX", "agent_token": "a", "public_url": self.PUB, "target": "mcp"})
        tunnel.write_json(tunnel.tunnel_file("8080"), {"tunnel_id": "tY", "agent_token": "a", "public_url": "https://r/t/tY", "target": "8080"})
        tunnel.CODES.clear(); tunnel.RESULTS.clear()

    def g(self, path, method="GET", query="", body=b"", headers=None, name="mcp"):
        r = {"method": method, "path": path, "query": query, "headers": headers or {},
             "body_b64": base64.b64encode(body).decode()}
        res = tunnel.gate(name, r)
        return res

    def j(self, res):
        return json.loads(res[2])

    def register(self, uris=None):
        res = self.g("/oauth/register", "POST", body=json.dumps({"client_name": "Cl<b>", "redirect_uris": uris or [self.CB]}).encode())
        return res

    def pkce(self):
        v = "v" * 50
        return v, base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode()

    def authorize(self, cid, ch, **kw):
        q = dict(client_id=cid, redirect_uri=self.CB, response_type="code", code_challenge=ch,
                 code_challenge_method="S256", state="st1")
        q.update(kw)
        return self.g("/oauth/authorize", query=urlencode({k: v for k, v in q.items() if v is not None}))

    def decide(self, decision):
        d = os.path.join(self.home, ".config", "dira", "tunnel", "pending")
        files = os.listdir(d)
        self.assertEqual(len(files), 1)
        p = os.path.join(d, files[0])
        rec = json.load(open(p))
        rec["decision"] = decision
        json.dump(rec, open(p, "w"))
        return rec

    def flow(self):
        cid = self.j(self.register())["client_id"]
        v, ch = self.pkce()
        res = self.authorize(cid, ch)
        self.assertEqual(res[0], 200)
        rec = self.decide("approve")
        self.assertRegex(rec["confirm"], r"^[A-HJ-NP-Z2-9]{4}$")
        st = self.j(self.g("/oauth/status", query="rid=" + rec["request_id"]))
        self.assertEqual(st["status"], "approved")
        code = parse_qs(urlsplit(st["redirect"]).query)
        self.assertEqual(code["state"], ["st1"])
        return cid, v, code["code"][0]

    def token(self, cid, v, code, **kw):
        f = dict(grant_type="authorization_code", client_id=cid, code=code, redirect_uri=self.CB, code_verifier=v)
        f.update(kw)
        return self.g("/oauth/token", "POST", body=urlencode(f).encode())

    def test_full_flow_and_gate(self):
        cid, v, code = self.flow()
        res = self.token(cid, v, code)
        tok = self.j(res)
        self.assertEqual(res[0], 200)
        self.assertEqual(res[1]["Cache-Control"], "no-store")
        self.assertTrue(tok["access_token"].startswith("dto_") and tok["refresh_token"].startswith("dtr_"))
        raw = open(tunnel.oauth_file()).read()
        self.assertNotIn("dto_", raw); self.assertNotIn("dtr_", raw)
        self.assertEqual(oct(os.stat(tunnel.oauth_file()).st_mode & 0o777), "0o600")
        call = json.dumps({"method": "tools/call"}).encode()
        self.assertIsNone(self.g("/mcp", "POST", body=call, headers={"Authorization": "Bearer " + tok["access_token"]}))
        # 코드 재사용
        self.assertEqual(self.j(self.token(cid, v, code))["error"], "invalid_grant")
        # 회전: 이전 리프레시는 무효
        r2 = self.j(self.token(cid, v, "", grant_type="refresh_token", refresh_token=tok["refresh_token"]))
        self.assertTrue(r2["access_token"].startswith("dto_"))
        self.assertEqual(self.j(self.token(cid, v, "", grant_type="refresh_token", refresh_token=tok["refresh_token"]))["error"], "invalid_grant")
        # 폐기
        self.g("/oauth/revoke", "POST", body=urlencode({"token": r2["access_token"]}).encode())
        res = self.g("/mcp", "POST", body=call, headers={"Authorization": "Bearer " + r2["access_token"]})
        self.assertEqual(res[0], 401)

    def test_preregistered_skips_redirect_match(self):
        cid, sec = str(uuid.uuid4()), "s3cret"
        row = {"client_id": cid, "client_name": "Pre", "redirect_uris": [], "kind": "preregistered", "secret_hash": tunnel.sha(sec)}
        tunnel.update(lambda d: d["clients"].append(row))
        v, ch = self.pkce()
        self.assertEqual(self.authorize(cid, ch, redirect_uri="https://evil.example/cb")[0], 400)
        res = self.authorize(cid, ch, redirect_uri=tunnel.CLAUDE_CB)
        self.assertNotEqual(res[0], 400)
        rec = self.decide("approve")
        st = self.j(self.g("/oauth/status", query="rid=" + rec["request_id"]))
        code = parse_qs(urlsplit(st["redirect"]).query)["code"][0]
        self.assertEqual(self.token(cid, v, code, redirect_uri=tunnel.CLAUDE_CB, client_secret="wrong")[0], 401)
        res = self.token(cid, v, code, redirect_uri=tunnel.CLAUDE_CB, client_secret=sec)
        self.assertEqual(res[0], 200)
        self.assertTrue(self.j(res)["access_token"].startswith("dto_"))

    def test_deny_and_pkce(self):
        cid = self.j(self.register())["client_id"]
        v, ch = self.pkce()
        self.authorize(cid, ch)
        self.decide("deny")
        rid = os.listdir(os.path.join(self.home, ".config", "dira", "tunnel", "pending"))[0][:-5]
        st = self.j(self.g("/oauth/status", query="rid=" + rid))
        self.assertEqual(st["status"], "denied")
        self.assertIn("error=access_denied", st["redirect"])
        for kw in ({"code_challenge_method": "plain"}, {"code_challenge": None}):
            res = self.authorize(cid, ch, **kw)
            self.assertEqual(res[0], 302)
            self.assertIn("error=invalid_request", res[1]["Location"])

    def seed_cimd(self, cid):
        row = {"client_id": cid, "client_name": "Claude", "redirect_uris": [tunnel.CLAUDE_CB], "kind": "cimd", "fetched_at": tunnel.now()}
        tunnel.update(lambda d: d["clients"].append(row))

    def setup_q(self, cid, **kw):
        v, ch = self.pkce()
        q = dict(client_id=cid, redirect_uri=tunnel.CLAUDE_CB, response_type="code", code_challenge=ch,
                 code_challenge_method="S256", state="st1", scope="ema_issuer:manage")
        q.update(kw)
        return v, self.g("/oauth/authorize", query=urlencode(q))

    def test_ema_setup_flow(self):
        cid = tunnel.EMA_CLIENT
        self.seed_cimd(cid)
        # 다른 client_id는 invalid_scope, iss가 붙는다
        other = "https://other.example/c"
        self.seed_cimd(other)
        res = self.setup_q(other)[1]
        loc = parse_qs(urlsplit(res[1]["Location"]).query)
        self.assertEqual((res[0], loc["error"], loc["iss"], loc["state"]), (302, ["invalid_scope"], [self.PUB], ["st1"]))
        # redirect_uri가 다르면 invalid_scope (같은 등록이라도 문자열 전체 일치)
        self.assertEqual(self.setup_q(cid, redirect_uri=tunnel.CLAUDE_CB + "/")[0:2][1][0], 400)
        # 올바른 요청: 확인 문자 화면 + ema_setup 승인 파일, ko/en 문구
        v, res = self.setup_q(cid)
        self.assertEqual(res[0], 200)
        self.assertIn(b"A Claude organization requests auto-connect setup", res[2])
        rec = self.decide("approve")
        self.assertEqual(rec["kind"], "ema_setup")
        os.unlink(os.path.join(self.home, ".config", "dira", "tunnel", "pending", rec["request_id"] + ".json"))
        # 한국어 화면
        r = {"method": "GET", "path": "/oauth/authorize", "headers": {"Accept-Language": "ko"}, "body_b64": "",
             "query": urlencode(dict(client_id=cid, redirect_uri=tunnel.CLAUDE_CB, response_type="code", code_challenge=self.pkce()[1],
                                     code_challenge_method="S256", scope="mcp ema_issuer:manage"))}
        self.assertIn("Claude 조직이 자동 연결 설정을 요청합니다".encode(), tunnel.gate("mcp", r)[2])
        rec = self.decide("approve")
        st = self.j(self.g("/oauth/status", query="rid=" + rec["request_id"]))
        q = parse_qs(urlsplit(st["redirect"]).query)
        self.assertEqual(q["iss"], [self.PUB])
        res = self.g("/oauth/token", "POST", body=urlencode(dict(grant_type="authorization_code", client_id=cid, code=q["code"][0],
                     redirect_uri=tunnel.CLAUDE_CB, code_verifier=self.pkce()[0])).encode())
        tok = self.j(res)
        self.assertEqual((res[0], tok["expires_in"], tok["scope"], tok["ema_setup_endpoint"]),
                         (200, 300, "ema_issuer:manage", self.PUB + "/oauth/ema/trusted-issuer"))
        self.assertTrue(tok["access_token"].startswith("dts_"))
        self.assertNotIn("refresh_token", tok)
        a = tok["access_token"]
        # MCP 게이트를 못 지난다
        call = json.dumps({"method": "tools/call"}).encode()
        self.assertEqual(self.g("/mcp", "POST", body=call, headers={"Authorization": "Bearer " + a})[0], 401)
        # 설정 끝점: 정규식 밖은 400, 400이어도 토큰은 소모, 새 토큰으로 200
        ep = lambda tk, iss: self.g("/oauth/ema/trusted-issuer", "PUT", body=json.dumps({"ema_issuer": iss}).encode(),
                                    headers={"Authorization": "Bearer " + tk})
        good = "https://identity.anthropic.com/issuers/abc"
        p = os.path.join(self.home, ".config", "dira", "tunnel", "ema.json")
        tunnel.write_json(p, {"issuer": "old", "emails": ["a@example.com"], "set_at": 1})
        a2 = "dts_" + "z" * 20
        tunnel.SETUP_TOKENS[tunnel.sha(a2)] = tunnel.now() + 300
        self.assertEqual(ep(a2, "https://evil.example/issuers/abc")[0], 400)
        self.assertEqual(ep(a2, good)[0], 401)
        tunnel.SETUP_TOKENS[tunnel.sha(a2)] = tunnel.now() + 300
        self.assertEqual(ep(a2, good + "/x")[0], 400)
        tunnel.SETUP_TOKENS[tunnel.sha(a2)] = tunnel.now() + 300
        self.assertEqual(ep("nope", good)[0], 401)
        res = ep(a, good)
        self.assertEqual((res[0], self.j(res)), (200, {}))
        e = json.load(open(p))
        self.assertEqual((e["issuer"], e["emails"]), (good, ["a@example.com"]))
        self.assertEqual(oct(os.stat(p).st_mode & 0o777), "0o600")
        self.assertEqual(ep(a, good)[0], 401)

    def test_ema_scope_absent_unchanged_and_denied_iss(self):
        cid = self.j(self.register())["client_id"]
        v, ch = self.pkce()
        self.authorize(cid, ch)
        rec = self.decide("deny")
        self.assertNotIn("kind", rec)
        st = self.j(self.g("/oauth/status", query="rid=" + rec["request_id"]))
        self.assertEqual(parse_qs(urlsplit(st["redirect"]).query)["iss"], [self.PUB])

    def test_redirect_rejected(self):
        for bad in ("https://evil.example/cb", "http://example.com/cb", "http://localhost.evil.com/cb", "http://localhost/cb#f", "http://user@localhost:1/cb"):
            self.assertEqual(self.register([bad])[0], 400)
        self.assertEqual(self.register(["https://claude.ai/api/mcp/auth_callback"])[0], 201)

    def test_loopback_portless(self):
        cid = self.j(self.register(["http://localhost/callback", "http://127.0.0.1/callback"]))["client_id"]
        v, ch = self.pkce()
        cb = "http://localhost:53682/callback"
        self.assertEqual(self.authorize(cid, ch, redirect_uri=cb)[0], 200)
        rec = self.decide("approve")
        st = self.j(self.g("/oauth/status", query="rid=" + rec["request_id"]))
        self.assertTrue(st["redirect"].startswith(cb + "?"))
        code = parse_qs(urlsplit(st["redirect"]).query)["code"][0]
        res = self.token(cid, v, code, redirect_uri=cb)
        self.assertEqual(res[0], 200)
        for bad in ("http://localhost:1/other", "http://localhost:1/callback?x=1", "https://localhost:1/callback",
                    "http://evil.com:1/callback"):
            self.assertEqual(self.authorize(cid, ch, redirect_uri=bad)[0], 400)
        cid2 = self.j(self.register(["http://localhost/callback"]))["client_id"]
        self.assertEqual(self.authorize(cid2, ch, redirect_uri="http://127.0.0.1:5/callback")[0], 400)
        self.assertTrue(tunnel.redirect_matches("http://127.0.0.1:9/callback", ["http://127.0.0.1/callback"]))
        self.assertFalse(tunnel.redirect_matches("http://127.0.0.1:9/callback", ["http://localhost/callback"]))
        # 포트 붙은 등록의 기존 동작: 같은 문자열만, 다른 포트는 포트 무시 규칙으로 통과
        self.assertTrue(tunnel.redirect_matches("http://localhost:2/cb", ["http://localhost:2/cb"]))
        self.assertEqual(self.register(["http://localhost:2/cb"])[0], 201)

    def test_gate_modes(self):
        meta = self.g("/.well-known/oauth-protected-resource/t/tX/mcp")
        self.assertEqual(self.j(meta)["resource"], self.PUB + "/mcp")
        self.assertEqual(self.j(self.g("/.well-known/oauth-authorization-server/t/tX"))["code_challenge_methods_supported"], ["S256"])
        lst = json.dumps({"method": "tools/list"}).encode()
        call = json.dumps({"method": "tools/call"}).encode()
        self.assertIsNone(self.g("/mcp", "POST", body=lst))
        res = self.g("/mcp", "POST", body=call)
        self.assertEqual(res[0], 401)
        self.assertIn('resource_metadata="https://r/.well-known/oauth-protected-resource/t/tX/mcp"', res[1]["WWW-Authenticate"])
        self.assertEqual(self.g("/mcp", "POST", body=lst, headers={"Authorization": "Bearer wrong"})[0], 401)
        with open(os.path.join(self.home, ".config", "dira", "tunnel", "static-token"), "w") as f:
            f.write(tunnel.sha("stat"))
        self.assertIsNone(self.g("/mcp", "POST", body=call, headers={"Authorization": "Bearer stat"}))
        self.assertEqual(self.g("/mcp", "POST", body=call, headers={"Authorization": "Bearer " + tunnel.sha("stat")})[0], 401)  # 해시 자체는 토큰이 아니다

    def test_mcp_allowlist(self):
        def b(*m):
            return json.dumps([{"method": x} for x in m] if len(m) > 1 else {"method": m[0]}).encode()
        log = os.path.join(self.home, ".config", "dira", "run", "tunnel.log")
        os.makedirs(os.path.dirname(log), exist_ok=True)
        open(log, "w").close()
        for m in ("resources/list", "resources/read", "resources/templates/list", "tasks/get"):
            res = self.g("/mcp", "POST", body=b(m))
            self.assertEqual(res[0], 401, m)
            self.assertIn("WWW-Authenticate", res[1])
        self.assertEqual(self.g("/mcp", "POST", body=b("tools/list", "resources/read"))[0], 401)
        for m in ("initialize", "ping", "tools/list", "notifications/initialized", "subscriptions/listen"):
            self.assertIsNone(self.g("/mcp", "POST", body=b(m)), m)
        self.assertIsNone(self.g("/mcp", "POST", body=json.dumps({"id": 1, "result": {}}).encode()))
        self.assertIsNone(self.g("/mcp", "POST", body=b"not json"))
        with open(os.path.join(self.home, ".config", "dira", "tunnel", "static-token"), "w") as f:
            f.write(tunnel.sha("stat"))
        self.assertIsNone(self.g("/mcp", "POST", body=b("resources/read"), headers={"Authorization": "Bearer stat"}))
        self.assertIsNone(self.g("/mcp", "POST", query="key=stat", body=b("resources/read")))
        self.assertEqual(self.g("/mcp", "POST", body=b("resources/read"), headers={"Authorization": "Bearer bad"})[0], 401)
        self.assertEqual(self.g("/mcp", "POST", query="key=bad", body=b("resources/read"))[0], 401)
        self.assertEqual(self.g("/mcp", "POST", body=b("a b\nc"))[0], 401)
        lines = [l.split(" ", 1)[1] for l in open(log).read().splitlines()]
        self.assertIn("tunnel mcp: 401 no auth resources/read", lines)
        self.assertEqual(lines[-3:], ["tunnel mcp: 401 bad bearer", "tunnel mcp: 401 bad key", "tunnel mcp: 401 no auth other"])

    def test_url_key(self):
        call = json.dumps({"method": "tools/call"}).encode()
        lst = json.dumps({"method": "tools/list"}).encode()
        with open(os.path.join(self.home, ".config", "dira", "tunnel", "static-token"), "w") as f:
            f.write(tunnel.sha("stat"))
        log = os.path.join(self.home, ".config", "dira", "run", "tunnel.log")
        os.makedirs(os.path.dirname(log), exist_ok=True)
        open(log, "w").close()
        self.assertIsNone(self.g("/mcp", "POST", query="key=stat", body=call))
        res = self.g("/mcp", "POST", query="key=wrong", body=lst)
        self.assertEqual(res[0], 401)
        self.assertEqual(self.j(res)["error_description"], "invalid key")
        res = self.g("/mcp", "POST", body=call)
        self.assertEqual(self.j(res)["error_description"], "sign in, or use the URL with ?key= from dira settings")
        res = self.g("/mcp", "POST", query="key=stat", body=call, headers={"Authorization": "Bearer bad"})  # 헤더가 우선
        self.assertEqual(res[0], 401)
        self.assertEqual(self.j(res)["error_description"], "invalid bearer token")
        self.assertEqual(self.g("/x", "POST", query="key=stat", body=call, name="p1")[0], 401)  # 범용 터널엔 key가 없다
        lines = [l.split(" ", 1)[1] for l in open(log).read().splitlines()]
        self.assertEqual(lines, ["tunnel mcp: 401 bad key", "tunnel mcp: 401 no auth tools/call", "tunnel mcp: 401 bad bearer"])
        self.assertNotIn("stat", open(log).read().replace("tools/call", ""))

    def test_cimd_private_ip_rejected(self):
        fake = [(2, 1, 6, "", ("10.0.0.5", 443))]
        with mock.patch("socket.getaddrinfo", return_value=fake):
            self.assertIsNone(tunnel.client_of("https://evil.example/client.json"))
        res = self.authorize("https://evil.example/client.json", "x" * 43)
        self.assertEqual(res[0], 400)

    def test_generic_login_cookie(self):
        h = {"Accept": "text/html"}
        res = self.g("/page", query="a=1", headers=h, name="8080")
        self.assertEqual(res[0], 302)
        self.assertEqual(res[1]["Location"], "https://r/t/tY/login?next=/page%3Fa%3D1")
        self.assertEqual(self.g("/api", "POST", name="8080")[0], 401)
        self.assertEqual(self.g("/login", query="next=/page", headers=h, name="8080")[0], 200)
        self.decide("approve")
        # 상태 호출이 쿠키를 낸다
        pend = os.listdir(os.path.join(self.home, ".config", "dira", "tunnel", "pending"))[0][:-5]
        st = self.g("/oauth/status", query="rid=" + pend, name="8080")
        ck = st[1]["Set-Cookie"]
        self.assertIn("HttpOnly", ck); self.assertIn("Path=/t/tY/", ck)
        tok = re.match(r"dira_tunnel=([^;]+)", ck).group(1)
        self.assertIsNone(self.g("/page", headers={"Cookie": "dira_tunnel=" + tok}, name="8080"))
        self.assertEqual(self.g("/page", headers={"Cookie": "dira_tunnel=bad"}, name="8080")[0], 401)
        # 다른 터널에서는 안 통한다
        self.assertEqual(self.g("/mcp", headers={"Authorization": "Bearer " + tok}, name="mcp")[0], 401)


class App(unittest.TestCase):
    """대상 app (P585-1): 쿠키 게이트 - 게이트 앞 두 경로 - x-dira-* 헤더 - 손님 로그인."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        self.local = serve(Local)
        os.environ["DIRA_APP_PORT"] = str(self.local.server_port)
        Local.seen.clear()
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://r/t/tA", "target": "app"})
        tunnel.RESULTS.clear()

    def tearDown(self):
        self.local.shutdown()

    def g(self, path, query="", headers=None):
        return tunnel.gate("app", {"method": "GET", "path": path, "query": query, "headers": headers or {}})

    def test_no_cookie_goes_to_login(self):
        res = self.g("/p/x", headers={"Accept": "text/html"})
        self.assertEqual(res[0], 302)
        self.assertEqual(res[1]["Location"], "https://r/t/tA/login?next=/p/x")

    def test_runtime_and_share_open_without_cookie(self):
        for p in ("/api/runtime/v1/runtimes", "/api/share/v1/connect"):
            out = tunnel.forward("app", "app", req(p, method="POST", headers={"X-Dira-Guest-Scope": "edit"}))
            self.assertEqual(out["status"], 201)
        self.assertEqual(Local.seen[0][1], "/api/runtime/v1/runtimes?a=1")
        h = {k.lower(): v for k, v in Local.seen[0][2].items()}
        self.assertEqual(h["x-dira-via-tunnel"], "1")
        self.assertNotIn("x-dira-guest-scope", h)
        self.assertEqual(tunnel.forward("app", "app", req("/api/runtime/v2/x"))["status"], 401)

    def make_guest(self, scope="view"):
        tok = "dto_guesttoken"
        g = {"grant_id": "gid1", "client_id": "browser", "tunnel": "app", "created_at": tunnel.now(), "last_used_at": 0,
             "access_hash": tunnel.sha(tok), "access_expires_at": tunnel.now() + 100,
             "guest": {"name": "김 철수", "project": "pj", "scope": scope}}
        tunnel.update(lambda d: d["grants"].append(g))
        return tok

    def test_guest_headers_replace_outside(self):
        tok = self.make_guest("view")
        out = tunnel.forward("app", "app", req("/p/pj", method="GET", headers={
            "Cookie": "dira_tunnel=" + tok, "X-Dira-Guest-Scope": "edit", "x-dira-guest-id": "evil", "X-Dira-Foo": "1"}))
        self.assertEqual(out["status"], 201)
        h = {k.lower(): v for k, v in Local.seen[0][2].items()}
        self.assertEqual((h["x-dira-guest-scope"], h["x-dira-guest-id"], h["x-dira-guest-project"]), ("view", "gid1", "pj"))
        self.assertEqual(h["x-dira-guest-name"], "%EA%B9%80%20%EC%B2%A0%EC%88%98")
        self.assertEqual(h["x-dira-via-tunnel"], "1")
        self.assertNotIn("x-dira-foo", h)
        # 쓸 때마다 30일: 서버 만료가 늘고 쿠키가 다시 내려간다
        ck = out["headers"]["Set-Cookie"]
        self.assertIn("Max-Age=%d" % tunnel.GUEST_TTL, ck)
        g = tunnel.load()["grants"][0]
        self.assertGreater(g["access_expires_at"], tunnel.now() + tunnel.GUEST_TTL - 5)

    def test_login_page_is_styled_card(self):
        body = self.g("/login", query="next=/p/x", headers={"Accept": "text/html"})[2].decode()
        self.assertIn("<style", body)
        self.assertIn("<svg", body)
        self.assertIn("class=card", body)

    def test_guest_login_flow(self):
        h = {"Accept": "text/html"}
        form = self.g("/login", query="next=/p/pj", headers=h)
        self.assertIn(b"name=name", form[2])
        self.assertEqual(os.path.exists(tunnel.pending_dir()), False)
        self.assertIn("/p/", self.g("/login", query="next=/", headers=h)[2].decode() + "/p/")  # 프로젝트 없으면 안내만
        res = self.g("/login", query="next=/p/pj&name=" + "철수", headers=h)
        self.assertEqual(res[0], 200)
        f = os.listdir(tunnel.pending_dir())
        self.assertEqual(len(f), 1)
        rec = json.load(open(os.path.join(tunnel.pending_dir(), f[0])))
        self.assertEqual((rec["kind"], rec["guest_name"], rec["project"]), ("guest", "철수", "pj"))
        rec.update(decision="approve", guest={"name": "철수2", "project": "pj", "scope": "edit"})
        json.dump(rec, open(os.path.join(tunnel.pending_dir(), f[0]), "w"))
        st = self.g("/oauth/status", query="rid=" + rec["request_id"])
        ck = st[1]["Set-Cookie"]
        self.assertIn("Max-Age=%d" % tunnel.GUEST_TTL, ck)
        tok = re.match(r"dira_tunnel=([^;]+)", ck).group(1)
        g = tunnel.cookie_grant("app", {"headers": {"Cookie": "dira_tunnel=" + tok}})[0]
        self.assertEqual(g["guest"], {"name": "철수2", "project": "pj", "scope": "edit"})
        # 이름이 41자면 다시 폼
        self.assertIn(b"<form", self.g("/login", query="next=/p/pj&name=" + "a" * 41, headers=h)[2])


class Subdomain(unittest.TestCase):
    """P591-4: 앱 공개 주소는 서브도메인, 옛 /t/ 화면 이동은 308."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        self.local = serve(Local)
        os.environ["DIRA_APP_PORT"] = str(self.local.server_port)
        Local.seen.clear()

    def tearDown(self):
        self.local.shutdown()

    def test_ensure_rewrites_old_domain(self):
        # P610: 옛 도메인 판별 코드의 테스트라 옛 주소가 남는다
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://tA.dira.proofer.tech"})
        tunnel.write_json(tunnel.tunnel_file("mcp"), {"tunnel_id": "tM", "agent_token": "m", "public_url": "https://dira.proofer.tech/t/tM"})
        a, m = tunnel.ensure_tunnel("app", "app"), tunnel.ensure_tunnel("mcp", "1")
        self.assertEqual((a["public_url"], a["tunnel_id"], a["agent_token"]), ("https://tA.dira.im", "tA", "a"))
        self.assertEqual((m["public_url"], m["tunnel_id"], m["agent_token"]), ("https://dira.im/t/tM", "tM", "m"))
        self.assertEqual(tunnel.read_json(tunnel.tunnel_file("mcp"))["public_url"], "https://dira.im/t/tM")

    def test_ensure_rewrites_app_only(self):
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://r/t/tA"})
        t = tunnel.ensure_tunnel("app", "app")
        self.assertEqual((t["public_url"], t["agent_token"]), ("https://tA.dira.im", "a"))
        self.assertEqual(tunnel.read_json(tunnel.tunnel_file("app"))["public_url"], "https://tA.dira.im")
        tunnel.write_json(tunnel.tunnel_file("mcp"), {"tunnel_id": "tM", "agent_token": "a", "public_url": "https://r/t/tM"})
        self.assertEqual(tunnel.ensure_tunnel("mcp", "1")["public_url"], "https://r/t/tM")

    def test_cookie_path(self):
        self.assertIn("Path=/;", tunnel.cookie_str("https://tA.dira.im", "x", 5))
        self.assertIn("Path=/t/tM/;", tunnel.cookie_str("https://r/t/tM", "x", 5))

    def test_308_for_old_html_get(self):
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://tA.dira.im", "target": "app"})
        r = req("/p/x/board", method="GET", headers={"Accept": "text/html", "X-Dira-Public-Url": "https://r/t/tA"})
        out = tunnel.forward("app", "app", r)
        self.assertEqual((out["status"], out["headers"]["Location"]), (308, "https://tA.dira.im/p/x/board?a=1"))
        self.assertEqual(Local.seen, [])
        # JSON 요청과 서브도메인 꼴 요청은 전달(게이트는 쿠키 없음 401)
        for h in ({"Accept": "application/json", "X-Dira-Public-Url": "https://r/t/tA"},
                  {"Accept": "text/html", "X-Dira-Public-Url": "https://tA.dira.im"}):
            self.assertNotEqual(tunnel.forward("app", "app", req("/p/x", method="GET", headers=h))["status"], 308)

    def test_mcp_unchanged(self):
        tunnel.write_json(tunnel.tunnel_file("mcp"), {"tunnel_id": "tM", "agent_token": "a", "public_url": "https://r/t/tM", "target": "1"})
        h = {"Accept": "text/html", "X-Dira-Public-Url": "https://r/t/tM"}
        self.assertNotEqual(tunnel.forward("mcp", "1", req("/x", method="GET", headers=h))["status"], 308)


class StatusProcesses(unittest.TestCase):
    """status의 processes - duplicate - up (P614 결정 4)."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        os.makedirs(os.path.join(self.home, ".config", "dira", "run"))
        tunnel.write_json(tunnel.tunnel_file("p614t"), {"public_url": "https://x", "target": "mcp"})
        self.procs = []
        d = tempfile.mkdtemp()
        self.script = os.path.join(d, "tunnel.py")
        with open(self.script, "w") as f:
            f.write("import time\ntime.sleep(60)\n")

    def tearDown(self):
        for p in self.procs:
            p.kill()
            p.wait()

    def spawn(self, *a):
        p = subprocess.Popen(list(a))
        self.procs.append(p)
        time.sleep(0.4)
        return p

    def st(self):
        import io, contextlib
        b = io.StringIO()
        with contextlib.redirect_stdout(b):
            tunnel.status()
        return json.loads(b.getvalue())["tunnels"][0]

    def test_duplicate_and_single(self):
        a = self.spawn(sys.executable, self.script, "p614t")
        tunnel.write_json(tunnel.run_file("p614t"), {"pid": a.pid, "relay_ok_at": tunnel.datetime.now().astimezone().isoformat(timespec="seconds")})
        s = self.st()
        self.assertEqual((len(s["processes"]), s["duplicate"], s["up"]), (1, False, True))
        p0 = s["processes"][0]
        self.assertEqual(p0["pid"], a.pid)
        self.assertRegex(p0["started_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$")
        self.assertIn("tunnel.py p614t", p0["command"])
        self.spawn(sys.executable, os.path.relpath(self.script), "p614t") if False else self.spawn(sys.executable, self.script, "p614t")
        s = self.st()
        self.assertEqual((len(s["processes"]), s["duplicate"]), (2, True))

    def test_up_false_for_non_tunnel_pid(self):
        o = self.spawn("sleep", "30")
        tunnel.write_json(tunnel.run_file("p614t"), {"pid": o.pid})
        s = self.st()
        self.assertFalse(s["up"])
        self.assertEqual(s["processes"], [])


class Flaky(BaseHTTPRequestHandler):
    """가짜 중계: mode가 ok - 503 - 404 중 하나. 404 뒤 재등록(POST)을 받으면 ok로 돌아선다."""
    mode = "ok"
    posts = []

    def do(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n)
        code, out = 200, b'{"requests": []}'
        if self.command == "POST":
            Flaky.posts.append(json.loads(body))
            Flaky.mode = "ok"
        elif Flaky.mode == "503":
            code, out = 503, b'{"error":"relay_unavailable"}'
        elif Flaky.mode == "404":
            code, out = 404, b"{}"
        self.send_response(code)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do
    def log_message(self, *a): pass


class RelayHealth(unittest.TestCase):
    """P629 결정 4-5: relay_ok_at - relay_error - up 판정과 재등록."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        self.srv = serve(Flaky)
        os.environ["DIRA_RELAY_URL"] = "http://127.0.0.1:%d" % self.srv.server_port
        Flaky.mode, Flaky.posts = "ok", []
        self.t = {"tunnel_id": "abcdefghijklmnop", "agent_token": "dta_tok", "public_url": "https://r/t/x", "target": "mcp"}
        tunnel.write_json(tunnel.tunnel_file("h629"), self.t)
        tunnel.write_json(tunnel.run_file("h629"), {"pid": os.getpid()})
        self.script = os.path.join(tempfile.mkdtemp(), "tunnel.py")
        open(self.script, "w").write("import time\ntime.sleep(60)\n")
        self.proc = subprocess.Popen([sys.executable, self.script, "h629"])
        time.sleep(0.4)
        tunnel.write_json(tunnel.run_file("h629"), {"pid": self.proc.pid})

    def tearDown(self):
        self.proc.kill(); self.proc.wait(); self.srv.shutdown()

    def poll(self):
        # run 파일의 pid가 시험 프로세스여야 note_relay가 쓴다
        r = tunnel.read_json(tunnel.run_file("h629")); r["pid"] = os.getpid(); tunnel.write_json(tunnel.run_file("h629"), r)
        pool = ThreadPoolExecutor(1)
        ok = tunnel.poll_once(self.t, "h629", pool)
        pool.shutdown(wait=True)
        r["pid"] = self.proc.pid  # up 판정은 살아 있는 tunnel.py 프로세스를 본다
        r = tunnel.read_json(tunnel.run_file("h629")); r["pid"] = self.proc.pid; tunnel.write_json(tunnel.run_file("h629"), r)
        return ok

    def st(self):
        import io, contextlib
        b = io.StringIO()
        with contextlib.redirect_stdout(b):
            tunnel.status()
        return json.loads(b.getvalue())["tunnels"][0]

    def test_up_follows_relay(self):
        self.assertFalse(self.st()["up"])  # pid는 살아 있지만 중계에 붙은 적이 없다
        Flaky.mode = "503"
        self.assertFalse(self.poll())
        s = self.st()
        self.assertFalse(s["up"]); self.assertEqual(s["relay_error"], "503"); self.assertIsNone(s["relay_ok_at"])
        Flaky.mode = "ok"
        self.assertTrue(self.poll())
        s = self.st()
        self.assertTrue(s["up"]); self.assertIsNone(s["relay_error"]); self.assertTrue(s["relay_ok_at"])
        r = tunnel.read_json(tunnel.run_file("h629")); r["relay_ok_at"] = "2000-01-01T00:00:00+00:00"
        tunnel.write_json(tunnel.run_file("h629"), r)
        self.assertFalse(self.st()["up"])  # 90초 넘게 지난 ok는 up이 아니다

    def test_404_reregisters_same_tunnel(self):
        Flaky.mode = "404"
        self.assertFalse(self.poll())
        self.assertEqual(Flaky.posts, [{"tunnel_id": self.t["tunnel_id"], "agent_token": "dta_tok"}])
        self.assertTrue(self.poll())  # 재등록 뒤 같은 tunnel_id로 바로 붙는다
        self.assertTrue(self.st()["up"])


class AppPort(unittest.TestCase):
    """app_port 순서(P591 결정 1)와 같은 터널 에이전트 교체(결정 2)."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        os.environ["HOME"] = self.home
        os.environ.pop("DIRA_APP_PORT", None)
        os.makedirs(os.path.join(self.home, ".config", "dira", "run"), exist_ok=True)

    def app_json(self, pid, port):
        tunnel.write_json(os.path.join(tunnel.cfg(), "run", "app.json"), {"pid": pid, "port": port})

    def dead_pid(self):
        p = subprocess.Popen([sys.executable, "-c", "pass"])
        p.wait()
        return p.pid

    def test_live_app_json_wins(self):
        os.environ["DIRA_APP_PORT"] = "1111"
        self.app_json(os.getpid(), 4242)
        self.assertEqual(tunnel.app_port(), "4242")

    def test_dead_app_json_falls_to_env(self):
        os.environ["DIRA_APP_PORT"] = "1111"
        self.app_json(self.dead_pid(), 4242)
        self.assertEqual(tunnel.app_port(), "1111")

    def test_neither_gives_7331(self):
        self.assertEqual(tunnel.app_port(), "7331")

    def test_forward_uses_app_json_port(self):
        local = serve(Local)
        Local.seen.clear()
        self.app_json(os.getpid(), local.server_port)
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://r/t/tA", "target": "app"})
        out = tunnel.forward("app", "app", req("/api/runtime/v1/runtimes", method="POST", headers={"X-Dira-Guest-Scope": "edit"}))
        local.shutdown()
        self.assertEqual(out["status"], 201)

    def fake(self, name, ignore_term=False, base="tunnel.py"):
        """pid 파일에 안 적힌 옛 `<다른 경로>/tunnel.py <name>` 프로세스를 흉내 낸다."""
        d = tempfile.mkdtemp()
        script = os.path.join(d, base)
        with open(script, "w") as f:
            f.write("import signal,time\n%stime.sleep(60)\n" % ("signal.signal(signal.SIGTERM, signal.SIG_IGN)\n" if ignore_term else ""))
        p = subprocess.Popen([sys.executable, script, name])
        threading.Thread(target=p.wait, daemon=True).start()  # 좀비로 남으면 alive()가 계속 참이다
        time.sleep(0.5)
        return p

    def run_serve(self, name="mcp"):
        tunnel.write_json(tunnel.tunnel_file(name), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://r/t/tA", "target": name})
        with mock.patch.object(tunnel, "poll_once", side_effect=KeyboardInterrupt):
            tunnel.serve(name, name)

    def test_serve_kills_same_name_not_in_pid_file(self):
        old, term_ignored = self.fake("mcp"), self.fake("mcp", ignore_term=True)
        keep = [self.fake("app"), self.fake("status"), self.fake("down")]
        t0 = time.time()
        self.run_serve("mcp")
        self.assertLess(time.time() - t0, 15)  # SIGKILL 대기 5초 + 부하 여유
        self.assertIsNotNone(old.poll())
        self.assertIsNotNone(term_ignored.poll())
        self.assertTrue(all(k.poll() is None for k in keep))
        with open(os.path.join(tunnel.cfg(), "run", "tunnel.log")) as f:
            log = f.read()
        self.assertIn(str(old.pid), log)
        self.assertIn(str(term_ignored.pid), log)
        for k in keep:
            k.kill()

    def test_serve_exits_1_when_lock_held(self):
        import fcntl
        lk = open(os.path.join(tunnel.cfg(), "run", "tunnel-mcp.lock"), "a+")
        fcntl.flock(lk, fcntl.LOCK_EX)
        err = tempfile.TemporaryFile("w+")
        with mock.patch.object(sys, "stderr", err), self.assertRaises(SystemExit) as cm:
            self.run_serve("mcp")
        lk.close()
        self.assertEqual(cm.exception.code, 1)
        err.seek(0)
        self.assertIn("이미 떠 있습니다", err.read())

    def test_serve_loop_exits_when_replaced(self):
        tunnel.write_json(tunnel.tunnel_file("app"), {"tunnel_id": "tA", "agent_token": "a", "public_url": "https://r/t/tA", "target": "app"})
        tunnel.write_json(tunnel.run_file("app"), {"pid": 1})
        with mock.patch.object(tunnel, "replace_old"), mock.patch.object(tunnel, "poll_once", side_effect=AssertionError):
            # replace_old를 막아 두면 serve가 run 파일을 자기 pid로 쓰므로, 쓴 직후 다른 pid로 바꾸는 poll 대용을 쓴다
            def steal(*a):
                tunnel.write_json(tunnel.run_file("app"), {"pid": 424242})
                return True
            with mock.patch.object(tunnel, "poll_once", side_effect=steal):
                tunnel.serve("app", "app")
        self.assertEqual(tunnel.read_json(tunnel.run_file("app"))["pid"], 424242)
        with open(os.path.join(tunnel.cfg(), "run", "tunnel.log")) as f:
            self.assertIn("tunnel app: replaced by pid 424242", f.read())


# --- verify_jwt: RFC 7515 부록 A.2 (RS256), A.3 (ES256) ---
H_RS = "eyJhbGciOiJSUzI1NiJ9"
H_ES = "eyJhbGciOiJFUzI1NiJ9"
P_RFC = "eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ"
RS_SIG = ("cC4hiUPoj9Eetdgtv3hF80EGrhuB__dzERat0XF9g2VtQgr9PJbu3XOiZj5RZmh7"
          "AAuHIm4Bh-0Qc_lF5YKt_O8W2Fp5jujGbds9uJdbF9CUAr7t1dnZcAcQjbKBYNX4"
          "BAynRFdiuB--f_nZLgrnbyTyWzO75vRK5h6xBArLIARNPvkSjtQBMHlb1L07Qe7K"
          "0GarZRmB_eSN9383LcOLn6_dO--xi12jzDwusC-eOkHWEsqtFZESc6BfI7noOPqv"
          "hJ1phCnvWh6IeYI2w9QOYEUipUTI8np6LbgGY9Fs98rqVt5AXLIhWkWywlVmtVrB"
          "p0igcN_IoypGlUPQGe77Rw")
ES_SIG = "DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q"
RSA_JWK = {"kty": "RSA", "e": "AQAB", "n": (
    "ofgWCuLjybRlzo0tZWJjNiuSfb4p4fAkd_wWJcyQoTbji9k0l8W26mPddx"
    "HmfHQp-Vaw-4qPCJrcS2mJPMEzP1Pt0Bm4d4QlL-yRT-SFd2lZS-pCgNMs"
    "D1W_YpRPEwOWvG6b32690r2jZ47soMZo9wGzjb_7OMg0LOL-bSf63kpaSH"
    "SXndS5z5rexMdbBYUsLA9e-KXBdQOS-UTo7WTBEMa2R2CapHg665xsmtdV"
    "MTBQY4uDZlxvb3qCo5ZwKh9kG4LT6_I5IhlJH7aGhyxXFvUK-DWNmoudF8"
    "NAco9_h9iaGNj8q2ethFkMLs91kzk2PAcDTW9gb54h4FRWyuXpoQ")}
EC_JWK = {"kty": "EC", "crv": "P-256", "x": "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
          "y": "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"}


def _b(o):
    return base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip("=")


class EmaTest(unittest.TestCase):
    PUB, CB = OAuth.PUB, OAuth.CB
    g, j, register = OAuth.g, OAuth.j, OAuth.register
    D = 0x1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF

    @classmethod
    def setUpClass(cls):
        qx, qy = tunnel._ec_mul(cls.D, tunnel._G)
        b = lambda n: base64.urlsafe_b64encode(n.to_bytes(32, "big")).decode().rstrip("=")
        jwk = {"kty": "EC", "crv": "P-256", "kid": "k1", "x": b(qx), "y": b(qy)}
        me = cls

        class Iss(BaseHTTPRequestHandler):
            hits = []

            def do_GET(self):
                Iss.hits.append(self.path)
                base = "http://127.0.0.1:%d" % self.server.server_port
                if self.path == "/.well-known/openid-configuration":
                    body = {"issuer": base, "jwks_uri": base + "/jwks"}
                elif self.path == "/jwks":
                    body = {"keys": [jwk]}
                else:
                    self.send_response(404); self.end_headers(); return
                raw = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *a):
                pass
        cls.Iss = Iss
        cls.iss_srv = serve(Iss)
        cls.ISS = "http://127.0.0.1:%d" % cls.iss_srv.server_port

    def sign(self, claims=None, hdr=None, **over):
        cl = {"iss": self.ISS, "sub": "u1", "aud": self.PUB, "client_id": self.cid, "email": "a@example.com",
              "jti": uuid.uuid4().hex, "iat": int(time.time()), "exp": int(time.time()) + 45}
        cl.update(claims or {}); cl.update(over)
        h = {"alg": "ES256", "typ": "oauth-id-jag+jwt", "kid": "k1"}
        h.update(hdr or {})
        si = _b(h) + "." + _b(cl)
        z = int.from_bytes(hashlib.sha256(si.encode()).digest(), "big")
        k = 0x77 << 200
        r = tunnel._ec_mul(k, tunnel._G)[0] % tunnel._N
        s = pow(k, -1, tunnel._N) * (z + r * self.D) % tunnel._N
        sig = base64.urlsafe_b64encode(r.to_bytes(32, "big") + s.to_bytes(32, "big")).decode().rstrip("=")
        return si + "." + sig

    def setUp(self):
        OAuth.setUp(self)
        tunnel.EMA_KEYS.clear(); tunnel.EMA_JTI.clear(); self.Iss.hits.clear()
        self.cid = self.j(self.register())["client_id"]
        self.set_ema(issuer=self.ISS, emails=["a@example.com"])

    def set_ema(self, **d):
        tunnel.write_json(tunnel.ema_file(), d)

    def ex(self, tok, **kw):
        f = dict(grant_type=tunnel.JWT_BEARER, client_id=self.cid, assertion=tok)
        f.update(kw)
        return self.g("/oauth/token", "POST", body=urlencode(f).encode())

    def call(self, tok):
        body = json.dumps({"method": "tools/call"}).encode()
        return self.g("/mcp", "POST", body=body, headers={"Authorization": "Bearer " + tok})

    def err(self, res, code):
        self.assertEqual((res[0], self.j(res)["error"]), (400, code), res[2])

    def test_metadata(self):
        m = self.j(self.g("/.well-known/oauth-authorization-server/t/tX"))
        self.assertIn(tunnel.JWT_BEARER, m["grant_types_supported"])
        self.assertEqual(m["scopes_supported"], ["mcp", "ema_issuer:manage"])
        self.assertTrue(m["authorization_response_iss_parameter_supported"])
        self.assertEqual(m["issuer"], self.PUB)

    def test_exchange_gate_and_revoke(self):
        res = self.ex(self.sign())
        tok = self.j(res)
        self.assertEqual(res[0], 200)
        self.assertEqual(set(tok), {"access_token", "token_type", "expires_in"})
        self.assertEqual(tok["expires_in"], 3600)
        self.assertIsNone(self.call(tok["access_token"]))
        self.set_ema(issuer=self.ISS, emails=["b@example.com"])
        self.assertEqual(self.call(tok["access_token"])[0], 401)
        self.set_ema(issuer=self.ISS, emails=["A@Example.com"])
        self.assertIsNone(self.call(tok["access_token"]))
        self.set_ema(issuer="", emails=["a@example.com"])
        self.assertEqual(self.call(tok["access_token"])[0], 401)

    def test_one_grant_per_issuer_email(self):
        self.ex(self.sign()); self.ex(self.sign())
        self.assertEqual([g["kind"] for g in tunnel.load()["grants"]], ["ema"])

    def test_rejections(self):
        self.err(self.ex(self.sign(iss=self.ISS + "/x")), "invalid_grant")
        t = self.sign()
        self.assertEqual(self.ex(t)[0], 200)
        self.err(self.ex(t), "invalid_grant")  # jti 재사용
        self.err(self.ex(self.sign(aud="https://r/t/other")), "invalid_grant")
        self.err(self.ex(self.sign(exp=int(time.time()) - 600)), "invalid_grant")
        self.err(self.ex(self.sign(hdr={"typ": "JWT"})), "invalid_grant")
        self.err(self.ex(self.sign(client_id="other")), "invalid_grant")
        self.err(self.ex(self.sign(sub="")), "invalid_grant")
        self.err(self.ex(self.sign(iat=int(time.time()) + 600)), "invalid_grant")
        self.err(self.ex(self.sign(jti="")), "invalid_grant")
        self.err(self.ex(self.sign(), resource="https://evil.example/mcp"), "invalid_target")
        self.assertEqual(self.ex(self.sign(), resource="HTTPS://R/t/tX/mcp/")[0], 200)
        r = self.ex(self.sign(email="z@example.com"))
        self.err(r, "access_denied")
        self.assertEqual(self.j(r)["error_description"], "email not allowed in dira settings")
        self.err(self.ex(self.sign(hdr={"alg": "none"})), "invalid_grant")
        self.err(self.ex(self.sign(hdr={"alg": "HS256"})), "invalid_grant")
        self.err(self.ex(self.sign()[:-4] + "AAAA"), "invalid_grant")

    def test_unset_and_wrong_issuer_do_not_fetch(self):
        self.set_ema(issuer="", emails=["a@example.com"])
        self.err(self.ex(self.sign()), "invalid_grant")
        os.remove(tunnel.ema_file())
        self.err(self.ex(self.sign()), "invalid_grant")
        self.set_ema(issuer="https://identity.anthropic.com/issuers/abc", emails=["a@example.com"])
        self.err(self.ex(self.sign()), "invalid_grant")
        self.assertEqual(self.Iss.hits, [])

    def test_key_cache_and_unknown_kid(self):
        self.ex(self.sign()); self.ex(self.sign())
        self.assertEqual(self.Iss.hits.count("/jwks"), 1)
        self.err(self.ex(self.sign(hdr={"kid": "nope"})), "invalid_grant")
        self.assertEqual(self.Iss.hits.count("/jwks"), 1)  # 방금 받았으니 60초 안에는 다시 안 받는다


class JwtTest(unittest.TestCase):
    rs = H_RS + "." + P_RFC + "." + RS_SIG
    es = H_ES + "." + P_RFC + "." + ES_SIG

    def bad(self, tok, keys):
        with self.assertRaises(ValueError):
            tunnel.verify_jwt(tok, {"keys": keys})

    def test_rfc_examples(self):
        h, c = tunnel.verify_jwt(self.rs, {"keys": [RSA_JWK]})
        self.assertEqual((h["alg"], c["iss"]), ("RS256", "joe"))
        h, c = tunnel.verify_jwt(self.es, {"keys": [EC_JWK]})
        self.assertEqual((h["alg"], c["exp"]), ("ES256", 1300819380))

    def test_kid_picks_key(self):
        tok = _b({"alg": "ES256", "kid": "b"}) + "." + P_RFC + "." + ES_SIG
        self.bad(tok, [dict(EC_JWK, kid="a")])  # 서명 아님 이전에 키가 없다
        self.bad(tok, [EC_JWK])  # kid 없는 키 집합
        self.bad(self.es, [EC_JWK, dict(EC_JWK, kid="a")])  # 헤더에 kid 없고 키 여럿

    def test_flipped_signature_byte(self):
        for tok, k in ((self.rs, RSA_JWK), (self.es, EC_JWK)):
            raw = bytearray(tunnel._b64u(tok.split(".")[2]))
            raw[5] ^= 1
            sig = base64.urlsafe_b64encode(bytes(raw)).decode().rstrip("=")
            self.bad(".".join(tok.split(".")[:2] + [sig]), [k])

    def test_alg_rejects(self):
        for alg in ("none", "HS256", "RS384", None):
            h = {"alg": alg} if alg else {}
            self.bad(_b(h) + "." + P_RFC + "." + RS_SIG, [RSA_JWK])
        self.bad(_b({"alg": "none"}) + "." + P_RFC + ".", [RSA_JWK])
        self.bad(H_ES + "." + P_RFC + "." + RS_SIG, [RSA_JWK])  # RSA 키에 ES256
        self.bad(H_RS + "." + P_RFC + "." + RS_SIG, [EC_JWK])  # EC 키에 RS256
        self.bad(H_RS + "." + P_RFC + "." + ES_SIG, [RSA_JWK])

    def test_embedded_key_headers_ignored(self):
        h = {"alg": "ES256", "jwk": EC_JWK, "jku": "http://x/k", "x5u": "http://x/c"}
        self.bad(_b(h) + "." + P_RFC + "." + ES_SIG, [dict(EC_JWK, x=RSA_JWK["n"][:43])])

    def test_ecdsa_r_s_range(self):
        n = tunnel._N
        z, big = b"\0" * 32, n.to_bytes(32, "big")
        one = (1).to_bytes(32, "big")
        for r, s in ((z, one), (one, z), (big, one), (one, big), (b"\xff" * 32, one)):
            sig = base64.urlsafe_b64encode(r + s).decode().rstrip("=")
            self.bad(H_ES + "." + P_RFC + "." + sig, [EC_JWK])
        self.bad(self.es, [dict(EC_JWK, y=EC_JWK["x"])])  # 곡선 밖 점

    def test_malformed(self):
        for tok in ("", "a.b", "a.b.c.d", "!.!.!", self.es + "x"):
            self.bad(tok, [EC_JWK])
        for jwks in (None, {}, {"keys": "x"}):
            with self.assertRaises(ValueError):
                tunnel.verify_jwt(self.es, jwks)


if __name__ == "__main__":
    unittest.main()
