import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

/** PRF-2096 — 홈 `/`는 `globals.css`와 `(site)/fonts.css`를 함께 문다. 범위 없는 통합본
 *  (`WantedSansVariable.woff2`, 1.26MB)이 같은 패밀리에서 split 92벌 뒤에 선언되면 모든 글자를
 *  통합본이 가져가 랜딩 첫 로드가 1.26MB를 받는다(PRF-2094 실측). 그래서 통합본은 앱 트리
 *  (`(app)/fonts.css`)에만 범위 없이 두고, 사이트 트리에서는 split이 못 덮는 글자로 범위를 묶어
 *  split보다 먼저 선언한다. 아래 셋이 그 계약을 못박는다. */

const FONTS = "public/fonts";
const siteCss = readFileSync("app/(site)/fonts.css", "utf8");

type Range = [number, number];
const parseRanges = (s: string): Range[] =>
  s.split(",").map((r) => {
    const [a, b] = r.trim().slice(2).split("-");
    return [parseInt(a, 16), parseInt(b ?? a, 16)];
  });
const inRanges = (cp: number, rs: Range[]) => rs.some(([a, b]) => a <= cp && cp <= b);

/** woff2에서 cmap(포맷 4·12)만 읽는다. cmap은 woff2 변환 대상이 아니라 압축만 풀면 원본 그대로다. */
function woff2Cmap(path: string): Set<number> {
  const buf = readFileSync(path);
  assert.strictEqual(buf.toString("latin1", 0, 4), "wOF2");
  const numTables = buf.readUInt16BE(12);
  const compLen = buf.readUInt32BE(20);
  let p = 48;
  const base128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[p++];
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new Error("bad UIntBase128");
  };
  const KNOWN = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];
  let off = 0;
  let cmap: [number, number] | null = null;
  for (let i = 0; i < numTables; i++) {
    const flags = buf[p++];
    const tag = (flags & 0x3f) === 0x3f ? buf.toString("latin1", p, (p += 4)) : KNOWN[flags & 0x3f];
    const version = flags >> 6;
    const origLen = base128();
    const transformed = (tag === "glyf" || tag === "loca") ? version !== 3 : version !== 0;
    const len = transformed ? base128() : origLen;
    if (tag === "cmap") cmap = [off, origLen];
    off += len;
  }
  assert.ok(cmap, path);
  const t = brotliDecompressSync(buf.subarray(p, p + compLen)).subarray(cmap[0], cmap[0] + cmap[1]);
  const out = new Set<number>();
  for (let i = 0, n = t.readUInt16BE(2); i < n; i++) {
    const sub = t.readUInt32BE(4 + i * 8 + 4);
    const fmt = t.readUInt16BE(sub);
    if (fmt === 4) {
      const segX2 = t.readUInt16BE(sub + 6);
      const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ros = deltas + segX2;
      for (let s = 0; s < segX2; s += 2) {
        const end = t.readUInt16BE(ends + s), start = t.readUInt16BE(starts + s);
        const delta = t.readInt16BE(deltas + s), ro = t.readUInt16BE(ros + s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          const g = ro === 0 ? (c + delta) & 0xffff : t.readUInt16BE(ros + s + ro + (c - start) * 2);
          if (g !== 0) out.add(c);
        }
      }
    } else if (fmt === 12) {
      for (let g = 0, ng = t.readUInt32BE(sub + 12); g < ng; g++) {
        const e = sub + 16 + g * 12;
        for (let c = t.readUInt32BE(e); c <= t.readUInt32BE(e + 4); c++) out.add(c);
      }
    }
  }
  return out;
}

const faces = [...siteCss.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => m[1]);
const wanted = faces.filter((f) => f.includes("Wanted Sans Variable"));
const complete = wanted.filter((f) => f.includes('WantedSansVariable.woff2"'));
const splits = wanted.filter((f) => /WantedSansVariable\.split\.\d+\.woff2/.test(f));
const rangeOf = (f: string) => parseRanges(/unicode-range:\s*([^;]+);/.exec(f)![1]);

