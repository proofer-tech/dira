// dira Tauri 셸 (P619-1). Electron `apps/desktop/main.ts`의 뼈대만 옮긴다:
// 포트 고르기(server-port.ts) -> node sidecar로 standalone 서버 기동 -> 부팅 셸 -> 서버가 뜨면 창이 그 주소를 연다 -> 종료 시 자식 정리.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod alerts;
mod env;
mod setup;
mod shell;
mod update;
mod vercel;

use alerts::*;
use serde_json::Value;
use shell::*;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use std::sync::atomic::AtomicU32;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri_plugin_dialog::DialogExt;
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Electron `app.getPath("userData")`와 같은 자리다(P619 결정 4). 식별자 기본값을 쓰지 않는다.
fn data_dir() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("Library/Application Support/dira")
}

fn listen_once(port: u16) -> std::io::Result<u16> {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
    Ok(l.local_addr()?.port())
}

/// 기억한 포트를 먼저 시도하고, 안 되면 빈 포트를 받아 파일을 덮는다(`server-port.ts` `pickPort`와 같은 규칙).
fn pick_port(file: &Path) -> u16 {
    if let Ok(s) = std::fs::read_to_string(file) {
        if let Ok(p) = s.trim().parse::<u16>() {
            if p > 0 {
                if let Ok(p) = listen_once(p) {
                    return p;
                }
            }
        }
    }
    let p = listen_once(0).expect("빈 포트를 못 받았습니다");
    if let Err(e) = std::fs::write(file, format!("{p}\n")) {
        eprintln!("[dira] server-port를 못 적었습니다: {e}");
    }
    p
}

/// `layout.json`을 부팅 셸의 `?l=`로 넘길 문자열로 읽는다(`boot-shell.ts` `readBootLayout`). 객체가 아니면 `{}`.
fn boot_query(file: &Path) -> String {
    let v = std::fs::read_to_string(file)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    v.to_string()
}

fn http_ready(port: u16) -> bool {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
    if s.write_all(b"GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut b = [0u8; 12];
    s.read_exact(&mut b).is_ok() && b.starts_with(b"HTTP/")
}

const READY_TIMEOUT_SEC: u64 = 30;

// ── 순수 로직 (apps/desktop link.ts - layout-save.ts - close-tab.ts - revive-url.ts) ──

#[derive(Debug, PartialEq)]
enum LinkAction { Internal, External, Ignore }

/// 지금 오리진 안이면 창 안에서, 밖의 http(s)면 기본 브라우저로, 그 밖의 스킴은 무시한다.
fn classify_link(url: &str, origin: &str) -> LinkAction {
    if url == origin || url.starts_with(&format!("{origin}/")) {
        return LinkAction::Internal;
    }
    match Url::parse(url) {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" => LinkAction::External,
        _ => LinkAction::Ignore,
    }
}

const LAYOUT_MAX_BYTES: usize = 8 * 1024;

/// 8 KB 이하이고 `v: 1`인 JSON 객체 문자열만 그대로 돌려준다.
fn accept_layout(raw: &str) -> Option<&str> {
    if raw.len() > LAYOUT_MAX_BYTES {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    (v.is_object() && v["v"] == 1).then_some(raw)
}

#[derive(Debug, PartialEq)]
enum CloseOutcome { Tab, Window }

/// 홈이 `dira:close-tab`을 preventDefault했으면(false) 탭이 닫힌 것이고, 그 밖은 창을 닫는다.
fn close_tab_outcome(result: Option<bool>) -> CloseOutcome {
    if result == Some(false) { CloseOutcome::Tab } else { CloseOutcome::Window }
}

// ── window.dira 다리 (preload.cjs와 같은 모양) ──
// 127.0.0.1 출처에서만 만든다. 부팅 셸(tauri://)에는 다리가 없다.
const BRIDGE_JS: &str = r#"
(() => {
  if (location.hostname !== "127.0.0.1" || !window.__TAURI_INTERNALS__) return;
  const inv = (c, a) => window.__TAURI_INTERNALS__.invoke(c, a);
  Object.defineProperty(window, "dira", { value: Object.freeze({
    pickPath: (mode) => inv("pick_path", { mode }),
    updateAction: (action) => inv("update_action", { action }),
    saveLayout: (json) => inv("save_layout", { json }),
  }) });
})();
"#;

static WIN_SEQ: AtomicU32 = AtomicU32::new(2);

/// 경로 피커. 고른 절대경로 하나, 취소면 None. mode는 두 글자 말고는 받지 않는다.
// ponytail: Electron은 showHiddenFiles를 켜지만 rfd에는 그 옵션이 없다. `.dira`는 패널에서 ⌘⇧.로 보인다.
#[tauri::command]
async fn pick_path(app: AppHandle, window: WebviewWindow, mode: String) -> Option<String> {
    let b = app.dialog().file().set_parent(&window);
    let p = match mode.as_str() {
        "file" => b.blocking_pick_file(),
        "directory" => b.blocking_pick_folder(),
        _ => return None,
    };
    p?.into_path().ok()?.to_str().map(String::from)
}

#[tauri::command]
fn save_layout(json: String) {
    let Some(ok) = accept_layout(&json) else { return };
    if let Err(e) = std::fs::write(data_dir().join("layout.json"), ok) {
        eprintln!("[dira] layout.json을 못 썼습니다: {e}");
    }
}

#[tauri::command]
fn close_tab_result(window: WebviewWindow, result: Option<bool>) {
    if close_tab_outcome(result) == CloseOutcome::Window {
        let _ = window.close();
    }
}

fn close_tab_or_window(app: &AppHandle) {
    let Some(w) = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false)) else { return };
    // 렌더러가 응답하지 못하면 호출이 안 오므로 창이 안 닫힌다. ponytail: 멈춤 안내는 P619-6.
    let _ = w.eval(
        r#"window.__TAURI_INTERNALS__.invoke("close_tab_result", { result: window.dispatchEvent(new CustomEvent("dira:close-tab", { cancelable: true })) })"#,
    );
}

