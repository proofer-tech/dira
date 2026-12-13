// P619 결정 6 - Electron 마지막 릴리스가 Tauri 앱 내려받기 링크를 한 번 알린다.
// 판정은 순수 함수라 electron 없이 시험한다. 알림 표시와 표식 파일 쓰기는 main.ts가 한다.
// ponytail: 링크는 릴리스 목록 페이지다. Tauri 릴리스가 나가면 dmg 직링크로 좁힌다.
export const TAURI_DOWNLOAD_URL = "https://github.com/proofer-tech/dira/releases/latest";

export const TAURI_NOTICE_TEXT = "dira가 새 앱으로 바뀝니다. 내려받아 설치하면 설정과 데이터는 그대로 이어집니다.";

/** ponytail: Tauri 릴리스가 나가기 전에 링크를 띄우면 안 된다. P619-9가 true로 바꿨다(마지막 Electron 릴리스). */
export const TAURI_NOTICE_ENABLED = true;

/** 표식 파일이 없을 때만, 패키징된 앱에서만 알린다. 한 번 알리면 표식을 남겨 다시 안 띄운다. */
export function tauriNoticeDue(packaged: boolean, markerExists: boolean): boolean {
  return TAURI_NOTICE_ENABLED && packaged && !markerExists;
}
