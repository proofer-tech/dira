#!/usr/bin/env python3
"""tunnel.py 테스트. http.server 가짜 중계와 가짜 로컬 서버를 세운다."""
import base64
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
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

    def lport(self):
        return str(self.local.server_port)

    def test_forward_to_port_and_respond(self):
        t = tunnel.ensure_tunnel("p1", self.lport())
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
        os.makedirs(os.path.join(d, "run")); os.makedirs(os.path.join(d, "mcp"))
        json.dump({"url": "http://127.0.0.1:%s/mcp" % self.lport()}, open(os.path.join(d, "run", "mcp.json"), "w"))
        open(os.path.join(d, "mcp", "token"), "w").write("local-tok\n")
        out = tunnel.forward("mcp", "mcp", req("/mcp"))
        self.assertEqual(out["status"], 201)
        h = Local.seen[0][2]
        self.assertEqual(h.get("Authorization"), "Bearer local-tok")
        self.assertNotIn("Origin", h)
        self.assertEqual(Local.seen[0][1], "/mcp?a=1")

    def test_same_tunnel_id_on_restart(self):
        a = tunnel.ensure_tunnel("p2", "1")
        b = tunnel.ensure_tunnel("p2", "1")
        self.assertEqual(a["tunnel_id"], b["tunnel_id"])
        self.assertEqual(oct(os.stat(tunnel.tunnel_file("p2")).st_mode & 0o777), "0o600")

    def test_connect_failure_502(self):
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        self.assertEqual(tunnel.forward("p3", str(port), req())["status"], 502)

    def test_down_deletes(self):
        t = tunnel.ensure_tunnel("p4", "1")
        self.assertEqual(tunnel.down("p4"), 0)
        self.assertIn(("DELETE", "/api/tunnel/v1/tunnels/" + t["tunnel_id"], "Bearer dta_x", b""), Relay.log)
        self.assertFalse(os.path.exists(tunnel.tunnel_file("p4")))


if __name__ == "__main__":
    unittest.main()
