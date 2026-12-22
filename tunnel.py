#!/usr/bin/env python3
"""dira tunnel - 로컬 HTTP 서버를 dira.im 중계로 외부에 연다 (P584-3).

  dira tunnel <port>        전경. 공개 URL을 찍고 Ctrl-C까지 돈다
  dira tunnel mcp           대상 = ~/.config/dira/run/mcp.json 의 url
  dira tunnel app           대상 = 지금 뜬 dira 앱(env DIRA_APP_PORT, 기본 7331). 손님 로그인과 x-dira-* 헤더 (P585-1)
  dira tunnel down <이름>   중계의 터널을 지우고 로컬 파일을 지운다
  dira tunnel status        JSON 한 줄

중계 주소는 env DIRA_RELAY_URL(기본 https://dira.im). python3 표준 라이브러리만.
"""
import base64
import contextlib
from datetime import datetime
import fcntl
import hashlib
import hmac
import html
import http.client
import ipaddress
import json
import os
import re
import secrets
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

DEFAULT_RELAY = "https://dira.im"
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


# ---------------------------------------------------------------------------
# OAuth 2.1 인가 서버와 게이트 (P584-4). 모양은 quiry src/lib/oauth.ts. 동의는 앱이 pending 파일에 쓴 결정이다.
# ponytail: 인가 코드와 승인 결과는 프로세스 메모리다(재기동하면 진행 중인 승인 하나가 무효). 저장소 모양이 커지면 파일로.

ACCESS_TTL, REFRESH_TTL, CODE_TTL, COOKIE_TTL, PENDING_TTL, DOC_TTL = 3600, 30 * 86400, 600, 12 * 3600, 300, 300
GUEST_TTL = 30 * 86400  # 손님 쿠키: 쓸 때마다 다시 30일
# P641: 인증 없는 MCP 요청이 쓸 수 있는 메서드(허용 목록). notifications/*는 접두어로 본다
MCP_OPEN_METHODS = ("initialize", "ping", "tools/list", "subscriptions/listen")
OPEN_PREFIX = ("/api/runtime/v1/", "/api/share/v1/")  # 대상 app에서 게이트 앞(토큰 판정은 앱)
DEFAULT_APP_PORT = "7331"
REDIRECT_RE = re.compile(r"^http://(localhost|127\.0\.0\.1)(:\d{1,5})?(/|$)")
CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback"  # 허용 redirect 목록은 상수 하나. 늘리는 것은 한 줄
CONFIRM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 헷갈리는 0 O 1 I 제외
EMA_SCOPE, EMA_CLIENT = "ema_issuer:manage", "https://claude.ai/oauth/mcp-oauth-client-metadata"
EMA_ISSUER_RE = re.compile(r"^https://identity\.anthropic\.com/issuers/[A-Za-z0-9_-]{1,100}$")
SETUP_TTL = 300
SETUP_TOKENS = {}  # sha256(dts_ 토큰) -> expires. 메모리라 재기동하면 비는 것을 받아들인다(수명 300초)
CODES = {}    # sha256(code) -> {client_id, redirect_uri, challenge, expires, resource}
RESULTS = {}  # request_id -> {status, redirect, cookie}
LOCK = threading.RLock()

PAGE = {
    "ko": {"title": "MCP 연결 요청", "who": "%s 이(가) 연결을 요청했습니다", "confirm": "확인 문자",
           "do": "dira 앱에서 승인하세요", "denied": "거절되었습니다.", "expired": "요청이 만료되었습니다. 다시 시도하세요.",
           "ok": "승인되었습니다. 이동합니다.",
           "s_title": "Claude 자동 연결 설정 요청", "s_who": "Claude 조직이 자동 연결 설정을 요청합니다",
           "g_title": "손님 접속 요청", "g_who": "%s 님이 접속을 요청했습니다", "g_name": "이름 (1 - 40자)",
           "g_go": "접속 요청", "g_noproj": "호스트가 보낸 프로젝트 링크로 들어오세요."},
    "en": {"title": "MCP connection request", "who": "%s is requesting access", "confirm": "Confirmation code",
           "do": "Approve it in the dira app", "denied": "Denied.", "expired": "The request expired. Try again.",
           "ok": "Approved. Redirecting.",
           "s_title": "Claude auto-connect setup request", "s_who": "A Claude organization requests auto-connect setup",
           "g_title": "Guest access request", "g_who": "%s is requesting access", "g_name": "Your name (1 - 40 chars)",
           "g_go": "Request access", "g_noproj": "Open the project link the host sent you."},
}


def sha(v):
    return hashlib.sha256(v.encode()).hexdigest()


def rand(prefix):
    return prefix + secrets.token_urlsafe(32)


def hget(req, name):
    for k, v in (req.get("headers") or {}).items():
        if k.lower() == name:
            return v if isinstance(v, str) else (v[0] if v else "")
    return ""


def oauth_file():
    return os.path.join(cfg(), "tunnel", "oauth.json")


@contextlib.contextmanager
def locked():
    os.makedirs(os.path.dirname(oauth_file()), exist_ok=True)
    with LOCK, open(oauth_file() + ".lock", "a+") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        yield


def load():
    d = read_json(oauth_file()) or {}
    d.setdefault("clients", [])
    d.setdefault("grants", [])
    return d


def update(fn):
    with locked():
        d = load()
        r = fn(d)
        write_json(oauth_file(), d)
        return r


def now():
    return int(time.time())


def out(status, body=b"", headers=None, ctype=None):
    if isinstance(body, (dict, list)):
        body, ctype = json.dumps(body).encode(), "application/json"
    elif isinstance(body, str):
        body = body.encode()
    h = {"Cache-Control": "no-store"}
    if ctype:
        h["Content-Type"] = ctype
    h.update(headers or {})
    return status, h, body


def allowed_redirect(u):
    if not isinstance(u, str) or len(u) > 500 or u != u.strip():
        return False
    if u == CLAUDE_CB:
        return True
    if not REDIRECT_RE.match(u):
        return False
    x = urlsplit(u)
    return not x.username and not x.password and not x.fragment and "@" not in x.netloc

# --- JWT 서명 검증 (RS256 - ES256, 표준 라이브러리만) ---
_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_A = _P - 3
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
      0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)
_SHA256_DI = bytes.fromhex("3031300d060960864801650304020105000420")


def _b64u(s):
    if not isinstance(s, str) or not re.fullmatch(r"[A-Za-z0-9_-]*", s):
        raise ValueError("bad base64url")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _int(s):
    return int.from_bytes(_b64u(s), "big")


def _ec_add(p, q):
    if p is None:
        return q
    if q is None:
        return p
    if p[0] == q[0]:
        if (p[1] + q[1]) % _P == 0:
            return None
        l = (3 * p[0] * p[0] + _A) * pow(2 * p[1], -1, _P) % _P
    else:
        l = (q[1] - p[1]) * pow(q[0] - p[0], -1, _P) % _P
    x = (l * l - p[0] - q[0]) % _P
    return (x, (l * (p[0] - x) - p[1]) % _P)


