// P619-3: Electron의 dock-badge.ts - follow-done.ts - bell-open.ts와 main.ts 폴링의 순수 판정 부분.
// 시스템 연결(트레이 - 알림 - 배지)은 main.rs가 한다. 시험은 원래 *.test.ts 사례와 같은 이름의 사례를 옮긴 것이다.
use serde_json::Value;
use std::collections::HashSet;
use tauri::Url;

// ── dock-badge.ts ──────────────────────────────────────────────────────────

/// 실패한 층은 `next`가 `None`이라 직전 수를 유지한다.
pub fn next_count(prev: usize, next: Option<usize>) -> usize {
    next.unwrap_or(prev)
}

/// 합이 0이면 배지를 지우는 빈 문자열. 상한 없음.
pub fn badge_text(awaiting: usize, gate: usize) -> String {
    let total = awaiting + gate;
    if total == 0 { String::new() } else { total.to_string() }
}

// ── follow-done.ts ─────────────────────────────────────────────────────────

#[derive(Debug, PartialEq, Clone)]
pub struct FollowDone {
    pub project: String,
    pub project_name: String,
    pub stem: String,
    pub hash: String,
    pub title: String,
    pub continued: String,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

/// 응답이 배열이 아니면 Err(신뢰 경계). 필수 문자열이 빠진 항목은 버린다.
pub fn parse_follow_done(raw: &Value) -> Result<Vec<FollowDone>, String> {
    let arr = raw.as_array().ok_or_else(|| format!("배열이 아닌 응답: {}", raw.to_string().chars().take(200).collect::<String>()))?;
    Ok(arr
        .iter()
        .filter_map(|i| {
            let (project, stem) = (s(i, "project"), s(i, "stem"));
            if project.is_empty() || stem.is_empty() {
                return None;
            }
            let name = s(i, "projectName");
            Some(FollowDone {
                project_name: if name.is_empty() { project.clone() } else { name },
                project,
                stem,
                hash: s(i, "hash"),
                title: s(i, "title"),
                continued: s(i, "continued"),
            })
        })
        .collect())
}

pub fn follow_done_body(i: &FollowDone) -> String {
    let t = if !i.title.is_empty() { &i.title } else if !i.hash.is_empty() { &i.hash } else { &i.stem };
    let base = format!("{t} - {}", i.project_name);
    if i.continued.is_empty() { base } else { format!("{base} (이어받기 {})", i.continued) }
}

// ── bell-open.ts ───────────────────────────────────────────────────────────

/// JS `encodeURIComponent`와 같은 보존 집합이다.
pub fn enc(v: &str) -> String {
    let mut o = String::new();
    for b in v.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            o.push(b as char);
        } else {
            o.push_str(&format!("%{b:02X}"));
        }
    }
    o
}

/// 창이 이미 `/p/<id>/**`에 있으면 None, 아니면 첫 프로젝트 주소(없으면 None).
pub fn bell_navigate_to(origin: &str, current_url: &str, first_project: Option<&str>) -> Option<String> {
    if let (Ok(u), Ok(o)) = (Url::parse(current_url), Url::parse(origin)) {
        if u.origin() == o.origin() {
            if let Some(rest) = u.path().strip_prefix("/p/") {
                let id = rest.split('/').next().unwrap_or("");
                if !id.is_empty() {
                    return None;
                }
            }
        }
    }
    first_project.map(|p| format!("{origin}/p/{}", enc(p)))
}

/// 레지스트리 JSON 텍스트에서 첫 프로젝트 id. 없거나 깨졌으면 None.
pub fn first_project_id(registry_json: &str) -> Option<String> {
    let v: Value = serde_json::from_str(registry_json).ok()?;
    let id = v.get("projects")?.get(0)?.get("id")?.as_str()?;
    if id.is_empty() { None } else { Some(id.to_string()) }
}

// ── 폴링 차집합(main.ts `seen` 관용구) ─────────────────────────────────────

/// `None` = 아직 씨를 안 뿌렸다. 첫 응답은 아무것도 알리지 않고 집합만 채운다.
pub fn fresh<T>(seen: &mut Option<HashSet<String>>, now: Vec<(String, T)>) -> Vec<T> {
    let first = seen.is_none();
    let keys: HashSet<String> = now.iter().map(|(k, _)| k.clone()).collect();
    let out = if first {
        vec![]
    } else {
        let old = seen.as_ref().unwrap();
        now.into_iter().filter(|(k, _)| !old.contains(k)).map(|(_, t)| t).collect()
    };
    *seen = Some(keys);
    out
}

#[derive(Debug, PartialEq, Clone)]
pub struct Awaiting {
    pub project: String,
    pub project_name: String,
    pub stem: String,
    pub hash: String,
    pub title: String,
}

/// 배열이 아니면 Err. `project`-`stem`이 문자열인 항목만 남긴다(`pollAwaiting`).
pub fn parse_awaiting(raw: &Value) -> Result<Vec<Awaiting>, String> {
    let arr = raw.as_array().ok_or("배열이 아닌 응답")?;
    Ok(arr
        .iter()
        .filter(|i| i.get("project").is_some_and(Value::is_string) && i.get("stem").is_some_and(Value::is_string))
        .map(|i| Awaiting {
            project: s(i, "project"),
            project_name: s(i, "projectName"),
            stem: s(i, "stem"),
            hash: s(i, "hash"),
            title: s(i, "title"),
        })
        .collect())
}

pub fn awaiting_body(i: &Awaiting) -> String {
    let t = if !i.title.is_empty() { &i.title } else { &i.hash };
    format!("{t} \u{2014} {}", i.project_name)
}

