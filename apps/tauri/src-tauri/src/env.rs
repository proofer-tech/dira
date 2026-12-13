// 프로젝트 환경변수 저장소 + 로컬 브리지 + 연결 파일 (P619-4, 결정 5).
// Electron `apps/desktop`의 env-store.ts, env-bridge.ts, env-connect.ts를 옮긴 것이다. 디스크 형식과 HTTP 계약은 그대로다.
// 값은 `dira Safe Storage` 키체인 비밀번호로 만든 Chromium `v10` 암호문(PBKDF2-SHA1 `saltysalt` 1003회, AES-128-CBC, IV 공백 16바이트)만 디스크에 닿는다.
// 로그를 남기지 않고 오류에도 값을 싣지 않는다. Vercel 경로(`vercel/*`)는 `VercelCtx`가 있을 때만 열린다(P619-6b). 없으면 404다.
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use unicode_normalization::UnicodeNormalization;

/// 오류는 코드 문자열 하나다(`EnvErrorCode`와 같은 값). HTTP 상태는 `status`가 정한다.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EnvError(pub &'static str);
type R<T> = Result<T, EnvError>;

pub trait Cipher: Send + Sync {
    fn available(&self) -> bool;
    fn encrypt(&self, plain: &str) -> Result<Vec<u8>, ()>;
    fn decrypt(&self, cipher: &[u8]) -> Result<String, ()>;
}

// ── Chromium v10 암호문 ───────────────────────────────────────────────────

type Enc = cbc::Encryptor<aes::Aes128>;
type Dec = cbc::Decryptor<aes::Aes128>;

fn v10_key(password: &[u8]) -> [u8; 16] {
    let mut k = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password, b"saltysalt", 1003, &mut k);
    k
}

pub fn v10_encrypt(password: &[u8], plain: &str) -> Vec<u8> {
    let mut out = b"v10".to_vec();
    out.extend(Enc::new(&v10_key(password).into(), &[b' '; 16].into()).encrypt_padded_vec_mut::<Pkcs7>(plain.as_bytes()));
    out
}

pub fn v10_decrypt(password: &[u8], data: &[u8]) -> Result<String, ()> {
    let body = data.strip_prefix(b"v10").ok_or(())?;
    let plain = Dec::new(&v10_key(password).into(), &[b' '; 16].into()).decrypt_padded_vec_mut::<Pkcs7>(body).map_err(|_| ())?;
    String::from_utf8(plain).map_err(|_| ())
}

const KEYCHAIN_SERVICE: &str = "dira Safe Storage";

/// macOS 키체인의 `dira Safe Storage` 비밀번호를 `security` CLI로 읽는다. 처음 읽을 때 동의 창이 한 번 뜬다.
/// ponytail: 비밀번호를 프로세스 메모리에 캐시한다. 새로 만들 때 argv로 넘기는 순간이 한 번 있다(security-framework 의존성 대신).
pub struct KeychainCipher(Mutex<Option<Vec<u8>>>);

impl KeychainCipher {
    pub fn new() -> Self {
        KeychainCipher(Mutex::new(None))
    }
    fn find() -> Option<Vec<u8>> {
        let o = std::process::Command::new("security").args(["find-generic-password", "-w", "-s", KEYCHAIN_SERVICE]).output().ok()?;
        if !o.status.success() {
            return None;
        }
        let mut p = o.stdout;
        while p.last() == Some(&b'\n') {
            p.pop();
        }
        (!p.is_empty()).then_some(p)
    }
    /// 읽기는 없으면 실패하고(`create=false`), 쓰기는 Electron처럼 없으면 무작위 비밀번호를 만든다.
    fn password(&self, create: bool) -> Option<Vec<u8>> {
        let mut g = self.0.lock().unwrap();
        if g.is_none() {
            *g = Self::find();
        }
        if g.is_none() && create {
            let mut raw = [0u8; 16];
            getrandom::getrandom(&mut raw).ok()?;
            use base64::Engine;
            let pw = base64::engine::general_purpose::STANDARD.encode(raw);
            let ok = std::process::Command::new("security")
                .args(["add-generic-password", "-a", "dira", "-s", KEYCHAIN_SERVICE, "-w", &pw])
                .status()
                .ok()?
                .success();
            if ok {
                *g = Some(pw.into_bytes());
            }
        }
        g.clone()
    }
}

impl Cipher for KeychainCipher {
    fn available(&self) -> bool {
        cfg!(target_os = "macos")
    }
    fn encrypt(&self, plain: &str) -> Result<Vec<u8>, ()> {
        Ok(v10_encrypt(&self.password(true).ok_or(())?, plain))
    }
    fn decrypt(&self, cipher: &[u8]) -> Result<String, ()> {
        v10_decrypt(&self.password(false).ok_or(())?, cipher)
    }
}

// ── 저장소 ────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
struct Entry {
    name: String,
    cipher: String,
    #[serde(rename = "updatedAt")]
    updated_at: String,
    revision: String,
}
#[derive(Serialize, Deserialize)]
struct FileBody {
    version: u32,
    root: String,
    seq: u64,
    entries: Vec<Entry>,
}

fn name_ok(n: &str) -> bool {
    let mut c = n.chars();
    matches!(c.next(), Some(f) if f.is_ascii_alphabetic() || f == '_') && c.all(|c| c.is_ascii_alphanumeric() || c == '_')
}
fn reserved(n: &str) -> bool {
    matches!(n, "PATH" | "HOME" | "SHELL" | "ENV" | "BASH_ENV" | "NODE_OPTIONS" | "PYTHONPATH")
        || ["LD_", "DYLD_", "TICKET_", "DIRA_"].iter().any(|p| n.starts_with(p))
}
fn validate_name(n: &str) -> R<()> {
    if !name_ok(n) {
        return Err(EnvError("invalid_name"));
    }
    if reserved(n) {
        return Err(EnvError("reserved_name"));
    }
    Ok(())
}
const MAX_VALUE_BYTES: usize = 64 * 1024;