fn open_external(url: &str) {
    let _ = Command::new("/usr/bin/open").arg(url).spawn();
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_m = Submenu::with_items(app, "dira", true, &[
        &MenuItem::with_id(app, "about", "About dira", true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::services(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::hide(app, None)?,
        &PredefinedMenuItem::hide_others(app, None)?,
        &PredefinedMenuItem::show_all(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::quit(app, None)?,
    ])?;
    let file = Submenu::with_items(app, "File", true, &[
        &MenuItem::with_id(app, "new-window", "New Window", true, Some("CmdOrCtrl+N"))?,
        &MenuItem::with_id(app, "close", "Close", true, Some("CmdOrCtrl+W"))?,
    ])?;
    let edit = Submenu::with_items(app, "Edit", true, &[
        &PredefinedMenuItem::undo(app, None)?,
        &PredefinedMenuItem::redo(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?,
        &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        // N5 - 단축키를 등록하지 않는다. 듣는 쪽은 find-bar.tsx다.
        &MenuItem::with_id(app, "find", "찾기", true, None::<&str>)?,
    ])?;
    let view = Submenu::with_items(app, "View", true, &[
        &MenuItem::with_id(app, "zoom-reset", "실제 크기", true, Some("CmdOrCtrl+0"))?,
        &MenuItem::with_id(app, "zoom-in", "확대", true, Some("CmdOrCtrl+="))?,
        &MenuItem::with_id(app, "zoom-out", "축소", true, Some("CmdOrCtrl+-"))?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::fullscreen(app, None)?,
    ])?;
    let window = Submenu::with_items(app, "Window", true, &[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::maximize(app, None)?,
    ])?;
    let help = Submenu::with_items(app, "Help", true, &[
        &MenuItem::with_id(app, "check-update", "업데이트 확인…", true, None::<&str>)?,
        &MenuItem::with_id(app, "feedback", "의견 보내기", true, None::<&str>)?,
    ])?;
    Menu::with_items(app, &[&app_m, &file, &edit, &view, &window, &help])
}

/// 창을 먼저 꺼낸 뒤 화면에 이벤트 하나를 던진다. 서버 준비 전이면 로그만 남긴다(§0-12).
fn dispatch_to_window(app: &AppHandle, event: &str) {
    if app.state::<Server>().ready_origin.lock().unwrap().is_none() {
        println!("[dira] {event} - 서버가 아직 준비 중입니다");
        return;
    }
    show_window(app);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(&format!("window.dispatchEvent(new CustomEvent({event:?}))"));
    }
}

static ZOOMS: Mutex<Vec<(String, f64)>> = Mutex::new(Vec::new());

/// 창마다 배율을 따로 들고 저장하지 않는다(Electron과 같다).
fn zoom_focused(app: &AppHandle, z: Zoom) {
    let Some(w) = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false)) else { return };
    let mut v = ZOOMS.lock().unwrap();
    let label = w.label().to_string();
    let i = v.iter().position(|(l, _)| *l == label).unwrap_or_else(|| { v.push((label, 1.0)); v.len() - 1 });
    v[i].1 = next_zoom(v[i].1, z);
    let _ = w.set_zoom(v[i].1);
}

fn show_about(app: &AppHandle) {
    let h = app.clone();
    std::thread::spawn(move || {
        use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogResult};
        // 첫 버튼이 기본이라 ⏎는 닫기다. 여는 쪽이 기본이면 ⏎가 브라우저를 띄운다.
        let r = h.dialog().message("임한솔\nmolmoty@gmail.com\nhttps://hsol.info")
            .title(format!("dira {}", h.package_info().version))
            .buttons(MessageDialogButtons::YesNoCancelCustom(ABOUT_CLOSE.into(), ABOUT_SITE.into(), ABOUT_MAIL.into()))
            .blocking_show_with_result();
        if let MessageDialogResult::Custom(l) = r {
            if let Some(u) = about_target(&l) { open_external(u); }
        }
    });
}


/// 지금 서버 오리진 안만 창 안에서 열고, 밖의 http(s)는 기본 브라우저로 보낸다. 서버 준비 전에는 번들 부팅 셸(tauri://)만 연다.
fn nav_allowed(app: &AppHandle, u: &Url) -> bool {
    if u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost") {
        return true;
    }
    let origin = app.state::<Server>().ready_origin.lock().unwrap().clone();
    let Some(origin) = origin else { return false };
    match classify_link(u.as_str(), &origin) {
        LinkAction::Internal => true,
        LinkAction::External => { open_external(u.as_str()); false }
        LinkAction::Ignore => false,
    }
}

/// `⌘N` - 서버 오리진을 바로 연다. 서버가 아직 준비 전이면 아무것도 안 한다(main 창이 부팅 셸을 보여 주는 중이다).
fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(origin) = app.state::<Server>().ready_origin.lock().unwrap().clone() else { return Ok(()) };
    let n = WIN_SEQ.fetch_add(1, Ordering::SeqCst);
    let h = app.clone();
    WebviewWindowBuilder::new(app, format!("w{n}"), WebviewUrl::External(Url::parse(&origin).unwrap()))
        .title("dira")
        .inner_size(1280.0, 860.0)
        .initialization_script(BRIDGE_JS)
        .on_navigation(move |u| nav_allowed(&h, u))
        .build()?;
    Ok(())
}



/// SIGTERM/SIGINT로 죽을 때 자식 그룹이 고아가 안 되게 한다(고정하는 것 3). 시그널 핸들러가 읽는 값이라 전역이다.
static CHILD_PGID: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

extern "C" fn on_term(_: libc::c_int) {
    let g = CHILD_PGID.load(Ordering::SeqCst);
    unsafe {
        if g > 0 {
            libc::kill(-g, libc::SIGTERM);
        }
        libc::_exit(0);
    }
}

/// 앱 전체가 공유하는 셸 상태. Electron `main.ts`의 모듈 스코프 변수(child, stderr, stdoutTail, readyOrigin,
/// contentDead, killedIntentionally, reviving, booting, sleepProc)를 한 구조체로 모았다.
struct Server {
    child: Mutex<Option<Child>>,
    killed: Mutex<Option<u32>>,
    stderr: Arc<Mutex<String>>,
    stdout_tail: Arc<Mutex<String>>,
    ready_origin: Mutex<Option<String>>,
    content_dead: AtomicBool,
    reviving: AtomicBool,
    booting: AtomicBool,
    /// 멈춤 감시용: 마지막 박동 시각(ms, 0이면 이 페이지에서 아직 박동 없음)과 박동 수신 포트.
    beat: Arc<Mutex<u128>>,
    beat_port: u16,
    limiter: Mutex<Limiter>,
    session_id: String,
    sleep: Mutex<Option<Child>>,
    /// 프로젝트 환경변수 브리지(P619-4)의 주소와 secret. 서버 자식에게 환경변수로만 간다.
    env_bridge: Mutex<Option<(String, String)>>,
}

fn tail_lines(s: &str, n: usize) -> String {
    let v: Vec<&str> = s.split('\n').collect();
    v[v.len().saturating_sub(n)..].join("\n")
}

fn home() -> String {
    std::env::var("HOME").unwrap_or_default()
}

/// §0-11 자격값. 레포에 없고 릴리스가 `Resources/ga.json`으로 떨군다(P619-7). 짝일 때만 넘기고 없으면 없는 채로 간다.
fn ga_credentials(res: &Path) -> Vec<(String, String)> {
    let v: serde_json::Value = std::fs::read_to_string(res.join("ga.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    match (v["GA_MEASUREMENT_ID"].as_str(), v["GA_API_SECRET"].as_str()) {
        (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => vec![("GA_MEASUREMENT_ID".into(), a.into()), ("GA_API_SECRET".into(), b.into())],
        _ => vec![],
    }
}

fn child_raw(sv: &Server) -> String {
    format!("{}\n{}", sv.stderr.lock().unwrap(), sv.stdout_tail.lock().unwrap())
}

/// P513 오류 제보. 사건 자리에서 기다리지 않고 스레드로 보낸다. 전송은 curl(의존성 0)이고 실패는 버린다.
fn report(app: &AppHandle, kind: &'static str, message: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let sv = app.state::<Server>();
        let res = app.path().resource_dir().unwrap_or_default();
        let raw = child_raw(&sv);
        let url = std::env::var("DIRA_ERROR_REPORT_URL").unwrap_or_else(|_| "https://dira.vercel.app/api/error-report".into());
        let analytics = PathBuf::from(home()).join(".config/dira/analytics.json");
        let ver = app.package_info().version.to_string();
        let mut lim = sv.limiter.lock().unwrap();
        report_main(&mut lim, !ga_credentials(&res).is_empty(), &analytics, &ver, &sv.session_id, &home(), kind, &message, &raw, |body| {
            if let Ok(mut c) = Command::new("/usr/bin/curl")
                .args(["-sS", "-m", "5", "-X", "POST", "-H", "content-type: application/json", "--data-binary", "@-", &url])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(mut i) = c.stdin.take() {
                    let _ = i.write_all(body.to_string().as_bytes());
                }
                let _ = c.wait();
            }
        });
    });
}

