#!/bin/bash
# dira 엔진 MCP 감시 (docs/DESIGN.md P480 값 표) - cron이 매분 부른다. 인자: <엔진>/tick.sh [<앱 번들>]
#   살아 있음: mcp.json의 pid가 mcp_server.py고 engine_mtime이 엔진 파일 mtime 최댓값 이상이면 아무것도 안 쓴다(아니면 SIGTERM 뒤 다시 띄운다, P613)
#   띄우기:    서버를 떼어 띄우고 첫 줄 {"url"}을 받아 mcp.json(0600)을 쓴다
#   제거:      엔진이 없거나(즉시) 앱이 10분째 없으면(P570, 둘째 인자가 비면 판정 안 함) 서버-crontab 줄들-sweep 데몬-mcp/를 치운다
#              (첫째 인자가 비면 아무것도 안 뺀다). 뺀 줄은 run/uninstalled.crontab에 남긴다
#   터널:      tunnel/mcp.json - tunnel/app.json(외부 접속 켬 표시, P584 - P585)이 있을 때만 tunnel.py mcp - app을 같은 방식으로 살린다(락 run/tunnel.lock)
# ponytail: 포트 점검 없이 47823을 먼저 띄워 보고 서버가 못 묶으면 0(빈 포트)으로 다시 띄운다.

engine=${1:-}
app=${2:-}
[ -n "$engine" ] || exit 0

local_dir=$HOME/.config/dira
run=$local_dir/run
json=$run/mcp.json
mdir=$local_dir/mcp
lock=$run/mcp.lock

pid_alive() { # mcp.json의 pid가 살아 있고 명령줄에 mcp_server.py가 있다
  local p
  p=$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$json" 2>/dev/null | head -1)
  [ -n "$p" ] && ps -p "$p" -o command= 2>/dev/null | grep -q 'mcp_server\.py'
}

mtime() { stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0; } # 정수 초
max_mtime() { local m=0 f t; for f in "$@"; do t=$(mtime "$f"); [ "$t" -gt "$m" ] && m=$t; done; echo "$m"; }
srv_mtime() { max_mtime "$(dirname "$engine")/mcp_server.py" "$(dirname "$engine")/mcp_tools.py"; }
stale_json() { # $1 = engine_mtime을 가진 파일, $2 = 지금 mtime. 값이 없거나 지금보다 작으면 낡았다 (P613 결정 5)
  local e
  e=$(sed -n 's/.*"engine_mtime": *\([0-9][0-9]*\).*/\1/p' "$1" 2>/dev/null | head -1)
  [ -z "$e" ] || [ "$2" -gt "$e" ]
}
kill_wait() { # SIGTERM 뒤 죽을 때까지 최대 3초
  local i
  kill -TERM "$1" 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do kill -0 "$1" 2>/dev/null || return 0; sleep 0.2; done
}

cleanup() { # 엔진이나 앱이 지워졌다 (P570 결정 5)
  local edir p c tab keep removed cut l w drop
  edir=$(dirname "$engine")
  p=$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$json" 2>/dev/null | head -1)
  if [ -n "$p" ] && ps -p "$p" -o command= 2>/dev/null | grep -q 'mcp_server\.py'; then kill -TERM "$p" 2>/dev/null; fi
  p=$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$run/tunnel-mcp.json" 2>/dev/null | head -1)
  if [ -n "$p" ] && ps -p "$p" -o command= 2>/dev/null | grep -q 'tunnel\.py'; then kill -TERM "$p" 2>/dev/null; fi
  rm -f "$json"
  tab=$(crontab -l 2>/dev/null) || tab=
  if [ -n "$tab" ]; then
    keep= removed= cut=0
    while IFS= read -r l; do
      drop=0
      case $l in
        '# dira-worker '*|'#dira-worker '*) drop=w ;;
        '#'*) ;;
        *mcp/keepalive.sh*) drop=1 ;;
        *"\"$edir/dispatch.py\" sweep"*|*"\"$edir/remote.py\" sync-all"*) drop=1 ;;
        *) drop=w ;;
      esac
      if [ "$drop" = w ]; then
        drop=0
        w=$(printf '%s' "$l" | sed -n 's/.*"\([^"]*\/workers\/[^"\/]*\.sh\)".*/\1/p' | head -1)
        if [ -n "$w" ] && { [ ! -f "$w" ] || grep -qF "$edir/tick.sh" "$w" 2>/dev/null; }; then drop=1; fi
      fi
      if [ "$drop" = 1 ]; then cut=1; removed="$removed$l
"; else keep="$keep$l
"; fi
    done <<EOT
$tab
EOT
    if [ "$cut" = 1 ]; then
      mkdir -p -m 700 "$run"
      printf '%s' "$removed" >> "$run/uninstalled.crontab"
      printf '%s' "$keep" | crontab -
    fi
  fi
  # sweep 데몬: 명령줄에 <엔진>/dispatch.py와 sweep이 함께 있는 프로세스 (돌고 있는 tick과 세션은 건드리지 않는다)
  ps -axo pid=,command= 2>/dev/null | while read -r p c; do
    case $c in *"$edir/dispatch.py"*" sweep"*) kill -TERM "$p" 2>/dev/null ;; esac
  done
  rm -rf "$mdir" "$lock" "$run/app-missing"
}

