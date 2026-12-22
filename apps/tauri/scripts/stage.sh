#!/bin/sh
# Tauri 번들에 실을 것을 stage/에 모은다(Resources/가 된다) + node 24 sidecar를 받는다.
# Electron 시절 build 스크립트와 extraResources 목록을 옮긴 것이다(P619 결정 3, 8).
set -eu
cd "$(dirname "$0")/.."
T=../teams
NODE_VER=v24.24.0
case "$(uname -m)" in arm64) ARCH=arm64; TRIPLE=aarch64-apple-darwin;; *) ARCH=x64; TRIPLE=x86_64-apple-darwin;; esac

rm -rf stage && mkdir -p stage/engine stage/lib src-tauri/binaries .cache web

# 1. 서버: next standalone + 정적 파일 
git log -1 --format=%ct > stage/engine/source-time
( cd $T && pnpm build && rm -rf .next/standalone/.next/static .next/standalone/public \
  && cp -R .next/static .next/standalone/.next/static \
  && { [ -d public ] && cp -R public .next/standalone/public || true; } \
  && find .next/standalone -type l ! -exec test -e {} \; -print -delete )
cp -R $T/.next/standalone stage/server
# P639: Tauri resources 복사는 심링크를 싣지 않는다(.next/node_modules/shiki-<해시> 등). 전부 실제 파일로 바꾼다. 복사한 디렉터리 안 심링크는 다음 회차에서 푼다
for _ in 1 2 3 4 5; do
  L=$(find stage/server -type l)
  [ -n "$L" ] || break
  echo "$L" | while IFS= read -r l; do
    t=$(mktemp -d "${l%/*}/.deref.XXXXXX") && cp -RL "$l" "$t/x" && rm "$l" && mv "$t/x" "$l" && rmdir "$t"
  done
done
[ "$(find stage/server -type l | wc -l)" -eq 0 ] || { echo "stage/server에 심링크가 남았다" >&2; find stage/server -type l >&2; exit 1; }
rm -rf stage/server/lib && mkdir stage/server/lib && ( cd $T/lib && find . -type f ! -name '*.test.ts' | cpio -pdm ../../tauri/stage/server/lib 2>/dev/null )
cp $T/lib/error-report.ts stage/lib/error-report.ts
cp $T/public/boot-shell.html stage/boot-shell.html
cp scripts/mcp-keepalive.sh stage/mcp-keepalive.sh

# 2. 엔진 
R=../..
for f in tick.sh tickets.py dispatch.py migrate.py dira_env.py dira_apm.py apm-version mcp_server.py mcp_tools.py \
  graph.py learn.py plan_gate.py slim.py session_digest.py remote.py ontology_read.py notify.py a2a.py tunnel.py agy-gui.sh worker.sh.example; do
  cp $R/$f stage/engine/$f
done
cp -R $R/migrations $R/packages $R/templates stage/engine/

# 3. 부팅 셸은 웹 자산으로도 둔다(창이 tauri://에서 처음 연다)
cp stage/boot-shell.html web/boot-shell.html
cp stage/boot-shell.html web/index.html

# 4. node sidecar (externalBin은 -<triple> 접미사를 요구한다)
TGZ=.cache/node-$NODE_VER-darwin-$ARCH.tar.gz
if [ ! -f "$TGZ" ]; then
  curl -sfL -o "$TGZ" https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-darwin-$ARCH.tar.gz
  curl -sfL https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt | grep "node-$NODE_VER-darwin-$ARCH.tar.gz" | ( cd .cache && shasum -a 256 -c - ) \
    || { rm -f "$TGZ"; echo "node 체크섬 불일치" >&2; exit 1; }
fi
tar xzf "$TGZ" -C .cache "node-$NODE_VER-darwin-$ARCH/bin/node"
rm -f "src-tauri/binaries/node-$TRIPLE" src-tauri/binaries/server-node  # node가 읽기 전용(555)이라 덮어쓰려면 지운다
cp ".cache/node-$NODE_VER-darwin-$ARCH/bin/node" "src-tauri/binaries/node-$TRIPLE"
# P637: Dock 타일을 막으려고 LSUIElement helper 번들(Frameworks/dira Server.app) 안에도 같은 node를 둔다(tauri.conf.json bundle.macOS.files)
cp ".cache/node-$NODE_VER-darwin-$ARCH/bin/node" src-tauri/binaries/server-node

# 5. GA4 자격값(§0-11). 레포에 없고 릴리스 환경변수로만 들어온다. 없으면 통계를 안 보내는 앱으로 간다(정상).
if [ -n "${GA_MEASUREMENT_ID:-}" ] && [ -n "${GA_API_SECRET:-}" ]; then
  node -e 'require("fs").writeFileSync("stage/ga.json", JSON.stringify({GA_MEASUREMENT_ID: process.env.GA_MEASUREMENT_ID, GA_API_SECRET: process.env.GA_API_SECRET}))'
fi