/// 자식을 죽이기 직전에 그 자식을 `killed`에 적어 둔다(감시 스레드가 우리가 벌인 일로 읽는다).
fn stop(server: &Server) {
    hold_sleep(server, false); // 잠자기 방지도 여기서 놓는다. `-w`는 크래시용 그물이다
    let Some(mut c) = server.child.lock().unwrap().take() else { return };
    *server.killed.lock().unwrap() = Some(c.id());
    // 서버가 띄운 손자까지 정리하려고 프로세스 그룹에 보낸다(spawn에서 process_group(0)).
    let pid = c.id() as i32;
    CHILD_PGID.store(0, Ordering::SeqCst);
    unsafe { libc::kill(-pid, libc::SIGTERM) };
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(3) {
        if matches!(c.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    unsafe { libc::kill(-pid, libc::SIGKILL) };
    let _ = c.wait();
}

/// 엔진 복사(`.version` 마커로 멱등)와 셸 PATH 설치. 서버 PATH를 돌려준다.
fn pre_boot(app: &AppHandle) -> (Option<PathBuf>, String) {
    let res = app.path().resource_dir().unwrap_or_default();
    let engine = setup::extract_engine(&res, &data_dir(), &app.package_info().version.to_string());
    let base = format!("/opt/homebrew/bin:/usr/local/bin:{}", std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/sbin:/sbin".into()));
    let path = setup::install_shell_path(Path::new(&home()), &std::env::var("SHELL").unwrap_or_default(), std::env::var("ZDOTDIR").ok().as_deref(), &base)
        .unwrap_or_else(|e| {
            eprintln!("[dira] 셸 PATH 설정을 못 했습니다: {e}");
            base.clone()
        });
    (engine, path)
}

/// ops.json 기록과 MCP 감시 설치. 실패는 로그만 남긴다.
fn post_boot(app: &AppHandle) {
    let res = app.path().resource_dir().unwrap_or_default();
    let (engine, path) = pre_boot(app);
    let home = PathBuf::from(home());
    let exe = std::env::current_exe().unwrap();
    let node = std::env::var("DIRA_NODE").map(PathBuf::from).unwrap_or_else(|_| exe.parent().unwrap().join("node"));
    let local = std::env::var("TICKET_LOCAL").map(PathBuf::from).unwrap_or_else(|_| home.join(".config/dira"));
    if let Err(e) = setup::write_packaged_ops(&local, &node, &res, engine.as_deref()) {
        eprintln!("[dira] ops.json을 못 썼습니다: {e}");
    }
    // 앱 번들 경로는 exe의 3단계 위. 격리-DMG 실행은 빈 문자열(앱 삭제 판정 안 함, P570 결정 2)
    let mut bundle = exe.ancestors().nth(3).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    if bundle.contains("/AppTranslocation/") || bundle.starts_with("/Volumes/") || !bundle.ends_with(".app") {
        bundle.clear();
    }
    let tick = data_dir().join("engine/tick.sh");
    if let Err(e) = setup::install_mcp_keepalive(&home, &res, &tick, &bundle, &path) {
        eprintln!("[dira] MCP 감시를 설치하지 못했습니다: {e}");
    }
}

/// 서버를 띄울 node 경로. DIRA_NODE -> Frameworks/dira Server.app 안(LSUIElement이라 Dock 타일이 없다, P637) -> Contents/MacOS/node.
fn pick_node(env: Option<&str>, exe: &Path) -> PathBuf {
    if let Some(n) = env.filter(|n| !n.is_empty()) {
        return PathBuf::from(n);
    }
    let dir = exe.parent().unwrap();
    let helper = dir.join("../Frameworks/dira Server.app/Contents/MacOS/node");
    if helper.is_file() { helper } else { dir.join("node") }
}

/// 서버 자식을 띄운다. 새 자식이라 stdout 꼬리를 비우고, `--report-on-fatalerror`로 진단 보고서를 최신 10개만 남긴다(P550).
fn start_server(app: &AppHandle, port: u16) -> std::io::Result<Child> {
    use std::os::unix::process::CommandExt;
    let sv = app.state::<Server>();
    sv.stdout_tail.lock().unwrap().clear();
    let res = app.path().resource_dir().map_err(|e| std::io::Error::other(e.to_string()))?;
    let node = pick_node(std::env::var("DIRA_NODE").ok().as_deref(), &std::env::current_exe().unwrap());
    let report_dir = PathBuf::from(home()).join(".config/dira/run/server-reports");
    if let Err(e) = prepare_report_dir(&report_dir) {
        eprintln!("[dira] 보고서 디렉터리를 못 만들었습니다: {e}");
    }
    // 엔진은 번들 밖(userData)으로 복사해 넘긴다. 서버가 PATH를 물려받기 전에 셸 PATH까지 끝낸다(P484).
    let (engine, path) = pre_boot(app);
    let mut cmd = Command::new(node);
    if let Some(e) = &engine {
        cmd.env("DIRA_ENGINE", e);
    }
    cmd.arg("--report-on-fatalerror")
        .arg(format!("--report-directory={}", report_dir.display()))
        .arg("server.js")
        .current_dir(res.join("server"))
        .process_group(0)
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("DIRA_APP_VERSION", app.package_info().version.to_string())
        .env("PATH", &path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some((u, sec)) = sv.env_bridge.lock().unwrap().clone() {
        cmd.env("DIRA_ENV_BRIDGE_URL", u).env("DIRA_ENV_BRIDGE_SECRET", sec);
    }
    for (k, v) in ga_credentials(&res) {
        cmd.env(k, v);
    }
    let mut c = cmd.spawn()?;
    CHILD_PGID.store(c.id() as i32, Ordering::SeqCst);
    let (out, err) = (c.stdout.take().unwrap(), c.stderr.take().unwrap());
    let (tail, errs) = (sv.stdout_tail.clone(), sv.stderr.clone());
    std::thread::spawn(move || pump(out, |s| {
        print!("{s}");
        let mut t = tail.lock().unwrap();
        *t = tail_lines(&format!("{t}{s}"), 20);
    }));
    // ponytail: stderr는 뒤 256 KB만 든다(원본은 무제한 문자열).
    std::thread::spawn(move || pump(err, |s| {
        let mut e = errs.lock().unwrap();
        e.push_str(s);
        let n = e.len();
        if n > 256 * 1024 {
            let mut cut = n - 256 * 1024;
            while !e.is_char_boundary(cut) {
                cut += 1;
            }
            e.drain(..cut);
        }
    }));
    Ok(c)
}

fn pump(mut r: impl Read, mut f: impl FnMut(&str)) {
    let mut b = [0u8; 4096];
    while let Ok(n) = r.read(&mut b) {
        if n == 0 {
            break;
        }
        f(&String::from_utf8_lossy(&b[..n]));
    }
}

/// 준비 판정은 HTTP다(stdout 문자열이 아니다). 30초 안에 자식이 죽거나 응답이 없으면 사유와 단서를 돌려준다.
fn wait_ready(app: &AppHandle, port: u16) -> Option<(String, String)> {
    let sv = app.state::<Server>();
    let origin = format!("http://127.0.0.1:{port}");
    let deadline = Instant::now() + Duration::from_secs(READY_TIMEOUT_SEC);
    let fail = |st: ReadyTimeoutState| {
        let r = (describe_ready_timeout(READY_TIMEOUT_SEC, &origin, &st), ready_timeout_hint(&st));
        report(app, "ready_timeout", r.0.clone());
        Some(r)
    };
    while Instant::now() < deadline {
        {
            use std::os::unix::process::ExitStatusExt;
            let mut g = sv.child.lock().unwrap();
            if let Some(Ok(Some(st))) = g.as_mut().map(|c| c.try_wait()) {
                return fail(ReadyTimeoutState::Exited { code: st.code(), signal: st.signal() });
            }
        }
        if http_ready(port) {
            return None;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let pid = sv.child.lock().unwrap().as_ref().map(|c| c.id());
    let stdout_tail = sv.stdout_tail.lock().unwrap().clone();
    fail(ReadyTimeoutState::Hung { pid, stdout_tail })
}

fn pct(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// 실패 화면(§비주얼 §6 에러 3요소). 창을 data: 주소로 보낸다 - 흰 창을 그대로 두지 않는다.
fn show_failure(app: &AppHandle, reason: &str, hint: &str) {
    let sv = app.state::<Server>();
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let err = sv.stderr.lock().unwrap().trim().to_string();
    let hint_block = if hint.is_empty() { String::new() } else { format!("<p>다음 행동 단서:</p><pre>{}</pre>", esc(hint)) };
    let html = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>dira</title>\n<style>\n  :root {{ color-scheme: light dark }}\n  body {{ font: 13px/1.6 -apple-system, sans-serif; margin: 0; padding: 32px; }}\n  h1 {{ font-size: 15px; margin: 0 0 4px }}\n  p {{ margin: 0 0 16px; opacity: .7 }}\n  pre {{ font: 11px/1.5 ui-monospace, monospace; background: color-mix(in srgb, currentColor 8%, transparent);\n        padding: 12px; border-radius: 6px; white-space: pre-wrap; max-height: 40vh; overflow: auto }}\n</style>\n<h1>dira 서버를 띄우지 못했습니다</h1>\n<p>{}</p>\n<pre>{}</pre>\n{}\n<p>직접 띄워서 원인을 봅니다:</p>\n<pre>cd &lt;앱&gt;/Contents/Resources/server &amp;&amp; PORT=7332 node server.js</pre>",
        esc(reason),
        esc(if err.is_empty() { "(서버가 stderr에 아무것도 쓰지 않았습니다)" } else { &err }),
        hint_block
    );
    let url = Url::parse(&format!("data:text/html;charset=utf-8,{}", pct(&html))).unwrap();
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.navigate(url);
        let _ = w.show();
    } else if let Ok(w) = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url)).title("dira").inner_size(720.0, 520.0).build() {
        let _ = w.show();
    }
}

/// 멈춤 감시용 박동 수신기. 페이지의 초기화 스크립트가 1초마다 이 포트에 이미지 요청을 보낸다(메인 스레드가 멎으면 끊긴다).
fn start_beat_listener() -> (u16, Arc<Mutex<u128>>) {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("박동 포트를 못 받았습니다");
    let port = l.local_addr().unwrap().port();
    let beat = Arc::new(Mutex::new(0u128));
    let b = beat.clone();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut s = s;
            let mut buf = [0u8; 256];
            let _ = s.set_read_timeout(Some(Duration::from_millis(500)));
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
            *b.lock().unwrap() = now_ms();
        }
    });
    (port, beat)
}

