// P619-6 - Electron 셸의 순수 판정과 파일 입출력을 옮긴 곳이다.
// 원본: hang-prompt.ts, revive.ts, revive-url.ts, ready-timeout.ts, server-log.ts, error-report.ts,
// 그리고 apps/teams/lib/error-report.ts(본문 조립 - 홈 경로 치환 - 지문 묶기).
// 창과 자식 프로세스를 안 만지고 입력값만 보므로 아래 시험이 창 없이 분기를 전부 밟는다.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

// ── hang-prompt.ts ──────────────────────────────────────────────────────────

/// 렌더러가 이만큼 멎어 있으면 사람에게 다시 읽을지 묻는다.
pub const HANG_PROMPT_MS: u64 = 5000;

pub fn should_ask_reload(elapsed_ms: u64, asked: bool, visible: bool) -> bool {
    elapsed_ms >= HANG_PROMPT_MS && !asked && visible
}

/// 다시 멎었을 때 대화상자가 열려 있으면 asked를 그대로 둬서 하나만 뜨게 한다.
pub fn asked_after_unresponsive(dialog_open: bool) -> bool {
    dialog_open
}

/// 응답이 돌아오면 열린 대화상자는 닫고, 되살리기는 하지 않는다.
pub fn should_close_dialog_on_responsive(dialog_open: bool) -> bool {
    dialog_open
}

// ── revive.ts ───────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq, Eq)]
pub enum ReviveAction {
    Show,
    ReloadWindow,
    RestartServer,
}

/// 창 파괴 - 콘텐츠 사망 - 서버 생사 셋을 보고 갈린다. 서버만 죽어도 서버부터 다시 띄운다.
pub fn decide_revive(win_destroyed: bool, content_dead: bool, server_alive: bool) -> ReviveAction {
    if !win_destroyed && !content_dead && server_alive {
        return ReviveAction::Show;
    }
    if server_alive {
        ReviveAction::ReloadWindow
    } else {
        ReviveAction::RestartServer
    }
}

/// 자식의 exit가 우리가 먼저 지운 것인지(`killed_intentionally`가 이 자식) 밖에서 죽은 것인지.
pub fn is_external_death(exited: u32, killed_intentionally: Option<u32>) -> bool {
    Some(exited) != killed_intentionally
}

// ── revive-url.ts ───────────────────────────────────────────────────────────

/// 되살릴 때 열 주소. 기억한 주소가 이 앱 안 http 주소면 새 오리진에 경로+쿼리+해시만 옮기고, 그 밖이면 새 오리진이다.
pub fn revive_url(new_origin: &str, remembered: Option<&str>, old_origin: Option<&str>) -> String {
    let (Some(r), Some(o)) = (remembered, old_origin) else { return new_origin.into() };
    let (Ok(u), Ok(o)) = (tauri::Url::parse(r), tauri::Url::parse(o)) else { return new_origin.into() };
    // 포트는 되살리며 바뀌므로 옛 오리진 포트와만 비교한다
    if u.scheme() != "http" || u.host_str() != o.host_str() || u.port() != o.port() {
        return new_origin.into();
    }
    let mut out = format!("{new_origin}{}", u.path());
    if let Some(q) = u.query() {
        out.push('?');
        out.push_str(q);
    }
    if let Some(f) = u.fragment() {
        out.push('#');
        out.push_str(f);
    }
    out
}

// ── ready-timeout.ts ────────────────────────────────────────────────────────

pub enum ReadyTimeoutState {
    Exited { code: Option<i32>, signal: Option<i32> },
    Hung { pid: Option<u32>, stdout_tail: String },
}

fn signal_name(s: i32) -> String {
    match s {
        1 => "SIGHUP".into(),
        2 => "SIGINT".into(),
        6 => "SIGABRT".into(),
        9 => "SIGKILL".into(),
        11 => "SIGSEGV".into(),
        15 => "SIGTERM".into(),
        n => format!("signal {n}"),
    }
}

