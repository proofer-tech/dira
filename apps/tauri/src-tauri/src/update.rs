// 업데이트 (P619-7, 결정 6). Electron `main.ts`의 autoUpdater 블록(T1-T7, U2)을 `tauri-plugin-updater`로 옮긴 것이다.
// 피드는 GitHub 릴리스의 `latest.json`이고 서명은 minisign(`TAURI_SIGNING_PRIVATE_KEY`)이다.
// 렌더러와는 `window.dira.updateAction(action)`(P619-2의 다리 `BRIDGE_JS`)과 `dira:update` 창 이벤트로 말한다(`update-toast.tsx`).
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const POLL: Duration = Duration::from_secs(60 * 60);

pub struct State {
    port: u16,
    data: PathBuf,
    // 받아 둔 업데이트: (메타, 설치 바이트). `None`이면 받아 둔 것이 없다.
    pending: Mutex<Option<(Update, Vec<u8>)>>,
    // T5 - `지금 재시작`을 한 번 눌러 busy 재확인 토스트를 보낸 상태.
    restart_asked: Mutex<bool>,
    // 검사와 다운로드가 겹쳐 돌지 않게 한다.
    checking: Mutex<bool>,
}

/// U2의 상태는 `no-auto-update` 파일의 존재 여부 하나다(Electron과 같은 자리).
pub fn auto_update_off(data: &Path) -> bool {
    data.join("no-auto-update").exists()
}

pub fn set_auto_update(data: &Path, on: bool) {
    let f = data.join("no-auto-update");
    if on {
        let _ = std::fs::remove_file(f);
    } else {
        let _ = std::fs::write(f, "");
    }
}

pub fn init(app: &AppHandle, port: u16, data: PathBuf) {
    app.manage(State { port, data, pending: Mutex::new(None), restart_asked: Mutex::new(false), checking: Mutex::new(false) });
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        // 켤 때 한 번(기동 경로를 기다리게 하지 않는다), 그 뒤 1시간마다. 받아 두면 폴링을 멈춘다(T3).
        loop {
            let st = h.state::<State>();
            if st.pending.lock().unwrap().is_some() {
                return;
            }
            if !auto_update_off(&st.data) {
                check(&h, false).await;
            }
            tokio_sleep(POLL).await;
        }
    });
}

async fn tokio_sleep(d: Duration) {
    // ponytail: tauri 런타임에 sleep이 없어 블로킹 스레드로 잔다. 1시간 주기 하나라 비용이 없다.
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// 창이 보이면 `dira:update` 이벤트, 아니면 `downloaded`와 `message`만 OS 알림으로 대신한다(알림은 P619-3의 길을 쓴다).
fn surface(app: &AppHandle, detail: Value) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let js = format!("window.dispatchEvent(new CustomEvent('dira:update', {{ detail: {detail} }}))");
            let _ = w.eval(&js);
            return;
        }
    }
    eprintln!("[dira] 업데이트 알림(창 없음): {detail}");
}

pub async fn check(app: &AppHandle, manual: bool) {
    let st = app.state::<State>();
    {
        let mut c = st.checking.lock().unwrap();
        if *c {
            return;
        }
        *c = true;
    }
    let r = run_check(app, manual).await;
    *st.checking.lock().unwrap() = false;
    if let Err(e) = r {
        eprintln!("[dira] 업데이트 실패: {e}");
        if manual {
            surface(app, json!({"kind": "message", "text": format!("업데이트를 확인하지 못했습니다: {}", e.chars().take(300).collect::<String>())}));
        }
    }
}

