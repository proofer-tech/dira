#!/bin/sh
# pnpm release <patch|minor|major> [--draft] - bump, 태그, 굽기, 서명, 업로드 한 방 (DESIGN.md §릴리스 R4, P619-9).
#
# 순서가 계약이다: **선행 확인이 bump보다 앞이다.** 준비물이 없는데 버전만 올라가면 자산 없는 태그가 남는다.
# 부르는 자리가 둘이고 스크립트는 하나다: 사람 맥, 그리고 master 커밋마다 .github/workflows/release.yml(macOS 러너).
# 세션은 이걸 공개 모드로 스스로 돌리지 않는다(원격 push가 이 레포에서 사람 몫이다).
#
# --draft: bump 커밋 - 태그 - push를 건너뛰고(버전 파일만 임시로 올린다) GitHub **초안** 릴리스에 자산을 올린다.
#          초안은 /releases/latest가 아니라 업데이터가 못 본다. 끝나면 버전 파일을 되돌린다.
# DRAFT_VERSION=<x.y.z>로 초안 번호를 바꿀 수 있다(스크립트 시험용).
# 올리는 자산: dira_<버전>_aarch64.dmg, dira_<버전>_aarch64.app.tar.gz, latest.json (이름에 그 버전이 든다).
set -u

bump=""; draft=""
for a in "$@"; do
  case "$a" in
    patch|minor|major) bump="$a" ;;
    --draft) draft=1 ;;
    *) bump="" ; break ;;
  esac
done
[ -n "$bump" ] || { echo "사용법: pnpm release <patch|minor|major> [--draft]" >&2; exit 1; }

cd "$(dirname "$0")/.." || exit 1
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"  # 파일이 없을 때 .이 sh를 끝내므로 || true로는 못 막는다(러너 실측)
root=$(git rev-parse --show-toplevel) || { echo "git 저장소 루트를 못 찾는다." >&2; exit 1; }
here=$(pwd)

# 전환 다리(P619 결정 6)를 낸 커밋. 이 커밋을 담은 태그가 있어야 Tauri 첫 릴리스가 나간다 - 마지막 Electron 릴리스가
# 먼저 나가서 Electron 사용자가 내려받기 알림을 받은 뒤라는 뜻이다.
BRIDGE_COMMIT=e4d207c5

missing=""
add() { missing="$missing
  - $1"; }

# 1. 선행 확인. 하나라도 없으면 여기서 멈춘다 - bump는 이 뒤에 있다.
if [ -z "$draft" ]; then
  [ -z "$(git status --porcelain)" ] || add "워킹 트리가 깨끗하지 않다 - 커밋하거나 되돌린 뒤에 친다."
  branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')
  [ "$branch" = master ] || add "브랜치가 master가 아니다 (지금 $branch)."
  git tag --contains "$BRIDGE_COMMIT" 2>/dev/null | grep -q '^v' \
    || add "마지막 Electron 릴리스가 아직 안 나갔다 - $BRIDGE_COMMIT을 담은 v* 태그가 없다. 그 커밋만 먼저 origin에 올려 Electron 릴리스를 낸 뒤 푼다."
fi

pf=$(./scripts/sign-preflight.sh 2>&1)
case "$pf" in
  *건너뜀*) add "서명, 공증 준비물이 없다 - 서명 안 된 자산은 릴리스하지 않는다:
$(printf '%s\n' "$pf" | sed 's/^/      /')" ;;
esac

[ -n "${GH_TOKEN:-}${GITHUB_ACTIONS:-}" ] || gh auth status >/dev/null 2>&1 || add "GH_TOKEN이 비어 있고 gh도 로그인돼 있지 않다 - GitHub Releases에 올릴 수 없다."
command -v gh >/dev/null 2>&1 || add "gh가 없다 (brew install gh)."
command -v cargo >/dev/null 2>&1 || add "cargo가 없다 - rustup으로 Rust 도구 사슬을 설치한다."
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || add "TAURI_SIGNING_PRIVATE_KEY가 비어 있다 - 업데이터 서명을 못 한다 (DIRA_ENV run --keys TAURI_SIGNING_PRIVATE_KEY,TAURI_SIGNING_PRIVATE_KEY_PASSWORD -- ...)."

