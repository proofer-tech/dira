#!/usr/bin/env python3
"""랜딩 전용 원티드산스 서브셋을 다시 만든다(PRF-2096). 인자 없음.
    python3 -m pip install fonttools brotli   # 한 번
    python3 apps/teams/subset-landing-font.py

랜딩 카피(`lib/i18n.ts`의 `landing.*` ko·en 값, `landing.css`의 `content:` 값)와 라틴 기본
범위의 글자를 통합본에서 한 파일로 뽑아 `public/fonts/WantedSansVariable.landing.woff2`에 쓰고,
그 cmap을 `unicode-range`로 `app/(site)/landing-font.css`에 적는다. 한 파일이어야 글자 쌍 커닝이
통합본과 같다 - split 92벌로 그리면 파일 경계를 넘는 쌍의 커닝이 빠져 화면이 갈린다(실측 ko 47,227px).
카피에 새 글자가 들어오면 그 글자는 split으로 그려진다(폴백 폰트는 아니다). `fonts.test.ts`가
그 상태를 잡아 이 스크립트를 다시 돌리라고 알린다. 빌드에 안 붙는다.
"""
import json, os, re, subprocess
from fontTools import subset
from fontTools.ttLib import TTFont

TEAMS = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(TEAMS, "public/fonts")
SRC = os.path.join(FONTS, "WantedSansVariable.woff2")
OUT = os.path.join(FONTS, "WantedSansVariable.landing.woff2")
CSS = os.path.join(TEAMS, "app/(site)/landing-font.css")

# 라틴 기본: 출력 ASCII 전부와 Latin-1 보충, 일반 구두점, 화살표. 깃허브 별 수, 버전처럼 런타임에
# 들어오는 값이 이 범위다.
BASE = set(range(0x20, 0x7F)) | set(range(0xA0, 0x100)) | set(range(0x2000, 0x2070)) | set(range(0x2190, 0x219A))


def landing_text():
    js = (
        "const m = await import('./lib/i18n.ts');"
        "const pick = (d) => Object.entries(d).filter(([k]) => k.startsWith('landing.')).map(([, v]) => v);"
        "console.log(JSON.stringify([...pick(m.ko), ...pick(m.en)]));"
    )
    vals = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], cwd=TEAMS, capture_output=True, text=True, check=True).stdout)
    # `landing.css`의 `content:` 값(— →)도 화면에 그려진다. 소스 주석까지 훑으면 안 쓰는 한글이 수백 자 낀다.
    css = open(os.path.join(TEAMS, "app/(site)/landing.css"), encoding="utf-8").read()
    return "".join(vals) + "".join(re.findall(r'content:\s*"([^"]*)"', css))


def ranges(cps):
    out = []
    for c in sorted(cps):
        if out and out[-1][1] == c - 1:
            out[-1][1] = c
        else:
            out.append([c, c])
    return ", ".join(f"U+{a:04X}" if a == b else f"U+{a:04X}-{b:04X}" for a, b in out)


def main():
    full = TTFont(SRC)
    have = set(full.getBestCmap())
    want = sorted(({ord(c) for c in landing_text()} | BASE) & have)
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.name_languages = ["*"]
    opts.notdef_outline = True
    # 글리프 이름(post 포맷 2)을 지운 서브셋은 같은 외곽선인데도 크롬에서 안티에일리어싱이 갈렸다
    # (통합본 전체를 이름 없이 다시 쓴 것만으로 차이가 났고, 이름을 남기면 0이었다).
    opts.glyph_names = True
    opts.hinting = True
    opts.legacy_kern = True
    s = subset.Subsetter(opts)
    font = TTFont(SRC)
    s.populate(unicodes=want)
    s.subset(font)
    # 서브셋은 `head` bbox를 남은 글리프로 다시 잰다. 그 값이 바뀌면 하강부 바닥 한 줄의
    # 안티에일리어싱이 1단계씩 갈렸다. 통합본 값을 그대로 둔다.
    for k in ("xMin", "yMin", "xMax", "yMax"):
        setattr(font["head"], k, getattr(full["head"], k))
    font.recalcBBoxes = False
    font.flavor = "woff2"
    font.save(OUT)
    got = set(TTFont(OUT).getBestCmap())
    css = open(CSS, encoding="utf-8").read()
    # 첫 얼굴(원티드산스)만 고친다. 뒤의 대체 폰트 얼굴(PRF-2110)은 한글 범위를 따로 가진다.
    css = re.sub(r"unicode-range:[^;]*;", f"unicode-range: {ranges(got)};", css, count=1)
    open(CSS, "w", encoding="utf-8").write(css)
    print(f"{len(got)} chars, {os.path.getsize(OUT)} B -> {os.path.relpath(OUT, TEAMS)}")


if __name__ == "__main__":
    main()
