// P619-6 - Vercel 연결과 동기화. 원본: apps/desktop/vercel-link.ts, vercel-sync.ts (DESIGN.md §Vercel 환경변수 연동).
// 토큰은 로그 - 응답 - 상태 파일에 싣지 않는다. 상태 파일은 vercel-link-<키>.json, vercel-sync-<키>.json(0600)이고 메타만 둔다.
// 환경변수 저장소(P619-4)와 암호화기는 아래 `Store` - `Cipher`로만 만난다: P619-4의 Rust 저장소가 이 둘을 구현해 꽂는다.
// 네트워크는 `Http`로 갈라 시험이 가짜 Vercel로 돈다. 실제 구현 `Curl`은 /usr/bin/curl을 부른다(새 의존성 0).
#![allow(dead_code)]
use crate::shell::{iso_from_ms, now_ms};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvError(pub &'static str);
type R<T> = Result<T, EnvError>;

pub trait Cipher {
    fn available(&self) -> bool;
    fn encrypt(&self, plain: &str) -> Vec<u8>;
    fn decrypt(&self, cipher: &[u8]) -> Option<String>;
}

#[derive(Clone, Debug)]
pub struct Meta {
    pub name: String,
    pub updated_at: String,
    pub revision: String,
}

pub trait Store {
    /// (실경로, 프로젝트 키). 절대경로가 아니거나 없는 디렉터리면 `bad_project`.
    fn project(&self, root: &str) -> R<(String, String)>;
    fn list(&self, root: &str) -> R<Vec<Meta>>;
    fn resolve_for_run(&self, root: &str, name: &str) -> R<String>;
    fn create(&self, root: &str, name: &str, value: &str) -> R<Meta>;
    fn replace(&self, root: &str, name: &str, value: &str, revision: &str) -> R<Meta>;
    fn delete(&self, root: &str, name: &str, revision: &str) -> R<()>;
}

pub trait Http {
    fn call(&self, token: &str, method: &str, path: &str, query: &[(String, String)], body: Option<&Value>) -> R<Value>;
}

/// curl 구현. 토큰이 `ps`에 안 보이게 헤더와 본문을 `-K -`(stdin 설정)로 넘긴다.
pub struct Curl {
    pub api: String,
}

impl Curl {
    pub fn new() -> Self {
        Curl { api: "https://api.vercel.com".into() }
    }
}

fn cfg_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n"))
}

impl Http for Curl {
    fn call(&self, token: &str, method: &str, path: &str, query: &[(String, String)], body: Option<&Value>) -> R<Value> {
        let mut u = tauri::Url::parse(&self.api).map_err(|_| EnvError("io"))?.join(path).map_err(|_| EnvError("io"))?;
        for (k, v) in query {
            u.query_pairs_mut().append_pair(k, v);
        }
        let mut cfg = format!("url = {}\nrequest = {}\nheader = {}\nmax-time = 30\nsilent\nwrite-out = \"\\n%{{http_code}}\"\n", cfg_quote(u.as_str()), cfg_quote(method), cfg_quote(&format!("authorization: Bearer {token}")));
        if let Some(b) = body {
            cfg += &format!("header = \"content-type: application/json\"\ndata = {}\n", cfg_quote(&b.to_string()));
        }
        let mut c = Command::new("/usr/bin/curl").args(["-K", "-"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| EnvError("io"))?;
        c.stdin.take().unwrap().write_all(cfg.as_bytes()).map_err(|_| EnvError("io"))?;
        let out = c.wait_with_output().map_err(|_| EnvError("io"))?;
        let t = String::from_utf8_lossy(&out.stdout).into_owned();
        let (text, code) = t.rsplit_once('\n').ok_or(EnvError("io"))?;
        match code.trim().parse::<u16>().unwrap_or(0) {
            0 => Err(EnvError("io")), // vercel unreachable
            401 | 403 => Err(EnvError("unauthorized")),
            404 => Err(EnvError("not_found")),
            c if !(200..300).contains(&c) => Err(EnvError("io")),
            _ => Ok(serde_json::from_str(text).unwrap_or(Value::Null)),
        }
    }
}

// ── 공용 ────────────────────────────────────────────────────────────────────

const SKIP: [&str; 4] = ["node_modules", ".git", ".dira", "worktrees"];
const MAX_DEPTH: usize = 3;

fn write_private(file: &Path, bytes: &[u8]) -> R<()> {
    let dir = file.parent().ok_or(EnvError("io"))?;
    fs::create_dir_all(dir).map_err(|_| EnvError("io"))?;
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(|_| EnvError("io"))?;
    f.write_all(bytes).map_err(|_| EnvError("io"))?;
    fs::rename(&tmp, file).map_err(|_| EnvError("io"))
}

/// git origin URL -> "owner/repo"(소문자). ssh와 https 형태를 모두 받는다.
pub fn normalize_origin(url: &str) -> Option<String> {
    let t = url.trim().trim_end_matches('/');
    let t = t.strip_suffix(".git").unwrap_or(t);
    let (head, repo) = t.rsplit_once('/')?;
    let owner = head.rsplit(|c| c == '/' || c == ':').next()?;
    (!owner.is_empty() && !repo.is_empty() && !repo.contains(':')).then(|| format!("{owner}/{repo}").to_lowercase())
}

fn s_of(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().map(String::from)
}

// ── vercel-link.ts ──────────────────────────────────────────────────────────

pub struct Link {
    pub dir: PathBuf,
    pub cipher: Box<dyn Cipher>,
    pub http: Box<dyn Http>,
    pub auth_paths: Vec<PathBuf>,
    /// 테스트가 git을 부르지 않게 바꾼다. 기본은 `git remote get-url origin`.
    pub origin: Box<dyn Fn(&str) -> Option<String>>,
    pub project: Box<dyn Fn(&str) -> R<(String, String)>>,
}

pub fn default_auth_paths(home: &Path) -> Vec<PathBuf> {
    vec![home.join("Library/Application Support/com.vercel.cli/auth.json"), home.join(".local/share/com.vercel.cli/auth.json")]
}

pub fn git_origin(cwd: &str) -> Option<String> {
    let o = Command::new("git").args(["-C", cwd, "remote", "get-url", "origin"]).output().ok()?;
    let t = String::from_utf8_lossy(&o.stdout).trim().to_string();
    (o.status.success() && !t.is_empty()).then_some(t)
}

type Proj = (Option<String>, String, String); // teamId, projectId, name

fn proj_json(p: &Proj) -> Value {
    json!({ "teamId": p.0, "projectId": p.1, "name": p.2 })
}

impl Link {
    fn token_file(&self) -> PathBuf {
        self.dir.join("vercel-token.enc")
    }
    fn cli_token(&self) -> Option<String> {
        self.auth_paths.iter().find_map(|p| {
            let v: Value = serde_json::from_str(&fs::read_to_string(p).ok()?).ok()?;
            v["token"].as_str().filter(|t| !t.is_empty()).map(String::from)
        })
    }
    fn pasted_token(&self) -> Option<String> {
        if !self.cipher.available() {
            return None;
        }
        self.cipher.decrypt(&fs::read(self.token_file()).ok()?)
    }

    pub fn request(&self, token: &str, p: &str, q: &[(String, String)], init: Option<(&str, &Value)>) -> R<Value> {
        self.http.call(token, init.map_or("GET", |i| i.0), p, q, init.map(|i| i.1))
    }
    fn get(&self, token: &str, p: &str, q: &[(&str, &str)]) -> R<Value> {
        let q: Vec<(String, String)> = q.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        self.request(token, p, &q, None)
    }