test("globals.css는 원티드산스 얼굴을 선언하지 않는다 — 홈에서 split 뒤에 와서 1.26MB를 부른다", () => {
  const g = readFileSync("app/globals.css", "utf8");
  assert.doesNotMatch(g, /@font-face\s*{/);
  assert.match(readFileSync("app/(app)/fonts.css", "utf8"), /url\("\/fonts\/WantedSansVariable\.woff2"\)/);
  assert.match(readFileSync("app/(app)/layout.tsx", "utf8"), /import "\.\/fonts\.css";/);
});

test("사이트의 통합본 얼굴은 범위가 묶여 있고 split 92벌보다 먼저 선언된다", () => {
  assert.strictEqual(splits.length, 92);
  assert.strictEqual(complete.length, 1);
  assert.match(complete[0], /unicode-range:/);
  assert.strictEqual(wanted.indexOf(complete[0]), 0);
});

test("split 범위 ∪ 통합본 범위가 통합본 cmap과 정확히 같고, 통합본 범위는 split이 안 덮는 글자뿐이다", () => {
  const full = woff2Cmap(`${FONTS}/WantedSansVariable.woff2`);
  const covered = new Set<number>();
  for (const f of splits) {
    const i = /split\.(\d+)\.woff2/.exec(f)![1];
    const rs = rangeOf(f);
    for (const c of woff2Cmap(`${FONTS}/WantedSansVariable.split.${i}.woff2`)) if (inRanges(c, rs)) covered.add(c);
  }
  const gap = [...full].filter((c) => !covered.has(c)).sort((a, b) => a - b);
  const gapRanges = rangeOf(complete[0]);
  assert.deepStrictEqual(
    gap,
    [...full].filter((c) => inRanges(c, gapRanges)).sort((a, b) => a - b),
  );
  assert.strictEqual(gap.length, 103);
});

/** 랜딩 서브셋(`landing-font.css`): 범위가 파일 cmap과 같아야 범위 밖 글자를 split이 맡고, 랜딩
 *  카피의 글자가 전부 들어 있어야 한 파일 안에서 커닝이 통합본과 같다. 카피에 새 글자가 들어와
 *  둘째 테스트가 깨지면 `python3 apps/teams/subset-landing-font.py`를 다시 돌린다. */
const landingCss = readFileSync("app/(site)/landing-font.css", "utf8");
const landingFaces = [...landingCss.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => m[1]);
const landingFace = landingFaces.filter((f) => /font-family:\s*"Wanted Sans Variable"/.test(f));

test("랜딩 서브셋 범위는 파일 cmap과 정확히 같고 landing.tsx만 문다", () => {
  assert.strictEqual(landingFace.length, 1);
  assert.match(landingFaces[0], /"Wanted Sans Variable"/, "subset-landing-font.py는 첫 얼굴의 범위만 고친다");
  const cmap = [...woff2Cmap(`${FONTS}/WantedSansVariable.landing.woff2`)].sort((a, b) => a - b);
  const rs = rangeOf(landingFace[0]);
  const inRange: number[] = [];
  for (const [a, b] of rs) for (let c = a; c <= b; c++) inRange.push(c);
  assert.deepStrictEqual(inRange, cmap);
  assert.match(readFileSync("app/(site)/landing.tsx", "utf8"), /import "\.\/fonts\.css";\nimport "\.\/landing-font\.css";/);
  assert.doesNotMatch(readFileSync("app/(site)/doc.tsx", "utf8"), /landing-font/);
});

test("랜딩 카피(landing.* ko·en)의 글자가 서브셋에 다 있다", async () => {
  const { ko, en } = await import("./lib/i18n.ts");
  const full = woff2Cmap(`${FONTS}/WantedSansVariable.woff2`);
  const sub = woff2Cmap(`${FONTS}/WantedSansVariable.landing.woff2`);
  const text = [ko, en].flatMap((d) => Object.entries(d).filter(([k]) => k.startsWith("landing.")).map(([, v]) => v)).join("");
  const missing = [...new Set(text)].filter((ch) => full.has(ch.codePointAt(0)!) && !sub.has(ch.codePointAt(0)!));
  assert.deepStrictEqual(missing, [], "subset-landing-font.py 를 다시 돌린다");
});

/** PRF-2110 — 랜딩 대체 폰트 얼굴(PRF-2109 스펙). 웹폰트 도착 전 화면이 도착 후와 줄 수가 같으려면
 *  `--sans`에서 웹폰트 바로 뒤에 보정 얼굴이 서야 하고, 값은 스펙과 글자 단위로 같아야 한다. */
test("랜딩 --sans는 웹폰트 뒤에 보정 대체 얼굴을 세우고 얼굴 값은 PRF-2109 스펙과 같다", () => {
  const sans = readFileSync("app/(site)/landing.css", "utf8").match(/--sans:([^;]*);/)![1].trim();
  assert.strictEqual(sans, '"Wanted Sans Variable", "Wanted Sans Fallback", "Wanted Sans Fallback Roboto", "Wanted Sans Fallback KR Apple", "Wanted Sans Fallback KR Win", "Wanted Sans Fallback KR Android", -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Segoe UI", sans-serif');
  const norm = (f: string) => f.replace(/\s+/g, " ").trim();
  const KR = "unicode-range: U+1100-11FF, U+3130-318F, U+AC00-D7A3; ";
  const spec = [
    'font-family: "Wanted Sans Fallback"; font-weight: 400 549; src: local("Arial"), local("ArialMT"); size-adjust: 104.6%; ascent-override: 91.0%; descent-override: 23.1%; line-gap-override: 0%;',
    'font-family: "Wanted Sans Fallback"; font-weight: 550 1000; src: local("Arial Bold"), local("Arial-BoldMT"); size-adjust: 103.5%; ascent-override: 92.0%; descent-override: 23.3%; line-gap-override: 0%;',
    `font-family: "Wanted Sans Fallback KR Win"; font-weight: 400 549; src: local("Malgun Gothic"), local("MalgunGothic"); ${KR}size-adjust: 86.4%; ascent-override: 110.2%; descent-override: 27.9%; line-gap-override: 0%;`,
    `font-family: "Wanted Sans Fallback KR Win"; font-weight: 550 1000; src: local("Malgun Gothic Bold"), local("MalgunGothicBold"); ${KR}size-adjust: 86.4%; ascent-override: 110.2%; descent-override: 27.9%; line-gap-override: 0%;`,
  ];
  const faces = landingFaces.map(norm);
  for (const s of spec) assert.ok(faces.includes(s), s);
  // 스택의 대체 패밀리마다 레귤러, 볼드 두 얼굴이 있고, 한글 얼굴은 한글 범위만 맡는다.
  for (const fam of ["Wanted Sans Fallback", "Wanted Sans Fallback Roboto", "Wanted Sans Fallback KR Apple", "Wanted Sans Fallback KR Win", "Wanted Sans Fallback KR Android"]) {
    const mine = faces.filter((f) => f.startsWith(`font-family: "${fam}";`));
    assert.deepStrictEqual(mine.map((f) => f.match(/font-weight: ([^;]*);/)![1]), ["400 549", "550 1000"], fam);
    for (const f of mine) assert.strictEqual(f.includes(KR), fam.includes(" KR "), fam);
  }
});