def _ec_mul(k, p):
    r = None
    while k:
        if k & 1:
            r = _ec_add(r, p)
        p = _ec_add(p, p)
        k >>= 1
    return r


def _rs256_ok(jwk, msg, sig):
    n, e = _int(jwk["n"]), _int(jwk["e"])
    k = (n.bit_length() + 7) // 8
    if n.bit_length() < 2048 or e < 3 or e % 2 == 0 or len(sig) != k:
        return False
    s = int.from_bytes(sig, "big")
    if s >= n:
        return False
    em = pow(s, e, n).to_bytes(k, "big")
    t = _SHA256_DI + hashlib.sha256(msg).digest()
    return hmac.compare_digest(em, b"\x00\x01" + b"\xff" * (k - len(t) - 3) + b"\x00" + t)


def _es256_ok(jwk, msg, sig):
    if jwk.get("crv") != "P-256" or len(sig) != 64:
        return False
    qx, qy = _int(jwk["x"]), _int(jwk["y"])
    r, s = int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:], "big")
    if not (0 < r < _N and 0 < s < _N and 0 <= qx < _P and 0 <= qy < _P):
        return False
    if (qy * qy - qx * qx * qx - _A * qx - _B) % _P:
        return False
    z = int.from_bytes(hashlib.sha256(msg).digest(), "big")
    w = pow(s, -1, _N)
    pt = _ec_add(_ec_mul(z * w % _N, _G), _ec_mul(r * w % _N, (qx, qy)))
    return pt is not None and pt[0] % _N == r


def verify_jwt(token, jwks):
    """서명이 맞으면 (헤더, 클레임)을 돌려주고 아니면 ValueError. 만료 - iss - aud는 부른 쪽이 본다."""
    try:
        h64, c64, s64 = token.split(".")
        header, claims, sig = json.loads(_b64u(h64)), json.loads(_b64u(c64)), _b64u(s64)
        keys = jwks["keys"]
    except (AttributeError, KeyError, TypeError, ValueError):
        raise ValueError("malformed jwt")
    if not isinstance(header, dict) or not isinstance(claims, dict) or not isinstance(keys, list):
        raise ValueError("malformed jwt")
    alg = header.get("alg")
    kty = {"RS256": "RSA", "ES256": "EC"}.get(alg)
    if kty is None:
        raise ValueError("unsupported alg")
    # jku - jwk - x5u 헤더는 읽지 않는다. 키는 인자로 받은 JWKS에서만 고른다
    keys = [k for k in keys if isinstance(k, dict)]
    if "kid" in header:
        keys = [k for k in keys if k.get("kid") == header["kid"]]
    elif len(keys) != 1:
        keys = []
    if len(keys) != 1:
        raise ValueError("no matching key")
    jwk = keys[0]
    if jwk.get("kty") != kty or jwk.get("alg", alg) != alg or jwk.get("use", "sig") != "sig":
        raise ValueError("key does not fit alg")
    msg = (h64 + "." + c64).encode("ascii")
    try:
        ok = (_rs256_ok if alg == "RS256" else _es256_ok)(jwk, msg, sig)
    except (KeyError, TypeError, ValueError):
        ok = False
    if not ok:
        raise ValueError("bad signature")
    return header, claims


# --- Claude 조직 자동 연결: jwt-bearer 갈래 (P605-2) ---
JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer"
EMA_KEYS = {}   # iss -> {"jwks", "exp", "tried"} (메모리 캐시)
EMA_JTI = {}    # (iss, jti) -> exp
# ponytail: 캐시와 jti는 프로세스 메모리. 재기동하면 비며 주장 수명(45초)이 짧아 받아들인다


def ema_file():
    return os.path.join(cfg(), "tunnel", "ema.json")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _get_json(url):
    """(JSON, max-age) 또는 (None, 0). 5초 상한, 리다이렉트 안 따름, 본문 256KB 상한."""
    try:
        r = urllib.request.build_opener(_NoRedirect).open(urllib.request.Request(url, headers={"Accept": "application/json"}), timeout=5)
        raw = r.read(262145)
        m = re.search(r"max-age=(\d+)", r.headers.get("Cache-Control") or "")
        return (json.loads(raw) if len(raw) <= 262144 else None), int(m.group(1)) if m else 3600
    except (OSError, ValueError, http.client.HTTPException):
        return None, 0


def ema_jwks(iss, force=False):
    c = EMA_KEYS.get(iss)
    if c and not force and c["exp"] > now():
        return c["jwks"]
    if force and c and now() - c["tried"] < 60:
        return None
    EMA_KEYS[iss] = c = dict(c or {"jwks": None, "exp": 0}, tried=now())
    conf, _ = _get_json(iss.rstrip("/") + "/.well-known/openid-configuration")
    if not isinstance(conf, dict) or conf.get("issuer") != iss or not isinstance(conf.get("jwks_uri"), str):
        return None
    jwks, age = _get_json(conf["jwks_uri"])
    if not isinstance(jwks, dict):
        return None
    c.update(jwks=jwks, exp=now() + min(age, 86400))
    return jwks


def _same_url(a, b):
    x, y = urlsplit(a), urlsplit(b)
    return (x.scheme, (x.hostname or "").lower(), x.port, x.path.rstrip("/"), x.query) == (y.scheme, (y.hostname or "").lower(), y.port, y.path.rstrip("/"), y.query)


