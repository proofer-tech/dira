#!/bin/sh
# 릴리스 단계 2: 공용 패키지 태그 준비 (DESIGN.md P520 결정 2). 저장소 루트에서 부른다.
# 태그가 없으면 지금 version 그대로, 태그 뒤에 내용이 바뀌었으면 patch를 1 올려(apm.yml 수정)
# 달아야 할 태그 이름을 한 줄씩 stdout에 낸다. 커밋과 태그는 부르는 쪽이 한다.
# 하나라도 태그를 내는 회차면 packages/* 전부를 낸다(내용이 같아도 patch를 올린다): 패키지가 형제 경로로
# 서로 의존하므로 태그가 한 커밋에 모여야 APM이 같은 형제 커밋을 푼다 (DESIGN.md P612 결정 1).

set -u
ver_of() { sed -n 's/^version:[[:space:]]*\([0-9][0-9.]*\)[[:space:]]*$/\1/p' "$1" | head -1; }
# apm.yml은 version: 줄을 뺀 나머지(의존성 등)가 다르면 내용 변경이다 (DESIGN.md P647 결정 6).
rest_of() { git show "$1" 2>/dev/null | grep -v '^version:'; }
# 1차: 태그를 낼 패키지가 하나라도 있는지만 본다(파일을 안 고친다).
any=0
for dir in packages/*/; do
  pkg=$(basename "$dir"); yml="packages/$pkg/apm.yml"
  [ -f "$yml" ] || continue
  ver=$(ver_of "$yml")
  [ -n "$ver" ] || { echo "$yml에 version이 없다" >&2; exit 1; }
  if ! git rev-parse -q --verify "refs/tags/$pkg-v$ver" >/dev/null ||
     ! git diff --quiet "$pkg-v$ver" HEAD -- "packages/$pkg" ":!$yml" ||
     [ "$(rest_of "$pkg-v$ver:$yml")" != "$(rest_of "HEAD:$yml")" ]; then any=1; fi
done
[ "$any" = 1 ] || exit 0
# 2차: 태그가 없으면 지금 version 그대로, 있으면 patch를 올린다.
for dir in packages/*/; do
  pkg=$(basename "$dir"); yml="packages/$pkg/apm.yml"
  [ -f "$yml" ] || continue
  new=$(ver_of "$yml")
  if git rev-parse -q --verify "refs/tags/$pkg-v$new" >/dev/null; then
    while git rev-parse -q --verify "refs/tags/$pkg-v$new" >/dev/null; do
      new=$(printf '%s' "$new" | awk -F. -v OFS=. '{$NF=$NF+1; print}')
    done
    sed -i.bak "s/^version:.*/version: $new/" "$yml" && rm -f "$yml.bak"
  fi
  echo "$pkg-v$new"
done
