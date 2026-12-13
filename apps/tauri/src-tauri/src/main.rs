// dira Tauri 셸 (P619-1). Electron `apps/desktop/main.ts`의 뼈대만 옮긴다:
// 포트 고르기(server-port.ts) -> node sidecar로 standalone 서버 기동 -> 부팅 셸 -> 서버가 뜨면 창이 그 주소를 연다 -> 종료 시 자식 정리.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
mod env;
mod alerts;
use alerts::*;
use serde_json::Value;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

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

struct Server(Mutex<Option<Child>>);

fn stop(server: &Server) {
    let Some(mut c) = server.0.lock().unwrap().take() else { return };
    // 서버가 띄운 손자까지 정리하려고 프로세스 그룹에 보낸다(spawn에서 process_group(0)).
    let pid = c.id() as i32;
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

/// 프로젝트 환경변수 브리지를 열고 연결 파일을 둔다(`main.ts` `startEnvBridge`). 서버 자식에게는 주소와 secret만 환경변수로 간다.
fn local_dir() -> PathBuf {
    std::env::var("TICKET_LOCAL").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config/dira"))
}

fn start_env_bridge(data: &Path) -> (Option<String>, String) {
    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).expect("난수를 못 받았습니다");
    let secret: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let store = std::sync::Arc::new(env::Store::new(data.join("project-env"), Box::new(env::KeychainCipher::new())));
    let port = match env::listen(store, secret.clone()) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[dira] 환경변수 브리지를 못 열었습니다: {e}");
            return (None, secret);
        }
    };
    let local = local_dir();
    env::publish_connections(&local, port, &secret);
    // ponytail: 5초 폴링으로 등록 변경을 따라간다(Electron `watchFile` 5000ms와 같다). 종료 때 지우는 것은 RunEvent::Exit.
    let sec = secret.clone();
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
fn poll_loop(h: AppHandle, origin: String) {
    let (mut seen_a, mut seen_g, mut seen_m, mut seen_s) = (None, None, None, None);
    let (mut c_a, mut c_g) = (0usize, 0usize);
    let _ = notify_rust::set_application("dev.dira.desktop");
    loop {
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
            // 마커 파일이 있으면 켬(기본 꺼짐). 실제 잠자기 방지는 P619-6.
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
        "남은 일이 있으면 잠자기 방지" => toggle("no-sleep", true),
        "자동 업데이트" => toggle("no-auto-update", false),
        "종료" => h.exit(0),
        _ => {}
    }
}

fn create_tray(h: &AppHandle) -> tauri::Result<()> {
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/trayTemplate@2x.png"))?;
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
    let app = tauri::Builder::default()
        .setup(|app| {
            let data = data_dir();
            let _ = std::fs::create_dir_all(&data);
            let port = pick_port(&data.join("server-port"));
            let res = app.path().resource_dir()?;
            // ponytail: sidecar 경로를 current_exe 옆으로 고정한다. 번들 밖(cargo run)에서는 DIRA_NODE로 바꾼다.
            let node = std::env::var("DIRA_NODE").map(PathBuf::from).unwrap_or_else(|_| {
                std::env::current_exe().unwrap().parent().unwrap().join("node")
            });
            let server_dir = res.join("server");
            let (env_url, env_secret) = start_env_bridge(&data);
            use std::os::unix::process::CommandExt;
            let child = Command::new(node)
                .arg("server.js")
                .current_dir(&server_dir)
                .process_group(0)
                .env("PORT", port.to_string())
                .env("HOSTNAME", "127.0.0.1")
                .env("DIRA_ENGINE", res.join("engine"))
                .envs(env_url.map(|u| [("DIRA_ENV_BRIDGE_URL", u), ("DIRA_ENV_BRIDGE_SECRET", env_secret)]).into_iter().flatten())
                .env("DIRA_APP_VERSION", app.package_info().version.to_string())
                .env(
                    "PATH",
                    format!(
                        "/opt/homebrew/bin:/usr/local/bin:{}",
                        std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/sbin:/sbin".into())
                    ),
                )
                .spawn()?;
            app.manage(Server(Mutex::new(Some(child))));

            let q = boot_query(&data.join("layout.json"));
            let mut boot = Url::parse("tauri://localhost/boot-shell.html").unwrap();
            boot.query_pairs_mut().append_pair("l", &q);
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(boot))
                .title("dira")
                .inner_size(1280.0, 860.0)
                .build()?;

            create_tray(app.handle())?;
            let h = app.handle().clone();
            std::thread::spawn(move || {
                // ponytail: 시간 상한 없이 기다린다. 준비 시간 초과 안내는 P619-6.
                while !http_ready(port) {
                    std::thread::sleep(Duration::from_millis(150));
                }
                let origin = format!("http://127.0.0.1:{port}");
                let _ = win.navigate(Url::parse(&origin).unwrap());
                poll_loop(h, origin);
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
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_remembered_then_fallback() {
        let dir = std::env::temp_dir().join(format!("dira-tauri-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("server-port");
        let p = pick_port(&f); // 파일 없음 -> 빈 포트를 받고 적는다
        assert_eq!(std::fs::read_to_string(&f).unwrap().trim(), p.to_string());
        assert_eq!(pick_port(&f), p); // 기억한 포트가 비어 있으면 그대로
        let _hold = TcpListener::bind((Ipv4Addr::LOCALHOST, p)).unwrap();
        let q = pick_port(&f); // 점유 -> 다른 포트를 받아 덮는다
        assert_ne!(q, p);
        assert_eq!(std::fs::read_to_string(&f).unwrap().trim(), q.to_string());
        std::fs::write(&f, "junk").unwrap();
        assert!(pick_port(&f) > 0);
    }

    #[test]
    fn boot_query_defaults() {
        let f = std::env::temp_dir().join(format!("dira-layout-{}", std::process::id()));
        assert_eq!(boot_query(&f), "{}");
        std::fs::write(&f, "[1]").unwrap();
        assert_eq!(boot_query(&f), "{}");
        std::fs::write(&f, r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(boot_query(&f), r#"{"theme":"dark"}"#);
    }
}