app_present() { # 앱 삭제 판정 (P570 결정 3) - 하나라도 있으면 0
  [ -d "$app" ] && return 0
  [ -d "${DIRA_APPS_DIR:-/Applications}/dira.app" ] && return 0
  [ -d "$HOME/Applications/dira.app" ] && return 0
  mdfind "kMDItemCFBundleIdentifier == 'dev.dira.desktop'" 2>/dev/null | grep -v '/\.Trash/' | grep -q .
}

tunnel_keep() { # P584 상주: 켬 표시(tunnel/<이름>.json)가 있고 tunnel-<이름>.json의 pid가 tunnel.py가 아니면 띄운다. mcp와 app(P585), 실패해도 MCP 갈래를 막지 않는다
  local tl=$run/tunnel.lock tp py n
  # 번들 엔진에 없으면 앱 스위치(tunnelPy)와 같은 자리, tick.sh가 굽는 bin/engines를 본다. 못 찾아 조용히 넘어가면 터널이 죽은 채 남는다
  py=$(dirname "$engine")/tunnel.py
  [ -f "$py" ] || py=$local_dir/bin/engines/tunnel.py
  [ -f "$py" ] || return 0
  for n in mcp app; do
    [ -f "$local_dir/tunnel/$n.json" ] || continue
    tp=$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$run/tunnel-$n.json" 2>/dev/null | head -1)
    if [ -n "$tp" ] && ps -p "$tp" -o command= 2>/dev/null | grep -q 'tunnel\.py'; then
      # ponytail: tunnel.py가 tunnel-<이름>.json을 통째로 다시 쓰므로 engine_mtime은 옆 파일에 둔다
      stale_json "$run/tunnel-$n.engine" "$(mtime "$py")" || continue
      kill_wait "$tp"
    fi
    mkdir -p -m 700 "$run"
    if ! mkdir "$tl" 2>/dev/null; then
      [ -n "$(find "$tl" -maxdepth 0 -mmin +2 2>/dev/null)" ] && rmdir "$tl" 2>/dev/null
      continue
    fi
    nohup python3 -c 'import os,sys;os.setsid();os.execvp(sys.argv[1],sys.argv[1:])' python3 "$py" "$n" >> "$run/tunnel.log" 2>&1 < /dev/null &
    printf '{"engine_mtime": %s}' "$(mtime "$py")" > "$run/tunnel-$n.engine"
    sleep 1
    rmdir "$tl" 2>/dev/null
  done
  return 0
}

if [ ! -f "$engine" ]; then cleanup; exit 0; fi

if [ -n "$app" ]; then
  if app_present; then
    rm -f "$run/app-missing"
  else
    now=$(date +%s)
    since=$(cat "$run/app-missing" 2>/dev/null)
    case $since in
      ''|*[!0-9]*) mkdir -p -m 700 "$run"; echo "$now" > "$run/app-missing" ;;
      *) [ $((now - since)) -ge 600 ] && { cleanup; exit 0; } ;;
    esac
  fi
fi

tunnel_keep
smt=$(srv_mtime)
pid_alive && ! stale_json "$json" "$smt" && exit 0

mkdir -p -m 700 "$run" "$mdir"
if ! mkdir "$lock" 2>/dev/null; then
  # 120초보다 오래된 락은 치우고 이번 분은 넘긴다
  [ -n "$(find "$lock" -maxdepth 0 -mmin +2 2>/dev/null)" ] && rmdir "$lock" 2>/dev/null
  exit 0
fi
trap 'rm -f "$out"; rmdir "$lock" 2>/dev/null' EXIT
if pid_alive; then
  stale_json "$json" "$smt" || exit 0   # 락을 잡는 사이 다른 쪽이 띄웠을 수 있다
  kill_wait "$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$json" | head -1)"
fi

umask 077
tokfile=$mdir/token
if [ ! -s "$tokfile" ]; then
  LC_ALL=C od -An -tx1 -N32 /dev/urandom | tr -d ' \n' > "$tokfile.$$" && mv "$tokfile.$$" "$tokfile"
fi
token=$(cat "$tokfile")
server=$(dirname "$engine")/mcp_server.py
out=$run/mcp.out.$$

start() { # $1 = 포트. 성공하면 url을 url 변수에, pid를 spid에 둔다
  : > "$out"
  DIRA_MCP_TOKEN=$token nohup python3 -c 'import os,sys;os.setsid();os.execvp(sys.argv[1],sys.argv[1:])' \
    python3 "$server" --http "127.0.0.1:$1" > "$out" 2>> "$run/mcp.log" < /dev/null &
  spid=$!
  local i
  for i in $(seq 1 50); do
    url=$(sed -n 's/.*"url": *"\([^"]*\)".*/\1/p' "$out" | head -1)
    [ -n "$url" ] && return 0
    kill -0 "$spid" 2>/dev/null || return 1
    sleep 0.2
  done
  kill -TERM "$spid" 2>/dev/null
  return 1
}

start 47823 || start 0 || exit 1
tmp=$json.$$.tmp
printf '{"url": "%s", "token": "%s", "pid": %s, "started_at": "%s", "engine_mtime": %s}' "$url" "$token" "$spid" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$smt" > "$tmp"
chmod 600 "$tmp" && mv "$tmp" "$json"
