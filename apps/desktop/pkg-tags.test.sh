#!/bin/sh
# pkg-tags.sh 검증: 임시 저장소에서 하나라도 바뀌면 세 패키지 모두 태그가 나온다(바뀐 것과 안 바뀐 것은 patch 상승, 태그 없던 것은 현재 version).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
cd "$t"
git init -q; git config user.email t@t; git config user.name t
for p in changed same fresh; do mkdir -p packages/$p; printf 'name: %s\nversion: 1.0.0\n' $p > packages/$p/apm.yml; echo a > packages/$p/doc.md; done
git add -A; git commit -qm base
git tag -a changed-v1.0.0 -m x; git tag -a same-v1.0.0 -m x
echo b >> packages/changed/doc.md
git commit -qam edit
out=$(sh "$here/pkg-tags.sh")
git commit -qam release
for tg in $out; do git tag -a "$tg" -m x; done
want="changed-v1.0.1
fresh-v1.0.0
same-v1.0.1"
[ "$out" = "$want" ] || { echo "FAIL tags: $out"; exit 1; }
grep -q '^version: 1.0.1$' packages/changed/apm.yml || { echo "FAIL changed version"; exit 1; }
grep -q '^version: 1.0.1$' packages/same/apm.yml || { echo "FAIL same version"; exit 1; }
grep -q '^version: 1.0.0$' packages/fresh/apm.yml || { echo "FAIL fresh version"; exit 1; }
[ "$(git cat-file -t changed-v1.0.1)" = tag ] || { echo "FAIL not annotated"; exit 1; }
[ "$(git rev-parse changed-v1.0.1^{commit})" = "$(git rev-parse HEAD)" ] || { echo "FAIL tag target"; exit 1; }
# 다시 돌리면 아무것도 안 낸다(멱등)
[ -z "$(sh "$here/pkg-tags.sh")" ] || { echo "FAIL rerun"; exit 1; }
git status --porcelain | grep -q . && { echo "FAIL dirty after rerun"; exit 1; }
# 태그 뒤 아무것도 안 바뀐 저장소는 0줄이고 apm.yml도 그대로다
echo "pkg-tags OK"