def jwt_bearer(c, form, t):
    def bad(code, why):
        return out(400, {"error": code, "error_description": why})
    ema = read_json(ema_file())
    ema = ema if isinstance(ema, dict) else {}
    iss0 = ema.get("issuer")
    if not isinstance(iss0, str) or not iss0:  # (1)
        return bad("invalid_grant", "auto-connect is not set up")
    tok = form.get("assertion") or ""
    try:
        h64, c64, _ = tok.split(".")
        hdr, claims = json.loads(_b64u(h64)), json.loads(_b64u(c64))
    except (ValueError, AttributeError):
        return bad("invalid_grant", "malformed assertion")
    if not isinstance(hdr, dict) or not isinstance(claims, dict):
        return bad("invalid_grant", "malformed assertion")
    if hdr.get("alg") not in ("ES256", "RS256"):  # (2)
        return bad("invalid_grant", "unsupported alg")
    if claims.get("iss") != iss0:  # (3) 키를 받기 전에
        return bad("invalid_grant", "unknown issuer")
    jwks, ok = ema_jwks(iss0), None  # (4)
    for retry in (False, True):
        if retry:
            jwks = ema_jwks(iss0, force=True)
        try:
            if jwks is not None:
                ok = verify_jwt(tok, jwks)
                break
        except ValueError:
            pass
    if not ok:
        return bad("invalid_grant", "signature check failed")
    hdr, claims = ok
    if hdr.get("typ") != "oauth-id-jag+jwt":  # (5)
        return bad("invalid_grant", "bad typ")
    aud, iss = claims.get("aud"), t["public_url"]
    if isinstance(aud, list) and len(aud) == 1:
        aud = aud[0]
    if aud != iss:  # (6)
        return bad("invalid_grant", "bad aud")
    if claims.get("client_id") != c["client_id"]:  # (7)
        return bad("invalid_grant", "client_id mismatch")
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:  # (8)
        return bad("invalid_grant", "missing sub")
    exp, iat = claims.get("exp"), claims.get("iat")
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    if not num(exp) or not num(iat) or exp < now() - 60 or iat > now() + 60:  # (9)
        return bad("invalid_grant", "expired or not yet valid")
    jti = claims.get("jti")
    if not isinstance(jti, str) or not jti:  # (10)
        return bad("invalid_grant", "missing jti")
    with LOCK:
        for k in [k for k, v in EMA_JTI.items() if v + 60 < now()]:
            del EMA_JTI[k]
        if (iss0, jti) in EMA_JTI:
            return bad("invalid_grant", "jti replayed")
        EMA_JTI[(iss0, jti)] = exp
    res = form.get("resource")
    if res and not _same_url(res, iss + "/mcp"):  # (11)
        return bad("invalid_target", "resource mismatch")
    email = claims.get("email")  # (12)
    if not isinstance(email, str) or not ema_allowed(ema, email):
        return bad("access_denied", "email not allowed in dira settings")
    a, res = rand("dto_"), {}

    def up(d):
        g = next((g for g in d["grants"] if g.get("kind") == "ema" and g.get("issuer") == iss0
                  and g.get("email") == email.lower() and g.get("tunnel") == t["name"]), None)
        if g is None:
            g = {"grant_id": str(uuid.uuid4()), "kind": "ema", "issuer": iss0, "email": email.lower(),
                 "tunnel": t["name"], "created_at": now()}
            d["grants"].append(g)
        g.update(client_id=c["client_id"], last_used_at=now(), access_hash=sha(a), access_expires_at=now() + ACCESS_TTL)
    update(up)
    return out(200, {"access_token": a, "token_type": "Bearer", "expires_in": ACCESS_TTL})


def ema_allowed(ema, email):
    em = ema.get("emails")
    return isinstance(em, list) and email.lower() in [x.lower() for x in em if isinstance(x, str)]



def _loop_key(u):
    # RFC 8252 7.3: http 루프백이면 포트를 뺀 (스킴, 호스트, 경로, 쿼리), 아니면 None
    if not isinstance(u, str) or not REDIRECT_RE.match(u):
        return None
    x = urlsplit(u)
    return (x.scheme, x.hostname, x.path, x.query)


def redirect_matches(ru, registered):
    if ru in registered:
        return True
    k = _loop_key(ru)
    return k is not None and any(_loop_key(r) == k for r in registered)


def public_ip_ok(ip):
    a = ipaddress.ip_address(ip)
    return a.is_global and not (a.is_loopback or a.is_link_local or a.is_private or a.is_multicast or a.is_reserved)


def fetch_doc(url):
    """CIMD 문서. https만, 리다이렉트 안 따름, 연결 시점 DNS가 사설이면 거절하고 푼 주소에 그대로 연결한다."""
    u = urlsplit(url)
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.fragment:
        return None
    try:
        ips = [a[4][0] for a in socket.getaddrinfo(u.hostname, u.port or 443, type=socket.SOCK_STREAM)]
        if not ips or not all(public_ip_ok(i) for i in ips):
            return None

        class Pinned(http.client.HTTPSConnection):
            def connect(self):
                sock = socket.create_connection((ips[0], self.port), 5)
                self.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)

        c = Pinned(u.hostname, u.port or 443, timeout=5)
        c.request("GET", (u.path or "/") + ("?" + u.query if u.query else ""), headers={"Accept": "application/json"})
        r = c.getresponse()
        if r.status != 200:
            return None
        raw = r.read(5121)
        return json.loads(raw) if len(raw) <= 5120 else None
    except (OSError, ValueError, http.client.HTTPException):
        return None


def client_of(cid):
    if not isinstance(cid, str):
        return None
    if re.fullmatch(r"[0-9a-fA-F-]{36}", cid):
        return next((c for c in load()["clients"] if c["client_id"] == cid and c.get("kind") != "cimd"), None)
    if not cid.startswith("https://"):
        return None
    hit = next((c for c in load()["clients"] if c["client_id"] == cid and c.get("kind") == "cimd"), None)
    if hit and now() - hit.get("fetched_at", 0) < DOC_TTL:
        return hit
    d = fetch_doc(cid)
    if not isinstance(d, dict) or d.get("client_id") != cid:
        return None
    uris = d.get("redirect_uris")
    if not isinstance(uris, list) or not 1 <= len(uris) <= 10 or not all(allowed_redirect(x) for x in uris):
        return None
    nm = d.get("client_name")
    nm = re.sub(r"[\x00-\x1f\x7f<>]", "", nm).strip()[:100] if isinstance(nm, str) else ""
    row = {"client_id": cid, "client_name": nm or cid, "redirect_uris": uris, "kind": "cimd", "fetched_at": now()}

    def up(d):
        d["clients"] = [c for c in d["clients"] if c["client_id"] != cid] + [row]
    update(up)
    return row


def auth_client(form, req):
    cid, secret = form.get("client_id"), form.get("client_secret")
    m = re.match(r"^Basic (.+)$", hget(req, "authorization"), re.I)
    if m:
        try:
            i, _, sec = base64.b64decode(m.group(1)).decode().partition(":")
            from urllib.parse import unquote
            cid, secret = unquote(i), unquote(sec)
        except (ValueError, UnicodeDecodeError):
            return None
    c = client_of(cid)
    if not c:
        return None
    if not c.get("secret_hash"):
        return c
    return c if hmac.compare_digest(sha(secret or ""), c["secret_hash"]) else None


def mint(grant):
    a, r = rand("dto_"), rand("dtr_")
    grant.update(access_hash=sha(a), access_expires_at=now() + ACCESS_TTL,
                 refresh_hash=sha(r), refresh_expires_at=now() + REFRESH_TTL)
    return a, r


def lang_of(req):
    return "ko" if hget(req, "accept-language").lower().startswith("ko") else "en"


STYLE = (":root{--bg:oklch(1 0 0);--fg:oklch(.145 0 0);--pr:oklch(.205 0 0);--prf:oklch(.985 0 0);--mu:oklch(.97 0 0);--mf:oklch(.556 0 0);--bd:oklch(.922 0 0);--de:oklch(.577 .245 27.325)}"
    "@media(prefers-color-scheme:dark){:root{--bg:oklch(.145 0 0);--fg:oklch(.985 0 0);--pr:oklch(.922 0 0);--prf:oklch(.205 0 0);--mu:oklch(.269 0 0);--mf:oklch(.708 0 0);--bd:oklch(1 0 0/15%);--de:oklch(.704 .191 22.216)}}"
    "*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;background:var(--bg);color:var(--fg);"
    "font:16px/1.5 \"Wanted Sans Variable\",\"Wanted Sans\",Pretendard,system-ui,sans-serif}"
    ".card{width:100%;max-width:24rem;padding:1.5rem;border:1px solid var(--bd);border-radius:.625rem;background:var(--bg)}"
    ".brand{display:flex;align-items:center;gap:.5rem;font-weight:600;margin-bottom:1rem}.brand svg{width:24px;height:24px}"
    "h1{font-size:1.125rem;line-height:1.4;margin:0 0 .75rem;font-weight:600}p{margin:0 0 .75rem}"
    "input[name=name]{display:block;width:100%;font:inherit;padding:.5rem .75rem;color:var(--fg);background:transparent;border:1px solid var(--bd);border-radius:.5rem}"
    "input[name=name]:focus{outline:2px solid var(--mf);outline-offset:0}"
    "button{display:block;width:100%;font:inherit;font-weight:500;padding:.5rem 1rem;cursor:pointer;color:var(--prf);background:var(--pr);border:0;border-radius:.5rem}"
    ".code{display:block;margin:.25rem 0 .75rem;padding:.75rem;text-align:center;background:var(--mu);border-radius:.5rem;"
    "font:2rem ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.2em}"
    ".st{color:var(--mf);font-size:.875rem;margin:0}.st.bad{color:var(--de)}")