/// 티켓 루트(`.dira`)의 실경로 sha256 앞 32자. 절대경로가 아니거나 실재하지 않는 디렉터리는 거부한다.
pub fn resolve_project(root: &str) -> R<(String, String)> {
    let bad = EnvError("bad_project");
    if !Path::new(root).is_absolute() || root.contains('\0') {
        return Err(bad);
    }
    let real = std::fs::canonicalize(root).map_err(|_| bad)?;
    if !real.is_dir() {
        return Err(bad);
    }
    let real: String = real.to_str().ok_or(bad)?.nfc().collect();
    let key = hex(&Sha256::digest(real.as_bytes()))[..32].to_string();
    Ok((real, key))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `2026-12-13T05:14:27.123Z` - JS `toISOString()`과 같은 형태.
fn iso_now() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
    let (secs, ms) = (d.as_secs() as i64, d.subsec_millis());
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{ms:03}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub struct Store {
    dir: PathBuf,
    cipher: Box<dyn Cipher>,
    // ponytail: 프로젝트 구분 없이 전역 뮤텍스 하나. 프로젝트가 수십 개 되고 서로 막히면 키별 뮤텍스로.
    lock: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf, cipher: Box<dyn Cipher>) -> Self {
        Store { dir, cipher, lock: Mutex::new(()) }
    }

    fn file(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.json"))
    }

    fn load(&self, key: &str, root: &str) -> R<FileBody> {
        let text = match std::fs::read_to_string(self.file(key)) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(FileBody { version: 1, root: root.into(), seq: 0, entries: vec![] }),
            Err(_) => return Err(EnvError("io")),
        };
        // 깨졌으면 덮어쓰지 않는다 - 사람이 파일을 보고 판단한다.
        let b: FileBody = serde_json::from_str(&text).map_err(|_| EnvError("corrupt"))?;
        if b.version != 1 || b.entries.iter().any(|e| !name_ok(&e.name)) {
            return Err(EnvError("corrupt"));
        }
        Ok(b)
    }

    /// 임시 파일(O_EXCL, 0600) -> fsync -> rename. 어느 단계가 실패해도 기존 파일은 그대로다.
    fn save(&self, key: &str, body: &FileBody) -> R<()> {
        let io = |_| EnvError("io");
        std::fs::create_dir_all(&self.dir).map_err(io)?;
        std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(0o700)).map_err(io)?;
        let mut r = [0u8; 6];
        getrandom::getrandom(&mut r).map_err(|_| EnvError("io"))?;
        let tmp = self.dir.join(format!(".{key}.{}.tmp", hex(&r)));
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp).map_err(io)?;
        let w = f.write_all(serde_json::to_string(body).map_err(|_| EnvError("io"))?.as_bytes()).and_then(|_| f.sync_all());
        drop(f);
        let done = w.and_then(|_| std::fs::rename(&tmp, self.file(key)));
        if done.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        done.map_err(io)?;
        std::fs::set_permissions(self.file(key), std::fs::Permissions::from_mode(0o600)).map_err(io)
    }

    fn encrypt(&self, value: &str) -> R<String> {
        use base64::Engine;
        let c = self.cipher.encrypt(value).map_err(|_| EnvError("locked"))?;
        Ok(base64::engine::general_purpose::STANDARD.encode(c))
    }

    fn with<T>(&self, root_in: &str, write: bool, f: impl FnOnce(&mut FileBody) -> R<T>) -> R<T> {
        let (root, key) = resolve_project(root_in)?;
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if !self.cipher.available() {
            return Err(EnvError("locked"));
        }
        let mut b = self.load(&key, &root)?;
        b.root = root;
        let r = f(&mut b)?;
        if write {
            self.save(&key, &b)?;
        }
        Ok(r)
    }

    pub fn list(&self, root: &str) -> R<Vec<Value>> {
        self.with(root, false, |b| {
            // localeCompare 근사: 대소문자 무시, 같으면 소문자 먼저, `_`는 숫자보다 앞.
            let k = |n: &str| n.chars().map(|c| if c == '_' { '\0' } else { c.to_ascii_lowercase() }).collect::<String>();
            let mut v = b.entries.clone();
            v.sort_by(|a, c| k(&a.name).cmp(&k(&c.name)).then_with(|| c.name.cmp(&a.name)));
            Ok(v.iter().map(meta).collect())
        })
    }

    pub fn create(&self, root: &str, name: &str, value: &str) -> R<Value> {
        validate_name(name)?;
        validate_value(value)?;
        self.with(root, true, |b| {
            if b.entries.iter().any(|e| e.name == name) {
                return Err(EnvError("duplicate"));
            }
            let e = Entry { name: name.into(), cipher: self.encrypt(value)?, updated_at: iso_now(), revision: stamp(b) };
            b.entries.push(e.clone());
            Ok(meta(&e))
        })
    }

    pub fn replace(&self, root: &str, name: &str, value: &str, expected: Option<&str>) -> R<Value> {
        validate_name(name)?;
        validate_value(value)?;
        self.with(root, true, |b| {
            let i = b.entries.iter().position(|x| x.name == name).ok_or(EnvError("not_found"))?;
            if Some(b.entries[i].revision.as_str()) != expected {
                return Err(EnvError("conflict"));
            }
            let c = self.encrypt(value)?;
            let rev = stamp(b);
            let e = &mut b.entries[i];
            (e.cipher, e.updated_at, e.revision) = (c, iso_now(), rev);
            Ok(meta(e))
        })
    }

    pub fn delete(&self, root: &str, name: &str, expected: Option<&str>) -> R<Value> {
        validate_name(name)?;
        self.with(root, true, |b| {
            let i = b.entries.iter().position(|x| x.name == name).ok_or(EnvError("not_found"))?;
            if Some(b.entries[i].revision.as_str()) != expected {
                return Err(EnvError("conflict"));
            }
            let gone = b.entries.remove(i);
            b.seq += 1; // 같은 이름을 다시 만들어도 옛 revision이 일치하지 않는다
            Ok(meta(&gone))
        })
    }

    /// 내부 실행 전용 - 선택한 이름의 값을 메모리로 복호화한다. 하나라도 없으면 아무것도 돌려주지 않는다.
    pub fn resolve_for_run(&self, root: &str, names: &[String]) -> R<serde_json::Map<String, Value>> {
        self.with(root, false, |b| {
            let mut out = serde_json::Map::new();
            for n in names {
                validate_name(n)?;
                let e = b.entries.iter().find(|x| &x.name == n).ok_or(EnvError("not_found"))?;
                use base64::Engine;
                let raw = base64::engine::general_purpose::STANDARD.decode(&e.cipher).map_err(|_| EnvError("corrupt"))?;
                out.insert(n.clone(), Value::String(self.cipher.decrypt(&raw).map_err(|_| EnvError("corrupt"))?));
            }
            Ok(out)
        })
    }
}