pub fn ticket_url(origin: &str, project: &str, stem: &str) -> String {
    format!("{origin}/p/{}/tickets/{}", enc(project), enc(stem))
}

// ── 트레이 ─────────────────────────────────────────────────────────────────

/// Electron `trayMenu()`의 항목 순서. "-"는 구분선.
pub const TRAY_ITEMS: [&str; 7] = ["열기", "-", "로그인 시 자동 실행", "남은 일이 있으면 잠자기 방지", "자동 업데이트", "-", "종료"];

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // dock-badge.test.ts (4)
    #[test]
    fn badge_text_sum() {
        assert_eq!(badge_text(2, 1), "3");
    }
    #[test]
    fn badge_text_zero_is_empty() {
        assert_eq!(badge_text(0, 0), "");
    }
    #[test]
    fn next_count_keeps_prev_on_failure() {
        assert_eq!(next_count(5, None), 5);
        assert_eq!(next_count(5, Some(2)), 2);
    }
    #[test]
    fn next_count_first_response_draws() {
        assert_eq!(next_count(0, Some(3)), 3);
        assert_eq!(badge_text(next_count(0, Some(2)), next_count(0, Some(1))), "3");
    }

    // follow-done.test.ts (3)
    fn it() -> FollowDone {
        FollowDone { project: "p".into(), project_name: "프로젝트".into(), stem: "abcd1234.done".into(), hash: "abcd1234".into(), title: "제목".into(), continued: "".into() }
    }
    #[test]
    fn follow_body_title_then_hash() {
        assert_eq!(follow_done_body(&it()), "제목 - 프로젝트");
        assert_eq!(follow_done_body(&FollowDone { title: "".into(), ..it() }), "abcd1234 - 프로젝트");
    }
    #[test]
    fn follow_body_continued() {
        assert_eq!(follow_done_body(&FollowDone { continued: "ffff0000".into(), ..it() }), "제목 - 프로젝트 (이어받기 ffff0000)");
    }
    #[test]
    fn follow_parse_validates() {
        assert!(parse_follow_done(&json!({"a": 1})).is_err());
        assert!(parse_follow_done(&Value::Null).is_err());
        let good = json!({"project":"p","projectName":"프로젝트","stem":"abcd1234.done","hash":"abcd1234","title":"제목","continued":""});
        assert_eq!(parse_follow_done(&json!([good, null, {"project": "p"}, 3])).unwrap(), vec![it()]);
        assert_eq!(parse_follow_done(&json!([{"project":"p","stem":"s"}])).unwrap()[0].project_name, "p");
    }

    // bell-open.test.ts (4)
    const O: &str = "http://localhost:4000";
    #[test]
    fn bell_project_screen_stays() {
        assert_eq!(bell_navigate_to(O, &format!("{O}/p/dira"), Some("x")), None);
        assert_eq!(bell_navigate_to(O, &format!("{O}/p/dira/workers?a=1"), Some("x")), None);
    }
    #[test]
    fn bell_root_or_foreign_goes_first_project() {
        assert_eq!(bell_navigate_to(O, &format!("{O}/"), Some("dira")), Some(format!("{O}/p/dira")));
        assert_eq!(bell_navigate_to(O, &format!("{O}/settings"), Some("a b")), Some(format!("{O}/p/a%20b")));
        assert_eq!(bell_navigate_to(O, "file:///boot.html", Some("dira")), Some(format!("{O}/p/dira")));
        assert_eq!(bell_navigate_to(O, "http://evil.test/p/x", Some("dira")), Some(format!("{O}/p/dira")));
    }
    #[test]
    fn bell_no_project_stays() {
        assert_eq!(bell_navigate_to(O, &format!("{O}/"), None), None);
    }
    #[test]
    fn first_project() {
        assert_eq!(first_project_id(r#"{"projects":[{"id":"dira"}]}"#), Some("dira".into()));
        assert_eq!(first_project_id(r#"{"projects":[]}"#), None);
        assert_eq!(first_project_id("{"), None);
    }

    // main.ts 폴링 판정
    #[test]
    fn fresh_seeds_silently_then_diffs() {
        let mut seen = None;
        assert!(fresh(&mut seen, vec![("a".to_string(), 1)]).is_empty());
        assert_eq!(fresh(&mut seen, vec![("a".to_string(), 1), ("b".to_string(), 2)]), vec![2]);
        assert!(fresh(&mut seen, vec![("b".to_string(), 2)]).is_empty());
        assert_eq!(fresh(&mut seen, vec![("a".to_string(), 1)]), vec![1]);
        let mut empty_seed = None;
        assert!(fresh::<i32>(&mut empty_seed, vec![]).is_empty());
        assert_eq!(fresh(&mut empty_seed, vec![("n".to_string(), 7)]), vec![7]);
    }
    #[test]
    fn awaiting_parse_and_text() {
        assert!(parse_awaiting(&json!({})).is_err());
        let v = parse_awaiting(&json!([{"project":"p","stem":"s","hash":"h","title":"","projectName":"P"}, {"project":1,"stem":"s"}])).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(awaiting_body(&v[0]), "h \u{2014} P");
        assert_eq!(ticket_url(O, "a b", "x.wip"), format!("{O}/p/a%20b/tickets/x.wip"));
    }
    #[test]
    fn tray_items_match_old_shell() {
        assert_eq!(TRAY_ITEMS, ["열기", "-", "로그인 시 자동 실행", "남은 일이 있으면 잠자기 방지", "자동 업데이트", "-", "종료"]);
    }
}
