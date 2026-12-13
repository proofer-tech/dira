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
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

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

            std::thread::spawn(move || {
                // ponytail: 시간 상한 없이 기다린다. 준비 시간 초과 안내는 P619-6.
                while !http_ready(port) {
                    std::thread::sleep(Duration::from_millis(150));
                }
                let _ = win.navigate(Url::parse(&format!("http://127.0.0.1:{port}")).unwrap());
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