fn validate_value(v: &str) -> R<()> {
    if v.contains('\0') {
        return Err(EnvError("invalid_value"));
    }
    if v.len() > MAX_VALUE_BYTES {
        return Err(EnvError("too_large"));
    }
    Ok(())
}
fn stamp(b: &mut FileBody) -> String {
    b.seq += 1;
    b.seq.to_string()
}
fn meta(e: &Entry) -> Value {
    json!({"name": e.name, "updatedAt": e.updated_at, "revision": e.revision})
}

// ── 브리지 ────────────────────────────────────────────────────────────────

pub fn derive_token(secret: &str, project_key: &str) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    m.update(project_key.as_bytes());
    hex(&m.finalize().into_bytes())
}

fn status(code: &str) -> u16 {
    match code {
        "invalid_name" | "reserved_name" | "invalid_value" | "bad_project" => 400,
        "too_large" => 413,
        "unauthorized" => 422,
        "duplicate" | "conflict" => 409,
        "not_found" => 404,
        "locked" => 503,
        _ => 500,
    }
}

const MAX_BODY: usize = 1024 * 1024;

struct Req {
    method: String,
    path: String,
    query: Vec<(String, String)>,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    body_too_large: bool,
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut o, mut i) = (Vec::new(), 0);
    while i < b.len() {
        match b[i] {
            b'+' => o.push(b' '),
            b'%' if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() => {
                o.push(u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap());
                i += 2;
            }
            c => o.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&o).into_owned()
}

fn read_req(s: &mut TcpStream) -> Option<Req> {
    s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p;
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
        let n = s.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target) = (first.next()?.to_string(), first.next()?.to_string());
    let headers: Vec<(String, String)> =
        lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
    let (path, q) = target.split_once('?').unwrap_or((&target, ""));
    let query = q
        .split('&')
        .filter(|x| !x.is_empty())
        .map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            (pct_decode(k), pct_decode(v))
        })
        .collect();
    let len: usize = headers.iter().find(|(k, _)| k == "content-length").and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
    let mut body = buf[head_end + 4..].to_vec();
    let too_large = len > MAX_BODY;
    while !too_large && body.len() < len {
        let n = s.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(len);
    Some(Req { method, path: path.to_string(), query, headers, body, body_too_large: too_large })
}

fn handle(store: &Store, vz: Option<&VercelCtx>, secret: &str, port: u16, req: &Req) -> (u16, Value) {
    let h = |k: &str| req.headers.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    if h("origin").is_some() || h("host") != Some(&format!("127.0.0.1:{port}")) {
        return (403, json!({"error": "forbidden"}));
    }
    let Some(op) = req.path.strip_prefix("/env/v1/").filter(|o| {
        matches!(*o, "list" | "create" | "replace" | "delete" | "resolve" | "vercel/status" | "vercel/sync" | "vercel/redeploy" | "vercel/connect" | "vercel/disconnect" | "vercel/token")
    }) else {
        return (404, json!({"error": "not_found"}));
    };
    let get_op = op == "list" || op == "vercel/status";
    if get_op != (req.method == "GET") || (!get_op && req.method != "POST") {
        return (405, json!({"error": "method"}));
    }
    let bearer = h("authorization").and_then(|a| a.strip_prefix("Bearer ")).filter(|t| !t.is_empty() && !t.contains(char::is_whitespace));
    let Some(bearer) = bearer else { return (401, json!({"error": "unauthorized"})) };
    let fail = |e: EnvError| (status(e.0), json!({"error": e.0}));
    let body: Value = if get_op {
        json!({})
    } else if req.body_too_large {
        return fail(EnvError("too_large"));
    } else if req.body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(_) => return fail(EnvError("invalid_value")),
        }
    };
    let project = if get_op { req.query.iter().find(|(k, _)| k == "project").map(|(_, v)| v.as_str()) } else { body["project"].as_str() };
    let Some((root, key)) = project.and_then(|p| resolve_project(p).ok()) else {
        return fail(EnvError("bad_project"));
    };
    use subtle::ConstantTimeEq;
    let want = Sha256::digest(derive_token(secret, &key).as_bytes());
    if !bool::from(want.ct_eq(&Sha256::digest(bearer.as_bytes()))) {
        return (403, json!({"error": "forbidden"})); // 틀린 토큰인지 다른 프로젝트 토큰인지 알려주지 않는다
    }
    let s = |k: &str| body[k].as_str();
    if op.starts_with("vercel/") {
        let Some(vz) = vz else { return (404, json!({"error": "not_found"})) };
        let nonnull = |k: &str| Some(&body[k]).filter(|v| !v.is_null());
        let r: R<Value> = vz.with(store, |link, sync| match op {
            "vercel/status" => Ok(link.status(&root)),
            "vercel/connect" => {
                let r = link.connect(&root, nonnull("projectId"))?;
                if r["state"] == "connected" {
                    let _ = sync.sync(&root); // 연결 직후 한 번
                }
                Ok(r)
            }
            "vercel/redeploy" => sync.redeploy(&root),
            "vercel/sync" => sync.sync(&root),
            "vercel/disconnect" => link.disconnect(&root),
            _ => link.set_token(nonnull("token")),
        });
        return match r {
            Ok(v) => (200, v),
            Err(e) => fail(e),
        };
    }
    // 쓰기가 성공한 직후 그 키만 Vercel에 반영한다. 실패는 삼킨다(다음 동기화가 이어받는다).
    let after = |deleted: bool, r: R<Value>| {
        if let (Some(vz), Some(n), Ok(_)) = (vz, s("name"), &r) {
            let _ = vz.with(store, |_, sync| sync.after_write(&root, n, deleted));
        }
        r
    };
    let r: R<Value> = (|| match op {
        "list" => match vz {
            Some(vz) => vz.with(store, |_, sync| sync.info(&root)),
            None => Ok(json!({"items": store.list(&root)?})),
        },
        "create" => after(false, store.create(&root, s("name").ok_or(EnvError("invalid_name"))?, s("value").ok_or(EnvError("invalid_value"))?)),
        "replace" => after(false, store.replace(&root, s("name").ok_or(EnvError("invalid_name"))?, s("value").ok_or(EnvError("invalid_value"))?, s("expectedRevision"))),
        "resolve" => {
            let names: Option<Vec<String>> = body["names"].as_array().and_then(|a| a.iter().map(|n| n.as_str().map(String::from)).collect());
            Ok(json!({"values": store.resolve_for_run(&root, &names.ok_or(EnvError("invalid_name"))?)?}))
        }
        _ => after(true, store.delete(&root, s("name").ok_or(EnvError("invalid_name"))?, s("expectedRevision"))),
    })();
    match r {
        Ok(v) => (200, v),
        Err(e) => fail(e),
    }
}