LOGO = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='#3E89F7' fill-rule='evenodd' aria-hidden=true><path d='M2 0H10A2 2 0 0 1 12 2V6H30A2 2 0 0 1 32 8V30A2 2 0 0 1 30 32H2A2 2 0 0 1 0 30V2A2 2 0 0 1 2 0ZM10 10H22A2 2 0 0 1 24 12V14A4 4 0 0 0 24 22V24A2 2 0 0 1 22 26H10A2 2 0 0 1 8 24V22A4 4 0 0 0 8 14V12A2 2 0 0 1 10 10Z'/></svg>"


def page(req, status, text, extra="", guest=False, setup=False):
    t = dict(PAGE[lang_of(req)])
    if guest:
        t["title"] = t["g_title"]
    if setup:
        t["title"] = t["s_title"]
    body = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>%s</title>"
            "<style>%s</style><body><main class=card><div class=brand>%s dira</div><h1>%s</h1>%s</main></body>"
            % (html.escape(t["title"]), STYLE, LOGO, html.escape(t["title"]), text + extra))
    return out(status, body, {"X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
                              "Content-Security-Policy": "frame-ancestors 'none'"}, "text/html; charset=utf-8")


def pending_dir():
    return os.path.join(cfg(), "tunnel", "pending")


def start_request(req, t, client_id, client_name, redirect, extra, guest=False):
    """pending 파일을 만들고 승인 대기 화면을 낸다. 앱이 같은 확인 문자로 승인을 묻는다."""
    d = pending_dir()
    os.makedirs(d, exist_ok=True)
    live = 0
    for fn in os.listdir(d):
        pj = read_json(os.path.join(d, fn))
        if not pj or now() - pj.get("created_at", 0) > PENDING_TTL:
            with contextlib.suppress(OSError):
                os.unlink(os.path.join(d, fn))
        else:
            live += 1
    if live >= 20:
        return out(429, {"error": "too_many_pending"})
    rid = secrets.token_urlsafe(16)
    confirm = "".join(secrets.choice(CONFIRM_CHARS) for _ in range(4))
    rec = dict(extra, request_id=rid, client_id=client_id, client_name=client_name, redirect_uri=redirect,
               code=rand("dtc_"), confirm=confirm, created_at=now())
    fd = os.open(os.path.join(d, rid + ".json"), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(rec, f)
    tx = PAGE[lang_of(req)]
    poll = "%s/oauth/status?rid=%s" % (t["public_url"], rid)
    script = ("<script>var m=%s;var iv=setInterval(function(){fetch(%s).then(function(r){return r.json()}).then(function(j){"
              "if(j.status=='pending')return;clearInterval(iv);var s=document.getElementById('s');s.textContent=m[j.status]||'';"
              "if(j.status=='denied'||j.status=='expired')s.className='st bad';"
              "if(j.redirect)location.href=j.redirect;})},2000)</script>"
              % (json.dumps({"approved": tx["ok"], "denied": tx["denied"], "expired": tx["expired"]}), json.dumps(poll)))
    setup = extra.get("kind") == "ema_setup"
    who = tx["s_who"] if setup else tx["g_who"] if guest else tx["who"]
    text = ("<p>%s</p><p>%s:<b class=code>%s</b></p><p id=s class=st>%s</p>"
            % (html.escape(who if setup else who % client_name), html.escape(tx["confirm"]), confirm, html.escape(tx["do"])))
    return page(req, 200, text, script, guest, setup)


def status_of(req, t, rid):
    r = RESULTS.get(rid)
    if r:
        return out(200, {"status": r["status"], "redirect": r.get("redirect")}, {"Set-Cookie": r["cookie"]} if r.get("cookie") else None)
    p = os.path.join(pending_dir(), "%s.json" % rid)
    pj = read_json(p) if re.fullmatch(r"[A-Za-z0-9_-]{10,40}", rid or "") else None
    if not pj or now() - pj.get("created_at", 0) > PENDING_TTL:
        with contextlib.suppress(OSError):
            os.unlink(p)
        return out(200, {"status": "expired"})
    dec = pj.get("decision")
    if dec not in ("approve", "deny"):
        return out(200, {"status": "pending"})
    with contextlib.suppress(OSError):
        os.unlink(p)
    if pj.get("login"):
        if dec == "deny":
            RESULTS[rid] = {"status": "denied"}
        else:
            g = {"grant_id": str(uuid.uuid4()), "client_id": pj["client_id"], "tunnel": t["name"], "created_at": now(),
                 "last_used_at": now(), "refresh_hash": None, "refresh_expires_at": 0}
            gu = pj.get("guest") if pj.get("kind") == "guest" else None
            if pj.get("kind") == "guest":  # 앱이 guest를 안 썼으면 요청 그대로, 범위는 보기
                gu = gu if isinstance(gu, dict) else {"name": pj.get("guest_name"), "project": pj.get("project"), "scope": "view"}
                g["guest"] = {"name": str(gu.get("name") or "")[:40], "project": str(gu.get("project") or ""),
                              "scope": "edit" if gu.get("scope") == "edit" else "view"}
            ttl = GUEST_TTL if "guest" in g else COOKIE_TTL
            a, _ = mint(g)
            g["access_expires_at"], g["refresh_hash"] = now() + ttl, None
            update(lambda d: d["grants"].append(g))
            ck = cookie_str(t["public_url"], a, ttl)
            RESULTS[rid] = {"status": "approved", "redirect": t["public_url"] + pj["next"], "cookie": ck}
    else:
        sep = "&" if "?" in pj["redirect_uri"] else "?"
        q = {"state": pj["state"]} if pj.get("state") else {}
        q["iss"] = t["public_url"]  # RFC 9207
        if dec == "deny":
            RESULTS[rid] = {"status": "denied", "redirect": pj["redirect_uri"] + sep + urlencode(dict(q, error="access_denied"))}
        else:
            CODES[sha(pj["code"])] = {"client_id": pj["client_id"], "redirect_uri": pj["redirect_uri"], "tunnel": t["name"], "issuer": t["public_url"],
                                      "challenge": pj["code_challenge"], "expires": now() + CODE_TTL,
                                      "setup": pj.get("kind") == "ema_setup"}
            RESULTS[rid] = {"status": "approved", "redirect": pj["redirect_uri"] + sep + urlencode(dict(q, code=pj["code"]))}
    if len(RESULTS) > 200:
        RESULTS.pop(next(iter(RESULTS)))
    r = RESULTS[rid]
    return out(200, {"status": r["status"], "redirect": r.get("redirect")}, {"Set-Cookie": r["cookie"]} if r.get("cookie") else None)


def cookie_str(public_url, tok, ttl):
    return "dira_tunnel=%s; HttpOnly; Secure; SameSite=Lax; Path=%s/; Max-Age=%d" % (tok, urlsplit(public_url).path, ttl)


def guest_login(req, t, nxt, q):
    """대상 app의 로그인: 이름 한 칸을 받고(1 - 40자) 승인 요청 kind guest를 만든다."""
    tx = PAGE[lang_of(req)]
    m = re.match(r"^/p/([^/?#]+)", nxt)
    if not m:
        return page(req, 200, "<p>%s</p>" % html.escape(tx["g_noproj"]), guest=True)
    nm = re.sub(r"[\x00-\x1f\x7f<>]", "", (q.get("name") or [""])[0]).strip()
    if not 1 <= len(nm) <= 40:
        form = ("<form method=get action='%s/login'><input type=hidden name=next value='%s'>"
                "<p><input name=name maxlength=40 required autofocus placeholder='%s'></p>"
                "<button>%s</button></form>"
                % (html.escape(t["public_url"]), html.escape(nxt, quote=True), html.escape(tx["g_name"], quote=True), html.escape(tx["g_go"])))
        return page(req, 200, form, guest=True)
    return start_request(req, t, "browser", nm, t["public_url"] + "/",
                         {"login": True, "next": nxt, "kind": "guest", "guest_name": nm, "project": m.group(1)}, True)


def authorize(req, t, q):
    g = lambda k: (q.get(k) or [""])[0]
    c = client_of(g("client_id"))
    ru = g("redirect_uri")
    # 사전 등록 클라이언트는 등록 주소가 없으므로 허용 목록만 본다. 다른 종류는 등록 주소 일치도 본다
    if not c or not allowed_redirect(ru) or (c.get("kind") != "preregistered" and not redirect_matches(ru, c["redirect_uris"])):
        return page(req, 400, "<p>invalid client or redirect_uri</p>")
    state = g("state")

    def err(code):
        sep = "&" if "?" in ru else "?"
        return out(302, b"", {"Location": ru + sep + urlencode(dict({"state": state} if state else {}, error=code, iss=t["public_url"]))})
    if g("response_type") != "code":
        return err("unsupported_response_type")
    ch = g("code_challenge")
    if g("code_challenge_method") != "S256" or not re.fullmatch(r"[A-Za-z0-9_-]{43,128}", ch):
        return err("invalid_request")
    if g("resource") and g("resource").rstrip("/") != t["public_url"] + "/mcp":
        return err("invalid_target")
    extra = {"code_challenge": ch, "state": state}
    if EMA_SCOPE in g("scope").split():
        if c["client_id"] != EMA_CLIENT or ru != CLAUDE_CB:
            return err("invalid_scope")
        extra["kind"] = "ema_setup"
    return start_request(req, t, c["client_id"], c.get("client_name") or c["client_id"], ru, extra)


def token_endpoint(req, form, t):
    c = auth_client(form, req)
    if not c:
        return out(401, {"error": "invalid_client"})
    gt = form.get("grant_type")
    if gt == "authorization_code":
        with LOCK:
            e = CODES.pop(sha(form.get("code") or ""), None)  # 먼저 사용 처리
        v = form.get("code_verifier") or ""
        ok = (e and e["expires"] > now() and e["client_id"] == c["client_id"] and e["redirect_uri"] == form.get("redirect_uri")
              and re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", v)
              and hmac.compare_digest(base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode(), e["challenge"]))
        if not ok:
            return out(400, {"error": "invalid_grant"})
        if e.get("setup"):  # 빠른 관리자 설정: MCP 게이트를 못 지나는 단기 토큰
            a = rand("dts_")
            with LOCK:
                SETUP_TOKENS[sha(a)] = now() + SETUP_TTL
            return out(200, {"access_token": a, "token_type": "Bearer", "expires_in": SETUP_TTL, "scope": EMA_SCOPE,
                             "ema_setup_endpoint": "%s/oauth/ema/trusted-issuer" % e["issuer"]})
        g = {"grant_id": str(uuid.uuid4()), "client_id": c["client_id"], "tunnel": e["tunnel"],
             "created_at": now(), "last_used_at": now()}
        a, r = mint(g)
        update(lambda d: d["grants"].append(g))
    elif gt == "refresh_token":
        rt = form.get("refresh_token") or ""
        res = {}

        def rot(d):
            g = next((g for g in d["grants"] if g.get("refresh_hash") and hmac.compare_digest(g["refresh_hash"], sha(rt))), None)
            if g and g["client_id"] == c["client_id"] and g["refresh_expires_at"] > now():
                res["a"], res["r"] = mint(g)
        update(rot)
        if not res:
            return out(400, {"error": "invalid_grant"})
        a, r = res["a"], res["r"]
    elif gt == JWT_BEARER:
        return jwt_bearer(c, form, t)
    else:
        return out(400, {"error": "unsupported_grant_type"})
    return out(200, {"access_token": a, "token_type": "Bearer", "expires_in": ACCESS_TTL, "refresh_token": r})


def ema_setup_put(req, body):
    mm = re.match(r"^Bearer (\S+)$", hget(req, "authorization"), re.I)
    with LOCK:
        for k in [k for k, v in SETUP_TOKENS.items() if v <= now()]:
            del SETUP_TOKENS[k]
        ok = bool(mm) and SETUP_TOKENS.pop(sha(mm.group(1)), None) is not None  # 한 번 쓰면 버린다
    if not ok:
        return out(401, {"error": "invalid_token"})
    try:
        v = json.loads(body).get("ema_issuer")
    except (ValueError, AttributeError):
        v = None
    if not isinstance(v, str) or not EMA_ISSUER_RE.fullmatch(v):
        return out(400, {"error": "invalid_request"})
    p = os.path.join(cfg(), "tunnel", "ema.json")
    cur = read_json(p)
    cur = cur if isinstance(cur, dict) else {}
    emails = cur.get("emails")
    write_json(p, dict(cur, issuer=v, emails=emails if isinstance(emails, list) else [], set_at=now()))
    return out(200, {})


def register(req, body):
    try:
        d = json.loads(body or b"{}")
    except ValueError:
        d = None
    uris = d.get("redirect_uris") if isinstance(d, dict) else None
    if not isinstance(uris, list) or not 1 <= len(uris) <= 10 or not all(allowed_redirect(x) for x in uris):
        return out(400, {"error": "invalid_redirect_uri"}, {"Access-Control-Allow-Origin": "*"})
    nm = d.get("client_name")
    nm = re.sub(r"[\x00-\x1f\x7f<>]", "", nm).strip()[:100] if isinstance(nm, str) else ""
    row = {"client_id": str(uuid.uuid4()), "client_name": nm or "MCP client", "redirect_uris": uris, "kind": "dynamic",
           "created_at": now()}
    res = []

    def add(d):
        if sum(c.get("kind") == "dynamic" for c in d["clients"]) >= 200:  # 공개 끝점이라 파일이 자라지 않게 막는다
            return
        d["clients"].append(row)
        res.append(1)
    update(add)
    if not res:
        return out(429, {"error": "too_many_clients"}, {"Access-Control-Allow-Origin": "*"})
    return out(201, {"client_id": row["client_id"], "client_name": row["client_name"], "redirect_uris": uris,
                     "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"],
                     "response_types": ["code"]}, {"Access-Control-Allow-Origin": "*"})


