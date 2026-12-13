## dira 데스크톱 앱이 새 앱으로 바뀝니다

이 버전부터 dira 데스크톱 앱은 Electron 대신 Tauri로 만듭니다. 화면과 기능은 그대로입니다. 앱 크기는
359MB에서 229MB로 줄었습니다.

### 예전 앱을 쓰고 있다면 한 번은 직접 설치하세요

예전 앱의 자동 업데이트는 새 앱으로 이어지지 않습니다. 예전 앱의 마지막 버전은 켤 때 `dira 새 앱`
알림을 한 번 띄우고, 누르면 이 페이지가 열립니다.

1. 메뉴 막대의 dira 아이콘에서 `종료`를 눌러 예전 앱을 끕니다.
2. 아래 자산에서 `dira_<버전>_aarch64.dmg`를 받아 열고, `dira.app`을 `응용 프로그램`으로 끌어다
   놓습니다. 같은 이름의 항목이 있다고 물으면 `대치`를 누릅니다.
3. `dira.app`을 엽니다.

설정과 데이터는 옮길 필요가 없습니다. 새 앱은 `~/Library/Application Support/dira`와 `~/.config/dira`를
예전 앱과 같은 형식으로 씁니다. 등록한 프로젝트, 창 배치, 프로젝트 환경변수, 워커의 cron 등록이 그대로
이어집니다. 이번에 한 번 설치하면 그다음 업데이트는 다시 앱이 스스로 받습니다.

### 키체인 창이 한 번 뜹니다

예전 앱에 프로젝트 환경변수를 저장해 두었다면, 새 앱이 그 값을 처음 읽을 때 macOS가 키체인 접근을
묻습니다. 창에는 `security`와 `dira Safe Storage`라는 이름이 보입니다. 새 앱이 예전 앱이 만든 키체인
항목을 macOS의 `security` 명령으로 읽기 때문에 뜨는 창입니다. 맥 로그인 암호를 넣고 `항상 허용`을
누르면 다시 묻지 않습니다.

자세한 내용은 매뉴얼 [설치](https://dira.im/docs/install#예전-앱에서-넘어오기)에 있습니다.

---

## The dira desktop app is now a new app

Starting with this version, the dira desktop app is built with Tauri instead of Electron. The
screens and features are the same. The app shrank from 359 MB to 229 MB.

### If you use the old app, install this one by hand once

The old app's auto-update does not carry over to the new app. The last version of the old app
shows a `dira 새 앱` notification once when it starts, and clicking it opens this page.

1. Quit the old app: click the dira icon in the menu bar and choose `종료`.
2. Download `dira_<version>_aarch64.dmg` from the assets below, open it, and drag `dira.app`
   into `Applications`. When Finder says an item with the same name exists, choose `Replace`.
3. Open `dira.app`.

Your settings and data stay where they are. The new app reads and writes
`~/Library/Application Support/dira` and `~/.config/dira` in the same format as the old app, so
your registered projects, window layout, project environment variables, and worker cron entries
carry over. After this one install, the app fetches updates on its own again.

### A keychain prompt appears once

If you saved project environment variables in the old app, macOS asks for keychain access the
first time the new app reads them. The prompt names `security` and `dira Safe Storage`. It appears
because the new app reads the keychain item the old app created, using the `security` command that
ships with macOS. Enter your Mac login password and choose `Always Allow`; it will not ask again.

The manual has the details: [Install](https://dira.im/en/docs/install#moving-from-the-old-app).