fn build_main_window(app: &AppHandle, url: Url, size: (f64, f64)) -> tauri::Result<WebviewWindow> {
    let hb = app.state::<Server>().beat_port;
    *app.state::<Server>().beat.lock().unwrap() = 0;
    let h = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("dira")
        .inner_size(size.0, size.1)
        .initialization_script(format!("setInterval(function(){{new Image().src='http://127.0.0.1:{hb}/hb?'+Date.now()}},1000);"))
        .initialization_script(BRIDGE_JS)
        .on_navigation(move |u| nav_allowed(&h, u))
        .build()
}

/// 고정하는 것 9 개정 - 창이 떠 있는 채로 죽음을 본 자리에서 즉시 되살린다. 창이 없거나 안 보이면 다음 `show_window`에 맡기고,
/// `reviving`으로 겹침을 막는다(같은 사고로 감시가 둘 울려도 서버를 두 번 안 띄운다).
fn revive_if_visible(app: &AppHandle, trigger: &str) {
    let sv = app.state::<Server>();
    let visible = app.get_webview_window("main").map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);
    if sv.booting.load(Ordering::SeqCst) || !visible || sv.reviving.swap(true, Ordering::SeqCst) {
        return;
    }
    println!("[dira] {trigger} - 창이 보이는 채로 죽어 그 자리에서 되살립니다");
    show_window(app);
    sv.reviving.store(false, Ordering::SeqCst);
}

/// 창을 다시 올릴 때마다 무엇이 죽어 있는지 보고 갈린다(`decide_revive`). 되살리기가 실패하면 실패 화면으로 간다.
/// ponytail: 트레이 `열기` - 독 `activate` - 두 번째 실행(P619-3)이 이 함수를 부르면 Electron과 같은 다섯 경로가 된다.
pub fn show_window(app: &AppHandle) {
    let sv = app.state::<Server>();
    let win = app.get_webview_window("main");
    let alive = sv.child.lock().unwrap().is_some();
    let action = decide_revive(win.is_none(), sv.content_dead.load(Ordering::SeqCst), alive);
    if action == ReviveAction::Show {
        if let Some(w) = win {
            let _ = w.show();
            let _ = w.set_focus();
        }
        return;
    }
    println!("[dira] 창을 되살립니다 ({action:?})");
    sv.content_dead.store(false, Ordering::SeqCst);
    let last_url = win.as_ref().and_then(|w| w.url().ok()).map(|u| u.to_string());
    let Some(old_origin) = sv.ready_origin.lock().unwrap().clone() else { return };
    let mut origin = old_origin.clone();
    if action == ReviveAction::RestartServer {
        let port = pick_port(&data_dir().join("server-port"));
        origin = format!("http://127.0.0.1:{port}");
        match start_server(app, port) {
            Ok(c) => *sv.child.lock().unwrap() = Some(c),
            Err(e) => {
                show_failure(app, &format!("서버를 띄우지 못했습니다: {e}"), "");
                return;
            }
        }
        if let Some((reason, hint)) = wait_ready(app, port) {
            stop(&sv);
            show_failure(app, &reason, &hint);
            return;
        }
        *sv.ready_origin.lock().unwrap() = Some(origin.clone());
    }
    let target = Url::parse(&revive_url(&origin, last_url.as_deref(), Some(&old_origin))).unwrap();
    *sv.beat.lock().unwrap() = 0;
    let w = match win {
        Some(w) => {
            let _ = w.navigate(target);
            Some(w)
        }
        None => build_main_window(app, target, (1440.0, 900.0)).ok(),
    };
    if let Some(w) = w {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 자식이 밖에서 죽는 것을 본다(500ms 폴링). `stop`이 먼저 가져간 자식은 여기 안 보인다.
/// ponytail: exit 이벤트를 기다리는 스레드를 자식마다 두는 대신 폴링 하나다.
fn watch_child(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let sv = app.state::<Server>();
        let exited = {
            use std::os::unix::process::ExitStatusExt;
            let mut g = sv.child.lock().unwrap();
            match g.as_mut().map(|c| (c.id(), c.try_wait())) {
                Some((pid, Ok(Some(st)))) => {
                    g.take();
                    Some((pid, st.code(), st.signal()))
                }
                _ => None,
            }
        };
        let Some((pid, code, signal)) = exited else { continue };
        if !is_external_death(pid, sv.killed.lock().unwrap().take()) {
            continue;
        }
        let c = code.map(|c| c.to_string()).or(signal.map(|s| s.to_string())).unwrap_or("?".into());
        println!("[dira] 자식 서버가 밖에서 죽었습니다 (code {c}) - 되살리기 대상입니다");
        // P550 결정 2 - 원격 제보와 별개로 stderr 꼬리를 로컬에 남긴다.
        let log = PathBuf::from(home()).join(".config/dira/run/server-exit.log");
        if let Err(e) = append_exit_log(&log, &c, &child_raw(&sv)) {
            eprintln!("[dira] server-exit.log를 못 썼습니다: {e}");
        }
        report(&app, "child_exit", format!("자식 서버가 밖에서 죽었습니다 (code {c})"));
        hold_sleep(&sv, false);
        revive_if_visible(&app, "자식 서버가 밖에서 죽었습니다");
    });
}

