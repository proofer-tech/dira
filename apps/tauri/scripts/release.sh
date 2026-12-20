#!/bin/sh
# Tauri .app을 서명 -> 공증 -> 스테이플하고, 업데이터 산출물(.app.tar.gz + .sig)과 latest.json을 만든다 (P619-7, 결정 6).
# 자격: 키체인의 'Developer ID Application' + APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID.
# 업데이터 서명 키는 DIRA_ENV의 TAURI_SIGNING_PRIVATE_KEY(+_PASSWORD)이고, 이 스크립트는 그 환경변수가 이미 들어온 채로 돈다:
#   DIRA_ENV run --keys TAURI_SIGNING_PRIVATE_KEY,TAURI_SIGNING_PRIVATE_KEY_PASSWORD -- ./scripts/release.sh
# 공개 릴리스는 이 스크립트가 내지 않는다(publish.sh가 한다). out/ 에 dmg - .app.tar.gz - latest.json을 만든다.
set -eu
cd "$(dirname "$0")/.."
APP=${1:-src-tauri/target/release/bundle/macos/dira.app}
OUT=out
KC="$HOME/Library/Keychains/login.keychain-db"
[ -n "${GITHUB_ACTIONS:-}" ] && [ -f "${RUNNER_TEMP:-}/build.keychain-db" ] && KC="$RUNNER_TEMP/build.keychain-db"  # CI는 release.yml이 만든 임시 키체인에 인증서가 있다
# GUI 세션이 아닌 셸은 검색목록에 로그인 키체인이 없다(sign-preflight.sh 참고). 키체인을 직접 지정한다.
ID=$(security find-identity -v -p codesigning "$KC" | sed -n 's/.*"\(Developer ID Application[^"]*\)".*/\1/p' | head -1)
[ -n "$ID" ] || { echo "Developer ID Application 인증서를 못 찾았다" >&2; exit 1; }
for v in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  eval "val=\${$v:-}"; [ -n "$val" ] || { echo "$v 가 비어 있다 - 공증을 못 한다" >&2; exit 1; }
done
VER=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$APP/Contents/Info.plist")
ENT=src-tauri/entitlements.mac.plist
echo "서명: $ID ($VER)"
# 안쪽부터 바깥으로 - Mach-O 파일을 모두 서명한 뒤 .app을 서명한다(공증은 안의 바이너리를 전부 본다).
find "$APP" -type f -exec sh -c 'file -b "$1" | grep -q "^Mach-O" && echo "$1"' _ {} \; | while read -r f; do
  codesign --keychain "$KC" -s "$ID" --timestamp --options runtime --entitlements "$ENT" -f "$f"
done
# helper 번들(LSUIElement)은 자기 Info.plist를 봉인해야 하므로 바깥 .app 전에 번들 단위로 한 번 더 서명한다(P637).
H="$APP/Contents/Frameworks/dira Server.app"
[ -d "$H" ] && codesign --keychain "$KC" -s "$ID" --timestamp --options runtime --entitlements "$ENT" -f "$H"
codesign --keychain "$KC" -s "$ID" --timestamp --options runtime --entitlements "$ENT" -f "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

rm -rf "$OUT" && mkdir -p "$OUT"
ditto -c -k --keepParent "$APP" "$OUT/notarize.zip"
# notarytool submit --wait는 Invalid로 끝나도 종료코드 0이라 status 필드를 읽는다(sign-dmg.sh와 같은 이유).
res=$(xcrun notarytool submit "$OUT/notarize.zip" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait --output-format json)
sid=$(printf '%s\n' "$res" | sed -n 's/.*"id" *: *"\([^"]*\)".*/\1/p' | head -1)
st=$(printf '%s\n' "$res" | sed -n 's/.*"status" *: *"\([^"]*\)".*/\1/p' | head -1)
if [ "$st" != "Accepted" ]; then
  xcrun notarytool log "$sid" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" >&2
  echo "공증 실패: $st" >&2; exit 1
fi
xcrun stapler staple "$APP"
rm "$OUT/notarize.zip"
spctl -a -vv "$APP"

# 업데이터 산출물 - 스테이플된 .app을 다시 묶고 minisign으로 서명한다(번들러가 만든 것은 서명 전 .app이라 못 쓴다).
TGZ="$OUT/dira_${VER}_aarch64.app.tar.gz"
tar -czf "$TGZ" -C "$(dirname "$APP")" "$(basename "$APP")"
pnpm exec tauri signer sign "$TGZ" >/dev/null
SIG=$(cat "$TGZ.sig")
# 받는 주소는 릴리스 자산이다. 릴리스를 올릴 때 이 파일을 latest.json으로 같이 올린다.
python3 - "$VER" "$SIG" "$TGZ" <<'PY'
import json, os, sys, datetime
ver, sig, tgz = sys.argv[1:]
url = f"https://github.com/proofer-tech/dira/releases/download/v{ver}/{os.path.basename(tgz)}"
json.dump({"version": ver, "notes": "", "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "platforms": {"darwin-aarch64": {"signature": sig, "url": url}}}, open("out/latest.json", "w"), indent=2)
PY
# 사람에게 건네는 .dmg - 번들러가 만든 dmg는 서명 전 .app을 담으므로 스테이플된 .app으로 다시 만들어 서명, 공증, 스테이플한다.
DMG="$OUT/dira_${VER}_aarch64.dmg"
STG=$(mktemp -d)
cp -R "$APP" "$STG/dira.app" && ln -s /Applications "$STG/Applications"
hdiutil create -quiet -volname dira -srcfolder "$STG" -fs APFS -format UDZO "$DMG"
rm -rf "$STG"
codesign --keychain "$KC" -s "$ID" --timestamp -f "$DMG"
res=$(xcrun notarytool submit "$DMG" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait --output-format json)
st=$(printf '%s\n' "$res" | sed -n 's/.*"status" *: *"\([^"]*\)".*/\1/p' | head -1)
[ "$st" = "Accepted" ] || { echo "dmg 공증 실패: $st" >&2; exit 1; }
xcrun stapler staple "$DMG"
spctl -a -t open --context context:primary-signature "$DMG"

ls -la "$OUT"