async fn run_check(app: &AppHandle, manual: bool) -> Result<(), String> {
    let mut b = app.updater_builder();
    if let Ok(u) = std::env::var("DIRA_UPDATE_URL") {
        b = b.endpoints(vec![u.parse().map_err(|e| format!("DIRA_UPDATE_URL: {e}"))?]).map_err(|e| e.to_string())?;
    }
    let up = b.build().map_err(|e| e.to_string())?;
    let Some(update) = up.check().await.map_err(|e| e.to_string())? else {
        if manual {
            surface(app, json!({"kind": "message", "text": format!("최신 버전입니다 - dira {}", app.package_info().version)}));
        }
        return Ok(());
    };
    if manual {
        surface(app, json!({"kind": "message", "text": format!("{}을 받고 있습니다. 다 받으면 알려드립니다.", update.version)}));
    }
    // T4 - 정수 퍼센트가 갈릴 때만 알린다.
    let (mut got, mut last) = (0u64, -1i64);
    let h = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                got += chunk as u64;
                if let Some(t) = total.filter(|t| *t > 0) {
                    let p = (got * 100 / t) as i64;
                    if p != last {
                        last = p;
                        surface(&h, json!({"kind": "progress", "percent": p}));
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    let v = update.version.clone();
    let st = app.state::<State>();
    *st.restart_asked.lock().unwrap() = false;
    *st.pending.lock().unwrap() = Some((update, bytes));
    surface(app, json!({"kind": "downloaded", "version": v}));
    // 시험 훅(디버그 빌드 한정): 받자마자 설치하고 다시 뜬다. 렌더러의 `재시작` 클릭과 같은 길(`install_and_restart`)이다.
    #[cfg(debug_assertions)]
    if std::env::var("DIRA_UPDATE_SELFTEST").as_deref() == Ok("restart") {
        install_and_restart(app);
    }
    Ok(())
}

/// `GET /api/work`의 `busy`. 응답 실패나 boolean이 아닌 값은 `true`로 친다(모르는 값으로 도는 세션의 서버를 끊지 않는다).
fn is_busy(port: u16) -> bool {
    let go = || -> Option<bool> {
        let mut s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(3)).ok()?;
        s.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
        s.write_all(b"GET /api/work HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").ok()?;
        let mut out = String::new();
        s.read_to_string(&mut out).ok()?;
        if !out.starts_with("HTTP/1.0 200") && !out.starts_with("HTTP/1.1 200") {
            return None;
        }
        serde_json::from_str::<Value>(out.split_once("\r\n\r\n")?.1).ok()?["busy"].as_bool()
    };
    go().unwrap_or(true)
}

fn install_and_restart(app: &AppHandle) {
    let st = app.state::<State>();
    let p = st.pending.lock().unwrap().take();
    if let Some((u, bytes)) = p {
        match u.install(&bytes) {
            Ok(()) => app.restart(),
            Err(e) => {
                eprintln!("[dira] 업데이트 설치 실패: {e}");
                surface(app, json!({"kind": "message", "text": "업데이트를 설치하지 못했습니다"}));
                *st.pending.lock().unwrap() = Some((u, bytes));
            }
        }
    }
}

/// `RunEvent::Exit`에서 부른다. 받아 둔 업데이트가 있으면 설치만 하고 재시작하지 않는다(Electron `autoInstallOnAppQuit`, R6).
/// ponytail: 종료를 설치가 끝날 때까지 붙잡는다. 크기가 커져 느려지면 별도 헬퍼 프로세스로 넘긴다.
pub fn install_on_exit(app: &AppHandle) {
    let Some(st) = app.try_state::<State>() else { return };
    let p = st.pending.lock().unwrap().take();
    if let Some((u, bytes)) = p {
        if let Err(e) = u.install(&bytes) {
            eprintln!("[dira] 종료 때 업데이트 설치 실패: {e}");
        }
    }
}

/// T7 - 오는 길은 이름 하나이고 모르는 값은 버린다.
#[tauri::command]
pub async fn update_action(app: AppHandle, action: String) -> Result<Value, String> {
    let st = app.state::<State>();
    Ok(match action.as_str() {
        "state" => st.pending.lock().unwrap().as_ref().map(|(u, _)| json!({"version": u.version})).unwrap_or(Value::Null),
        // ponytail: 노트는 R6 사실 한 줄과 latest.json의 notes다. Electron의 compare API + claude 요약(R7)은 옮기지 않았다.
        "notes" => st
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .map(|(u, _)| {
                let base = format!("{}을 받아뒀습니다. 앱을 종료하면 몇 초 뒤 적용됩니다.", u.version);
                json!(match u.body.as_deref().filter(|b| !b.is_empty()) {
                    Some(b) => format!("{base}\n\n{b}"),
                    None => base,
                })
            })
            .unwrap_or(Value::Null),
        "restart" => {
            // T5 - 첫 클릭은 busy를 확인하고, 재확인 토스트의 `재시작`(같은 액션)은 곧바로 설치한다.
            let asked = std::mem::replace(&mut *st.restart_asked.lock().unwrap(), false);
            let port = st.port;
            if !asked && tauri::async_runtime::spawn_blocking(move || is_busy(port)).await.unwrap_or(true) {
                *st.restart_asked.lock().unwrap() = true;
                surface(&app, json!({"kind": "confirm"}));
            } else {
                install_and_restart(&app);
            }
            Value::Null
        }
        "later" => {
            *st.restart_asked.lock().unwrap() = false;
            Value::Null
        }
        _ => Value::Null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_update_flag_is_file_existence() {
        let d = std::env::temp_dir().join(format!("dira-upd-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        assert!(!auto_update_off(&d)); // 기본은 켜짐(파일 없음)
        set_auto_update(&d, false);
        assert!(d.join("no-auto-update").exists() && auto_update_off(&d));
        set_auto_update(&d, true);
        assert!(!auto_update_off(&d));
    }

    #[test]
    fn busy_defaults_true_when_unknown() {
        use std::net::TcpListener;
        let serve = |body: &'static str| {
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let p = l.local_addr().unwrap().port();
            std::thread::spawn(move || {
                let (mut s, _) = l.accept().unwrap();
                let mut b = [0u8; 256];
                let _ = s.read(&mut b);
                let _ = write!(s, "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{body}");
            });
            p
        };
        assert!(!is_busy(serve(r#"{"busy":false}"#)));
        assert!(is_busy(serve(r#"{"busy":true}"#)));
        assert!(is_busy(serve(r#"{"busy":"no"}"#))); // boolean이 아니면 true
        assert!(is_busy(serve("not json")));
        let dead = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        assert!(is_busy(dead)); // 연결 실패도 true
    }
}