/// 멈춘 렌더러는 사람 동의 없이 안 되살린다(쓰던 입력을 버린다). 박동이 5초 넘게 끊긴 채 창이 보이고 포커스가 있으면
/// 대화상자로 묻고, 한 번 멎은 동안에는 하나만 띄운다. 박동이 돌아오면 열린 대화상자를 닫는다(되살리지 않는다).
/// ponytail: Tauri에는 unresponsive 이벤트가 없어 박동으로 대신한다. 창이 가려져 타이머가 멎는 경우를 피하려고 포커스를 본다.
fn watch_hang(app: AppHandle) {
    std::thread::spawn(move || {
        let mut asked = false;
        let mut dialog: Option<Child> = None;
        let mut since: Option<u128> = None;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let sv = app.state::<Server>();
            let last = *sv.beat.lock().unwrap();
            let now = now_ms();
            let Some(w) = app.get_webview_window("main") else { continue };
            if let Some(d) = dialog.as_mut() {
                // 대화상자가 닫혔으면(사람이 눌렀거나 우리가 죽였다) 결과를 읽는다
                if let Ok(Some(_)) = d.try_wait() {
                    let mut out = String::new();
                    if let Some(mut o) = d.stdout.take() {
                        let _ = o.read_to_string(&mut out);
                    }
                    dialog = None;
                    if out.contains("다시 읽기") {
                        sv.content_dead.store(true, Ordering::SeqCst);
                        revive_if_visible(&app, "렌더러가 응답하지 않습니다");
                    }
                }
            }
            let hung = last != 0 && now - last >= HANG_PROMPT_MS as u128; // 숨은 창의 타이머 절제(1초 남짓)와 구별되는 값
            if !hung {
                if since.take().is_some() {
                    println!("[dira] 렌더러가 다시 응답합니다");
                }
                if should_close_dialog_on_responsive(dialog.is_some()) {
                    if let Some(mut d) = dialog.take() {
                        let _ = d.kill(); // 죽인 대화상자의 결과는 읽지 않는다
                        let _ = d.wait();
                    }
                }
                continue;
            }
            if since.is_none() {
                println!("[dira] 렌더러가 응답하지 않습니다");
                since = Some(last); // 마지막 박동부터 센다
                asked = asked_after_unresponsive(dialog.is_some());
            }
            let visible = w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false);
            if should_ask_reload((now - since.unwrap()) as u64, asked, visible) {
                asked = true;
                dialog = Command::new("/usr/bin/osascript")
                    .args(["-e", "display dialog \"다시 읽으면 입력 중이던 내용이 사라질 수 있습니다.\" with title \"dira가 응답하지 않습니다\" buttons {\"다시 읽기\", \"기다리기\"} default button \"기다리기\" with icon caution"])
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .ok();
            }
        }
    });
}

// ── N6 남은 일이 있으면 잠자기 방지 ──
// 막는 것은 워커가 아니라 cron이다. 그래서 세는 것이 `진행중`만이 아니라 `대기`고, 판정은 서버(`GET /api/work`)가 한다.

pub fn no_sleep_flag() -> PathBuf {
    data_dir().join("no-sleep")
}

fn caffeinate() -> std::io::Result<Child> {
    Command::new("/usr/bin/caffeinate").args(["-is", "-w", &std::process::id().to_string()]).spawn()
}

/// 이미 그 상태면 아무것도 안 한다(두 번 띄우면 앞의 것을 아무도 못 죽인다). `-i` 유휴 + `-s` 뚜껑이고 화면은 그대로 꺼진다.
/// `-w <내 pid>`는 크래시용 그물이라 정상 종료의 kill을 대신하지 않는다.
/// ponytail: `-s`는 배터리에서 무효다(`man caffeinate`). 전원이 천장이고 고칠 것이 아니다.
fn hold_sleep(sv: &Server, on: bool) {
    let mut g = sv.sleep.lock().unwrap();
    if on == g.is_some() {
        return;
    }
    if on {
        match caffeinate() {
            Ok(c) => {
                println!("[dira] 잠자기를 막습니다 - caffeinate -is (#{})", c.id());
                *g = Some(c);
            }
            Err(e) => eprintln!("[dira] caffeinate를 못 띄웠습니다: {e}"),
        }
    } else if let Some(mut c) = g.take() {
        println!("[dira] 잠자기를 놓습니다 (#{})", c.id());
        let _ = c.kill();
        let _ = c.wait();
    }
}

/// `/api/work` 본문에서 `busy`를 읽는다. boolean이 아니면 판정이 아니라 사고라 None이다(truthy로 읽지 않는다).
fn parse_busy(body: &str) -> Option<bool> {
    let b = body.split("\r\n\r\n").nth(1).unwrap_or(body);
    serde_json::from_str::<serde_json::Value>(b).ok()?.get("busy")?.as_bool()
}

fn http_get(port: u16, path: &str) -> Option<(u16, String)> {
    let mut s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(2)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    write!(s, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").ok()?;
    let mut t = String::new();
    s.read_to_string(&mut t).ok()?;
    Some((t.get(9..12)?.parse().ok()?, t))
}

/// 폴링 실패는 놓는다. 잡은 채로 두면 서버가 죽은 뒤에도 맥이 영영 안 자는데 그 상태는 화면이 없어 아무도 못 본다.
/// 토글이 꺼져 있으면 서버에 묻지도 않는다.
fn poll_work(app: &AppHandle) {
    let sv = app.state::<Server>();
    if !no_sleep_flag().exists() {
        return hold_sleep(&sv, false);
    }
    let port = sv.ready_origin.lock().unwrap().as_deref().and_then(|o| o.rsplit(':').next()?.parse::<u16>().ok());
    let busy = port.and_then(|p| http_get(p, "/api/work")).filter(|(c, _)| *c == 200).and_then(|(_, b)| parse_busy(&b));
    match busy {
        Some(b) => hold_sleep(&sv, b),
        None => {
            eprintln!("[dira] 일 폴링 실패 - 잠자기를 놓습니다");
            hold_sleep(&sv, false);
        }
    }
}


/// 프로젝트 환경변수 브리지를 열고 연결 파일을 둔다(`main.ts` `startEnvBridge`). 서버 자식에게는 주소와 secret만 환경변수로 간다.
fn local_dir() -> PathBuf {
    std::env::var("TICKET_LOCAL").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config/dira"))
}

fn start_env_bridge(data: &Path) -> (Option<String>, String) {
    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).expect("난수를 못 받았습니다");
    let secret: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let cipher = std::sync::Arc::new(env::KeychainCipher::new());
    let store = std::sync::Arc::new(env::Store::new(data.join("project-env"), Box::new(cipher.clone())));
    let vz = std::sync::Arc::new(env::VercelCtx::new(data.join("project-env"), cipher));
    let port = match env::listen_with(store.clone(), Some(vz.clone()), secret.clone()) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[dira] 환경변수 브리지를 못 열었습니다: {e}");
            return (None, secret);
        }
    };
    let local = local_dir();
    env::publish_connections(&local, port, &secret);
    // ponytail: 5초 폴링으로 등록 변경을 따라간다(Electron `watchFile` 5000ms와 같다). 종료 때 지우는 것은 RunEvent::Exit.
    let (sec, local2) = (secret.clone(), local.clone());
    // 켠 직후 한 번, 이후 5분마다 연결된 프로젝트를 동기화한다(꺼져 있던 동안의 변경 포함).
    std::thread::spawn(move || loop {
        vz.sync_all(&store, &local2);
        std::thread::sleep(Duration::from_secs(300));
    });
    std::thread::spawn(move || {
        let reg = local.join("gui-projects.json");
        let mtime = || std::fs::metadata(&reg).and_then(|m| m.modified()).ok();
        let mut last = mtime();
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let now = mtime();
            if now != last {
                last = now;
                env::publish_connections(&local, port, &sec);
            }
        }
    });
    (Some(format!("http://127.0.0.1:{port}")), secret)
}