/// 실패 화면 첫 줄. 죽은 경우와 살아 있는 채 멈춘 경우의 문장이 달라야 사람이 둘을 가른다.
pub fn describe_ready_timeout(timeout_sec: u64, origin: &str, st: &ReadyTimeoutState) -> String {
    match st {
        ReadyTimeoutState::Exited { code, signal } => {
            let c = code.map(|c| c.to_string()).or(signal.map(signal_name)).unwrap_or("?".into());
            format!("서버 프로세스가 준비되기 전에 종료했습니다 (code {c})")
        }
        ReadyTimeoutState::Hung { pid, .. } => {
            let p = pid.map(|p| p.to_string()).unwrap_or("?".into());
            format!("프로세스는 살아 있으나 응답하지 않음 (PID {p}) - {timeout_sec}초 안에 {origin}/ 가 응답하지 않았습니다")
        }
    }
}

/// 살아 있는 채 멈춘 경우에만 다음 행동 단서를 만든다. 죽은 경우는 빈 문자열이다.
pub fn ready_timeout_hint(st: &ReadyTimeoutState) -> String {
    let ReadyTimeoutState::Hung { pid, stdout_tail } = st else { return String::new() };
    let tail = stdout_tail.trim();
    let p = pid.map(|p| p.to_string()).unwrap_or("<PID>".into());
    format!("표준출력 마지막 줄:\n{}\n\n멈춘 위치를 보는 명령:\nsample {p} 1000", if tail.is_empty() { "(비어 있음)" } else { tail })
}

// ── server-log.ts ───────────────────────────────────────────────────────────

pub const EXIT_TAIL_BYTES: usize = 64 * 1024;
pub const EXIT_LOG_MAX: usize = 1024 * 1024;
pub const EXIT_LOG_KEEP: usize = 512 * 1024;
pub const REPORTS_KEEP: usize = 10;

/// 지워야 할 보고서 이름. mtime이 오래된 순으로 지운다.
pub fn reports_to_delete(mut files: Vec<(String, u128)>, keep: usize) -> Vec<String> {
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files.into_iter().skip(keep).map(|f| f.0).collect()
}

/// 뒤쪽 `keep` 바이트만 남긴다. 한도 이하면 그대로고, 잘린 첫 줄은 줄 경계로 맞춘다.
pub fn trim_log(buf: &[u8], max: usize, keep: usize) -> &[u8] {
    if buf.len() <= max {
        return buf;
    }
    let tail = &buf[buf.len() - keep..];
    match tail.iter().position(|&b| b == b'\n') {
        Some(i) => &tail[i + 1..],
        None => tail,
    }
}

/// 보고서 디렉터리를 만들고 최신 10개만 남긴다.
pub fn prepare_report_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut files = vec![];
    for e in fs::read_dir(dir)? {
        let e = e?;
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with("report.") && name.ends_with(".json") {
            let m = e.metadata()?.modified()?.duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            files.push((name, m));
        }
    }
    for n in reports_to_delete(files, REPORTS_KEEP) {
        let _ = fs::remove_file(dir.join(n));
    }
    Ok(())
}

/// `<ISO 시각> code=<..>` 한 줄과 stderr 꼬리를 덧붙이고, 1 MB를 넘으면 뒤쪽 512 KB만 남긴다.
pub fn append_exit_log(file: &Path, code: &str, raw: &str) -> std::io::Result<()> {
    if let Some(p) = file.parent() {
        fs::create_dir_all(p)?;
    }
    let b = raw.as_bytes();
    let mut tail = &b[b.len().saturating_sub(EXIT_TAIL_BYTES)..];
    // 글자 중간에서 시작하지 않는다
    while !tail.is_empty() && (tail[0] & 0xc0) == 0x80 {
        tail = &tail[1..];
    }
    let mut f = fs::OpenOptions::new().create(true).append(true).open(file)?;
    write!(f, "{} code={code}\n{}\n", iso_now(), String::from_utf8_lossy(tail))?;
    drop(f);
    let buf = fs::read(file)?;
    let t = trim_log(&buf, EXIT_LOG_MAX, EXIT_LOG_KEEP);
    if t.len() != buf.len() {
        fs::write(file, t)?;
    }
    Ok(())
}

// ── apps/teams/lib/error-report.ts + desktop/error-report.ts ────────────────

pub const RAW_MAX_BYTES: usize = 64 * 1024;
const DEDUPE_MS: u128 = 10 * 60 * 1000;
const HOURLY_CAP: usize = 20;
const HOUR_MS: u128 = 60 * 60 * 1000;

/// 홈 디렉터리 절대 경로를 `~`로 바꾼다(결정 3의 유일한 가공).
pub fn scrub_home(s: &str, home: &str) -> String {
    if home.is_empty() || home == "/" {
        return s.into();
    }
    s.replace(home, "~")
}

