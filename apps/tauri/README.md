# apps/tauri - dira 데스크톱 셸 (Tauri 2)

`apps/teams`를 담는 껍데기. 안에 든 것은 지금 그대로의 GUI다 - 화면은 여기서 만들지 않는다.
스펙은 `../../docs/DESIGN.md` §데스크톱 앱과 §P619(Electron에서 Tauri로 옮긴 경위와 결정)가 단일 출처다.
Electron `apps/desktop`은 P619-9에서 걷었다. 마지막 Electron 릴리스(전환 다리)는 `e4d207c5` 이후 태그다.

```
Tauri(Rust) ──spawn──> node sidecar server.js   (Next standalone, 127.0.0.1:<빈 포트>)
     |
     +- 창이 그 주소를 연다. 빨간 버튼은 숨기기다
     +- 트레이 - 독 배지 - 알림 - 업데이터 - 환경변수 저장소 - 엔진 복사 - cron 복원
```

## 실행

```sh
pnpm install     # 처음 한 번. Rust 도구 사슬(rustup)이 있어야 한다
pnpm dev         # stage.sh(teams 빌드 + 엔진 모으기 + node sidecar) 뒤 tauri dev
pnpm dist        # stage + tauri build + 번들 점검(test_fixed_engine.py --bundle --app)
pnpm test        # cargo test + 스크립트 시험(mcp-keepalive, pkg-tags)
```

## 받는 맥에서 사람이 눌러야 하는 것 — `앱 관리` 승인 (`0f2c9453`·`79d9b659`·`ea4aded5`)

**`새로 만들기`가 crontab에 워커 한 줄을 쓸 때 macOS가 창을 띄운다.** 그 대답을 받기 전까지
등록은 멈춰 있다. 받는 맥의 **등록은 매번 이 창을 지난다**(`.dmg`를 건넨 사람도, 앱을
`/Applications`에 옮긴 뒤에도, 공증된 빌드에서도 마찬가지다 — 아래 실측).

> **‘dira’에서 사용자의 컴퓨터를 관리하려고 합니다.**
> 관리 범위에는 네트워크 연결, 시스템 설정 및 암호 변경이 포함될 수 있습니다.
> `[허용 안 함]`  `[허용]`

| 누른 것 | 화면 |
|---|---|
| **`허용`** | 누른 그 시도가 **그대로 이어져** `crontab에 등록됨`으로 끝난다(실측: 창이 뜬 지 104초 뒤에 눌렀는데 그 시도가 성공했다) |
| `허용 안 함` | 기다리지 않고 바로 실패한다. 사유(`앱 관리` 권한 없음)와 셸에 붙여 넣을 등록 명령이 그 자리에 뜬다 |
| 아무것도 안 누름 | 3분까지 기다렸다가 등록만 실패로 끝난다(큐·워커 파일은 만들어진 채로 남는다) |

미리 켜거나 되돌리는 자리는 **시스템 설정 → 개인정보 보호 및 보안 → 앱 관리**다.

**승인은 다음 등록까지 안 남는다. 워커를 만들 때마다 누른다.** 빌드 탓이 아니다 —
공증·스테이플된 `.app`(`spctl: accepted / Notarized Developer ID`)으로 `새로 만들기`를
연속 2회 해 봤더니 **두 번 다 창이 떴다**(`ea4aded5`):

```
22:59:34.954  AUTHREQ_PROMPTING  msgID=38700.165           ← 1회차
22:59:36.596  AUTHREQ_RESULT     authValue=2 (허용)        → crontab REPLACE 성공
23:01:41.536  Handling access request … Auth Right: Unknown (None)   ← 2회차, 2분 뒤
23:01:41.541  AUTHREQ_PROMPTING  msgID=38700.177           → 창이 또 떴다
```

2회차가 `Unknown (None)`이라는 건 tccd에 1회차 승인이 **남아 있지 않다**는 뜻이다.
(`DB Action:None`은 허용으로 끝난 줄에도 똑같이 붙는다 — "DB에 안 썼다"의 근거가 못 된다.)

성가심이지 실패는 아니다 — 상한이 사람의 클릭 뒤에 있어 `허용`만 누르면 그 시도가 끝까지 간다.
`허용`을 눌러도 다음 워커에서 또 뜬다고 미리 알려 두는 편이 낫다.

- 승인은 **앱(책임 프로세스)별**이다. `pnpm dev`로 띄우면 그 창은 앱이 아니라
  **터미널** 앞으로 뜬다(이미 승인해 둔 터미널이면 안 뜬다).