def revoke(form):
    tok = form.get("token") or ""
    h = sha(tok)
    update(lambda d: d.__setitem__("grants", [g for g in d["grants"] if h not in (g.get("access_hash"), g.get("refresh_hash"))]))
    return out(200, {})


def metadata(kind, t):
    iss, res = t["public_url"], t["public_url"] + "/mcp"
    if kind == "resource":
        return {"resource": res, "authorization_servers": [iss]}
    return {"issuer": iss, "authorization_endpoint": iss + "/oauth/authorize", "token_endpoint": iss + "/oauth/token",
            "registration_endpoint": iss + "/oauth/register", "revocation_endpoint": iss + "/oauth/revoke",
            "response_types_supported": ["code"], "grant_types_supported": ["authorization_code", "refresh_token", JWT_BEARER],
            "scopes_supported": ["mcp", "ema_issuer:manage"], "authorization_response_iss_parameter_supported": True,
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "client_id_metadata_document_supported": True}


def valid_static(tok):
    """static-token 파일에는 토큰의 SHA-256 hex가 있다 (앱 createStaticToken)."""
    try:
        with open(os.path.join(cfg(), "tunnel", "static-token")) as f:
            st = f.read().strip()
    except OSError:
        return False
    return bool(st) and hmac.compare_digest(st, sha(tok))