if [ -n "$missing" ]; then
  echo "릴리스를 멈춘다. 없는 것:$missing" >&2
  exit 1
fi

# 2. 버전. 정본은 apps/tauri/package.json 하나고 tauri.conf.json - Cargo.toml - Cargo.lock이 따라간다.
set_version() {
  v="$1"
  sed -i.bak "s/^  \"version\": \".*\",/  \"version\": \"$v\",/" package.json
  sed -i.bak "s/^  \"version\": \".*\",/  \"version\": \"$v\",/" src-tauri/tauri.conf.json
  awk -v v="$v" '/^version = /&&!d{$0="version = \"" v "\""; d=1} {print}' src-tauri/Cargo.toml > src-tauri/Cargo.toml.new && mv src-tauri/Cargo.toml.new src-tauri/Cargo.toml
  awk -v v="$v" '$0=="name = \"dira\""{f=1} f&&/^version = /{$0="version = \"" v "\""; f=0} {print}' src-tauri/Cargo.lock > src-tauri/Cargo.lock.new \
    && mv src-tauri/Cargo.lock.new src-tauri/Cargo.lock
  rm -f package.json.bak src-tauri/tauri.conf.json.bak
}
cur=$(node -p "require('./package.json').version")
ver=$(printf '%s' "$cur" | awk -F. -v b="$bump" -v OFS=. '{ if (b=="major") {$1++; $2=0; $3=0} else if (b=="minor") {$2++; $3=0} else {$3++}; print }')
# 이미 나간 버전과 겹치지 않게 올린다(초안 모드는 밖에서 본 최신을 기준으로 한다).
while git rev-parse -q --verify "refs/tags/v$ver" >/dev/null; do
  ver=$(printf '%s' "$ver" | awk -F. -v OFS=. '{$NF=$NF+1; print}')
done

if [ -z "$draft" ]; then
  # 패키지 태그(P520 결정 2)도 같은 커밋 - 같은 push에 실린다.
  pkg_tags=$(cd "$root" && sh "$here/scripts/pkg-tags.sh") || { echo "pkg-tags.sh가 실패했다 (rc=$?)." >&2; exit 1; }
  set_version "$ver"
  git commit -m "release v$ver" package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock "$root/packages" >&2 || { echo "bump 커밋이 실패했다(바꾼 파일이 없으면 -q가 이걸 숨겼다)." >&2; git status --short >&2; exit 1; }
  for tg in $pkg_tags; do git tag -a "$tg" -m "release $tg" || { echo "태그 $tg를 못 단다." >&2; exit 1; }; done
  # -a가 없으면 lightweight라 --follow-tags가 안 민다.
  git tag -a "v$ver" -m "release v$ver" || { echo "태그 v$ver를 못 단다." >&2; exit 1; }
else
  ver="${DRAFT_VERSION:-$ver}"   # 시험용: 진짜 릴리스 번호와 안 겹치는 값을 줄 수 있다
  set_version "$ver"
  trap 'git checkout -q -- package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock' EXIT
fi

# 3. 굽고 서명한다. 공증 실패 중 Apple 라이선스 동의 만료는 재시도로 안 풀리므로 바로 멈추고, 그 밖은 한 번 더 굽는다.
rm -rf out
pnpm install --frozen-lockfile >/dev/null 2>&1 || pnpm install >/dev/null || exit 1
log=$(mktemp); ok=""; tries=0
while [ "$tries" -lt 2 ]; do
  tries=$((tries + 1))
  if { pnpm run dist && ./scripts/release.sh; } >"$log" 2>&1; then ok=1; break; fi
  cat "$log"
  if grep -q "A required agreement is missing or has expired" "$log"; then
    echo "공증 실패 - Apple Developer 라이선스 동의가 만료됐다. https://developer.apple.com/account 에서 사람이 동의해야 풀린다." >&2
    rm -f "$log"; exit 1
  fi
  [ "$tries" -lt 2 ] && echo "굽기 실패 - 한 번 더 굽는다 ($tries/2)." >&2