- **읽기는 승인이 필요 없다.** 보드가 5초마다 도는 `crontab -l`은 창 없이 통과한다 —
  승인 전에도 워커 목록·상태는 정상으로 보인다. 갈리는 것은 쓰기(등록·중단·삭제) 하나다.
- 상한과 문구는 `../teams/lib/workers.ts`의 `CRONTAB_WRITE_TIMEOUT`에 있다(3분).
  근거는 `../../docs/DESIGN.md` §제약 4.

## 릴리스

자동 업데이트 채널은 공개 GitHub 레포 `proofer-tech/dira`의 Releases다. 업데이터는
`releases/latest/download/latest.json`을 보고, 앱은 minisign 서명을 확인한 뒤 `.app.tar.gz`를 설치한다.

| 어디 | 명령 | 필요한 것 |
|---|---|---|
| 사람 맥 | `pnpm release <patch\|minor\|major>` | 로그인 키체인의 Developer ID 인증서, `APPLE_ID` `APPLE_APP_SPECIFIC_PASSWORD` `APPLE_TEAM_ID`, `GH_TOKEN`(또는 `gh` 로그인), `TAURI_SIGNING_PRIVATE_KEY`(+`_PASSWORD`) |
| CI | `master` 커밋마다 `release.yml`이 `patch`로 돈다 | 레포 시크릿 7개: `MACOS_CERT_P12` `MACOS_CERT_PASSWORD` `APPLE_ID` `APPLE_APP_SPECIFIC_PASSWORD` `APPLE_TEAM_ID` `TAURI_SIGNING_PRIVATE_KEY` `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |

`scripts/publish.sh`가 선행 확인, bump(`package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`), 커밋과 태그,
`pnpm dist`, `scripts/release.sh`(서명, 공증, 스테이플, dmg, 업데이터 산출물, `latest.json`), 자산 검사,
`git push --atomic`, `gh release create`까지 한다. 하나라도 비어 있으면 **bump 전에** 멈추고 이름을 찍는다.
버전 정본은 `package.json`이다. **사람만 공개 모드로 돌린다**(원격 push).

**초안 모드**: `pnpm release patch --draft`는 커밋, 태그, push 없이 굽고 서명해서 GitHub 초안 릴리스에
`dira_<버전>_aarch64.dmg`, `dira_<버전>_aarch64.app.tar.gz`, `latest.json`을 올린다. 초안은 `latest`가 아니라
업데이터가 못 본다. 지우려면 `gh release delete v<버전> --yes`. 서명은 GUI 로그인 세션이 필요하다
(에이전트 셸은 `errSecInternalComponent`로 죽으니 `open -a Terminal <스크립트>`).

**전환 다리**: `publish.sh`는 `e4d207c5`(Electron 앱의 Tauri 내려받기 알림을 켠 커밋)를 담은 `v*` 태그가 없으면
공개 모드에서 멈춘다. 그 커밋만 먼저 origin에 올려 마지막 Electron 릴리스를 낸 뒤 나머지를 올린다.

`GITHUB_TOKEN`은 CI에서 그대로 쓴다(PAT로 바꾸면 릴리스가 릴리스를 불러 무한 루프가 된다).

## 자식 서버에 넘기는 env

`main.rs`의 서버 기동 한 곳이 전부다. `PATH`(로그인 셸이 답한 값. Finder에서 띄운 `.app`에는 PATH가 없다),
`DIRA_ENGINE`(번들 엔진을 데이터 폴더로 꺼낸 경로), `DIRA_APP_VERSION`(유무가 곧 셸 판정이다. `shellParams()`),
`GA_MEASUREMENT_ID` `GA_API_SECRET`(`Resources/ga.json`이 있을 때만).

**`ga.json`은 레포에 없다.** 릴리스 환경변수 `GA_MEASUREMENT_ID` `GA_API_SECRET`이 있으면 `stage.sh`가
`stage/ga.json`으로 떨어뜨려 번들에 싣는다. 없으면 통계를 안 보낸다(`pnpm dev`와 손으로 구운 `.app`의 정상 상태).

## 번들 점검

`python3 ../../test_fixed_engine.py --bundle`은 `tick.sh`가 부르는 엔진 파일이 전부 `stage.sh` 목록에 있는지,
`--app <dira.app>`을 주면 빌드된 `.app`의 `Resources/engine/`에 실제로 있는지 본다. `pnpm dist`가 앞뒤로 건다.