// ── P619-3 트레이 - 독 배지 - 알림 ────────────────────────────────────────

const POLL: Duration = Duration::from_secs(30);

fn get_json(origin: &str, path: &str) -> Result<Value, String> {
    let r = ureq::get(&format!("{origin}{path}")).timeout(Duration::from_secs(10)).call().map_err(|e| e.to_string())?;
    serde_json::from_str(&r.into_string().map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// 창을 앞으로 가져온다. 없으면(P619-2가 새 창을 맡는다) 아무것도 못 한다.
fn show_main(h: &AppHandle, url: Option<&str>) -> Option<tauri::WebviewWindow> {
    let w = h.get_webview_window("main")?;
    if let Some(u) = url.and_then(|u| Url::parse(u).ok()) {
        let _ = w.navigate(u);
    }
    let _ = w.show();
    let _ = w.set_focus();
    Some(w)
}

/// 시스템 알림. 클릭은 `on_click`이 받는다(notify-rust macOS는 `wait_for_action`이 클릭까지 막고 기다리므로 스레드로 뺀다).
fn notify(title: String, body: String, on_click: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        let mut n = notify_rust::Notification::new();
        n.summary(&title).body(&body);
        match n.show() {
            Ok(handle) => {
                #[cfg(target_os = "macos")]
                handle.wait_for_action(|a| {
                    if a == "default" {
                        on_click()
                    }
                });
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = (handle, on_click);
                }
            }
            Err(e) => eprintln!("[dira] 알림 실패: {e}"),
        }
    });
}

/// 알림 종 열기(`openBell`): 창을 앞으로 -> 프로젝트 화면이 아니면 첫 프로젝트로 이동 -> `dira:bell-open`.
/// ponytail: 하이드레이션 직후 리스너가 없을 수 있어 고정 지연 뒤에 보낸다. 느린 기기면 ack 재시도.
fn open_bell(h: AppHandle, origin: String) {
    let Some(w) = show_main(&h, None) else { return };
    let local = std::env::var("TICKET_LOCAL")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config/dira"));
    let reg = std::fs::read_to_string(local.join("gui-projects.json")).unwrap_or_default();
    let cur = w.url().map(|u| u.to_string()).unwrap_or_default();
    if let Some(to) = bell_navigate_to(&origin, &cur, first_project_id(&reg).as_deref()) {
        if let Ok(u) = Url::parse(&to) {
            let _ = w.navigate(u);
            std::thread::sleep(Duration::from_millis(1500));
        }
    }
    let _ = w.eval("setTimeout(() => window.dispatchEvent(new CustomEvent('dira:bell-open')), 500)");
}

fn pending_items(origin: &str, path: &str) -> Result<Vec<(String, (String, String))>, String> {
    let v = get_json(origin, path)?;
    let a = v.as_array().ok_or("배열이 아닌 응답")?;
    let st = |i: &Value, k: &str| i.get(k).and_then(Value::as_str).map(String::from);
    Ok(a.iter().filter_map(|i| Some((st(i, "id")?, (st(i, "title")?, st(i, "body").unwrap_or_default())))).collect())
}

/// 30초 폴링 하나가 답변 대기 - 게이트 - MCP - 공유 - 팔로우 완료를 돈다(Electron `boot()`와 같다).
fn poll_loop(h: AppHandle) {
    let (mut seen_a, mut seen_g, mut seen_m, mut seen_s) = (None, None, None, None);
    let (mut c_a, mut c_g) = (0usize, 0usize);
    let _ = notify_rust::set_application("dev.dira.desktop");
    loop {
        // 되살리기로 포트가 바뀌어도 죽은 포트를 묻지 않도록 부를 때마다 지금 오리진을 읽는다.
        let Some(origin) = h.state::<Server>().ready_origin.lock().unwrap().clone() else {
            std::thread::sleep(POLL);
            continue;
        };
        match get_json(&origin, "/api/awaiting").and_then(|v| parse_awaiting(&v)) {
            Ok(items) => {
                c_a = next_count(c_a, Some(items.len()));
                let now = items.into_iter().map(|i| (format!("{}/{}", i.project, i.stem), i)).collect();
                for i in fresh(&mut seen_a, now) {
                    let (h2, o2) = (h.clone(), origin.clone());
                    notify("답변 대기".into(), awaiting_body(&i), move || {
                        show_main(&h2, Some(&ticket_url(&o2, &i.project, &i.stem)));
                    });
                }
            }
            Err(e) => eprintln!("[dira] 답변 대기 폴링 실패: {e}"),
        }
        match get_json(&origin, "/api/gate").and_then(|v| v.as_array().cloned().ok_or("배열이 아닌 응답".to_string())) {
            Ok(items) => {
                let now: Vec<(String, (String, i64))> = items
                    .iter()
                    .filter_map(|i| Some((i.get("project")?.as_str()?.to_string(), (i["project"].as_str()?.to_string(), i["count"].as_i64().unwrap_or(0)))))
                    .collect();
                c_g = next_count(c_g, Some(now.len()));
                for (p, n) in fresh(&mut seen_g, now) {
                    let (h2, o2) = (h.clone(), origin.clone());
                    notify("디스패치 보류".into(), format!("{p} \u{2014} 커밋 안 된 변경 {n}건"), move || {
                        show_main(&h2, Some(&format!("{o2}/p/{}", enc(&p))));
                    });
                }
            }
            Err(e) => eprintln!("[dira] 디스패치 보류 폴링 실패: {e}"),
        }
        if let Some(w) = h.get_webview_window("main") {
            let _ = w.set_badge_label(Some(badge_text(c_a, c_g)).filter(|t| !t.is_empty()));
        }
        for (path, seen) in [("/api/mcp-pending", &mut seen_m), ("/api/share-pending", &mut seen_s)] {
            match pending_items(&origin, path) {
                Ok(now) => {
                    for (title, body) in fresh(seen, now) {
                        let (h2, o2) = (h.clone(), origin.clone());
                        notify(title, body, move || open_bell(h2, o2));
                    }
                }
                Err(e) => eprintln!("[dira] {path} 폴링 실패: {e}"),
            }
        }
        match get_json(&origin, "/api/follows/done").and_then(|v| parse_follow_done(&v)) {
            Ok(items) => {
                for i in items {
                    let (h2, o2, i2) = (h.clone(), origin.clone(), i.clone());
                    notify("티켓 완료".into(), follow_done_body(&i), move || {
                        show_main(&h2, Some(&ticket_url(&o2, &i2.project, &i2.stem)));
                    });
                    let body = serde_json::json!({"project": i.project, "stem": i.stem}).to_string();
                    let r = ureq::post(&format!("{origin}/api/follows/ack")).set("content-type", "application/json").timeout(Duration::from_secs(10)).send_string(&body);
                    if let Err(e) = r {
                        eprintln!("[dira] 팔로우 ack 실패: {e}");
                    }
                }
            }
            Err(e) => eprintln!("[dira] 팔로우 폴링 실패: {e}"),
        }
        std::thread::sleep(POLL);
    }
}