/// 64 KB를 넘으면 앞을 자른다(꼬리가 원인에 가깝다). 글자 중간에서 안 끊는다.
pub fn tail_bytes(s: &str, max: usize) -> String {
    let b = s.as_bytes();
    if b.len() <= max {
        return s.into();
    }
    let mut start = b.len() - max;
    while start < b.len() && (b[start] & 0xc0) == 0x80 {
        start += 1;
    }
    String::from_utf8_lossy(&b[start..]).into_owned()
}

/// UNIX 시각(ms)을 `YYYY-MM-DDTHH:MM:SS.mmmZ`로(JS `toISOString`과 같은 모양). Hinnant civil_from_days.
pub fn iso_from_ms(ms: u128) -> String {
    let secs = (ms / 1000) as i64;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem % 3600 / 60, rem % 60, ms % 1000)
}

pub fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn iso_now() -> String {
    iso_from_ms(now_ms())
}

pub struct ReportCtx<'a> {
    pub install_id: &'a str,
    pub session_id: &'a str,
    pub app_version: &'a str,
    pub home: &'a str,
    pub now_ms: u128,
}

/// `kind`는 child_exit - renderer_gone - ready_timeout 셋이다(source는 main 고정, shell은 desktop 고정).
pub fn build_report(kind: &str, message: &str, raw: &str, c: &ReportCtx) -> Value {
    let s = |x: &str| scrub_home(x, c.home);
    json!({
        "v": 1,
        "install_id": c.install_id,
        "session_id": c.session_id,
        "app_version": c.app_version,
        "shell": "desktop",
        "source": "main",
        "kind": kind,
        "message": s(message),
        "stack": "",
        "raw": tail_bytes(&s(raw), RAW_MAX_BYTES),
        "at": iso_from_ms(c.now_ms),
    })
}

/// 같은 지문은 10분에 한 번, 전체는 한 시간 20건. 메모리만 쓴다.
/// ponytail: 설치 단위가 아니라 프로세스 단위 상한이다(원본과 같다).
#[derive(Default)]
pub struct Limiter {
    seen: HashMap<String, u128>,
    sent: Vec<u128>,
}

impl Limiter {
    pub fn allow(&mut self, report: &Value, now: u128) -> bool {
        let f = |k: &str| report[k].as_str().unwrap_or("").to_string();
        // 메인 제보는 stack이 비어 있어 지문은 source, kind, message 셋이다
        let key = [f("source"), f("kind"), f("message"), String::new()].join("\0");
        if matches!(self.seen.get(&key), Some(&t) if now - t < DEDUPE_MS) {
            return false;
        }
        self.sent.retain(|&t| now - t < HOUR_MS);
        if self.sent.len() >= HOURLY_CAP {
            return false;
        }
        self.seen.insert(key, now);
        self.sent.push(now);
        true
    }
}

/// 켜는 조건: 자격값 짝이 있고(`configured`) analytics.json의 `enabled`가 false가 아니다. 전송은 `send`가 한다.
/// 던지지 않고, 실패는 버리고, 재시도하지 않는다. 보내면 true.
#[allow(clippy::too_many_arguments)]
pub fn report_main(
    limiter: &mut Limiter,
    configured: bool,
    analytics_file: &Path,
    app_version: &str,
    session_id: &str,
    home: &str,
    kind: &str,
    message: &str,
    raw: &str,
    send: impl FnOnce(&Value),
) -> bool {
    if !configured {
        return false;
    }
    let s: Value = fs::read_to_string(analytics_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
    if s["enabled"] == json!(false) {
        return false;
    }
    let iid = s["install_id"].as_str().filter(|x| !x.is_empty()).unwrap_or("unknown");
    let now = now_ms();
    let body = build_report(kind, message, raw, &ReportCtx { install_id: iid, session_id, app_version, home, now_ms: now });
    if !limiter.allow(&body, now) {
        return false;
    }
    send(&body);
    true
}

/// P622 - 메뉴 id가 고르는 동작. 이벤트 이름과 확대 단계까지 여기서 정한다.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum MenuAction {
    Update,
    Event(&'static str),
    About,
    Zoom(Zoom),
}
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Zoom {
    Reset,
    In,
    Out,
}

pub fn menu_action(id: &str) -> Option<MenuAction> {
    Some(match id {
        "check-update" => MenuAction::Update,
        "feedback" => MenuAction::Event("dira:feedback"),
        "find" => MenuAction::Event("dira:find"),
        "about" => MenuAction::About,
        "zoom-reset" => MenuAction::Zoom(Zoom::Reset),
        "zoom-in" => MenuAction::Zoom(Zoom::In),
        "zoom-out" => MenuAction::Zoom(Zoom::Out),
        _ => return None,
    })
}

/// Electron `zoomLevel`은 단계당 1.2배다. 0.5 - 3 안에 가둔다.
pub fn next_zoom(cur: f64, z: Zoom) -> f64 {
    match z {
        Zoom::Reset => 1.0,
        Zoom::In => (cur * 1.2).min(3.0),
        Zoom::Out => (cur / 1.2).max(0.5),
    }
}

pub const ABOUT_CLOSE: &str = "닫기";
pub const ABOUT_SITE: &str = "사이트 열기";
pub const ABOUT_MAIL: &str = "메일 보내기";
/// About 대화상자에서 눌린 버튼이 여는 주소. 닫기 - ⎋ - 알 수 없는 값은 None이다.
pub fn about_target(label: &str) -> Option<&'static str> {
    match label {
        ABOUT_SITE => Some("https://hsol.info"),
        ABOUT_MAIL => Some("mailto:molmoty@gmail.com"),
        _ => None,
    }
}