def valid_token(name, tok):
    """(가) dto_ 액세스 토큰이거나 (나) 정적 토큰이면 True."""
    if valid_static(tok):
        return True
    h = sha(tok)
    found = []

    def chk(d):
        for g in d["grants"]:
            if g.get("access_hash") and hmac.compare_digest(g["access_hash"], h):
                if g.get("kind") == "ema":  # 취소는 즉시: 쓸 때마다 ema.json을 다시 읽는다
                    ema = read_json(ema_file())
                    if not (isinstance(ema, dict) and ema.get("issuer") == g.get("issuer") and ema_allowed(ema, g.get("email", ""))):
                        return False
                if g["access_expires_at"] > now() and g.get("tunnel", name) == name:
                    found.append(1)
                    if now() - g.get("last_used_at", 0) > 60:
                        g["last_used_at"] = now()
                        if g.get("guest"):
                            g["access_expires_at"] = now() + GUEST_TTL
                        return True
        return False
    if tok.startswith("dto_"):
        with locked():
            d = load()
            if chk(d):
                write_json(oauth_file(), d)
    return bool(found)


def gate(name, req):
    """접근제어. None이면 통과, (status, headers, body bytes)이면 그 응답이 중계로 간다.
    메타데이터 - /oauth/* - /login은 게이트 앞이다."""
    t = read_json(tunnel_file(name)) or {}
    if not t.get("public_url"):
        return out(401, {"error": "unauthorized"})
    t["name"] = name
    path, method = req.get("path", "/"), req.get("method", "GET").upper()
    cors = {"Access-Control-Allow-Origin": "*"}
    if method == "OPTIONS" and (path.startswith("/oauth/") or path.startswith("/.well-known/")):
        return out(204, b"", dict(cors, **{"Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS", "Access-Control-Allow-Headers": "*"}))
    m = re.fullmatch(r"/\.well-known/oauth-(protected-resource|authorization-server)/t/([^/]+)(/mcp)?", path)
    if m and method == "GET" and m.group(2) == t["tunnel_id"]:
        return out(200, metadata("resource" if m.group(1) == "protected-resource" else "as", t), cors)
    body = base64.b64decode(req.get("body_b64") or "")
    q = parse_qs(req.get("query") or "")
    if path == "/oauth/register" and method == "POST":
        return register(req, body)
    if path == "/oauth/authorize" and method == "GET":
        return authorize(req, t, q)
    if path == "/oauth/ema/trusted-issuer" and method == "PUT":
        return dict_cors(ema_setup_put(req, body))
    if path == "/oauth/status" and method == "GET":
        return status_of(req, t, (q.get("rid") or [""])[0])
    if path in ("/oauth/token", "/oauth/revoke") and method == "POST":
        form = {k: v[0] for k, v in parse_qs(body.decode("utf-8", "replace")).items()}
        return dict_cors(token_endpoint(req, form, t) if path == "/oauth/token" else revoke(form))
    if path == "/login" and method == "GET":
        nxt = (q.get("next") or ["/"])[0]
        nxt = nxt if nxt.startswith("/") and not nxt.startswith("//") else "/"
        if name == "app":
            return guest_login(req, t, nxt, q)
        return start_request(req, t, "browser", PAGE[lang_of(req)]["title"], t["public_url"] + "/", {"login": True, "next": nxt})
    meta = '%s/.well-known/oauth-protected-resource/t/%s/mcp' % (t["public_url"].split("/t/")[0], t["tunnel_id"])
    wa = {"WWW-Authenticate": 'Bearer resource_metadata="%s"' % meta}

    def deny_why(desc, log):
        if name == "mcp":
            log_line("tunnel mcp: 401 " + log)
            return out(401, {"error": "unauthorized", "error_description": desc}, wa)
        return out(401, {"error": "unauthorized"}, wa)
    if name == "app" and path.startswith(OPEN_PREFIX):
        return None
    auth = hget(req, "authorization")
    if auth:
        mm = re.match(r"^Bearer (\S+)$", auth, re.I)
        return None if mm and valid_token(name, mm.group(1)) else deny_why("invalid bearer token", "bad bearer")
    if name == "mcp":
        if path == "/a2a" or path.startswith("/a2a/"):  # P627: /a2a는 토큰 없이 통과하는 길이 없다
            if "key" in q and valid_static(q["key"][0]):
                return None
            return deny_why("a2a requires a bearer token or ?key=", "a2a no auth")
        if "key" in q:  # 로그인 없음: URL 키. 헤더가 없을 때만 본다
            return None if valid_static(q["key"][0]) else deny_why("invalid key", "bad key")
        try:
            j = json.loads(body)
            calls = [x["method"] for x in (j if isinstance(j, list) else [j]) if isinstance(x, dict) and "method" in x]
        except ValueError:
            calls = []
        for c in calls:
            if not (isinstance(c, str) and (c in MCP_OPEN_METHODS or c.startswith("notifications/"))):
                shown = c if isinstance(c, str) and re.fullmatch(r"[A-Za-z0-9/_.-]{1,64}", c) else "other"
                return deny_why("sign in, or use the URL with ?key= from dira settings", "no auth " + shown)
        return None
    ck = re.search(r"(?:^|;\s*)dira_tunnel=([^;\s]+)", hget(req, "cookie"))
    if ck and valid_token(name, ck.group(1)):
        return None
    if method == "GET" and "text/html" in hget(req, "accept"):
        return out(302, b"", {"Location": "%s/login?next=%s" % (t["public_url"], quote(path + ("?" + req["query"] if req.get("query") else "")))})
    return deny_why("", "")