    /// 쓸 수 있는 토큰을 고른다. CLI 토큰을 Vercel이 거절하면 붙여넣은 토큰으로 넘어간다.
    fn pick_auth(&self) -> R<Option<(String, &'static str)>> {
        for (source, tok) in [("cli", self.cli_token()), ("token", self.pasted_token())] {
            let Some(token) = tok else { continue };
            match self.get(&token, "/v2/user", &[]) {
                Ok(_) => return Ok(Some((token, source))),
                Err(EnvError("unauthorized")) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(None)
    }

    fn state_file(&self, root: &str) -> R<PathBuf> {
        Ok(self.dir.join(format!("vercel-link-{}.json", (self.project)(root)?.1)))
    }
    fn read_state(&self, root: &str) -> Option<Value> {
        let s: Value = serde_json::from_str(&fs::read_to_string(self.state_file(root).ok()?).ok()?).ok()?;
        (s["version"] == 1 && s["projectId"].is_string()).then_some(s)
    }
    fn write_state(&self, root: &str, p: &Proj, found: &str) -> R<Value> {
        let s = json!({ "version": 1, "teamId": p.0, "projectId": p.1, "name": p.2, "path": found, "connectedAt": iso_from_ms(now_ms()) });
        write_private(&self.state_file(root)?, s.to_string().as_bytes())?;
        Ok(s)
    }

    /// 루트에서 깊이 3까지 `.vercel/project.json`을 너비 우선으로 찾는다.
    fn find_project_json(base: &Path) -> Option<(PathBuf, String, String)> {
        let mut level = vec![base.to_path_buf()];
        for d in 0..=MAX_DEPTH {
            let mut next = vec![];
            for dir in &level {
                let file = dir.join(".vercel/project.json");
                if let Some(j) = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
                    if let (Some(p), Some(o)) = (s_of(&j, "projectId"), s_of(&j, "orgId")) {
                        return Some((file, p, o));
                    }
                }
                if d == MAX_DEPTH {
                    continue;
                }
                let mut subs: Vec<PathBuf> = fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).map(|e| e.path()).collect();
                subs.sort();
                next.extend(subs.into_iter().filter(|p| {
                    let n = p.file_name().unwrap().to_string_lossy();
                    !SKIP.contains(&n.as_ref()) && n != ".vercel"
                }));
            }
            level = next;
            if level.is_empty() {
                break;
            }
        }
        None
    }

    /// 후보 목록. `repo`가 있으면 그 저장소에 연결된 것만, 없으면 전부.
    fn list_projects(&self, token: &str, repo: Option<&str>) -> R<Vec<Proj>> {
        let mut scopes: Vec<Option<String>> = vec![None];
        let teams = self.get(token, "/v2/teams", &[("limit", "100")])?;
        scopes.extend(teams["teams"].as_array().into_iter().flatten().filter_map(|t| s_of(t, "id")).map(Some));
        let mut out = vec![];
        for team in scopes {
            let mut q = vec![("limit", "100")];
            if let Some(t) = &team {
                q.push(("teamId", t));
            }
            let r = self.get(token, "/v9/projects", &q)?;
            for p in r["projects"].as_array().into_iter().flatten() {
                let hit = match repo {
                    None => true,
                    Some(want) => matches!((p["link"]["org"].as_str(), p["link"]["repo"].as_str()), (Some(o), Some(r)) if format!("{o}/{r}").to_lowercase() == want),
                };
                if hit {
                    out.push((team.clone(), s_of(p, "id").unwrap_or_default(), s_of(p, "name").unwrap_or_default()));
                }
            }
        }
        Ok(out)
    }

    /// 상태 조회 - 네트워크를 쓰지 않는다. 토큰이 있는지와 상태 파일만 본다.
    pub fn status(&self, root: &str) -> Value {
        let source = if self.cli_token().is_some() { "cli" } else if self.pasted_token().is_some() { "token" } else { return json!({"state": "login_required"}) };
        match self.read_state(root) {
            Some(p) => json!({"state": "connected", "source": source, "project": p}),
            None => json!({"state": "unlinked", "source": source}),
        }
    }

    /// 연결 - 묻지 않고 찾는다. `pick`은 후보 목록에서 사용자가 고른 프로젝트 ID다.
    pub fn connect(&self, root: &str, pick: Option<&Value>) -> R<Value> {
        let (real, _) = (self.project)(root)?;
        let Some((token, source)) = self.pick_auth()? else { return Ok(json!({"state": "login_required"})) };
        let base = Path::new(&real).parent().ok_or(EnvError("bad_project"))?.to_path_buf();
        let done = |p: Proj, found: &str| -> R<Value> { Ok(json!({"state": "connected", "source": source, "project": self.write_state(&real, &p, found)?})) };
        if let Some(pick) = pick {
            let id = pick.as_str().filter(|s| !s.is_empty()).ok_or(EnvError("bad_project"))?;
            let hit = self.list_projects(&token, None)?.into_iter().find(|p| p.1 == id).ok_or(EnvError("not_found"))?;
            return done(hit, "picked");
        }
        if let Some((file, pid, org)) = Self::find_project_json(&base) {
            let team = org.starts_with("team_").then(|| org.clone());
            let mut q = vec![];
            if let Some(t) = &team {
                q.push(("teamId", t.as_str()));
            }
            let p = self.get(&token, &format!("/v9/projects/{}", pct(&pid)), &q)?;
            let rel = file.strip_prefix(&base).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
            return done((team, s_of(&p, "id").unwrap_or_default(), s_of(&p, "name").unwrap_or_default()), if rel.is_empty() { ".vercel/project.json" } else { &rel });
        }
        let repo = (self.origin)(&base.to_string_lossy()).and_then(|o| normalize_origin(&o));
        let cands = match &repo {
            Some(r) => self.list_projects(&token, Some(r))?,
            None => vec![],
        };
        if cands.len() == 1 {
            return done(cands.into_iter().next().unwrap(), "origin");
        }
        let list = if cands.is_empty() { self.list_projects(&token, None)? } else { cands };
        Ok(json!({"state": "choose", "source": source, "candidates": list.iter().map(proj_json).collect::<Vec<_>>()}))
    }

    /// 동기화용: 연결된 프로젝트와 쓸 수 있는 토큰. 토큰은 메인 프로세스 안에서만 돈다.
    pub fn session(&self, root: &str) -> R<Result<(String, Value), &'static str>> {
        let Some(project) = self.read_state(root) else { return Ok(Err("unlinked")) };
        Ok(match self.pick_auth()? {
            Some((t, _)) => Ok((t, project)),
            None => Err("login_required"),
        })
    }

    /// 연결 해제 - 상태 파일만 지운다. dira와 Vercel 어느 쪽 변수도 건드리지 않는다.
    pub fn disconnect(&self, root: &str) -> R<Value> {
        let _ = fs::remove_file(self.state_file(root)?);
        Ok(json!({"ok": true}))
    }

    /// 붙여넣은 토큰 저장. Vercel이 받아들일 때만 보관한다. `None`이면 보관분을 지운다.
    pub fn set_token(&self, token: Option<&Value>) -> R<Value> {
        let Some(tok) = token else {
            let _ = fs::remove_file(self.token_file());
            return Ok(json!({"ok": true}));
        };
        let t = tok.as_str().map(str::trim).filter(|t| !t.is_empty() && !t.contains(char::is_whitespace) && tok.as_str().unwrap().len() <= 4096).ok_or(EnvError("invalid_value"))?;
        if !self.cipher.available() {
            return Err(EnvError("locked"));
        }
        self.get(t, "/v2/user", &[])?; // 거절되면 unauthorized로 나가고 저장하지 않는다.
        write_private(&self.token_file(), &self.cipher.encrypt(t))?;
        Ok(json!({"ok": true}))
    }
}