/// 127.0.0.1의 빈 포트에 열고 접속마다 스레드 하나가 처리한다. 포트를 돌려준다.
#[cfg(test)]
pub fn listen(store: Arc<Store>, secret: String) -> std::io::Result<u16> {
    listen_with(store, None, secret)
}

pub fn listen_with(store: Arc<Store>, vz: Option<Arc<VercelCtx>>, secret: String) -> std::io::Result<u16> {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = l.local_addr()?.port();
    std::thread::spawn(move || {
        for conn in l.incoming().flatten() {
            let (store, vz, secret) = (store.clone(), vz.clone(), secret.clone());
            std::thread::spawn(move || {
                let mut c = conn;
                let Some(req) = read_req(&mut c) else { return };
                let (code, body) = handle(&store, vz.as_deref(), &secret, port, &req);
                let text = body.to_string();
                let _ = write!(
                    c,
                    "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncache-control: no-store\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{text}",
                    text.len()
                );
            });
        }
    });
    Ok(port)
}

// ── Vercel 연결 (P619-6b) ────────────────────────────────────────────────

impl Cipher for Arc<KeychainCipher> {
    fn available(&self) -> bool {
        <KeychainCipher as Cipher>::available(self)
    }
    fn encrypt(&self, plain: &str) -> Result<Vec<u8>, ()> {
        <KeychainCipher as Cipher>::encrypt(self, plain)
    }
    fn decrypt(&self, cipher: &[u8]) -> Result<String, ()> {
        <KeychainCipher as Cipher>::decrypt(self, cipher)
    }
}

impl crate::vercel::Cipher for Arc<KeychainCipher> {
    fn available(&self) -> bool {
        <KeychainCipher as Cipher>::available(self)
    }
    // ponytail: 암호화가 실패하면 빈 암호문이 되어 복호화에서 None으로 돌아온다(토큰이 없는 것으로 본다).
    fn encrypt(&self, plain: &str) -> Vec<u8> {
        <KeychainCipher as Cipher>::encrypt(self, plain).unwrap_or_default()
    }
    fn decrypt(&self, cipher: &[u8]) -> Option<String> {
        <KeychainCipher as Cipher>::decrypt(self, cipher).ok()
    }
}

fn to_meta(v: &Value) -> crate::vercel::Meta {
    let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
    crate::vercel::Meta { name: s("name"), updated_at: s("updatedAt"), revision: s("revision") }
}

impl crate::vercel::Store for Store {
    fn project(&self, root: &str) -> R<(String, String)> {
        resolve_project(root)
    }
    fn list(&self, root: &str) -> R<Vec<crate::vercel::Meta>> {
        Ok(Store::list(self, root)?.iter().map(to_meta).collect())
    }
    fn resolve_for_run(&self, root: &str, name: &str) -> R<String> {
        let m = Store::resolve_for_run(self, root, &[name.to_string()])?;
        m.get(name).and_then(|v| v.as_str()).map(String::from).ok_or(EnvError("not_found"))
    }
    fn create(&self, root: &str, name: &str, value: &str) -> R<crate::vercel::Meta> {
        Ok(to_meta(&Store::create(self, root, name, value)?))
    }
    fn replace(&self, root: &str, name: &str, value: &str, revision: &str) -> R<crate::vercel::Meta> {
        Ok(to_meta(&Store::replace(self, root, name, value, Some(revision))?))
    }
    fn delete(&self, root: &str, name: &str, revision: &str) -> R<()> {
        Store::delete(self, root, name, Some(revision)).map(|_| ())
    }
}

/// Vercel 연결과 동기화에 필요한 것. `Link`와 `Sync`는 상태가 파일뿐이라 요청마다 만든다.
/// ponytail: 연결 스레드와 5분 루프가 전역 뮤텍스 하나로 직렬화한다(Electron은 프로세스 하나라 필요 없던 부분).
pub struct VercelCtx {
    pub dir: PathBuf,
    pub cipher: Arc<KeychainCipher>,
    lock: Mutex<()>,
}