def dict_cors(r):
    r[1]["Access-Control-Allow-Origin"] = "*"
    return r


def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, TypeError, ValueError):
        return False


def app_port():
    """요청마다 (1) 살아 있는 앱의 run/app.json port (2) DIRA_APP_PORT (3) 7331 (P591 결정 1)."""
    r = read_json(os.path.join(cfg(), "run", "app.json")) or {}
    if r.get("port") and alive(r.get("pid")):
        return str(r["port"])
    return os.environ.get("DIRA_APP_PORT") or DEFAULT_APP_PORT


def is_tunnel_py(pid):
    try:
        cmd = subprocess.run(["ps", "-p", str(int(pid)), "-o", "command="], capture_output=True, text=True).stdout
    except (OSError, ValueError):
        return False
    return "tunnel.py" in cmd


def find_same_name(name):
    """ps 명령줄에서 `<..>/tunnel.py <name>`인 프로세스 [{pid, started_at, command}] (P614 결정 1)."""
    try:
        txt = subprocess.run(["ps", "-axo", "pid=,lstart=,command="], capture_output=True, text=True,
                             env=dict(os.environ, LC_ALL="C")).stdout
    except OSError:
        return []
    found = []
    for line in txt.splitlines():
        w = line.split()
        if len(w) < 7 or not w[0].isdigit():
            continue
        args = w[6:]
        if os.path.basename(args[0]) == "grep":  # 검색 명령 자신은 터널이 아니다
            continue
        if not any(os.path.basename(a) == "tunnel.py" and i + 1 < len(args) and args[i + 1] == name
                   for i, a in enumerate(args)):
            continue
        try:
            st = datetime.fromtimestamp(time.mktime(time.strptime(" ".join(w[1:6]), "%a %b %d %H:%M:%S %Y"))).astimezone().isoformat()
        except ValueError:
            st = None
        found.append({"pid": int(w[0]), "started_at": st, "command": " ".join(args)})
    return found


def log_line(msg):
    try:
        with open(os.path.join(cfg(), "run", "tunnel.log"), "a") as f:
            f.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S%z"), msg))
    except OSError:
        pass


def replace_old(name):
    """같은 이름의 다른 tunnel.py를 명령줄로 찾아 SIGTERM, 5초 안에 안 죽으면 SIGKILL (P614 결정 2)."""
    olds = [p["pid"] for p in find_same_name(name) if p["pid"] != os.getpid()]
    for pid in olds:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            continue
        log_line("tunnel %s: killed old pid %s (replaced by pid %s)" % (name, pid, os.getpid()))
    for _ in range(50):
        olds = [p for p in olds if alive(p)]
        if not olds:
            return
        time.sleep(0.1)
    for pid in olds:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
        log_line("tunnel %s: SIGKILL old pid %s" % (name, pid))
    time.sleep(0.2)


def take_lock(name):
    """run/tunnel-<name>.lock을 flock으로 쥔다. 5초 안에 못 잡으면 코드 1로 끝낸다 (P614 결정 3). fd를 돌려준다."""
    path = os.path.join(cfg(), "run", "tunnel-%s.lock" % name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "a+")
    end = time.time() + 5
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            f.seek(0)
            f.truncate()
            f.write(str(os.getpid()))
            f.flush()
            return f
        except OSError:
            if time.time() >= end:
                f.seek(0)
                print("dira tunnel: %s 터널이 이미 떠 있습니다 (pid %s)" % (name, f.read().strip() or "?"), file=sys.stderr)
                f.close()
                sys.exit(1)
            time.sleep(0.1)


def cookie_grant(name, req):
    """요청 쿠키가 가리키는 이 터널의 유효한 grant 또는 None."""
    ck = re.search(r"(?:^|;\s*)dira_tunnel=([^;\s]+)", hget(req, "cookie"))
    if not ck:
        return None, None
    h = sha(ck.group(1))
    g = next((g for g in load()["grants"] if g.get("access_hash") and hmac.compare_digest(g["access_hash"], h)
              and g.get("tunnel", name) == name and g["access_expires_at"] > now() and g.get("kind") != "ema"), None)
    return g, ck.group(1)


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


READ_DEADLINE = 45  # P616: 로컬 응답 본문 읽기 전체 시한(초). 중계 maxDuration 70초 안쪽


def read_capped(resp):
    """본문을 시한까지만 읽는다. (본문, 시한에 걸려 끊었는지)."""
    end, buf = time.monotonic() + READ_DEADLINE, []
    # ponytail: 청크 사이에서만 시한을 본다. 바이트가 한동안 안 오면 urlopen 간격 시한(30초)만큼 더 걸릴 수 있다
    while time.monotonic() < end:
        c = resp.read1(65536)
        if not c:
            return b"".join(buf), False
        buf.append(c)
    return b"".join(buf), True


def listen_probe(req):
    """MCP 본문이 단일 JSON 객체의 subscriptions/listen이면 그 id를 (id,)로, 아니면 None."""
    try:
        d = json.loads(base64.b64decode(req.get("body_b64") or "") or b"null")
    except ValueError:
        return None
    if isinstance(d, dict) and d.get("method") == "subscriptions/listen":
        return (d.get("id"),)
    return None


