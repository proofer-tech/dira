fn main() {
    // 원격(127.0.0.1) 출처가 부를 수 있는 앱 명령은 여기 넷뿐이다. capabilities/default.json이 `allow-*`로 연다.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["pick_path", "save_layout", "update_action", "close_tab_result"]),
    ))
    .expect("tauri build 실패");
}
