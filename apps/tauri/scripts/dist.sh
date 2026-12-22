#!/bin/sh
# .app과 .dmg를 만들고 번들 점검을 건다(P619 결정 8). 하나라도 없으면 실패한다.
set -eu
cd "$(dirname "$0")/.."
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"  # 없는 파일을 .으로 읽으면 sh가 끝난다(러너 실측)
python3 ../../test_fixed_engine.py --bundle
./scripts/stage.sh
# 서명 키가 없으면 updater 산출물(.tar.gz.sig)만 건너뛴다. 키는 DIRA_ENV run --keys TAURI_SIGNING_PRIVATE_KEY,TAURI_SIGNING_PRIVATE_KEY_PASSWORD -- ./scripts/dist.sh
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  pnpm exec tauri build
else
  echo "TAURI_SIGNING_PRIVATE_KEY 없음 - updater 서명을 건너뛴다(릴리스는 release.sh)" >&2
  pnpm exec tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
fi
APP=src-tauri/target/release/bundle/macos/dira.app
python3 ../../test_fixed_engine.py --bundle --app "$APP"
RES=$APP/Contents/Resources
need() { test -e "$1" || { echo "번들에 $2가 없다 - scripts/stage.sh를 확인하라" >&2; exit 1; }; }
need "$APP/Contents/MacOS/node" "node sidecar"
H="$APP/Contents/Frameworks/dira Server.app"
need "$H/Contents/MacOS/node" "helper node(Frameworks/dira Server.app)"
[ "$(/usr/libexec/PlistBuddy -c 'Print :LSUIElement' "$H/Contents/Info.plist")" = true ] || { echo "helper Info.plist에 LSUIElement=true가 없다" >&2; exit 1; }
need "$RES/server/node_modules/next" "server/node_modules/next"
need "$RES/server/lib/ops/cli.ts" "server/lib/ops/cli.ts"
test -s "$RES/engine/source-time" || { echo "번들에 engine/source-time이 없다" >&2; exit 1; }
for f in dispatch.py migrate.py migrations/0001_migrations_readme.py dira_apm.py apm-version packages/dira-protocols/CORE.md \
  tick.sh tickets.py dira_env.py mcp_server.py mcp_tools.py graph.py learn.py plan_gate.py slim.py session_digest.py \
  remote.py ontology_read.py tunnel.py agy-gui.sh worker.sh.example templates; do
  need "$RES/engine/$f" "engine/$f"
done
need "$RES/boot-shell.html" "boot-shell.html"
# P639: .next/node_modules(Turbopack 외부 모듈)가 stage와 같고, 번들 node로 서버를 띄우면 /docs/가 200이다
[ "$(ls -A "$RES/server/.next/node_modules" 2>/dev/null)" = "$(ls -A stage/server/.next/node_modules)" ] || { echo "번들 server/.next/node_modules가 stage와 다르다" >&2; exit 1; }
SP=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
( cd "$RES/server" && PORT=$SP HOSTNAME=127.0.0.1 exec "$OLDPWD/$APP/Contents/MacOS/node" server.js >/dev/null 2>&1 ) &
SPID=$!
CODE=000; i=0
while [ $i -lt 30 ] && [ "$CODE" != 200 ]; do sleep 1; i=$((i+1)); CODE=$(curl -s -o /dev/null -w %{http_code} "http://127.0.0.1:$SP/docs/" || true); done
kill $SPID 2>/dev/null || true
[ "$CODE" = 200 ] || { echo "번들 서버 /docs/가 200이 아니다($CODE)" >&2; exit 1; }
echo "번들 점검: /docs/ 200, .next/node_modules 일치"
du -sh "$APP" src-tauri/target/release/bundle/dmg/*.dmg