def forward(name, target, req):
    """요청 하나를 대상에 보내 {status, headers, body_b64}를 돌려준다."""
    if name == "app" and req.get("method", "GET").upper() == "GET" and "text/html" in hget(req, "accept") \
            and "/t/" in hget(req, "x-dira-public-url"):
        pub = (read_json(tunnel_file(name)) or {}).get("public_url")
        if pub and "/t/" not in pub:  # 옛 /t/ 주소의 화면 이동은 서브도메인으로 옮긴다
            loc = pub + req["path"] + ("?" + req["query"] if req.get("query") else "")
            return reply(308, b"", {"Location": loc})
    denied = gate(name, req)
    if denied:
        return reply(denied[0], denied[2], denied[1])
    headers = {k: v for k, v in (req.get("headers") or {}).items() if k.lower() not in HOP}
    if name == "mcp":
        lp = listen_probe(req)
        if lp:
            log_line("tunnel mcp: listen not relayed")
            err = {"jsonrpc": "2.0", "id": lp[0], "error": {"code": -32601,
                   "message": "subscriptions/listen is not available through the dira relay"}}
            return reply(200, json.dumps(err).encode(), {"Content-Type": "application/json"})
        url, tok = mcp_target()
        if not url:
            return reply(502, b"mcp not running")
        for k in [k for k in headers if k.lower() in ("authorization", "origin")]:
            del headers[k]
        headers["Authorization"] = "Bearer " + tok
        for k in [k for k in headers if k.lower().startswith("x-dira-")]:
            del headers[k]  # 밖에서 단 x-dira-*는 믿지 않는다
        headers["X-Dira-Public-Url"] = (read_json(tunnel_file(name)) or {}).get("public_url", "")  # P627: 카드 끝점의 기준
        u = urlsplit(url)
        full = "%s://%s%s" % (u.scheme, u.netloc, req["path"])
    elif name == "app":
        for k in [k for k in headers if k.lower().startswith("x-dira-")]:
            del headers[k]  # 밖에서 단 x-dira-*는 믿지 않는다
        headers["x-dira-via-tunnel"] = "1"
        guest = None
        if not req["path"].startswith(OPEN_PREFIX):
            g, tok = cookie_grant(name, req)
            guest = g.get("guest") if g else None
        if guest:
            headers.update({"x-dira-guest-id": g["grant_id"], "x-dira-guest-project": guest["project"],
                            "x-dira-guest-scope": guest["scope"], "x-dira-guest-name": quote(guest["name"], safe="")})
        full = "http://127.0.0.1:%s%s" % (app_port(), req["path"])
    else:
        full = "http://127.0.0.1:%s%s" % (target, req["path"])
    qs = req.get("query") or ""
    if name == "mcp":  # key는 로컬 MCP로 넘기지 않는다
        qs = "&".join(x for x in qs.split("&") if x and unquote(x.split("=", 1)[0]) != "key")
    if qs:
        full += "?" + qs
    data = base64.b64decode(req.get("body_b64") or "") or None
    r = urllib.request.Request(full, data=data, method=req["method"], headers=headers)
    try:
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                st, hd = resp.status, resp.headers
                body, cut = read_capped(resp)
        except urllib.error.HTTPError as e:
            st, hd = e.code, e.headers
            body, cut = read_capped(e)
        if cut:
            log_line("tunnel %s: read cut after %ss %s" % (name, READ_DEADLINE, req["path"]))
            if "text/event-stream" not in (hd.get("Content-Type") or ""):
                return reply(504)
    except (urllib.error.URLError, OSError) as e:
        if "timed out" in str(e):
            return reply(504)
        return reply(502, str(e).encode())
    out_h = {k: v for k, v in hd.items() if k.lower() not in HOP}
    if name == "app" and guest and not any(k.lower() == "set-cookie" for k in out_h):
        pub = (read_json(tunnel_file(name)) or {}).get("public_url")
        if pub:
            out_h["Set-Cookie"] = cookie_str(pub, tok, GUEST_TTL)  # 쓸 때마다 브라우저 쿠키도 30일로
    return reply(st, body, out_h)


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
    # P610: 저장된 옛 공개 주소(dira.proofer.tech 또는 그 서브도메인)는 dira.im의 같은 꼴로 고쳐 쓴다
    pu = t.get("public_url", "")
    host = pu.split("/")[2] if pu.count("/") >= 2 else ""
    if host == "dira.proofer.tech" or host.endswith(".dira.proofer.tech"):
        t["public_url"] = pu.replace("dira.proofer.tech", "dira.im", 1)
    if name == "app" and "/t/" in t.get("public_url", ""):
        t["public_url"] = "https://%s.dira.im" % t["tunnel_id"]  # P591: 앱은 서브도메인 꼴
    write_json(tunnel_file(name), t)
    return t


def handle(t, name, req):
    res = forward(name, t["target"], req)
    url = "%s/api/tunnel/v1/tunnels/%s/responses/%s" % (relay(), t["tunnel_id"], req["req_id"])
    call("POST", url, json.dumps(res).encode(), t["agent_token"])


RELAY_FRESH = 90  # P629 결정 5: relay_ok_at이 이 초 안이어야 up


def note_relay(name, err=None):
    """폴 결과를 run 파일에 쓴다. 성공이면 relay_ok_at(+relay_error 삭제), 실패면 relay_error. 내 run 파일일 때만."""
    r = read_json(run_file(name))
    if not r or r.get("pid") != os.getpid():
        return
    if err is None:
        r["relay_ok_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
        r.pop("relay_error", None)
    else:
        r["relay_error"] = str(err)[:200]
    write_json(run_file(name), r)


def reregister(t):
    """P629 결정 4: 중계가 터널을 모른다고 하면 저장된 tunnel_id - agent_token으로 다시 등록한다(공개 주소 유지)."""
    st, body = call("POST", relay() + "/api/tunnel/v1/tunnels",
                    json.dumps({"tunnel_id": t["tunnel_id"], "agent_token": t["agent_token"]}).encode(), timeout=15)
    return st == 200


def poll_once(t, name, pool):
    st, body = call("GET", "%s/api/tunnel/v1/tunnels/%s/next?wait=55" % (relay(), t["tunnel_id"]),
                    token=t["agent_token"], timeout=65)
    if st != 200:
        if st in (401, 404):
            note_relay(name, "%s reregistered" % st if reregister(t) else "%s unknown tunnel, reregister failed" % st)
        else:
            note_relay(name, st if st is not None else body.decode("utf-8", "replace"))
        return False
    note_relay(name)
    for req in json.loads(body).get("requests", []):
        pool.submit(handle, t, name, req)
    return True


def serve(name, target):
    t = ensure_tunnel(name, target)
    replace_old(name)
    lock = take_lock(name)
    write_json(run_file(name), {"pid": os.getpid(), "public_url": t["public_url"],
                                "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
    print(t["public_url"] + ("/mcp" if name == "mcp" else ""), flush=True)
    pool = ThreadPoolExecutor(max_workers=8)
    wait = 1
    replaced = False
    try:
        while True:
            cur = (read_json(run_file(name)) or {}).get("pid")
            if cur != os.getpid():
                log_line("tunnel %s: replaced by pid %s" % (name, cur))
                replaced = True
                break
            if poll_once(t, name, pool):
                wait = 1
            else:
                time.sleep(wait)
                wait = min(wait * 2, 30)
    except KeyboardInterrupt:
        pass
    finally:
        if not replaced:
            try:
                os.unlink(run_file(name))
            except OSError:
                pass
        lock.close()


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
        procs = find_same_name(name)
        r = r or {}
        ok_at = r.get("relay_ok_at")
        fresh = False
        try:
            fresh = time.time() - datetime.fromisoformat(ok_at).timestamp() <= RELAY_FRESH
        except (TypeError, ValueError):
            pass
        up = bool(r) and r.get("pid") in [p["pid"] for p in procs] and fresh
        out.append({"name": name, "public_url": t.get("public_url"), "target": t.get("target"), "up": up,
                    "relay_ok_at": ok_at, "relay_error": r.get("relay_error"),
                    "processes": procs, "duplicate": len(procs) > 1})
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
    if argv == ["app"]:
        serve("app", "app")
        return 0
    if len(argv) == 1 and argv[0].isdigit():
        serve(argv[0], argv[0])
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