impl VercelCtx {
    pub fn new(dir: PathBuf, cipher: Arc<KeychainCipher>) -> Self {
        VercelCtx { dir, cipher, lock: Mutex::new(()) }
    }

    pub fn with<T>(&self, store: &Store, f: impl FnOnce(&crate::vercel::Link, &crate::vercel::Sync) -> T) -> T {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
        let link = crate::vercel::Link {
            dir: self.dir.clone(),
            cipher: Box::new(self.cipher.clone()),
            http: Box::new(crate::vercel::Curl::new()),
            auth_paths: crate::vercel::default_auth_paths(&home),
            origin: Box::new(|cwd| crate::vercel::git_origin(cwd)),
            project: Box::new(resolve_project),
        };
        let sync = crate::vercel::Sync::new(self.dir.clone(), store, &link, Box::new(crate::shell::now_ms));
        f(&link, &sync)
    }

    /// 등록된 프로젝트마다 한 번씩 동기화한다. 실패는 그 프로젝트만 건너뛴다.
    pub fn sync_all(&self, store: &Store, local: &Path) {
        let reg: Value = std::fs::read_to_string(local.join("gui-projects.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
        for r in reg["projects"].as_array().into_iter().flatten().filter_map(|p| p["root"].as_str()) {
            let _ = self.with(store, |_, sync| sync.sync(r));
        }
    }
}

// ── 연결 파일 ─────────────────────────────────────────────────────────────

/// `<local>/env-bridge/<프로젝트 키>.json`(0600) `{port, token}`을 등록된 프로젝트마다 둔다. 등록에서 빠진 것은 지운다.
pub fn publish_connections(local: &Path, port: u16, secret: &str) -> Vec<String> {
    let dir = local.join("env-bridge");
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    let reg: Value = std::fs::read_to_string(local.join("gui-projects.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
    let mut keys: Vec<String> = vec![];
    for r in reg["projects"].as_array().into_iter().flatten().filter_map(|p| p["root"].as_str()) {
        let Ok((_, key)) = resolve_project(r) else { continue };
        if keys.contains(&key) {
            continue;
        }
        let (f, tmp) = (dir.join(format!("{key}.json")), dir.join(format!("{key}.json.{}.tmp", std::process::id())));
        let ok = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).and_then(|mut o| {
            o.write_all(json!({"port": port, "token": derive_token(secret, &key)}).to_string().as_bytes())
        });
        if ok.is_ok() && std::fs::rename(&tmp, &f).is_ok() {
            keys.push(key);
        }
    }
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if n.ends_with(".json") && !keys.contains(&n[..n.len() - 5].to_string()) {
            let _ = std::fs::remove_file(e.path());
        }
    }
    keys
}

pub fn unpublish_connections(local: &Path) {
    for e in std::fs::read_dir(local.join("env-bridge")).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().ends_with(".json") {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering::SeqCst};

    static N: AtomicU32 = AtomicU32::new(0);
    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("dira-env-{}-{}", std::process::id(), N.fetch_add(1, SeqCst)));
        std::fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap()
    }
    fn project() -> String {
        let r = tmp().join("q/.dira");
        std::fs::create_dir_all(r.join("tickets")).unwrap();
        r.to_str().unwrap().to_string()
    }