fn flag(name: &str) -> PathBuf {
    data_dir().join(name)
}

fn osascript(script: &str) -> String {
    Command::new("osascript").args(["-e", script]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
}

// ponytail: 로그인 항목은 System Events(osascript)로 읽고 쓴다. 이름은 "dira" 고정. SMAppService로 옮기면 Electron 항목과 합칠 수 있다.
fn login_item_on() -> bool {
    osascript(r#"tell application "System Events" to (name of every login item) contains "dira""#) == "true"
}

fn set_login_item(on: bool) {
    let exe = std::env::current_exe().unwrap_or_default();
    let app = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).unwrap_or(&exe).display().to_string();
    osascript(&if on {
        format!(r#"tell application "System Events" to make login item at end with properties {{path:"{app}", hidden:false}}"#)
    } else {
        r#"tell application "System Events" to delete login item "dira""#.to_string()
    });
}

/// 트레이 메뉴. 체크 상태의 원본은 OS와 마커 파일이라 **열기 직전마다 새로 만든다**(`trayMenu()`).
fn tray_menu(h: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(h)?;
    for label in TRAY_ITEMS {
        match label {
            "-" => menu.append(&PredefinedMenuItem::separator(h)?)?,
            "로그인 시 자동 실행" => menu.append(&CheckMenuItem::with_id(h, label, label, true, login_item_on(), None::<&str>)?)?,
            // 마커 파일이 있으면 켬(기본 꺼짐). 실제 잠자기 방지는 `poll_work`가 한다.
            "남은 일이 있으면 잠자기 방지" => menu.append(&CheckMenuItem::with_id(h, label, label, true, flag("no-sleep").exists(), None::<&str>)?)?,
            // 마커 파일이 있으면 끔(기본 켜짐). 실제 업데이트 검사는 P619-7.
            "자동 업데이트" => menu.append(&CheckMenuItem::with_id(h, label, label, true, !flag("no-auto-update").exists(), None::<&str>)?)?,
            _ => menu.append(&MenuItem::with_id(h, label, label, true, None::<&str>)?)?,
        }
    }
    Ok(menu)
}

fn on_tray_item(h: &AppHandle, label: &str) {
    let toggle = |name: &str, present_means_on: bool| {
        let f = flag(name);
        // 메뉴는 누른 뒤 상태를 보여 주지만 원본은 파일이다: 파일을 뒤집으면 된다.
        let _ = if f.exists() { std::fs::remove_file(&f) } else { std::fs::write(&f, "") };
        let _ = present_means_on;
    };
    match label {
        "열기" => {
            show_main(h, None);
        }
        "로그인 시 자동 실행" => set_login_item(!login_item_on()),
        "남은 일이 있으면 잠자기 방지" => {
            toggle("no-sleep", true);
            // 켜면 30초를 안 기다리고 그 자리에서 한 번 묻는다. 끄면 첫 줄이 바로 놓는다.
            let h = h.clone();
            std::thread::spawn(move || poll_work(&h));
        }
        "자동 업데이트" => toggle("no-auto-update", false),
        "종료" => h.exit(0),
        _ => {}
    }
}

fn create_tray(h: &AppHandle) -> tauri::Result<()> {
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/trayTemplate-tray.png"))?;
    TrayIconBuilder::with_id("dira")
        .icon_templated(icon)
        .tooltip("dira")
        .menu(&tray_menu(h)?)
        .on_menu_event(|h, e| on_tray_item(h, e.id().as_ref()))
        // ponytail: Tauri 2 트레이는 열기 직전 훅이 없어 마우스가 들어올 때 메뉴를 새로 꽂는다.
        .on_tray_icon_event(|t, e| {
            if matches!(e, TrayIconEvent::Enter { .. }) {
                let h = t.app_handle().clone();
                std::thread::spawn(move || {
                    if let (Some(t), Ok(m)) = (h.tray_by_id("dira"), tray_menu(&h)) {
                        let _ = t.set_menu(Some(m));
                    }
                });
            }
        })
        .build(h)?;
    Ok(())
}

fn main() {
    unsafe {
        libc::signal(libc::SIGTERM, on_term as usize);
        libc::signal(libc::SIGINT, on_term as usize);
    }
    let (beat_port, beat) = start_beat_listener();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![pick_path, save_layout, update::update_action, close_tab_result])
        .on_menu_event(|app, e| match e.id().as_ref() {
            "new-window" => { let _ = open_window(app); }
            "close" => close_tab_or_window(app),
            id => match menu_action(id) {
                Some(MenuAction::Update) => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move { update::check(&h, true).await });
                }
                Some(MenuAction::Event(ev)) => dispatch_to_window(app, ev),
                Some(MenuAction::About) => show_about(app),
                Some(MenuAction::Zoom(z)) => zoom_focused(app, z),
                None => {}
            },
        })
        // 고정하는 것 6 - 인스턴스는 하나다. 두 번째 실행은 첫 번째 창을 `show_window`로 올린다. 서버 준비 전이면 로그만 남긴다.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if app.state::<Server>().ready_origin.lock().unwrap().is_none() {
                println!("[dira] 두 번째 실행 - 서버 준비 중입니다. 준비되면 창이 열립니다");
                return;
            }
            println!("[dira] 두 번째 실행 - 첫 번째 창을 엽니다");
            show_window(app);
        }))
        .setup(move |app| {
            let data = data_dir();
            let _ = std::fs::create_dir_all(&data);
            let (env_url, env_secret) = start_env_bridge(&data);
            app.manage(Server {
                child: Mutex::new(None),
                killed: Mutex::new(None),
                stderr: Arc::default(),
                stdout_tail: Arc::default(),
                ready_origin: Mutex::new(None),
                content_dead: AtomicBool::new(false),
                reviving: AtomicBool::new(false),
                booting: AtomicBool::new(true),
                beat,
                beat_port,
                limiter: Mutex::new(Limiter::default()),
                session_id: now_ms().to_string(),
                sleep: Mutex::new(None),
                env_bridge: Mutex::new(env_url.map(|u| (u, env_secret))),
            });
            let port = pick_port(&data.join("server-port"));
            let handle = app.handle().clone();
            let child = start_server(&handle, port)?;
            *app.state::<Server>().child.lock().unwrap() = Some(child);

            let q = boot_query(&data.join("layout.json"));
            let mut boot = Url::parse("tauri://localhost/boot-shell.html").unwrap();
            boot.query_pairs_mut().append_pair("l", &q);
            let win = build_main_window(&handle, boot, (1280.0, 860.0))?;
            update::init(&handle, port, data.clone());

            app.set_menu(build_menu(app.handle())?)?;
            create_tray(app.handle())?;
            // ops.json와 MCP 감시는 창이 뜨는 길을 막지 않는다. 엔진 복사와 셸 PATH는 start_server가 이미 끝냈다(둘 다 멱등).
            let h2 = app.handle().clone();
            std::thread::spawn(move || post_boot(&h2));
            std::thread::spawn(move || {
                let sv = handle.state::<Server>();
                let fail = wait_ready(&handle, port);
                sv.booting.store(false, Ordering::SeqCst);
                if let Some((reason, hint)) = fail {
                    stop(&sv);
                    show_failure(&handle, &reason, &hint);
                    return;
                }
                let origin = format!("http://127.0.0.1:{port}");
                *sv.ready_origin.lock().unwrap() = Some(origin.clone()); // 여기부터 두 번째 실행이 창을 열 수 있다
                *sv.beat.lock().unwrap() = 0;
                let _ = win.navigate(Url::parse(&origin).unwrap());
                watch_child(handle.clone());
                watch_hang(handle.clone());
                // ponytail: 알림 폴링(P619-3)과 일 폴링(N6)이 각자 30초 스레드다. Electron은 타이머 하나를 나눠 썼다.
                let h2 = handle.clone();
                std::thread::spawn(move || loop {
                    poll_work(&h2);
                    std::thread::sleep(POLL);
                });
                poll_loop(handle);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("tauri 앱을 만들지 못했습니다");

    app.run(|h, e| {
        if matches!(e, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            env::unpublish_connections(&local_dir());
            if let Some(s) = h.try_state::<Server>() {
                stop(&s);
            }
            if matches!(e, RunEvent::Exit) {
                update::install_on_exit(h);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    const O: &str = "http://127.0.0.1:7331";
    const N: &str = "http://127.0.0.1:7332";

    #[test]
    fn node_pick_order() {
        let t = std::env::temp_dir().join(format!("dira-pick-{}", std::process::id()));
        let mac = t.join("dira.app/Contents/MacOS");
        let hn = t.join("dira.app/Contents/Frameworks/dira Server.app/Contents/MacOS");
        std::fs::create_dir_all(&mac).unwrap();
        let exe = mac.join("dira");
        // 둘 다 없으면 MacOS/node
        assert_eq!(super::pick_node(None, &exe), mac.join("node"));
        // helper가 있으면 helper
        std::fs::create_dir_all(&hn).unwrap();
        std::fs::write(hn.join("node"), "").unwrap();
        assert_eq!(super::pick_node(None, &exe), mac.join("../Frameworks/dira Server.app/Contents/MacOS/node"));
        // DIRA_NODE가 최우선(빈 값은 무시)
        assert_eq!(super::pick_node(Some("/x/node"), &exe), std::path::PathBuf::from("/x/node"));
        assert_eq!(super::pick_node(Some(""), &exe), mac.join("../Frameworks/dira Server.app/Contents/MacOS/node"));
        std::fs::remove_dir_all(&t).unwrap();
    }

    #[test]
    fn tray_icon_44px_with_6px_margin() {
        let img = tauri::image::Image::from_bytes(include_bytes!("../icons/trayTemplate-tray.png")).unwrap();
        assert_eq!((img.width(), img.height()), (44, 44));
        let (mut x0, mut y0, mut x1, mut y1) = (44, 44, 0, 0);
        for (i, px) in img.rgba().chunks(4).enumerate() {
            if px[3] > 0 {
                let (x, y) = ((i % 44) as u32, (i / 44) as u32);
                x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x + 1); y1 = y1.max(y + 1);
            }
        }
        assert_eq!((x0, y0, x1, y1), (6, 6, 38, 38));
    }

    #[test]
    fn link_internal() {
        assert_eq!(classify_link(O, O), LinkAction::Internal);
        assert_eq!(classify_link("http://127.0.0.1:7331/p/foo", O), LinkAction::Internal);
        // 다른 포트는 안이 아니다
        assert_eq!(classify_link("http://127.0.0.1:7332/x", O), LinkAction::External);
    }
    #[test]
    fn link_external() {
        assert_eq!(classify_link("https://example.com", O), LinkAction::External);
    }
    #[test]
    fn link_ignore() {
        assert_eq!(classify_link("mailto:a@b.com", O), LinkAction::Ignore);
        assert_eq!(classify_link("file:///etc/passwd", O), LinkAction::Ignore);
    }
    #[test]
    fn link_after_revive_origin_change() {
        assert_eq!(classify_link(&format!("{N}/p/foo"), N), LinkAction::Internal);
        assert_eq!(classify_link(&format!("{O}/p/foo"), N), LinkAction::External);
    }

    #[test]
    fn close_tab_handled_is_tab() { assert_eq!(close_tab_outcome(Some(false)), CloseOutcome::Tab); }
    #[test]
    fn close_tab_unhandled_is_window() { assert_eq!(close_tab_outcome(Some(true)), CloseOutcome::Window); }
    #[test]
    fn close_tab_renderer_failure_is_window() { assert_eq!(close_tab_outcome(None), CloseOutcome::Window); }

    #[test]
    fn layout_accepts_valid() {
        let j = r#"{"v":1,"theme":"dark"}"#;
        assert_eq!(accept_layout(j), Some(j));
    }
    #[test]
    fn layout_rejects_bad() {
        let big = format!(r#"{{"v":1,"pad":"{}"}}"#, "x".repeat(LAYOUT_MAX_BYTES));
        assert_eq!(accept_layout(&big), None);
        for bad in ["{not json", "[1]", r#"{"v":2}"#, "null", ""] {
            assert_eq!(accept_layout(bad), None, "{bad}");
        }
    }


    use super::*;

    fn port_file(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("dira-tauri-{}-{tag}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("server-port")
    }

    #[test]
    fn pick_port_no_file_takes_free_and_records() {
        let f = port_file("a");
        let p = pick_port(&f);
        assert_eq!(std::fs::read_to_string(&f).unwrap().trim(), p.to_string());
    }

    #[test]
    fn pick_port_remembered_free_is_kept() {
        let f = port_file("b");
        let p = pick_port(&f);
        assert_eq!(pick_port(&f), p);
    }

    #[test]
    fn pick_port_occupied_falls_back_and_overwrites() {
        let f = port_file("c");
        let p = pick_port(&f);
        let _hold = TcpListener::bind((Ipv4Addr::LOCALHOST, p)).unwrap();
        let q = pick_port(&f);
        assert_ne!(q, p);
        assert_eq!(std::fs::read_to_string(&f).unwrap().trim(), q.to_string());
        std::fs::write(&f, "junk").unwrap();
        assert!(pick_port(&f) > 0);
    }

    #[test]
    fn busy_must_be_boolean() {
        assert_eq!(parse_busy(r#"{"busy":true}"#), Some(true));
        assert_eq!(parse_busy("HTTP/1.0 200 OK\r\n\r\n{\"busy\":false}"), Some(false));
        assert_eq!(parse_busy(r#"{"busy":"yes"}"#), None);
        assert_eq!(parse_busy("{}"), None);
        assert_eq!(parse_busy("nope"), None);
    }

    #[test]
    fn caffeinate_shows_in_pmset_and_disappears() {
        let assertions = || String::from_utf8_lossy(&Command::new("pmset").args(["-g", "assertions"]).output().unwrap().stdout).into_owned();
        let mut c = caffeinate().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let on = assertions();
        let me = format!("pid {}(caffeinate)", c.id());
        assert!(on.contains(&me) && on.contains("PreventUserIdleSystemSleep"), "{on}");
        c.kill().unwrap();
        c.wait().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert!(!assertions().contains(&me));
    }

    fn layout_file(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("dira-layout-{}-{tag}", std::process::id()))
    }

    #[test]
    fn boot_query_missing_file_is_default() {
        assert_eq!(boot_query(&layout_file("none")), "{}");
    }

    #[test]
    fn boot_query_broken_json_and_array_are_default() {
        let f = layout_file("bad");
        std::fs::write(&f, "{broken").unwrap();
        assert_eq!(boot_query(&f), "{}");
        std::fs::write(&f, "[1]").unwrap();
        assert_eq!(boot_query(&f), "{}");
    }

    #[test]
    fn boot_query_dark_passes_through() {
        let f = layout_file("dark");
        std::fs::write(&f, r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(boot_query(&f), r#"{"theme":"dark"}"#);
    }
}