done
rm -f "$log"
[ -n "$ok" ] || { echo "두 번 다 실패했다 - 위 로그가 원인이다." >&2; exit 1; }

# 4. 올리기 전에 자산 셋이 이 버전 이름으로 있는지 본다 - out/이 옛 산출물을 쥐면 옛 버전이 새 태그에 올라간다(실측 v1.2.0).
dmg="out/dira_${ver}_aarch64.dmg"; tgz="out/dira_${ver}_aarch64.app.tar.gz"; latest=out/latest.json
[ -f "$dmg" ] || add "$dmg - 사람이 건네는 첫 설치본."
[ -f "$tgz" ] || add "$tgz - 업데이터가 받는 자산."
[ -f "$latest" ] || add "$latest - 이게 없으면 앱이 새 버전을 못 찾는다(조용히)."
[ -z "$missing" ] && { grep -q "\"version\": \"$ver\"" "$latest" || add "$latest의 version이 $ver이 아니다."; }
spctl -a -t open --context context:primary-signature "$dmg" >/dev/null 2>&1 || add "$dmg가 Gatekeeper에 막힌다 - 공증, 스테이플이 안 됐다."
if [ -n "$missing" ]; then
  echo "v$ver를 굽긴 했는데 올릴 자산이 모자란다. 없는 것:$missing" >&2
  exit 1
fi

# 5. 초안이면 여기서 초안 릴리스만 만든다. 공개 모드는 --atomic으로 master와 태그를 한 묶음으로 민다(자산 없는 태그 방지).
if [ -n "$draft" ]; then
  gh release create "v$ver" "$dmg" "$tgz" "$latest" --title "v$ver" --draft --target master --notes "초안 - 릴리스 스크립트 검증" || exit 1
  echo "v$ver 초안 릴리스 완료 - .dmg, .app.tar.gz, latest.json이 올라갔다."
  exit 0
fi
if ! git push --atomic origin master --follow-tags; then
  if [ -n "${GITHUB_ACTIONS:-}" ] && git fetch -q origin master && ! git merge-base --is-ancestor FETCH_HEAD HEAD; then
    echo "::warning::v$ver는 올리지 않았다 - 굽는 동안 master가 움직였다. 그 커밋의 release 회차가 다시 굽는다."
    exit 0
  fi
  exit 1
fi
# 전환 노트 판정: 이미 공개된(초안 아닌) 릴리스에 Tauri 자산 latest.json이 있으면 Tauri 첫 릴리스가 아니다.
# Electron 릴리스는 latest-mac.yml만 올렸으므로 latest.json은 Tauri에만 있다. 첫 릴리스에만 노트를 맨 앞에 붙인다.
# 조회가 실패하면 빈 목록으로 보여 노트가 붙는다(빠지는 것보다 한 번 더 붙는 쪽이 싸다).
# ponytail: 시험용 TAURI_ASSET_NAMES로 조회를 대신할 수 있다. 릴리스가 수백 개가 되면 --paginate 비용을 본다.
note_args="--generate-notes"
names="${TAURI_ASSET_NAMES-$(gh api 'repos/{owner}/{repo}/releases' --paginate -q '.[] | select(.draft | not) | .assets[].name' 2>/dev/null)}"
if ! printf '%s\n' "$names" | grep -qx 'latest.json'; then
  note_args="--notes-file $here/release-notes/tauri-transition.md --generate-notes"
  echo "Tauri 첫 공개 릴리스 - 전환 노트를 본문 앞에 붙인다."
fi
if [ -n "${PUBLISH_NOTES_DRYRUN:-}" ]; then echo "gh release create ... $note_args"; exit 0; fi
# shellcheck disable=SC2086
gh release create "v$ver" "$dmg" "$tgz" "$latest" --title "v$ver" $note_args || exit 1
echo "v$ver 릴리스 완료 - GitHub Releases에 .dmg, .app.tar.gz, latest.json이 올라갔다."