fn pct(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

// ── vercel-sync.ts ──────────────────────────────────────────────────────────

const RELEVANT: [&str; 2] = ["production", "preview"];
const NOTE_MS: u128 = 24 * 3600 * 1000;

const NAME_OK: fn(&str) -> bool = |n| n.chars().next().map_or(false, |c| c.is_ascii_alphabetic() || c == '_') && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');

/// 가져올 수 없는 이름의 사유. 가져올 수 있으면 None. (env-store.ts `nameProblem`)
pub fn name_problem(name: &str) -> Option<&'static str> {
    if !NAME_OK(name) {
        return Some("invalid_name");
    }
    if name.starts_with("VERCEL_") {
        return Some("vercel_system");
    }
    let reserved = ["PATH", "HOME", "SHELL", "ENV", "BASH_ENV", "NODE_OPTIONS", "PYTHONPATH"].contains(&name) || ["LD_", "DYLD_", "TICKET_", "DIRA_"].iter().any(|p| name.starts_with(p));
    reserved.then_some("reserved_name")
}

fn targets(r: &Value) -> Vec<String> {
    match &r["target"] {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
        Value::String(s) => vec![s.clone()],
        _ => vec![],
    }
}
fn relevant(r: &Value) -> bool {
    r["gitBranch"].as_str().map_or(true, str::is_empty) && targets(r).iter().any(|t| RELEVANT.contains(&t.as_str()))
}
fn stamp_of(r: &Value) -> i64 {
    r["updatedAt"].as_i64().or(r["createdAt"].as_i64()).unwrap_or(0)
}
fn chosen(rs: &[Value]) -> &Value {
    rs.iter().find(|r| targets(r).iter().any(|t| t == "production")).unwrap_or(&rs[0])
}
fn readable(rs: &[Value]) -> bool {
    matches!(chosen(rs)["type"].as_str(), Some("plain" | "encrypted"))
}
fn vstamp(rs: &[Value]) -> i64 {
    rs.iter().map(stamp_of).max().unwrap_or(0)
}

#[derive(Clone, Default, Debug)]
struct KeyState {
    linked: bool,
    /// 마지막 동기화 때 dira revision과 Vercel updatedAt(ms).
    dira: Option<String>,
    vercel: Option<i64>,
    pending: bool,
    reenter: bool,
    note: Option<(String, String)>, // (side, until)
}

impl KeyState {
    fn to_json(&self) -> Value {
        let mut o = json!({"linked": self.linked, "dira": self.dira, "vercel": self.vercel});
        if self.pending {
            o["pending"] = json!(true);
        }
        if self.reenter {
            o["reenter"] = json!(true);
        }
        if let Some((s, u)) = &self.note {
            o["note"] = json!({"side": s, "until": u});
        }
        o
    }
    fn from_json(v: &Value) -> KeyState {
        KeyState {
            linked: v["linked"].as_bool().unwrap_or(false),
            dira: s_of(v, "dira"),
            vercel: v["vercel"].as_i64(),
            pending: v["pending"].as_bool().unwrap_or(false),
            reenter: v["reenter"].as_bool().unwrap_or(false),
            note: s_of(&v["note"], "side").zip(s_of(&v["note"], "until")),
        }
    }
}

struct SyncFile {
    last_sync_at: Option<String>,
    deploy_pending: bool,
    keys: BTreeMap<String, KeyState>,
    only: Vec<Value>,
}

struct Ctx {
    token: String,
    project_id: String,
    q: Vec<(String, String)>,
}

enum Step {
    Mark(KeyState),
    Skip,
}

pub struct Sync<'a> {
    pub dir: PathBuf,
    pub store: &'a dyn Store,
    pub link: &'a Link,
    pub now: Box<dyn Fn() -> u128>,
    lock: Mutex<()>,
}

impl<'a> Sync<'a> {
    pub fn new(dir: PathBuf, store: &'a dyn Store, link: &'a Link, now: Box<dyn Fn() -> u128>) -> Self {
        Sync { dir, store, link, now, lock: Mutex::new(()) }
    }
    fn iso(&self) -> String {
        iso_from_ms((self.now)())
    }