    /// 평문을 뒤집어 표지를 붙인다 - 파일에 평문이 그대로 있으면 안 된다는 검사가 의미를 갖는 정도.
    struct Fake(Arc<(Mutex<bool>, Mutex<bool>)>); // (available, fail)
    fn fake() -> (Box<Fake>, Arc<(Mutex<bool>, Mutex<bool>)>) {
        let st = Arc::new((Mutex::new(true), Mutex::new(false)));
        (Box::new(Fake(st.clone())), st)
    }
    impl Cipher for Fake {
        fn available(&self) -> bool {
            *self.0 .0.lock().unwrap()
        }
        fn encrypt(&self, p: &str) -> Result<Vec<u8>, ()> {
            if *self.0 .1.lock().unwrap() {
                return Err(());
            }
            let mut b = p.as_bytes().to_vec();
            b.reverse();
            Ok([b"E1:".to_vec(), b].concat())
        }
        fn decrypt(&self, c: &[u8]) -> Result<String, ()> {
            let mut b = c.strip_prefix(b"E1:").ok_or(())?.to_vec();
            b.reverse();
            String::from_utf8(b).map_err(|_| ())
        }
    }
    fn store(dir: PathBuf) -> Store {
        Store::new(dir, fake().0)
    }
    fn code<T>(r: R<T>) -> &'static str {
        r.err().map(|e| e.0).unwrap_or("ok")
    }
    fn run(s: &Store, root: &str, n: &[&str]) -> R<serde_json::Map<String, Value>> {
        s.resolve_for_run(root, &n.iter().map(|x| x.to_string()).collect::<Vec<_>>())
    }

    // ── Electron이 만든 암호문 고정 사례 ──
    // node: pbkdf2Sync("fixture-password","saltysalt",1003,16,"sha1") + aes-128-cbc(IV 공백 16) + "v10" 접두사. 이름대로 Electron safeStorage(macOS)와 같은 방식이다.
    const FIX1: &str = "djEw56gmW9/wuSeEezEPPKBp/o7QADp69oGVhORSFuXYFlg=";
    const FIX_EMPTY: &str = "djEwWPqFKFxszn7tEt3dOQuMHw==";

    #[test]
    fn old_shell_ciphertext_decrypts_and_roundtrips() {
        use base64::Engine;
        let b = |s: &str| base64::engine::general_purpose::STANDARD.decode(s).unwrap();
        assert_eq!(v10_decrypt(b"fixture-password", &b(FIX1)).unwrap(), "ghp_고정값-123\n줄바꿈");
        assert_eq!(v10_decrypt(b"fixture-password", &b(FIX_EMPTY)).unwrap(), "");
        assert_eq!(v10_encrypt(b"fixture-password", "ghp_고정값-123\n줄바꿈"), b(FIX1)); // 쓰기도 바이트가 같다
        assert!(v10_decrypt(b"wrong", &b(FIX1)).is_err());
        assert!(v10_decrypt(b"fixture-password", b"v11xxxxxxxxxxxxxxxx").is_err());
    }

    #[test]
    fn old_shell_file_is_read_by_store() {
        // Electron이 쓴 파일 형태(필드 이름과 base64 암호문)를 그대로 읽는다.
        let (dir, root) = (tmp().join("e"), project());
        let (real, key) = resolve_project(&root).unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        let body = json!({"version":1,"root":real,"seq":7,"entries":[{"name":"GITHUB_TOKEN","cipher":FIX1,"updatedAt":"2026-10-10T19:14:35.496Z","revision":"3"}]});
        std::fs::write(dir.join(format!("{key}.json")), body.to_string()).unwrap();
        struct Pw;
        impl Cipher for Pw {
            fn available(&self) -> bool { true }
            fn encrypt(&self, p: &str) -> Result<Vec<u8>, ()> { Ok(v10_encrypt(b"fixture-password", p)) }
            fn decrypt(&self, c: &[u8]) -> Result<String, ()> { v10_decrypt(b"fixture-password", c) }
        }
        let s = Store::new(dir.clone(), Box::new(Pw));
        assert_eq!(s.list(&root).unwrap(), vec![json!({"name":"GITHUB_TOKEN","updatedAt":"2026-10-10T19:14:35.496Z","revision":"3"})]);
        assert_eq!(run(&s, &root, &["GITHUB_TOKEN"]).unwrap()["GITHUB_TOKEN"], "ghp_고정값-123\n줄바꿈");
        let m = s.replace(&root, "GITHUB_TOKEN", "새값", Some("3")).unwrap();
        assert_eq!(m["revision"], "8"); // seq를 이어 쓴다
        let after: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{key}.json"))).unwrap()).unwrap();
        assert_eq!(after["seq"], 8); // Electron이 읽는 형태(숫자 seq, 문자열 revision, updatedAt)
        assert_eq!(after["entries"][0]["revision"], "8");
        assert!(after["entries"][0]["updatedAt"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn iso_format_matches_js() {
        let t = iso_now();
        assert_eq!(t.len(), 24);
        assert!(t.starts_with("20") && t.as_bytes()[10] == b'T' && t.ends_with('Z'));
    }

    // ── env-store.test.ts 사례 ──
    #[test]
    fn perms_and_restart() {
        let (dir, root) = (tmp().join("env"), project());
        let secret = "시험값-ENV2-\n줄바꿈";
        store(dir.clone()).create(&root, "TOKEN_A", secret).unwrap();
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(files.len(), 1); // 임시 파일 잔해 없음
        assert_eq!(files[0].metadata().unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!std::fs::read_to_string(files[0].path()).unwrap().contains("ENV2")); // 평문 없음
        assert_eq!(run(&store(dir), &root, &["TOKEN_A"]).unwrap()["TOKEN_A"], secret);
    }

    #[test]
    fn project_identity() {
        let (dir, a, b) = (tmp().join("env"), project(), project());
        let wt = tmp().join("wt");
        std::os::unix::fs::symlink(&a, &wt).unwrap();
        let wt = wt.to_str().unwrap();
        let s = store(dir);
        s.create(&a, "K", "va").unwrap();
        s.create(&b, "K", "vb").unwrap();
        assert_eq!(run(&s, wt, &["K"]).unwrap()["K"], "va");
        assert_eq!(run(&s, &b, &["K"]).unwrap()["K"], "vb");
        assert_eq!(resolve_project(wt).unwrap().1, resolve_project(&a).unwrap().1);
        for bad in ["rel/path", "", &format!("{a}/nope"), "/x\0y"] {
            assert_eq!(code(s.list(bad)), "bad_project");
        }
    }

    #[test]
    fn validation() {
        let (root, s) = (project(), store(tmp().join("e")));
        for n in ["1A", "A-B", "", "a b", "한"] {
            assert_eq!(code(s.create(&root, n, "v")), "invalid_name");
        }
        for n in ["PATH", "HOME", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_X", "TICKET_ID", "DIRA_TOKEN", "BASH_ENV"] {
            assert_eq!(code(s.create(&root, n, "v")), "reserved_name");
        }
        assert_eq!(code(s.create(&root, "A", "a\0b")), "invalid_value");
        assert_eq!(code(s.create(&root, "A", &"x".repeat(64 * 1024 + 1))), "too_large");
        assert_eq!(code(s.create(&root, "A", &"가".repeat(21846))), "too_large"); // 바이트 기준
        s.create(&root, "OK64", &"x".repeat(64 * 1024)).unwrap();
        s.create(&root, "EMPTY", "").unwrap();
        s.create(&root, "MULTI", "a\r\nb\n").unwrap();
        s.create(&root, "ok64", "v").unwrap(); // 대소문자는 다른 이름이다
        assert_eq!(code(s.create(&root, "EMPTY", "z")), "duplicate");
        assert_eq!(run(&s, &root, &["EMPTY", "MULTI"]).unwrap().get("MULTI").unwrap(), "a\r\nb\n");
        let l = s.list(&root).unwrap();
        let mut keys: Vec<_> = l[0].as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["name", "revision", "updatedAt"]);
        assert_eq!(l.iter().map(|v| v["name"].as_str().unwrap()).collect::<Vec<_>>(), ["EMPTY", "MULTI", "ok64", "OK64"]);
    }

    #[test]
    fn revision_conflict_and_concurrency() {
        let (root, s) = (project(), Arc::new(store(tmp().join("e"))));
        let hs: Vec<_> = (0..12)
            .map(|i| {
                let (s, r) = (s.clone(), root.clone());
                std::thread::spawn(move || s.create(&r, &format!("V{i}"), &format!("v{i}")).unwrap())
            })
            .collect();
        hs.into_iter().for_each(|h| drop(h.join().unwrap()));
        assert_eq!(s.list(&root).unwrap().len(), 12);
        let m = s.list(&root).unwrap().into_iter().find(|x| x["name"] == "V0").unwrap();
        let rev = m["revision"].as_str().unwrap().to_string();
        let r: Vec<_> = ["one", "two"]
            .map(|v| {
                let (s, r, rev) = (s.clone(), root.clone(), rev.clone());
                std::thread::spawn(move || s.replace(&r, "V0", v, Some(&rev)).is_ok())
            })
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect();
        assert_eq!(r.iter().filter(|x| **x).count(), 1);
        assert_eq!(code(s.delete(&root, "V0", Some(&rev))), "conflict");
        let cur = s.list(&root).unwrap().into_iter().find(|x| x["name"] == "V0").unwrap();
        let cur = cur["revision"].as_str().unwrap().to_string();
        s.delete(&root, "V0", Some(&cur)).unwrap();
        assert_eq!(code(run(&s, &root, &["V0"])), "not_found");
        assert_eq!(code(s.delete(&root, "V0", Some(&cur))), "not_found");
        let again = s.create(&root, "V0", "re").unwrap(); // 삭제 뒤 재생성은 옛 revision과 안 겹친다
        assert_ne!(again["revision"], cur.as_str());
        assert_ne!(again["revision"], rev.as_str());
    }

    #[test]
    fn locked_keeps_file() {
        let (dir, root) = (tmp().join("e"), project());
        let (c, st) = fake();
        let s = Store::new(dir.clone(), c);
        s.create(&root, "A", "va").unwrap();
        let f = std::fs::read_dir(&dir).unwrap().flatten().next().unwrap().path();
        let before = std::fs::read_to_string(&f).unwrap();
        *st.1.lock().unwrap() = true;
        assert_eq!(code(s.replace(&root, "A", "new", Some("1"))), "locked");
        *st.1.lock().unwrap() = false;
        *st.0.lock().unwrap() = false;
        assert_eq!([code(s.list(&root)), code(s.create(&root, "B", "v")), code(run(&s, &root, &["A"]))], ["locked"; 3]);
        assert_eq!(std::fs::read_to_string(&f).unwrap(), before);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn corrupt_is_not_overwritten() {
        use base64::Engine;
        let (dir, root) = (tmp().join("e"), project());
        let s = store(dir.clone());
        s.create(&root, "A", "va").unwrap();
        let f = std::fs::read_dir(&dir).unwrap().flatten().next().unwrap().path();
        let mut body: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        body["entries"][0]["cipher"] = json!(base64::engine::general_purpose::STANDARD.encode("garbage"));
        std::fs::write(&f, body.to_string()).unwrap();
        assert_eq!(code(run(&s, &root, &["A"])), "corrupt");
        std::fs::write(&f, "{not json").unwrap();
        assert_eq!([code(s.list(&root)), code(s.create(&root, "B", "v"))], ["corrupt"; 2]);
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{not json");
    }

    #[test]
    fn io_error_has_no_value() {
        let blocker = tmp().join("file");
        std::fs::write(&blocker, "x").unwrap();
        let s = store(blocker.join("sub"));
        let e = s.create(&project(), "A", "SECRET-IO-VALUE").unwrap_err();
        assert_eq!(e.0, "io");
        assert!(!format!("{e:?}").contains("SECRET-IO-VALUE"));
    }

    // ── 브리지 ──
    struct B {
        port: u16,
        secret: String,
        dir: PathBuf,
    }
    fn bridge() -> B {
        let (dir, secret) = (tmp().join("e"), "bridge-secret".to_string());
        let port = listen(Arc::new(store(dir.clone())), secret.clone()).unwrap();
        B { port, secret, dir }
    }
    fn enc(s: &str) -> String {
        s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
    }
    impl B {
        fn token(&self, root: &str) -> String {
            derive_token(&self.secret, &resolve_project(root).unwrap().1)
        }
        fn call(&self, method: &str, op: &str, root: &str, token: Option<&str>, extra: Value, hdr: &[(&str, &str)]) -> (u16, String) {
            let mut c = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).unwrap();
            let body = if method == "POST" {
                let mut v = json!({"project": root});
                v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
                v.to_string()
            } else {
                String::new()
            };
            let path = if method == "GET" { format!("/env/v1/{op}?project={}", enc(root)) } else { format!("/env/v1/{op}") };
            let mut req = format!("{method} {path} HTTP/1.1\r\nconnection: close\r\n");
            if !hdr.iter().any(|(k, _)| *k == "host") {
                req += &format!("host: 127.0.0.1:{}\r\n", self.port);
            }
            if let Some(t) = token {
                req += &format!("authorization: Bearer {t}\r\n");
            }
            for (k, v) in hdr {
                req += &format!("{k}: {v}\r\n");
            }
            req += &format!("content-length: {}\r\n\r\n{body}", body.len());
            c.write_all(req.as_bytes()).unwrap();
            let mut out = String::new();
            c.read_to_string(&mut out).unwrap();
            let status = out[9..12].parse().unwrap();
            (status, out.split_once("\r\n\r\n").unwrap().1.to_string())
        }
    }

    #[test]
    fn bridge_flow_returns_only_meta() {
        let (b, root) = (bridge(), project());
        let t = b.token(&root);
        let v = "ENV2-UNIQUE-테스트값";
        let c = b.call("POST", "create", &root, Some(&t), json!({"name":"API_KEY","value":v}), &[]);
        assert_eq!(c.0, 200);
        let meta: Value = serde_json::from_str(&c.1).unwrap();
        let mut keys: Vec<_> = meta.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["name", "revision", "updatedAt"]);
        let l = b.call("GET", "list", &root, Some(&t), json!({}), &[]);
        assert_eq!(serde_json::from_str::<Value>(&l.1).unwrap()["items"][0]["name"], "API_KEY");
        assert_eq!(b.call("POST", "create", &root, Some(&t), json!({"name":"API_KEY","value":v}), &[]).0, 409);
        let rep = b.call("POST", "replace", &root, Some(&t), json!({"name":"API_KEY","value":"x","expectedRevision":"stale"}), &[]);
        assert_eq!(rep.0, 409);
        let del = b.call("POST", "delete", &root, Some(&t), json!({"name":"API_KEY","expectedRevision":meta["revision"]}), &[]);
        assert_eq!(del.0, 200);
        let mut all = vec![c.1, l.1, rep.1, del.1];
        for f in std::fs::read_dir(&b.dir).unwrap().flatten() {
            all.push(std::fs::read_to_string(f.path()).unwrap());
        }
        assert!(all.iter().all(|s| !s.contains("ENV2-UNIQUE")));
    }

    #[test]
    fn bridge_rejects() {
        let (b, a, other) = (bridge(), project(), project());
        let ta = b.token(&a);
        let g = |root: &str, t: Option<&str>, h: &[(&str, &str)]| b.call("GET", "list", root, t, json!({}), h).0;
        assert_eq!(g(&a, None, &[]), 401);
        assert_eq!(g(&a, Some("wrong"), &[]), 403);
        assert_eq!(g(&other, Some(&ta), &[]), 403); // A의 토큰으로 B
        assert_eq!(b.call("POST", "create", &other, Some(&ta), json!({"name":"X","value":"v"}), &[]).0, 403);
        assert_eq!(g(&format!("{a}/../../nope"), Some(&ta), &[]), 400);
        assert_eq!(g("relative", Some(&ta), &[]), 400);
        assert_eq!(g(&a, Some(&ta), &[("origin", "http://evil.example")]), 403);
        assert_eq!(g(&a, Some(&ta), &[("host", "evil.example")]), 403); // DNS 리바인딩
        for op in ["get", "run", "value", "reveal"] {
            assert_eq!(b.call("GET", op, &a, Some(&ta), json!({}), &[]).0, 404);
        }
        assert_eq!(g(&a, Some(&ta), &[]), 200);
    }

    #[test]
    fn bridge_resolve_only_selected_and_all_or_nothing() {
        let (b, a, other) = (bridge(), project(), project());
        let ta = b.token(&a);
        b.call("POST", "create", &a, Some(&ta), json!({"name":"ONE","value":"ZQ9\nx"}), &[]);
        b.call("POST", "create", &a, Some(&ta), json!({"name":"TWO","value":""}), &[]);
        let ok = b.call("POST", "resolve", &a, Some(&ta), json!({"names":["ONE"]}), &[]);
        assert_eq!(serde_json::from_str::<Value>(&ok.1).unwrap(), json!({"values":{"ONE":"ZQ9\nx"}}));
        let miss = b.call("POST", "resolve", &a, Some(&ta), json!({"names":["ONE","NOPE"]}), &[]);
        assert_eq!(miss.0, 404);
        assert!(!miss.1.contains("ZQ9"));
        assert_eq!(b.call("POST", "resolve", &a, None, json!({"names":["ONE"]}), &[]).0, 401);
        assert_eq!(b.call("POST", "resolve", &other, Some(&ta), json!({"names":["ONE"]}), &[]).0, 403);
        assert_eq!(b.call("POST", "resolve", &a, Some(&ta), json!({"names":"ONE"}), &[]).0, 400);
    }

    #[test]
    fn bridge_vercel_routes_method_checked_then_closed() {
        let (b, root) = (bridge(), project());
        let t = b.token(&root);
        assert_eq!(b.call("POST", "vercel/status", &root, Some(&t), json!({}), &[]).0, 405);
        assert_eq!(b.call("GET", "vercel/connect", &root, Some(&t), json!({}), &[]).0, 405);
        assert_eq!(b.call("GET", "vercel/status", &root, Some(&t), json!({}), &[]).0, 404); // P619-6 전까지 닫혀 있다
    }

    // ── env-connect.test.ts 사례 ──
    #[test]
    fn connection_files() {
        let t = tmp();
        let (a, b) = (t.join("a/.dira"), t.join("b/.dira"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let wt = t.join("a/wt");
        std::os::unix::fs::symlink(&a, &wt).unwrap();
        let reg = json!({"projects":[{"root":a},{"root":wt},{"root":b},{"root":"/nope/x"}]});
        std::fs::write(t.join("gui-projects.json"), reg.to_string()).unwrap();
        let keys = publish_connections(&t, 4321, "s");
        assert_eq!(keys.len(), 2); // 워크트리 심링크는 같은 파일로 모인다
        let dir = t.join("env-bridge");
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        let ka = resolve_project(a.to_str().unwrap()).unwrap().1;
        let f = dir.join(format!("{ka}.json"));
        assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        let text = std::fs::read_to_string(&f).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({"port":4321,"token":derive_token("s", &ka)}));
        assert!(!text.contains("\"s\""));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::write(t.join("gui-projects.json"), json!({"projects":[{"root":a}]}).to_string()).unwrap();
        assert_eq!(publish_connections(&t, 4321, "s").len(), 1); // 등록에서 빠진 프로젝트의 파일은 지운다
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        unpublish_connections(&t);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn derive_token_matches_node() {
        // node: createHmac("sha256","s").update("k").digest("hex")
        assert_eq!(derive_token("s", "k"), "eff4f79cbd30588f8586e3d777f64bc8ba44d0a03578d55cbc71c9204a4c6f39");
    }
}