#[cfg(test)]
mod menu_tests {
    use super::*;

    #[test]
    fn menu_actions() {
        assert_eq!(menu_action("check-update"), Some(MenuAction::Update));
        assert_eq!(menu_action("feedback"), Some(MenuAction::Event("dira:feedback")));
        assert_eq!(menu_action("find"), Some(MenuAction::Event("dira:find")));
        assert_eq!(menu_action("about"), Some(MenuAction::About));
        assert_eq!(menu_action("zoom-in"), Some(MenuAction::Zoom(Zoom::In)));
        assert_eq!(menu_action("close"), None);
    }
    #[test]
    fn zoom_steps() {
        let z = next_zoom(next_zoom(1.0, Zoom::In), Zoom::In);
        assert!((z - 1.44).abs() < 1e-9);
        assert_eq!(next_zoom(z, Zoom::Reset), 1.0);
        assert_eq!(next_zoom(3.0, Zoom::In), 3.0);
        assert_eq!(next_zoom(0.5, Zoom::Out), 0.5);
    }
    #[test]
    fn about_buttons() {
        assert_eq!(about_target(ABOUT_CLOSE), None);
        assert_eq!(about_target("Cancel"), None);
        assert_eq!(about_target(ABOUT_SITE), Some("https://hsol.info"));
        assert!(about_target(ABOUT_MAIL).unwrap().starts_with("mailto:"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── hang-prompt ──
    #[test]
    fn ask_after_5s_unasked_visible() {
        assert!(should_ask_reload(HANG_PROMPT_MS, false, true));
    }
    #[test]
    fn no_ask_before_5s() {
        assert!(!should_ask_reload(HANG_PROMPT_MS - 1, false, true));
    }
    #[test]
    fn no_ask_if_already_asked() {
        assert!(!should_ask_reload(60000, true, true));
    }
    #[test]
    fn no_ask_if_hidden() {
        assert!(!should_ask_reload(60000, false, false));
    }
    #[test]
    fn open_dialog_keeps_asked() {
        assert!(!should_ask_reload(60000, asked_after_unresponsive(true), true));
    }
    #[test]
    fn no_dialog_resets_asked() {
        assert!(should_ask_reload(60000, asked_after_unresponsive(false), true));
    }
    #[test]
    fn close_dialog_only_when_open() {
        assert!(should_close_dialog_on_responsive(true));
        assert!(!should_close_dialog_on_responsive(false));
    }

    // ── revive ──
    #[test]
    fn revive_show_when_nothing_died() {
        assert_eq!(decide_revive(false, false, true), ReviveAction::Show);
    }
    #[test]
    fn revive_reload_when_server_alive() {
        assert_eq!(decide_revive(true, false, true), ReviveAction::ReloadWindow);
        assert_eq!(decide_revive(false, true, true), ReviveAction::ReloadWindow);
    }
    #[test]
    fn revive_restart_when_server_dead() {
        assert_eq!(decide_revive(true, false, false), ReviveAction::RestartServer);
        assert_eq!(decide_revive(false, true, false), ReviveAction::RestartServer);
        assert_eq!(decide_revive(true, true, false), ReviveAction::RestartServer);
    }
    #[test]
    fn revive_restart_when_only_server_died() {
        assert_eq!(decide_revive(false, false, false), ReviveAction::RestartServer);
    }
    #[test]
    fn intentional_kill_is_not_external() {
        assert!(!is_external_death(7, Some(7)));
    }
    #[test]
    fn unannounced_death_is_external() {
        assert!(is_external_death(7, None));
        assert!(is_external_death(7, Some(8)));
    }

    // ── revive-url ──
    const OLD: &str = "http://127.0.0.1:3001";
    const NEW: &str = "http://127.0.0.1:4002";
    #[test]
    fn url_keeps_path_query_hash() {
        assert_eq!(revive_url(NEW, Some("http://127.0.0.1:3001/p/x/workers?a=1#h"), Some(OLD)), format!("{NEW}/p/x/workers?a=1#h"));
    }
    #[test]
    fn url_root_when_none() {
        assert_eq!(revive_url(NEW, None, Some(OLD)), NEW);
    }
    #[test]
    fn url_root_when_outside_app() {
        assert_eq!(revive_url(NEW, Some("https://example.com/a"), Some(OLD)), NEW);
        assert_eq!(revive_url(NEW, Some("http://127.0.0.1:9999/a"), Some(OLD)), NEW);
    }
    #[test]
    fn url_root_for_boot_shell() {
        assert_eq!(revive_url(NEW, Some("tauri://localhost/boot-shell.html?l=1"), Some(OLD)), NEW);
        assert_eq!(revive_url(NEW, Some("file:///app/boot-shell.html?l=1"), Some(OLD)), NEW);
    }
    #[test]
    fn url_root_when_broken() {
        assert_eq!(revive_url(NEW, Some("not a url"), Some(OLD)), NEW);
    }

    // ── ready-timeout ──
    const O: &str = "http://127.0.0.1:1";
    #[test]
    fn ready_exit_shows_code() {
        let r = describe_ready_timeout(30, O, &ReadyTimeoutState::Exited { code: Some(127), signal: None });
        assert!(r.contains("code 127"));
    }
    #[test]
    fn ready_hung_differs_and_shows_pid() {
        let dead = describe_ready_timeout(30, O, &ReadyTimeoutState::Exited { code: Some(1), signal: None });
        let hung = describe_ready_timeout(30, O, &ReadyTimeoutState::Hung { pid: Some(4242), stdout_tail: "".into() });
        assert!(hung.contains("프로세스는 살아 있으나 응답하지 않음") && hung.contains("4242"));
        assert_ne!(hung, dead);
    }
    #[test]
    fn ready_signal_death_shows_signal() {
        let r = describe_ready_timeout(30, O, &ReadyTimeoutState::Exited { code: None, signal: Some(11) });
        assert!(r.contains("SIGSEGV"));
    }
    #[test]
    fn hint_has_tail_and_sample() {
        let h = ready_timeout_hint(&ReadyTimeoutState::Hung { pid: Some(4242), stdout_tail: "starting up\nlistening soon\n".into() });
        assert!(h.contains("starting up") && h.contains("sample 4242"));
    }
    #[test]
    fn hint_says_empty_stdout() {
        let h = ready_timeout_hint(&ReadyTimeoutState::Hung { pid: Some(4242), stdout_tail: "".into() });
        assert!(h.contains("비어 있음"));
    }
    #[test]
    fn hint_empty_when_exited() {
        assert_eq!(ready_timeout_hint(&ReadyTimeoutState::Exited { code: Some(1), signal: None }), "");
    }

    // ── server-log ──
    fn tmp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("dira-p619-6-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    #[test]
    fn reports_delete_oldest_one_of_eleven() {
        let f: Vec<(String, u128)> = (0..11).map(|i| (format!("report.{i}.json"), i as u128)).collect();
        assert_eq!(reports_to_delete(f, 10), vec!["report.0.json".to_string()]);
    }
    #[test]
    fn prepare_report_dir_keeps_ten() {
        let d = tmp("reports").join("r");
        fs::create_dir_all(&d).unwrap();
        for i in 0..11 {
            fs::write(d.join(format!("report.{i}.json")), "{}").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        fs::write(d.join("other.txt"), "x").unwrap();
        prepare_report_dir(&d).unwrap();
        let mut n: Vec<String> = fs::read_dir(&d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into()).collect();
        n.sort();
        assert_eq!(n.iter().filter(|x| x.starts_with("report.")).count(), 10);
        assert!(!n.contains(&"report.0.json".to_string()) && n.contains(&"other.txt".to_string()));
    }
    #[test]
    fn trim_log_keeps_tail_on_line_boundary() {
        let line = "x".repeat(99) + "\n";
        let big = line.repeat(11000); // > 1 MB
        let t = trim_log(big.as_bytes(), EXIT_LOG_MAX, EXIT_LOG_KEEP);
        assert!(t.len() <= EXIT_LOG_KEEP && t.len() > EXIT_LOG_KEEP - 200 && t.starts_with(b"x"));
        assert_eq!(trim_log(b"small", EXIT_LOG_MAX, EXIT_LOG_KEEP), b"small");
    }
    #[test]
    fn append_exit_log_line_and_64k_tail() {
        let f = tmp("exit").join("run/server-exit.log");
        append_exit_log(&f, "SIGKILL", &format!("{}END", "e".repeat(100_000))).unwrap();
        let t = fs::read_to_string(&f).unwrap();
        assert!(t.contains(" code=SIGKILL\n") && t.ends_with("END\n") && t.len() < EXIT_TAIL_BYTES + 100);
        assert_eq!(&t[4..5], "-"); // ISO 날짜로 시작
    }

    // ── error-report ──
    fn ctx() -> ReportCtx<'static> {
        ReportCtx { install_id: "iid", session_id: "s1", app_version: "1.2.3", home: "/Users/kim", now_ms: 0 }
    }
    #[test]
    fn report_kinds_and_scrub() {
        for k in ["child_exit", "renderer_gone", "ready_timeout"] {
            let b = build_report(k, &format!("{k} 사건"), "/Users/kim/app/x.js 오류", &ctx());
            assert_eq!((b["kind"].as_str().unwrap(), b["source"].as_str().unwrap(), b["shell"].as_str().unwrap()), (k, "main", "desktop"));
            assert_eq!(b["raw"], "~/app/x.js 오류");
            assert_eq!(b["at"], "1970-01-01T00:00:00.000Z");
        }
    }
    #[test]
    fn report_tail_cuts_front_on_char_boundary() {
        let t = tail_bytes(&"가".repeat(30000), RAW_MAX_BYTES);
        assert!(t.len() <= RAW_MAX_BYTES && t.chars().all(|c| c == '가'));
    }
    #[test]
    fn iso_matches_js() {
        assert_eq!(iso_from_ms(1_765_593_000_123), "2025-12-13T02:30:00.123Z");
    }
    #[test]
    fn limiter_dedupes_and_caps() {
        let mut l = Limiter::default();
        let b = build_report("child_exit", "m", "", &ctx());
        assert!(l.allow(&b, 0) && !l.allow(&b, 1000) && l.allow(&b, DEDUPE_MS + 1));
        let mut l = Limiter::default();
        for i in 0..20 {
            assert!(l.allow(&build_report("child_exit", &format!("m{i}"), "", &ctx()), i));
        }
        assert!(!l.allow(&build_report("child_exit", "m99", "", &ctx()), 99));
    }
    fn run_report(af: &Path, configured: bool, msg: &str) -> i32 {
        let mut sent = 0;
        report_main(&mut Limiter::default(), configured, af, "1", "s", "/Users/kim", "child_exit", msg, "raw", |_| sent += 1);
        sent
    }
    #[test]
    fn report_off_without_credentials() {
        assert_eq!(run_report(&tmp("rm1").join("a.json"), false, "a"), 0);
    }
    #[test]
    fn report_off_when_analytics_disabled() {
        let af = tmp("rm2").join("a.json");
        fs::write(&af, r#"{"enabled":false}"#).unwrap();
        assert_eq!(run_report(&af, true, "c"), 0);
    }
    #[test]
    fn report_on_when_file_missing_or_enabled() {
        let af = tmp("rm3").join("a.json");
        assert_eq!(run_report(&af, true, "b"), 1); // 파일 없음은 켜진 것으로 본다(통계와 같은 규칙)
        fs::write(&af, r#"{"enabled":true,"install_id":"iid"}"#).unwrap();
        assert_eq!(run_report(&af, true, "d"), 1);
    }
}