    fn load(&self, key: &str) -> SyncFile {
        let b: Value = fs::read_to_string(self.dir.join(format!("vercel-sync-{key}.json"))).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        // 없거나 깨졌으면 처음 만나는 것으로 본다 - 값이 아니라 메타뿐이라 잃어도 다음 동기화가 다시 만든다.
        let keys = if b["version"] == 1 { b["keys"].as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), KeyState::from_json(v))).collect()) } else { None };
        match keys {
            Some(keys) => SyncFile { last_sync_at: s_of(&b, "lastSyncAt"), deploy_pending: b["deployPending"].as_bool().unwrap_or(false), keys, only: b["only"].as_array().cloned().unwrap_or_default() },
            None => SyncFile { last_sync_at: None, deploy_pending: false, keys: BTreeMap::new(), only: vec![] },
        }
    }
    fn save(&self, key: &str, f: &SyncFile) -> R<()> {
        let keys: Map<String, Value> = f.keys.iter().map(|(k, v)| (k.clone(), v.to_json())).collect();
        let b = json!({"version": 1, "lastSyncAt": f.last_sync_at, "deployPending": f.deploy_pending, "keys": keys, "only": f.only});
        write_private(&self.dir.join(format!("vercel-sync-{key}.json")), b.to_string().as_bytes())
    }

    fn ctx(token: String, project: &Value) -> Ctx {
        Ctx { token, project_id: s_of(project, "projectId").unwrap_or_default(), q: s_of(project, "teamId").map(|t| vec![("teamId".to_string(), t)]).unwrap_or_default() }
    }
    fn req(&self, c: &Ctx, method: &str, p: &str, body: Option<Value>, extra: &[(&str, &str)]) -> R<Value> {
        let mut q = c.q.clone();
        q.extend(extra.iter().map(|(a, b)| (a.to_string(), b.to_string())));
        let b = body.unwrap_or(json!({}));
        self.link.request(&c.token, p, &q, if method == "GET" { None } else { Some((method, &b)) })
    }

    fn list_recs(&self, c: &Ctx) -> R<BTreeMap<String, Vec<Value>>> {
        let r = self.req(c, "GET", &format!("/v10/projects/{}/env", pct(&c.project_id)), None, &[])?;
        let mut m: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        for e in r["envs"].as_array().into_iter().flatten().filter(|e| relevant(e)) {
            m.entry(s_of(e, "key").unwrap_or_default()).or_default().push(e.clone());
        }
        Ok(m)
    }

    fn read_value(&self, c: &Ctx, r: &Value) -> R<String> {
        if r["type"] == "plain" {
            if let Some(v) = r["value"].as_str() {
                return Ok(v.into());
            }
        }
        let x = self.req(c, "GET", &format!("/v1/projects/{}/env/{}", pct(&c.project_id), pct(r["id"].as_str().unwrap_or(""))), None, &[])?;
        s_of(&x, "value").ok_or(EnvError("io"))
    }

    fn env_path(c: &Ctx, ver: &str, r: &Value) -> String {
        format!("/{ver}/projects/{}/env/{}", pct(&c.project_id), pct(r["id"].as_str().unwrap_or("")))
    }

    /// development를 함께 가진 레코드는 development만 남기고 떼어 낸다. 나머지는 지운다.
    fn detach(&self, c: &Ctx, rs: &[Value]) -> R<()> {
        for r in rs {
            if targets(r).iter().any(|t| t == "development") {
                self.req(c, "PATCH", &Self::env_path(c, "v9", r), Some(json!({"target": ["development"]})), &[])?;
            } else {
                self.req(c, "DELETE", &Self::env_path(c, "v9", r), None, &[])?;
            }
        }
        Ok(())
    }

    /// production+preview를 덮는 sensitive 레코드로 맞춘다.
    fn upsert(&self, c: &Ctx, name: &str, value: &str, rs: &[Value]) -> R<()> {
        let mut covered = BTreeSet::new();
        for r in rs {
            if targets(r).iter().any(|t| t == "development") {
                self.detach(c, std::slice::from_ref(r))?;
                continue;
            }
            self.req(c, "PATCH", &Self::env_path(c, "v9", r), Some(json!({"value": value, "type": "sensitive"})), &[])?;
            covered.extend(targets(r));
        }
        let missing: Vec<&str> = RELEVANT.iter().copied().filter(|t| !covered.contains(*t)).collect();
        if !missing.is_empty() {
            self.req(c, "POST", &format!("/v10/projects/{}/env", pct(&c.project_id)), Some(json!({"key": name, "value": value, "type": "sensitive", "target": missing})), &[("upsert", "true")])?;
        }
        Ok(())
    }

    fn plain(&self, root: &str, name: &str) -> R<String> {
        self.store.resolve_for_run(root, name)
    }

    /// 한 키를 맞춘다. `Skip`이면 상태를 남기지 않는다.
    fn sync_one(&self, c: &Ctx, root: &str, name: &str, d: Option<&Meta>, v: Option<&Vec<Value>>, prev: Option<&KeyState>, st_only: &mut Vec<Value>, changed: &mut bool) -> R<Step> {
        let iso = self.iso();
        let note = |side: &str| Some((side.to_string(), iso_from_ms((self.now)() + NOTE_MS)));
        let keep_note = prev.and_then(|p| p.note.clone()).filter(|(_, until)| *until > iso);
        let mk = |dira: &str, vercel: Option<i64>, note: Option<(String, String)>, reenter: bool| Step::Mark(KeyState { linked: true, dira: Some(dira.into()), vercel, pending: false, reenter, note });
        let push = |changed: &mut bool| -> R<()> {
            self.upsert(c, name, &self.plain(root, name)?, v.map_or(&[][..], |x| x.as_slice()))?;
            *changed = true;
            Ok(())
        };
        // 방금 쓴 뒤의 updatedAt을 다시 읽어 기억한다.
        let fresh = || -> R<Option<i64>> { Ok(self.list_recs(c)?.get(name).map(|r| vstamp(r))) };
        match (d, v) {
            (Some(d), None) => {
                if matches!(prev, Some(p) if p.linked && p.dira.as_deref() == Some(&d.revision) && !p.pending) {
                    // Vercel에서 지워졌다 - 연결된 키는 dira에서도 지운다(5항).
                    self.store.delete(root, name, &d.revision)?;
                    return Ok(Step::Skip);
                }
                push(changed)?;
                Ok(mk(&d.revision, fresh()?, None, false))
            }
            (None, Some(v)) => {
                if prev.map_or(false, |p| p.linked) {
                    self.detach(c, v)?; // dira에서 지워졌다 - 연결된 키는 Vercel에서도 지운다.
                    *changed = true;
                    return Ok(Step::Skip);
                }
                let problem = name_problem(name);
                if problem.is_some() || !readable(v) {
                    st_only.push(match problem {
                        Some(p) => json!({"name": name, "kind": "skipped", "reason": p}),
                        None => json!({"name": name, "kind": "vercel_only"}),
                    });
                    return Ok(Step::Skip);
                }
                let val = self.read_value(c, chosen(v))?;
                let m = self.store.create(root, name, &val)?;
                Ok(mk(&m.revision, Some(vstamp(v)), None, false))
            }
            (Some(d), Some(v)) => {
                let vs = vstamp(v);
                let d_at = parse_iso(&d.updated_at);
                let Some(prev) = prev.filter(|p| p.linked) else {
                    if !readable(v) {
                        return Ok(mk(&d.revision, Some(vs), None, false)); // 값을 비교할 수 없다 - 건드리지 않고 연결만 한다.
                    }
                    let vval = self.read_value(c, chosen(v))?;
                    return Ok(if vval == self.plain(root, name)? {
                        mk(&d.revision, Some(vs), None, false)
                    } else if d_at >= vs as i128 {
                        push(changed)?;
                        mk(&d.revision, fresh()?, note("dira"), false)
                    } else {
                        let m = self.store.replace(root, name, &vval, &d.revision)?;
                        mk(&m.revision, Some(vs), note("vercel"), false)
                    });
                };
                let d_changed = prev.dira.as_deref() != Some(&d.revision) || prev.pending;
                let v_changed = prev.vercel != Some(vs);
                Ok(if !d_changed && !v_changed {
                    Step::Mark(KeyState { note: keep_note, ..prev.clone() })
                } else if d_changed && !v_changed {
                    push(changed)?;
                    mk(&d.revision, fresh()?, keep_note, false)
                } else if !d_changed && v_changed {
                    if readable(v) {
                        let m = self.store.replace(root, name, &self.read_value(c, chosen(v))?, &d.revision)?;
                        mk(&m.revision, Some(vs), keep_note, false)
                    } else {
                        mk(&d.revision, Some(vs), keep_note, true)
                    }
                } else if d_at >= vs as i128 {
                    // 양쪽이 다 바뀌었다 - 더 늦게 바뀐 쪽을 따른다.
                    push(changed)?;
                    mk(&d.revision, fresh()?, note("dira"), false)
                } else if readable(v) {
                    let m = self.store.replace(root, name, &self.read_value(c, chosen(v))?, &d.revision)?;
                    mk(&m.revision, Some(vs), note("vercel"), false)
                } else {
                    mk(&d.revision, Some(vs), note("vercel"), true)
                })
            }
            (None, None) => Ok(Step::Skip), // 어느 쪽에도 없으면 상태도 버린다.
        }
    }

    fn run_sync(&self, root: &str, key: &str) -> Value {
        let fail = |e: &str| json!({"ok": false, "error": e});
        let (token, project) = match self.link.session(root) {
            Ok(Ok(s)) => s,
            Ok(Err(s)) => return fail(s),
            Err(_) => return fail("io"),
        };
        let c = Self::ctx(token, &project);
        let res: R<Value> = (|| {
            let st = self.load(key);
            let vm = self.list_recs(&c)?;
            let dm: BTreeMap<String, Meta> = self.store.list(root)?.into_iter().map(|m| (m.name.clone(), m)).collect();
            let mut keys = BTreeMap::new();
            let (mut changed, mut only) = (false, vec![]);
            let names: BTreeSet<&String> = dm.keys().chain(vm.keys()).chain(st.keys.keys()).collect();
            for name in names {
                let (d, v, prev) = (dm.get(name), vm.get(name), st.keys.get(name));
                match self.sync_one(&c, root, name, d, v, prev, &mut only, &mut changed) {
                    Ok(Step::Mark(k)) => {
                        keys.insert(name.clone(), k);
                    }
                    Ok(Step::Skip) => {}
                    Err(e @ (EnvError("locked") | EnvError("unauthorized"))) => return Err(e),
                    Err(_) => {
                        // 이 키만 다음 동기화로 미룬다.
                        if d.is_some() {
                            keys.insert(name.clone(), KeyState { pending: true, ..prev.cloned().unwrap_or_default() });
                        } else if let Some(p) = prev {
                            keys.insert(name.clone(), p.clone());
                        }
                    }
                }
            }
            let out = SyncFile { last_sync_at: Some(self.iso()), deploy_pending: st.deploy_pending || changed, keys, only };
            self.save(key, &out)?;
            Ok(json!({"ok": true, "lastSyncAt": out.last_sync_at, "deployPending": out.deploy_pending}))
        })();
        res.unwrap_or_else(|e| fail(match e.0 { "unauthorized" => "login_required", "locked" => "locked", _ => "io" }))
    }

    pub fn sync(&self, root: &str) -> R<Value> {
        let (real, key) = self.store.project(root)?;
        let _g = self.lock.lock().unwrap();
        Ok(self.run_sync(&real, &key))
    }

    /// dira 쓰기 직후 한 키만 반영한다. 실패하면 그 키를 반영 대기로 남긴다.
    pub fn after_write(&self, root: &str, name: &str, deleted: bool) -> R<()> {
        let (_, key) = self.store.project(root)?;
        let _g = self.lock.lock().unwrap();
        let mut st = self.load(&key);
        let prev = st.keys.get(name).cloned();
        let blank = || KeyState::default();
        let Ok(Ok((token, project))) = self.link.session(root) else {
            // 연결 안 됨 - 연결되지 않은 프로젝트는 상태를 만들지 않는다. 로그인만 필요한 경우 다음 동기화가 맞춘다.
            if matches!(&prev, Some(p) if p.linked) && !deleted {
                st.keys.insert(name.into(), KeyState { pending: true, ..prev.unwrap() });
            } else if !deleted && self.link.status(root)["state"] == "connected" {
                st.keys.insert(name.into(), KeyState { pending: true, ..blank() });
            }
            return self.save(&key, &st);
        };
        let c = Self::ctx(token, &project);
        let r: R<()> = (|| {
            let rs = self.list_recs(&c)?.remove(name).unwrap_or_default();
            if deleted {
                if prev.as_ref().map_or(false, |p| p.linked) {
                    self.detach(&c, &rs)?;
                }
                st.keys.remove(name);
                if prev.as_ref().map_or(false, |p| p.linked) {
                    st.deploy_pending = true;
                }
            } else {
                let m = self.store.list(root)?.into_iter().find(|x| x.name == name);
                self.upsert(&c, name, &self.plain(root, name)?, &rs)?;
                let after = self.list_recs(&c)?.remove(name);
                st.keys.insert(name.into(), KeyState { linked: true, dira: m.map(|m| m.revision), vercel: after.map(|a| vstamp(&a)), ..blank() });
                st.deploy_pending = true;
            }
            Ok(())
        })();
        if r.is_err() {
            if deleted {
                if let Some(p) = prev {
                    st.keys.insert(name.into(), p); // 지움 전파는 다음 동기화가 이어받는다(dira에 없고 연결된 키).
                }
            } else {
                st.keys.insert(name.into(), KeyState { pending: true, ..prev.unwrap_or_default() });
            }
        }
        self.save(&key, &st)
    }

    /// 화면용 목록: 키마다 `sync`(synced - pending - conflict - reenter)를 붙이고, Vercel에만 있는 이름을 `vercelOnly`로 준다.
    pub fn info(&self, root: &str) -> R<Value> {
        let items = self.store.list(root)?;
        let (_, key) = self.store.project(root)?;
        let meta = |m: &Meta| json!({"name": m.name, "updatedAt": m.updated_at, "revision": m.revision});
        if self.link.status(root)["state"] != "connected" {
            return Ok(json!({"items": items.iter().map(meta).collect::<Vec<_>>()}));
        }
        let st = self.load(&key);
        let t = self.iso();
        let out: Vec<Value> = items
            .iter()
            .map(|m| {
                let mut v = meta(m);
                v["sync"] = match st.keys.get(&m.name) {
                    None => json!({"kind": "pending"}),
                    Some(k) if k.pending || !k.linked => json!({"kind": "pending"}),
                    Some(k) if k.reenter => json!({"kind": "reenter"}),
                    Some(KeyState { note: Some((side, until)), .. }) if *until > t => json!({"kind": "conflict", "side": side, "until": until}),
                    Some(_) => json!({"kind": "synced"}),
                };
                v
            })
            .collect();
        let have: BTreeSet<&str> = items.iter().map(|m| m.name.as_str()).collect();
        let only: Vec<&Value> = st.only.iter().filter(|o| !have.contains(o["name"].as_str().unwrap_or(""))).collect();
        Ok(json!({"items": out, "vercelOnly": only, "vercel": {"lastSyncAt": st.last_sync_at, "deployPending": st.deploy_pending}}))
    }

    /// production 다시 배포 - 가장 최근 production 배포를 새로 만든다. 사용자가 누를 때만 부른다(자동 재배포 없음).
    pub fn redeploy(&self, root: &str) -> R<Value> {
        let (real, key) = self.store.project(root)?;
        let (token, project) = match self.link.session(&real)? {
            Ok(s) => s,
            Err(e) => return Ok(json!({"ok": false, "error": e})),
        };
        let c = Self::ctx(token, &project);
        let r: R<Value> = (|| {
            let l = self.req(&c, "GET", "/v6/deployments", None, &[("projectId", &c.project_id), ("target", "production"), ("limit", "1")])?;
            let Some(last) = l["deployments"].get(0) else { return Ok(json!({"ok": false, "error": "no_deployment"})) };
            self.req(&c, "POST", "/v13/deployments", Some(json!({"name": last["name"], "deploymentId": last["uid"], "target": "production"})), &[("forceNew", "1")])?;
            let _g = self.lock.lock().unwrap();
            let mut st = self.load(&key);
            st.deploy_pending = false;
            self.save(&key, &st)?;
            Ok(json!({"ok": true}))
        })();
        Ok(r.unwrap_or_else(|_| json!({"ok": false, "error": "io"})))
    }
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ` -> UNIX ms. 못 읽으면 0.
fn parse_iso(s: &str) -> i128 {
    let n = |a: usize, b: usize| s.get(a..b).and_then(|x| x.parse::<i64>().ok());
    let (Some(y), Some(m), Some(d), Some(h), Some(mi), Some(se)) = (n(0, 4), n(5, 7), n(8, 10), n(11, 13), n(14, 16), n(17, 19)) else { return 0 };
    let ms = n(20, 23).unwrap_or(0);
    let (y2, m2) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2.rem_euclid(400);
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    ((days * 86400 + h * 3600 + mi * 60 + se) * 1000 + ms) as i128
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    const GOOD: &str = "tok_good_SECRET_1";
    const PASTED: &str = "tok_pasted_SECRET_2";

    fn tmp(tag: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let d = std::env::temp_dir().join(format!("dira-vercel-{tag}-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    struct Xor;
    impl Cipher for Xor {
        fn available(&self) -> bool {
            true
        }
        fn encrypt(&self, p: &str) -> Vec<u8> {
            p.bytes().map(|b| b ^ 0x5a).collect()
        }
        fn decrypt(&self, c: &[u8]) -> Option<String> {
            String::from_utf8(c.iter().map(|b| b ^ 0x5a).collect()).ok()
        }
    }
    fn real_project(root: &str) -> R<(String, String)> {
        let real = fs::canonicalize(root).map_err(|_| EnvError("bad_project"))?.to_string_lossy().into_owned();
        Ok((real.clone(), real.replace('/', "_")))
    }

    // ── 가짜 Vercel (vercel-link.test.ts) ──
    struct FakeLink(Rc<RefCell<Vec<String>>>);
    const PROJS: [(&str, &str, &str, &str); 3] = [("prj_a", "alpha", "me", "one"), ("prj_b", "beta", "me", "two"), ("prj_c", "gamma", "me", "two")];
    impl Http for FakeLink {
        fn call(&self, token: &str, method: &str, path: &str, _q: &[(String, String)], _b: Option<&Value>) -> R<Value> {
            self.0.borrow_mut().push(format!("{method} {path}"));
            if ![GOOD, PASTED].contains(&token) {
                return Err(EnvError("unauthorized"));
            }
            let list = || PROJS.iter().map(|p| json!({"id": p.0, "name": p.1, "link": {"org": p.2, "repo": p.3}})).collect::<Vec<_>>();
            match path {
                "/v2/user" => Ok(json!({"user": {"id": "u"}})),
                "/v2/teams" => Ok(json!({"teams": []})),
                "/v9/projects" => Ok(json!({"projects": list()})),
                p => p.strip_prefix("/v9/projects/").and_then(|id| list().into_iter().find(|x| x["id"] == id)).ok_or(EnvError("not_found")),
            }
        }
    }
    fn link(t: &Path, origins: Rc<RefCell<BTreeMap<String, String>>>) -> (Link, PathBuf) {
        let auth = t.join("auth.json");
        let l = Link {
            dir: t.join("store"),
            cipher: Box::new(Xor),
            http: Box::new(FakeLink(Rc::default())),
            auth_paths: vec![auth.clone()],
            origin: Box::new(move |cwd| origins.borrow().get(Path::new(cwd).file_name().unwrap().to_str().unwrap()).cloned()),
            project: Box::new(real_project),
        };
        (l, auth)
    }
    fn proj(t: &Path, name: &str, pj: Option<&str>, wh: &str) -> String {
        let q = t.join(name).join(".dira");
        fs::create_dir_all(&q).unwrap();
        if let Some(pj) = pj {
            let d = t.join(name).join(wh).join(".vercel");
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("project.json"), json!({"projectId": pj, "orgId": "user_1"}).to_string()).unwrap();
        }
        q.to_string_lossy().into_owned()
    }

    #[test]
    fn vc1_cli_login_then_pasted_token_and_no_token_on_disk() {
        let t = tmp("vc1");
        let (l, auth) = link(&t, Rc::default());
        let q = proj(&t, "p1", Some("prj_a"), "");
        assert_eq!(l.status(&q), json!({"state": "login_required"}));
        assert_eq!(l.connect(&q, None).unwrap(), json!({"state": "login_required"}));
        fs::write(&auth, json!({"token": GOOD}).to_string()).unwrap();
        assert_eq!(l.status(&q)["state"], "unlinked");
        let r = l.connect(&q, None).unwrap();
        assert_eq!(r["state"], "connected");
        assert_eq!(l.status(&q)["state"], "connected");
        // CLI 파일이 사라지면 다시 로그인 필요, 토큰을 붙여넣으면 연결된다.
        fs::write(&auth, "{}").unwrap();
        assert_eq!(l.status(&q)["state"], "login_required");
        assert_eq!(l.set_token(Some(&json!("tok_bad"))), Err(EnvError("unauthorized")));
        l.set_token(Some(&json!(PASTED))).unwrap();
        let r2 = l.connect(&q, None).unwrap();
        assert!(r2["state"] == "connected" && r2["source"] == "token");
        // 토큰 문자열이 저장소 파일 어디에도 없다(암호문 포함).
        for e in fs::read_dir(t.join("store")).unwrap() {
            let b = fs::read(e.unwrap().path()).unwrap();
            assert!(!String::from_utf8_lossy(&b).contains("SECRET"));
        }
        assert!(!format!("{r}{r2}").contains("SECRET"));
        // CLI 토큰이 거절되면 붙여넣은 토큰으로 넘어간다.
        fs::write(&auth, json!({"token": "expired"}).to_string()).unwrap();
        let r3 = l.connect(&q, None).unwrap();
        assert!(r3["state"] == "connected" && r3["source"] == "token");
    }

    #[test]
    fn vc2_project_json_root_sub_origin_and_choose() {
        let t = tmp("vc2");
        let origins: Rc<RefCell<BTreeMap<String, String>>> = Rc::default();
        let (l, auth) = link(&t, origins.clone());
        fs::write(&auth, json!({"token": GOOD}).to_string()).unwrap();
        let a = proj(&t, "root", Some("prj_a"), "");
        let b = proj(&t, "sub", Some("prj_b"), "apps/teams");
        let c = proj(&t, "orig1", None, "");
        origins.borrow_mut().insert("orig1".into(), "git@github.com:Me/One.git".into());
        let d = proj(&t, "orig2", None, "");
        origins.borrow_mut().insert("orig2".into(), "https://github.com/me/two".into());
        let (ra, rb, rc, rd) = (l.connect(&a, None).unwrap(), l.connect(&b, None).unwrap(), l.connect(&c, None).unwrap(), l.connect(&d, None).unwrap());
        assert!(ra["state"] == "connected" && ra["project"]["projectId"] == "prj_a" && ra["project"]["path"] == ".vercel/project.json");
        assert!(rb["project"]["projectId"] == "prj_b" && rb["project"]["path"] == "apps/teams/.vercel/project.json");
        assert!(rc["project"]["projectId"] == "prj_a" && rc["project"]["path"] == "origin");
        let ids: Vec<&str> = rd["candidates"].as_array().unwrap().iter().map(|x| x["projectId"].as_str().unwrap()).collect();
        assert!(rd["state"] == "choose" && ids == ["prj_b", "prj_c"]);
        // 목록에서 고르면 연결된다.
        let re = l.connect(&d, Some(&json!("prj_c"))).unwrap();
        assert!(re["state"] == "connected" && re["project"]["projectId"] == "prj_c");
        assert_eq!(normalize_origin("git@github.com:Me/One.git").as_deref(), Some("me/one"));
        assert_eq!(normalize_origin("https://github.com/me/two/").as_deref(), Some("me/two"));
    }

    #[test]
    fn disconnect_removes_only_link_state() {
        let t = tmp("disc");
        let (l, auth) = link(&t, Rc::default());
        fs::write(&auth, json!({"token": GOOD}).to_string()).unwrap();
        let (a, b) = (proj(&t, "a", Some("prj_a"), ""), proj(&t, "b", Some("prj_b"), ""));
        l.set_token(Some(&json!(PASTED))).unwrap();
        l.connect(&a, None).unwrap();
        l.connect(&b, None).unwrap();
        assert_eq!(l.disconnect(&a).unwrap(), json!({"ok": true}));
        assert_eq!(l.status(&a)["state"], "unlinked");
        assert_eq!(l.status(&b)["state"], "connected");
        assert!(t.join("store/vercel-token.enc").exists());
    }

    // ── 가짜 Vercel env API + 가짜 저장소 (vercel-sync.test.ts) ──
    #[derive(Clone, Debug)]
    struct Rec {
        id: String,
        key: String,
        ty: String,
        target: Vec<String>,
        branch: Option<String>,
        value: String,
        updated: i64,
    }
    #[derive(Default)]
    struct VState {
        recs: Vec<Rec>,
        clock: i64,
        n: u32,
        down: bool,
        deploys: Vec<Value>,
    }
    struct Fake(Rc<RefCell<VState>>);
    impl VState {
        fn add(&mut self, key: &str, ty: &str, target: &[&str], value: &str, branch: Option<&str>) {
            self.n += 1;
            self.clock += 1;
            self.recs.push(Rec { id: format!("env_{}", self.n), key: key.into(), ty: ty.into(), target: target.iter().map(|s| s.to_string()).collect(), branch: branch.map(String::from), value: value.into(), updated: self.clock });
        }
    }
    impl Http for Fake {
        fn call(&self, token: &str, method: &str, path: &str, _q: &[(String, String)], body: Option<&Value>) -> R<Value> {
            let mut s = self.0.borrow_mut();
            if s.down {
                return Err(EnvError("io"));
            }
            if token != "tok_SECRETTOKEN" {
                return Err(EnvError("unauthorized"));
            }
            let b = body.cloned().unwrap_or(json!({}));
            match (method, path) {
                (_, "/v2/user") => return Ok(json!({})),
                (_, "/v6/deployments") => return Ok(json!({"deployments": [{"uid": "dpl_1", "name": "prj"}]})),
                (_, "/v13/deployments") => {
                    s.deploys.push(b);
                    return Ok(json!({}));
                }
                (_, "/v9/projects/prj") => return Ok(json!({"id": "prj", "name": "prj"})),
                ("GET", "/v10/projects/prj/env") => {
                    let envs: Vec<Value> = s.recs.iter().map(|r| json!({"id": r.id, "key": r.key, "type": r.ty, "target": r.target, "gitBranch": r.branch, "value": if r.ty == "plain" { r.value.as_str() } else { "ENC" }, "updatedAt": r.updated})).collect();
                    return Ok(json!({"envs": envs}));
                }
                ("POST", "/v10/projects/prj/env") => {
                    let tg: Vec<String> = b["target"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().into()).collect();
                    s.clock += 1;
                    let clock = s.clock;
                    if let Some(dup) = s.recs.iter_mut().find(|r| r.key == b["key"].as_str().unwrap() && r.branch.is_none() && r.target.iter().any(|t| tg.contains(t))) {
                        dup.value = b["value"].as_str().unwrap().into();
                        dup.ty = b["type"].as_str().unwrap().into();
                        dup.updated = clock;
                        return Ok(json!({}));
                    }
                    s.clock -= 1;
                    s.add(b["key"].as_str().unwrap(), b["type"].as_str().unwrap(), &tg.iter().map(String::as_str).collect::<Vec<_>>(), b["value"].as_str().unwrap(), None);
                    return Ok(json!({}));
                }
                _ => {}
            }
            let id = path.rsplit('/').next().unwrap();
            let Some(i) = s.recs.iter().position(|r| r.id == id) else { return Err(EnvError("not_found")) };
            match method {
                "GET" => Ok(json!({"value": s.recs[i].value})),
                "DELETE" => {
                    s.recs.remove(i);
                    Ok(json!({}))
                }
                _ => {
                    s.clock += 1;
                    let clock = s.clock;
                    let r = &mut s.recs[i];
                    if let Some(v) = b["value"].as_str() {
                        r.value = v.into();
                    }
                    if let Some(v) = b["type"].as_str() {
                        r.ty = v.into();
                    }
                    if let Some(a) = b["target"].as_array() {
                        r.target = a.iter().map(|x| x.as_str().unwrap().into()).collect();
                    }
                    r.updated = clock;
                    Ok(json!({}))
                }
            }
        }
    }

    /// 메모리 저장소. 값은 평문으로 든다(암호화는 P619-4의 몫이라 여기서 시험하지 않는다).
    struct MemStore {
        entries: RefCell<Vec<(Meta, String)>>,
        seq: Cell<u32>,
        clock: Rc<Cell<u128>>,
    }
    impl MemStore {
        fn stamp(&self) -> Meta {
            self.clock.set(self.clock.get() + 1000);
            self.seq.set(self.seq.get() + 1);
            Meta { name: String::new(), updated_at: iso_from_ms(self.clock.get()), revision: format!("r{}", self.seq.get()) }
        }
    }
    impl Store for MemStore {
        fn project(&self, root: &str) -> R<(String, String)> {
            real_project(root)
        }
        fn list(&self, _: &str) -> R<Vec<Meta>> {
            Ok(self.entries.borrow().iter().map(|e| e.0.clone()).collect())
        }
        fn resolve_for_run(&self, _: &str, name: &str) -> R<String> {
            self.entries.borrow().iter().find(|e| e.0.name == name).map(|e| e.1.clone()).ok_or(EnvError("not_found"))
        }
        fn create(&self, _: &str, name: &str, value: &str) -> R<Meta> {
            let m = Meta { name: name.into(), ..self.stamp() };
            self.entries.borrow_mut().push((m.clone(), value.into()));
            Ok(m)
        }
        fn replace(&self, _: &str, name: &str, value: &str, rev: &str) -> R<Meta> {
            let m = Meta { name: name.into(), ..self.stamp() };
            let mut es = self.entries.borrow_mut();
            let e = es.iter_mut().find(|e| e.0.name == name).ok_or(EnvError("not_found"))?;
            if e.0.revision != rev {
                return Err(EnvError("conflict"));
            }
            *e = (m.clone(), value.into());
            Ok(m)
        }
        fn delete(&self, _: &str, name: &str, rev: &str) -> R<()> {
            let mut es = self.entries.borrow_mut();
            let i = es.iter().position(|e| e.0.name == name).ok_or(EnvError("not_found"))?;
            if es[i].0.revision != rev {
                return Err(EnvError("conflict"));
            }
            es.remove(i);
            Ok(())
        }
    }

    struct X {
        v: Rc<RefCell<VState>>,
        store: MemStore,
        link: Link,
        dir: PathBuf,
        root: String,
        clock: Rc<Cell<u128>>,
    }
    fn setup() -> X {
        let t = tmp("vcs");
        let v: Rc<RefCell<VState>> = Rc::new(RefCell::new(VState { clock: 1_000_000, ..Default::default() }));
        let clock = Rc::new(Cell::new(1_790_000_000_000u128));
        let dir = t.join("store");
        let auth = t.join("auth.json");
        fs::write(&auth, json!({"token": "tok_SECRETTOKEN"}).to_string()).unwrap();
        fs::create_dir_all(t.join("proj/.vercel")).unwrap();
        fs::write(t.join("proj/.vercel/project.json"), json!({"projectId": "prj", "orgId": "user_1"}).to_string()).unwrap();
        fs::create_dir_all(t.join("proj/.dira")).unwrap();
        let root = t.join("proj/.dira").to_string_lossy().into_owned();
        let link = Link { dir: dir.clone(), cipher: Box::new(Xor), http: Box::new(Fake(v.clone())), auth_paths: vec![auth], origin: Box::new(|_| None), project: Box::new(real_project) };
        assert_eq!(link.connect(&root, None).unwrap()["state"], "connected");
        X { v, store: MemStore { entries: RefCell::default(), seq: Cell::new(0), clock: clock.clone() }, link, dir, root, clock }
    }
    fn sync(x: &X) -> Sync<'_> {
        let c = x.clock.clone();
        Sync::new(x.dir.clone(), &x.store, &x.link, Box::new(move || c.get()))
    }
    fn vals(x: &X, key: &str) -> Vec<String> {
        let mut v: Vec<String> = x.v.borrow().recs.iter().filter(|r| r.key == key).map(|r| r.value.clone()).collect();
        v.sort();
        v
    }

    #[test]
    fn vc3_import_encrypted_skip_sensitive_system_and_reserved() {
        let x = setup();
        {
            let mut v = x.v.borrow_mut();
            v.add("DB_URL", "encrypted", &["production"], "prod-value", None);
            v.add("DB_URL", "encrypted", &["preview"], "prev-value", None);
            v.add("API_KEY", "sensitive", &["production", "preview"], "hidden", None);
            v.add("VERCEL_URL", "plain", &["production"], "x.vercel.app", None);
            v.add("NODE_OPTIONS", "plain", &["production"], "--x", None);
        }
        let s = sync(&x);
        assert_eq!(s.sync(&x.root).unwrap()["ok"], true);
        let info = s.info(&x.root).unwrap();
        let items: Vec<(&str, &str)> = info["items"].as_array().unwrap().iter().map(|i| (i["name"].as_str().unwrap(), i["sync"]["kind"].as_str().unwrap())).collect();
        assert_eq!(items, [("DB_URL", "synced")]);
        let mut only: Vec<String> = info["vercelOnly"].as_array().unwrap().iter().map(|o| o.to_string()).collect();
        only.sort();
        let mut want = vec![json!({"name": "API_KEY", "kind": "vercel_only"}), json!({"name": "VERCEL_URL", "kind": "skipped", "reason": "vercel_system"}), json!({"name": "NODE_OPTIONS", "kind": "skipped", "reason": "reserved_name"})].into_iter().map(|o| o.to_string()).collect::<Vec<_>>();
        want.sort();
        assert_eq!(only, want);
        assert_eq!(x.store.resolve_for_run(&x.root, "DB_URL").unwrap(), "prod-value");
        assert!(!info.to_string().contains("prod-value"));
    }

    #[test]
    fn vc4_dira_writes_reach_vercel_and_network_failure_is_pending() {
        let x = setup();
        {
            let mut v = x.v.borrow_mut();
            v.add("EXTRA", "encrypted", &["development"], "dev-only", None);
            v.add("EXTRA", "encrypted", &["production"], "branchy", Some("feature-x"));
        }
        let s = sync(&x);
        let m = x.store.create(&x.root, "EXTRA", "v1").unwrap();
        s.after_write(&x.root, "EXTRA", false).unwrap();
        let mine: Vec<(String, String)> = x.v.borrow().recs.iter().filter(|r| r.key == "EXTRA" && r.branch.is_none() && r.ty == "sensitive").map(|r| (r.target.join("+"), r.value.clone())).collect();
        assert_eq!(mine, [("production+preview".to_string(), "v1".to_string())]);
        assert!(x.v.borrow().recs.iter().any(|r| r.target == ["development"] && r.value == "dev-only"));
        assert!(x.v.borrow().recs.iter().any(|r| r.branch.as_deref() == Some("feature-x") && r.value == "branchy"));
        // 교체
        let m2 = x.store.replace(&x.root, "EXTRA", "v2", &m.revision).unwrap();
        s.after_write(&x.root, "EXTRA", false).unwrap();
        assert!(vals(&x, "EXTRA").contains(&"v2".to_string()));
        // 네트워크 실패 -> 반영 대기
        x.v.borrow_mut().down = true;
        x.store.replace(&x.root, "EXTRA", "v3", &m2.revision).unwrap();
        s.after_write(&x.root, "EXTRA", false).unwrap();
        x.v.borrow_mut().down = false;
        assert_eq!(s.info(&x.root).unwrap()["items"][0]["sync"]["kind"], "pending");
        assert!(!vals(&x, "EXTRA").contains(&"v3".to_string()));
        assert_eq!(s.sync(&x.root).unwrap()["ok"], true);
        assert!(vals(&x, "EXTRA").contains(&"v3".to_string()));
        assert_eq!(s.info(&x.root).unwrap()["items"][0]["sync"]["kind"], "synced");
        // 삭제
        let rev = x.store.list(&x.root).unwrap()[0].revision.clone();
        x.store.delete(&x.root, "EXTRA", &rev).unwrap();
        s.after_write(&x.root, "EXTRA", true).unwrap();
        assert_eq!(vals(&x, "EXTRA"), ["branchy", "dev-only"]);
    }

    #[test]
    fn vc5_pull_conflict_delete_and_reenter() {
        let x = setup();
        for (k, v) in [("A", "a1"), ("B", "b1"), ("C", "c1")] {
            x.v.borrow_mut().add(k, "encrypted", &["production", "preview"], v, None);
        }
        let s = sync(&x);
        s.sync(&x.root).unwrap();
        let run = |n: &str| x.store.resolve_for_run(&x.root, n);
        assert_eq!((run("A").unwrap(), run("B").unwrap(), run("C").unwrap()), ("a1".into(), "b1".into(), "c1".into()));
        x.store.create(&x.root, "S", "s1").unwrap();
        s.after_write(&x.root, "S", false).unwrap();
        let rev = |n: &str| x.store.list(&x.root).unwrap().into_iter().find(|m| m.name == n).unwrap().revision;
        // 1) A: Vercel만 바뀜 -> dira가 따른다
        for r in x.v.borrow_mut().recs.iter_mut().filter(|r| r.key == "A") {
            r.value = "a2".into();
            r.updated += 5;
        }
        // 2) B: 양쪽 변경, Vercel이 더 늦음
        x.store.replace(&x.root, "B", "b-dira", &rev("B")).unwrap();
        let far = x.clock.get() as i64 + 10_000_000;
        for r in x.v.borrow_mut().recs.iter_mut().filter(|r| r.key == "B") {
            r.value = "b-vercel".into();
            r.updated = far;
        }
        // 3) C: Vercel에서 삭제
        x.v.borrow_mut().recs.retain(|r| r.key != "C");
        // 4) S: Vercel에서 바뀜 (sensitive)
        for r in x.v.borrow_mut().recs.iter_mut().filter(|r| r.key == "S") {
            r.updated += 7;
        }
        assert_eq!(s.sync(&x.root).unwrap()["ok"], true);
        assert_eq!((run("A").unwrap(), run("B").unwrap(), run("S").unwrap()), ("a2".into(), "b-vercel".into(), "s1".into()));
        assert_eq!(run("C"), Err(EnvError("not_found")));
        let info = s.info(&x.root).unwrap();
        let k: BTreeMap<&str, &Value> = info["items"].as_array().unwrap().iter().map(|i| (i["name"].as_str().unwrap(), &i["sync"])).collect();
        assert_eq!(k["A"]["kind"], "synced");
        assert_eq!((&k["B"]["kind"], &k["B"]["side"]), (&json!("conflict"), &json!("vercel")));
        assert_eq!(k["S"]["kind"], "reenter");
        assert!(!k.contains_key("C"));
        // 값 다시 입력하면 해소
        x.store.replace(&x.root, "S", "s2", &rev("S")).unwrap();
        s.after_write(&x.root, "S", false).unwrap();
        let after = s.info(&x.root).unwrap();
        assert_eq!(after["items"].as_array().unwrap().iter().find(|i| i["name"] == "S").unwrap()["sync"]["kind"], "synced");
        // 상태 파일에 값과 토큰이 없다.
        let f = fs::read_dir(&x.dir).unwrap().flatten().find(|e| e.file_name().to_string_lossy().starts_with("vercel-sync")).unwrap();
        let sf = fs::read_to_string(f.path()).unwrap();
        assert!(!sf.contains("tok_SECRETTOKEN") && !["a2", "b-vercel", "s1", "s2"].iter().any(|v| sf.contains(&format!("\"{v}\""))));
    }

    #[test]
    fn redeploy_recreates_last_production_and_clears_pending() {
        let x = setup();
        let s = sync(&x);
        x.store.create(&x.root, "R", "r1").unwrap();
        s.after_write(&x.root, "R", false).unwrap();
        assert_eq!(s.info(&x.root).unwrap()["vercel"]["deployPending"], true);
        assert_eq!(s.redeploy(&x.root).unwrap(), json!({"ok": true}));
        assert_eq!(x.v.borrow().deploys.last().unwrap(), &json!({"name": "prj", "deploymentId": "dpl_1", "target": "production"}));
        assert_eq!(s.info(&x.root).unwrap()["vercel"]["deployPending"], false);
    }

    #[test]
    fn name_problem_and_iso_roundtrip() {
        assert_eq!(name_problem("VERCEL_URL"), Some("vercel_system"));
        assert_eq!(name_problem("NODE_OPTIONS"), Some("reserved_name"));
        assert_eq!(name_problem("DIRA_X"), Some("reserved_name"));
        assert_eq!(name_problem("1BAD"), Some("invalid_name"));
        assert_eq!(name_problem("OK_NAME"), None);
        assert_eq!(parse_iso(&iso_from_ms(1_790_000_123_456)), 1_790_000_123_456);
    }
}
