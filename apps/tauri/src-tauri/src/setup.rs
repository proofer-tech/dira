// dira Tauri 셸 기동 준비 (P619-5). Electron `apps/desktop`의 `ops-json.ts` - `mcp-install.ts` - `cron-restore.ts` -
// `shell-path.ts`와 `main.ts`의 `extractEngine` - `installMcpKeepalive`를 옮긴다. 순수 함수는 아래 시험이 기존 `*.test.ts` 사례를 그대로 밟는다.
use serde_json::json;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

// ── ops.json (ops-json.ts) ───────────────────────────────────────────────

/// 위치 파일 내용. sidecar가 순수 node라 `ELECTRON_RUN_AS_NODE`는 없다(P619 결정 3).
pub fn packaged_ops(node: &Path, resources: &Path, engine: Option<&Path>) -> serde_json::Value {
    let mut env = serde_json::Map::new();
    if let Some(e) = engine {
        env.insert("DIRA_ENGINE".into(), json!(e));
    }
    json!({ "version": 1, "argv": [node, resources.join("server/lib/ops/cli.ts")], "env": env })
}

/// 임시 파일에 쓰고 rename한다. 읽는 쪽이 반쯤 쓴 파일을 보지 않는다.
pub fn write_packaged_ops(local: &Path, node: &Path, resources: &Path, engine: Option<&Path>) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(local)?;
    let file = local.join("ops.json");
    let tmp = local.join(format!("ops.json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, format!("{}\n", packaged_ops(node, resources, engine)))?;
    std::fs::rename(&tmp, &file)?;
    Ok(file)
}

// ── MCP cron 줄 (mcp-install.ts) ─────────────────────────────────────────

const MCP_MARK: &str = "mcp/keepalive.sh";

pub fn mcp_cron_line(home: &str, tick: &str, app: &str) -> String {
    format!(r#"* * * * * "{home}/.config/dira/mcp/keepalive.sh" "{tick}" "{app}" >> "{home}/.config/dira/run/mcp.log" 2>&1"#)
}

fn split_lines(tab: &str) -> Vec<&str> {
    if tab.is_empty() { vec![] } else { tab.strip_suffix('\n').unwrap_or(tab).split('\n').collect() }
}

/// crontab 본문 -> 새 본문. 줄이 정확히 하나로 이미 맞으면 `None`. 남의 줄은 바이트 그대로다.
/// ponytail: 주석 줄은 우리 줄로 안 센다. 둘 이상이면 첫 줄만 남기고 나머지를 뺀다.
pub fn mcp_cron_edit(tab: &str, home: &str, tick: &str, app: &str) -> Option<String> {
    let want = mcp_cron_line(home, tick, app);
    let lines = split_lines(tab);
    let is_mine = |l: &str| !l.starts_with('#') && l.contains(MCP_MARK);
    let mine: Vec<_> = lines.iter().filter(|l| is_mine(l)).collect();
    if mine.len() == 1 && **mine[0] == want {
        return None;
    }
    let mut out: Vec<String> = vec![];
    if mine.is_empty() {
        out.extend(lines.iter().map(|l| l.to_string()));
        out.push(want);
    } else {
        let mut placed = false;
        for l in &lines {
            if !is_mine(l) {
                out.push(l.to_string());
            } else if !placed {
                out.push(want.clone());
                placed = true;
            }
        }
    }
    Some(out.join("\n") + "\n")
}

// ── cron 복원 (cron-restore.ts) ──────────────────────────────────────────

/// 지금 crontab + 기록 본문 -> (새 본문 또는 None, 기록을 옮길지). 기록이 있으면 항상 옮긴다.
pub fn restore_cron(tab: &str, record: Option<&str>) -> (Option<String>, bool) {
    let Some(record) = record else { return (None, false) };
    let mut have: std::collections::HashSet<&str> = split_lines(tab).into_iter().collect();
    let mut add = vec![];
    for l in record.split('\n') {
        if l.is_empty() || !have.insert(l) {
            continue;
        }
        add.push(l);
    }
    if add.is_empty() {
        return (None, true);
    }
    let base = if tab.is_empty() || tab.ends_with('\n') { tab.to_string() } else { format!("{tab}\n") };
    (Some(format!("{base}{}\n", add.join("\n"))), true)
}

/// `uninstalled.crontab.restored-20261124T045500Z` (UTC, 초 단위).
pub fn restored_name(unix: u64) -> String {
    let (days, s) = ((unix / 86400) as i64, unix % 86400);
    // 민간 달력 변환(Howard Hinnant)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("uninstalled.crontab.restored-{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z", s / 3600, s % 3600 / 60, s % 60)
}

// ── 셸 PATH (shell-path.ts) ──────────────────────────────────────────────

const SHELL_MARK: &str = ".config/dira/bin";
pub const SHELL_BLOCK: &str = "# >>> dira >>>\nif [ -d \"$HOME/.config/dira/bin\" ]; then case \":$PATH:\" in *\":$HOME/.config/dira/bin:\"*) ;; *) export PATH=\"$HOME/.config/dira/bin:$PATH\" ;; esac; fi\n# <<< dira <<<\n";

/// 설정 파일 끝에 블록을 덧붙이고(이미 `.config/dira/bin`이 있으면 읽기만), 이번 기동 PATH 앞에도 더해 돌려준다.
pub fn install_shell_path(home: &Path, shell: &str, zdotdir: Option<&str>, path: &str) -> std::io::Result<String> {
    let name = Path::new(shell).file_name().and_then(|s| s.to_str()).unwrap_or("");
    let file = match name {
        "zsh" => Some(match zdotdir { Some(z) if !z.is_empty() => PathBuf::from(z), _ => home.to_path_buf() }.join(".zshrc")),
        "bash" => Some(home.join(".bash_profile")),
        _ => None,
    };
    let mut res = Ok(());
    match file {
        None => eprintln!("[dira] 셸 PATH: {}은 자동 설정하지 않습니다", if shell.is_empty() { "(빈 값)" } else { shell }),
        Some(f) => {
            res = (|| {
                let cur = match std::fs::read_to_string(&f) {
                    Ok(s) => s,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
                    Err(e) => return Err(e),
                };
                if !cur.contains(SHELL_MARK) {
                    let mut o = std::fs::OpenOptions::new().append(true).create(true).open(&f)?;
                    let lead = if !cur.is_empty() && !cur.ends_with('\n') { "\n" } else { "" };
                    o.write_all(format!("{lead}{SHELL_BLOCK}").as_bytes())?;
                }
                Ok(())
            })();
        }
    }
    let bin = home.join(SHELL_MARK).to_string_lossy().into_owned();
    let parts: Vec<&str> = path.split(':').collect();
    let out = if parts.contains(&bin.as_str()) {
        path.to_string()
    } else {
        std::iter::once(bin.as_str()).chain(parts.into_iter().filter(|p| !p.is_empty())).collect::<Vec<_>>().join(":")
    };
    res.map(|_| out)
}

// ── 엔진 복사 (main.ts extractEngine) ────────────────────────────────────

/// 번들 `Resources/engine`을 userData로 복사한다. 판정은 `.version` 마커 한 줄(앱 버전)이다.
/// ponytail: 실패하면 로그만 남기고 None(서버가 env 없이 뜬다). 앱 기동 전체를 여기서 죽이지 않는다.
pub fn extract_engine(res: &Path, data: &Path, version: &str) -> Option<PathBuf> {
    let dst = data.join("engine");
    let stamp = dst.join(".version");
    let r = (|| -> std::io::Result<()> {
        if std::fs::read_to_string(&stamp).ok().as_deref() != Some(version) {
            let _ = std::fs::remove_dir_all(&dst);
            let st = Command::new("cp").arg("-R").arg(res.join("engine")).arg(&dst).status()?;
            if !st.success() {
                return Err(std::io::Error::other("cp -R 실패"));
            }
            std::fs::write(&stamp, version)?;
            eprintln!("[dira] 엔진을 꺼냈습니다 -> {} (v{version})", dst.display());
        }
        Ok(())
    })();
    match r {
        Ok(()) => Some(dst),
        Err(e) => {
            eprintln!("[dira] 엔진을 꺼내지 못했습니다: {e}");
            None
        }
    }
}

// ── MCP 감시 설치 (main.ts installMcpKeepalive) ──────────────────────────

fn crontab_read() -> std::io::Result<String> {
    let o = Command::new("crontab").arg("-l").output()?;
    let out = String::from_utf8_lossy(&o.stdout).into_owned();
    if o.status.success() || (out.is_empty() && String::from_utf8_lossy(&o.stderr).to_lowercase().contains("no crontab for")) {
        return Ok(out);
    }
    Err(std::io::Error::other("crontab -l을 읽지 못했습니다")) // 못 읽으면 쓰지 않는다
}

/// 스크립트를 맞추고 crontab에 줄을 하나로 두고 한 번 직접 돌린다. 삭제 정리가 뺀 줄도 되살린다(P570 결정 7).
/// `app`은 앱 번들 경로이고 격리-DMG 실행이면 빈 문자열이다.
pub fn install_mcp_keepalive(home: &Path, res: &Path, tick: &Path, app: &str, path_env: &str) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let dir = home.join(".config/dira/mcp");
    let dst = dir.join("keepalive.sh");
    let body = std::fs::read(res.join("mcp-keepalive.sh"))?;
    if std::fs::read(&dst).ok().as_deref() != Some(&body[..]) {
        std::fs::create_dir_all(&dir)?;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        let tmp = dir.join(format!("keepalive.sh.{}.tmp", std::process::id()));
        std::fs::write(&tmp, &body)?;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))?;
        std::fs::rename(&tmp, &dst)?;
    }
    let mut tab = crontab_read()?;
    let rec_file = home.join(".config/dira/run/uninstalled.crontab");
    let record = std::fs::read_to_string(&rec_file).ok();
    let (restored, archive) = restore_cron(&tab, record.as_deref());
    if let Some(r) = &restored {
        tab = r.clone();
    }
    let h = home.to_string_lossy();
    let next = mcp_cron_edit(&tab, &h, &tick.to_string_lossy(), app).or(restored);
    if let Some(n) = next {
        let mut c = Command::new("crontab").arg("-").stdin(Stdio::piped()).spawn()?;
        c.stdin.take().unwrap().write_all(n.as_bytes())?;
        if !c.wait()?.success() {
            return Err(std::io::Error::other("crontab - 실패"));
        }
    }
    // 쓰기가 성공한 뒤에만 기록을 옮긴다 - 실패하면 다음 기동이 다시 시도한다
    if archive {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        std::fs::rename(&rec_file, rec_file.with_file_name(restored_name(now)))?;
    }
    Command::new(&dst).arg(tick).env("PATH", path_env).stdout(Stdio::null()).stderr(Stdio::null()).status()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dira-setup-{tag}-{}-{:?}", std::process::id(), std::thread::current().id()).replace(['(', ')'], ""));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    // ops-json (2)
    #[test]
    fn ops_json_format_and_no_tmp() {
        let t = tmp("ops").join("nested");
        let f = write_packaged_ops(&t, Path::new("/A.app/Contents/MacOS/node"), Path::new("/A.app/Contents/Resources"), None).unwrap();
        assert_eq!(f, t.join("ops.json"));
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v, json!({"version":1,"argv":["/A.app/Contents/MacOS/node","/A.app/Contents/Resources/server/lib/ops/cli.ts"],"env":{}}));
        assert!(v["env"].get("ELECTRON_RUN_AS_NODE").is_none());
        assert_eq!(std::fs::read_dir(&t).unwrap().count(), 1);
        write_packaged_ops(&t, Path::new("/B"), Path::new("/R"), None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["argv"][0], "/B");
    }

    #[test]
    fn ops_json_engine_env() {
        let t = tmp("ops2");
        let f = write_packaged_ops(&t, Path::new("/A"), Path::new("/R"), Some(Path::new("/U/engine"))).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap();
        assert_eq!(v["env"], json!({"DIRA_ENGINE":"/U/engine"}));
    }

    // mcp-install (4)
    const H: &str = "/Users/a";
    const T: &str = "/e/tick.sh";
    fn other() -> &'static str { "# 메모\n\n*/5 * * * * \"/x/workers/w1.sh\"\n0 3 * * * echo  '남의   줄'\n" }

    #[test]
    fn mcp_adds_line_keeps_others() {
        let want = mcp_cron_line(H, T, "");
        assert_eq!(mcp_cron_edit(other(), H, T, "").unwrap(), format!("{}{want}\n", other()));
        assert_eq!(mcp_cron_edit("", H, T, "").unwrap(), format!("{want}\n"));
    }

    #[test]
    fn mcp_same_is_none_changed_arg_replaces_only_that_line() {
        let want = mcp_cron_line(H, T, "");
        assert_eq!(mcp_cron_edit(&format!("{}{want}\n", other()), H, T, ""), None);
        let old = mcp_cron_line(H, "/old/tick.sh", "");
        assert_eq!(
            mcp_cron_edit(&format!("{}{old}\n9 9 * * * z\n", other()), H, T, "").unwrap(),
            format!("{}{want}\n9 9 * * * z\n", other())
        );
    }

    #[test]
    fn mcp_dedupes_and_ignores_comments() {
        let want = mcp_cron_line(H, T, "");
        let old = mcp_cron_line(H, "/old/tick.sh", "");
        assert_eq!(mcp_cron_edit(&format!("{old}\n{old}\n"), H, T, "").unwrap(), format!("{want}\n"));
        let c = format!("# {old}\n");
        assert_eq!(mcp_cron_edit(&c, H, T, "").unwrap(), format!("{c}{want}\n"));
    }

    #[test]
    fn mcp_second_arg_is_app_path() {
        assert!(mcp_cron_line(H, T, "/Applications/dira.app").contains(r#"keepalive.sh" "/e/tick.sh" "/Applications/dira.app" >>"#));
        assert!(mcp_cron_line(H, T, "").contains(r#"keepalive.sh" "/e/tick.sh" "" >>"#));
        let want = mcp_cron_line(H, T, "");
        let app = mcp_cron_edit(&format!("{}{want}\n", other()), H, T, "/Applications/dira.app").unwrap();
        assert_eq!(app, format!("{}{}\n", other(), mcp_cron_line(H, T, "/Applications/dira.app")));
        assert_eq!(mcp_cron_edit(&app, H, T, "/Applications/dira.app"), None);
    }

    // cron-restore (5)
    const MINE: &str = "# dira-worker \"/w/a.sh\"\n*/5 * * * * \"/w/a.sh\"\n";
    const OTHER: &str = "# 메모\n0 3 * * * echo  '남의   줄'\n";

    #[test]
    fn restore_no_record() {
        assert_eq!(restore_cron(OTHER, None), (None, false));
    }

    #[test]
    fn restore_partial_appends_missing() {
        let (n, a) = restore_cron(&format!("{OTHER}# dira-worker \"/w/a.sh\"\n"), Some(MINE));
        assert_eq!(n.unwrap(), format!("{OTHER}# dira-worker \"/w/a.sh\"\n*/5 * * * * \"/w/a.sh\"\n"));
        assert!(a);
        assert_eq!(restore_cron("", Some(MINE)).0.unwrap(), MINE);
        assert_eq!(restore_cron("x", Some(MINE)).0.unwrap(), format!("x\n{MINE}"));
    }

    #[test]
    fn restore_all_present_still_archives() {
        assert_eq!(restore_cron(&format!("{OTHER}{MINE}"), Some(MINE)), (None, true));
        assert_eq!(restore_cron(OTHER, Some("\n")), (None, true));
    }

    #[test]
    fn restore_dedupes_record() {
        assert_eq!(restore_cron("", Some(&format!("{MINE}{MINE}"))).0.unwrap(), MINE);
    }

    #[test]
    fn restored_name_utc() {
        // 2026-11-24T04:55:00Z
        assert_eq!(restored_name(1795496100), "uninstalled.crontab.restored-20261124T045500Z");
        assert_eq!(restored_name(0), "uninstalled.crontab.restored-19700101T000000Z");
    }

    // shell-path (7)
    fn count(s: &str) -> usize { s.matches(">>> dira >>>").count() }
    const P: &str = "/usr/bin:/bin";

    #[test]
    fn shell_zshrc_created_once() {
        let h = tmp("sp1");
        install_shell_path(&h, "/bin/zsh", None, P).unwrap();
        install_shell_path(&h, "/bin/zsh", None, P).unwrap();
        assert_eq!(count(&std::fs::read_to_string(h.join(".zshrc")).unwrap()), 1);
    }

    #[test]
    fn shell_human_line_untouched() {
        let h = tmp("sp2");
        let own = "export PATH=\"$HOME/.config/dira/bin:$PATH\"\n";
        std::fs::write(h.join(".zshrc"), own).unwrap();
        install_shell_path(&h, "/bin/zsh", None, P).unwrap();
        assert_eq!(std::fs::read_to_string(h.join(".zshrc")).unwrap(), own);
    }

    #[test]
    fn shell_no_trailing_newline() {
        let h = tmp("sp3");
        std::fs::write(h.join(".bash_profile"), "alias a=b").unwrap();
        install_shell_path(&h, "/bin/bash", None, P).unwrap();
        assert!(std::fs::read_to_string(h.join(".bash_profile")).unwrap().starts_with("alias a=b\n# >>> dira >>>\n"));
    }

    #[test]
    fn shell_fish_writes_nothing_but_path() {
        let h = tmp("sp4");
        let p = install_shell_path(&h, "/usr/local/bin/fish", None, P).unwrap();
        assert_eq!(std::fs::read_dir(&h).unwrap().count(), 0);
        assert_eq!(p, format!("{}/.config/dira/bin:/usr/bin:/bin", h.display()));
    }

    #[test]
    fn shell_block_runs_in_zsh() {
        let h = tmp("sp5");
        install_shell_path(&h, "/bin/zsh", None, P).unwrap();
        let run = || {
            let o = Command::new("zsh")
                .args(["-c", &format!("source {0}/.zshrc; source {0}/.zshrc; echo $PATH", h.display())])
                .env_clear().env("HOME", &h).env("PATH", P).output().unwrap();
            String::from_utf8_lossy(&o.stdout).trim().to_string()
        };
        assert_eq!(run(), P);
        std::fs::create_dir_all(h.join(".config/dira/bin")).unwrap();
        assert_eq!(run(), format!("{}/.config/dira/bin:{P}", h.display()));
    }

    #[test]
    fn shell_first_boot_child_path_has_bin() {
        let h = tmp("sp6");
        let p = install_shell_path(&h, "/bin/zsh", None, P).unwrap();
        let o = Command::new("/bin/sh").args(["-c", "echo $PATH"]).env_clear().env("PATH", &p).output().unwrap();
        let out = String::from_utf8_lossy(&o.stdout);
        assert!(out.trim().split(':').any(|s| s == format!("{}/.config/dira/bin", h.display())));
    }

    #[test]
    fn shell_path_not_duplicated_and_zdotdir() {
        let h = tmp("sp7");
        let z = tmp("sp7z");
        let bin = format!("{}/.config/dira/bin", h.display());
        let p = install_shell_path(&h, "/bin/zsh", Some(z.to_str().unwrap()), &format!("{bin}:{P}")).unwrap();
        assert_eq!(p, format!("{bin}:{P}"));
        assert!(z.join(".zshrc").exists() && !h.join(".zshrc").exists());
    }

    // 엔진 복사 (main.ts에 시험이 없던 extractEngine - 마커가 같으면 다시 복사하지 않는다)
    #[test]
    fn engine_copy_and_stamp() {
        let res = tmp("eng-res");
        let data = tmp("eng-data");
        std::fs::create_dir_all(res.join("engine")).unwrap();
        std::fs::write(res.join("engine/tick.sh"), "A").unwrap();
        let d = extract_engine(&res, &data, "1.0").unwrap();
        assert_eq!(std::fs::read_to_string(d.join("tick.sh")).unwrap(), "A");
        std::fs::write(res.join("engine/tick.sh"), "B").unwrap();
        extract_engine(&res, &data, "1.0");
        assert_eq!(std::fs::read_to_string(d.join("tick.sh")).unwrap(), "A"); // 같은 버전이면 그대로
        extract_engine(&res, &data, "1.1");
        assert_eq!(std::fs::read_to_string(d.join("tick.sh")).unwrap(), "B");
        assert!(extract_engine(&tmp("none"), &tmp("eng-data2"), "1").is_none());
    }
}
