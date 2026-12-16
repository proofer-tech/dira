/** `config.ts`의 `transformPageData`(canonical·og·twitter 11줄)와 `sitemap: { hostname }`
 *  한 줄이 `app/meta.ts`·`app/sitemap.ts`로 옮겨 온 것을 잰다(§SEO ①② · §사이트 기반).
 *  값의 정본은 앞 산출물이라 여기 적은 문자열은 그 산출물에서 그대로 읽은 것이다. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  ORIGIN,
  bodyOf,
  metaTitleOf,
  descriptionOf,
  enPageUrls,
  docNames,
  docPath,
  pageMetadata,
  pageUrls,
  rootNames,
  titleOf,
} from "./app/(site)/meta.ts";
import { t } from "./lib/i18n.ts";

test("사이트맵이 앞 산출물과 같은 URL 집합이다", () => {
  const urls = pageUrls;
  // 랜딩 1 + `privacy`·`terms` 2 + 매뉴얼 32 = 35. `404`는 안 든다.
  assert.equal(urls.length, 35);
  assert.equal(new Set(urls).size, 35, "중복 URL이 있다");
  for (const u of urls) {
    assert.ok(u.startsWith(`${ORIGIN}/`), `절대 URL이 아니다: ${u}`);
    // `cleanUrls: true`가 내던 모양이다 — `.html`도 `index` 조각도 안 붙는다.
    assert.doesNotMatch(u, /\.html$|\/index$/, `URL이 갈렸다: ${u}`);
  }
  for (const p of ["/", "/docs/", "/docs/install", "/privacy", "/terms"]) {
    assert.ok(urls.includes(`${ORIGIN}${p}`), `사이트맵에 ${p}이 없다`);
  }
});

test("페이지마다 canonical·og·twitter 열한 줄", () => {
  const m = pageMetadata("/docs/install", "설치");
  assert.equal(m.title, "설치 | 디라(dira)");
  assert.equal(m.alternates?.canonical, "https://dira.im/docs/install");
  const og = m.openGraph as Record<string, unknown>;
  assert.equal(og.type, "website");
  assert.equal(og.siteName, "dira");
  assert.equal(og.locale, "ko_KR");
  assert.equal(og.url, "https://dira.im/docs/install");
  // PRF-2074 - og:title은 `<title>`과 같은 값이다.
  assert.equal(og.title, "설치 | 디라(dira)");
  // 절대 URL이어야 한다 — 상대 경로는 플랫폼이 못 읽는다.
  assert.deepEqual(og.images, [
    { url: "https://dira.im/og.png", width: 1200, height: 630 },
  ]);
  assert.equal((m.twitter as { card: string }).card, "summary_large_image");
  // 랜딩만 `titleTemplate: false`였다 — 사이트 이름이 안 붙는다.
  assert.equal(pageMetadata("/", "dira - 로컬", { suffix: false }).title, "dira - 로컬");
});

test("description은 `||`다 — 빈 문자열이면 사이트 기본값이 나간다", () => {
  const fallback = pageMetadata("/x", "T", { description: "" }).description;
  assert.match(String(fallback), /^디라\(dira\)는 /);
  assert.equal(pageMetadata("/x", "T").description, fallback, "안 주면 같은 값이 나가야 한다");
  assert.equal(pageMetadata("/x", "T", { description: "자기 것" }).description, "자기 것");
  // og:description도 같은 값이다(앞 산출물 25장이 두 자리에 같은 문장을 실었다).
  const og = pageMetadata("/x", "T").openGraph as { description: string };
  assert.equal(og.description, fallback);
});

test("제목은 첫 h1이다 — 34장 전부 1행이 그 헤딩이다", () => {
  const files = [...docNames.map((n) => `docs/${n}.md`), ...rootNames.map((n) => `${n}.md`)];
  assert.equal(files.length, 34);
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const first = bodyOf(src).split("\n")[0];
    assert.match(first, /^# \S/, `${f}: 1행이 h1이 아니다`);
    assert.equal(titleOf(src), first.slice(2).trim(), f);
  }
  // h1이 없으면 사이트 이름으로 떨어진다(앞 산출물의 `<title>` 폴백과 같다).
  assert.equal(titleOf("본문만 있다"), "dira");
});

test("`docs/index`는 URL이 `/docs/`다", () => {
  assert.equal(docPath("index"), "/docs/");
  assert.equal(docPath("install"), "/docs/install");
});

test("descriptionOf - frontmatter description이 우선이고 본문이 비면 빈 값(siteMeta로 떨어짐)", () => {
  assert.equal(descriptionOf("---\ndescription: 직접 쓴 설명\n---\n# 제목\n\n본문 문단입니다."), "직접 쓴 설명");
  assert.equal(descriptionOf("# 제목\n"), "");
  assert.equal(descriptionOf("# 제목\n\n## 소제목\n\n```sh\nls\n```\n"), "");
  const md = pageMetadata("/docs/x", "x", { description: descriptionOf("# 제목\n") });
  assert.equal(md.description, pageMetadata("/", "x").description); // siteMeta.description
});

test("descriptionOf - 첫 문단 평문, 기호 제거, 160자 이하", () => {
  assert.equal(
    descriptionOf("# 설치\n\n[최신 릴리스](https://x.y)에서 `.dmg`를 받아\n**열고** 끌어다 놓으세요.\n\n## 다음"),
    "최신 릴리스에서 .dmg를 받아 열고 끌어다 놓으세요.",
  );
  const long = descriptionOf(`# t\n\n${"가".repeat(400)}`);
  assert.equal(long.length, 160);
  assert.ok(long.endsWith("…"));
});

test("매뉴얼 31장 x 두 언어 - description이 160자 이하이고 마크다운 기호가 없고, 장마다 다르다", () => {
  for (const base of ["docs", "en/docs"]) {
    const seen = new Set<string>();
    for (const n of docNames) {
      // 영어판이 아직 없는 장은 사이트가 한국어 원고를 내므로(`pickManuscript`) 그것을 잰다.
      const file = existsSync(`${base}/${n}.md`) ? `${base}/${n}.md` : `docs/${n}.md`;
      const d = descriptionOf(readFileSync(file, "utf8"));
      assert.ok(d.length > 0 && d.length <= 160, `${base}/${n}: ${d.length}자`);
      assert.doesNotMatch(d, /\*\*|\[|\]|`|<|\]\(/, `${base}/${n}: 기호가 남았다: ${d}`);
      seen.add(d);
    }
    assert.ok(seen.size >= docNames.length - 2, `${base}: 서로 같은 description이 많다 (${seen.size})`);
  }
});

/** P548-5 결정 7 - lastmod는 git 커밋 시각이고, git이 실패하면 빌드 시각이다. */
test("lastmodOf - 가장 늦은 커밋 시각, git 실패는 빌드 시각", async () => {
  const { lastmodOf, sourceFilesOf, pageUrls } = await import("./app/(site)/meta.ts");
  const now = new Date("2030-01-01T00:00:00Z");
  const times: Record<string, string> = { a: "2026-01-02T03:04:05+09:00", b: "2026-05-06T07:08:09+09:00" };
  assert.strictEqual(lastmodOf(["a"], (f) => times[f], now), times.a);
  assert.notStrictEqual(lastmodOf(["a"], (f) => times[f], now), lastmodOf(["b"], (f) => times[f], now));
  assert.strictEqual(lastmodOf(["a", "b"], (f) => times[f], now), times.b);
  assert.strictEqual(lastmodOf(["a"], () => { throw new Error("ENOENT git"); }, now), now.toISOString());
  assert.strictEqual(lastmodOf(["a"], () => "\n", now), now.toISOString());
  assert.ok(pageUrls.every((u) => sourceFilesOf(u.slice("https://dira.im".length)).length > 0));
});

test("P548 - 영어판 URL은 /en 접두이고 한국어와 같은 수다", () => {
  assert.equal(enPageUrls.length, pageUrls.length);
  assert.equal(enPageUrls[0], `${ORIGIN}/en`);
  assert.ok(enPageUrls.includes(`${ORIGIN}/en/docs/install`));
  assert.ok(enPageUrls.includes(`${ORIGIN}/en/privacy`));
});

test("P548 - canonical은 자기 언어 주소, hreflang ko/en/x-default(=한국어)는 모든 페이지에 있다", () => {
  for (const [path, en] of [["/", "/en"], ["/docs/install", "/en/docs/install"], ["/docs/", "/en/docs/"]]) {
    const ko = pageMetadata(path, "t", { locale: "ko" }).alternates!;
    const e = pageMetadata(path, "t", { locale: "en" }).alternates!;
    assert.equal(ko.canonical, `${ORIGIN}${path}`);
    assert.equal(e.canonical, `${ORIGIN}${en}`);
    for (const a of [ko, e]) {
      assert.deepEqual(a.languages, { ko: `${ORIGIN}${path}`, en: `${ORIGIN}${en}`, "x-default": `${ORIGIN}${path}` });
    }
  }
});

test("P566 - privacy와 terms는 두 언어 모두 자기 원고에서 뽑은 description이고 넷이 서로 다르다", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const ds = ["privacy.md", "terms.md", "en/privacy.md", "en/terms.md"].map((f) => descriptionOf(read(f)));
  for (const d of ds) assert.ok(d.length > 0, "빈 description은 홈 설명으로 떨어진다");
  assert.equal(new Set(ds).size, 4);
  assert.match(ds[2], /^[\x20-\x7e]+$|[A-Za-z]{3}/);
  assert.ok(!ds.includes(String(pageMetadata("/", "T").description)));
});

test("P597 - 한국어 35개 title에 디라가 있고 ko-en 70개가 안 겹친다", () => {
  const pick = (loc: "ko" | "en", rel: string) => {
    const en = `en/${rel}`;
    return readFileSync(loc === "en" && existsSync(en) ? en : rel, "utf8");
  };
  const home = (loc: "ko" | "en") => pageMetadata("/", t(loc, "siteMeta.homeTitle"), { suffix: false, locale: loc }).title;
  const rels = [...docNames.map((n) => ({ path: docPath(n), rel: `docs/${n}.md` })), ...rootNames.map((n) => ({ path: `/${n}`, rel: `${n}.md` }))];
  const ko = [home("ko")];
  const en = [home("en")];
  for (const { path, rel } of rels) {
    ko.push(String(pageMetadata(path, titleOf(pick("ko", rel)), { locale: "ko" }).title));
    en.push(String(pageMetadata(path, titleOf(pick("en", rel)), { locale: "en" }).title));
  }
  assert.equal(ko.length, 35);
  for (const x of ko) assert.match(String(x), /디라/, String(x));
  assert.equal(new Set([...ko, ...en]).size, 70, "title이 겹친다");
});

test("P597 - 환경변수가 있으면 google-site-verification이 나가고 없으면 안 나간다", () => {
  const opts = {};
  assert.equal(pageMetadata("/", "t", opts, { GOOGLE_SITE_VERIFICATION: "abc" }).verification?.google, "abc");
  assert.equal(pageMetadata("/", "t", opts, {}).verification, undefined);
  assert.equal(pageMetadata("/", "t", opts, { GOOGLE_SITE_VERIFICATION: "  " }).verification, undefined);
});

/** PRF-2072 감사 4번 - 날짜는 빌드 때 구운 `SITE_DATES`가 정본이고, 요청 시각으로 떨어지지 않는다. */
test("measureDates - 경로마다 수정/최초 커밋 시각, published <= modified", async () => {
  const { measureDates, pageUrls } = await import("./app/(site)/meta.ts");
  const log = (f: string) => (f.endsWith("i18n.ts") ? "2026-11-02T00:00:00+09:00" : "2026-11-01T00:00:00+09:00");
  const first = (f: string) => (f.endsWith("i18n.ts") ? "2026-01-01T00:00:00+09:00" : "2026-03-01T00:00:00+09:00");
  const d = measureDates(log, first);
  assert.strictEqual(Object.keys(d).length, pageUrls.length);
  assert.deepStrictEqual(d["/"], { modified: "2026-11-02T00:00:00+09:00", published: "2026-01-01T00:00:00+09:00" });
  assert.deepStrictEqual(d["/docs/install"], { modified: "2026-11-01T00:00:00+09:00", published: "2026-03-01T00:00:00+09:00" });
  const real = measureDates();
  for (const v of Object.values(real)) assert.ok(new Date(v.published).getTime() <= new Date(v.modified).getTime());
});

test("datesOf - SITE_DATES가 있으면 그 값을 쓴다", async () => {
  process.env.SITE_DATES = JSON.stringify({ "/docs/install": { modified: "2026-10-10T00:00:00+09:00", published: "2026-05-05T00:00:00+09:00" } });
  try {
    const { datesOf } = await import("./app/(site)/meta.ts"); // `datesOf`를 이 파일에서 처음 부르는 자리라 캐시가 비어 있다
    assert.strictEqual(datesOf("/docs/install").modified, "2026-10-10T00:00:00+09:00");
    assert.strictEqual(datesOf("/docs/install").published, "2026-05-05T00:00:00+09:00");
  } finally {
    delete process.env.SITE_DATES;
  }
});

/** PRF-2074 스펙 6절 빈 상태 - frontmatter 폴백(첫 헤딩, 첫 문단 자르기)이 한 장도 안 쓰인다. 6절 잘림 기준도 같이 본다. */
test("PRF-2074 - 매뉴얼 62장에 title과 description, 법률 4장에 description이 있고 길이 기준 안이다", () => {
  const fmOf = (src: string) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(src)?.[1] ?? "";
  const has = (fm: string, k: string) => new RegExp(`^${k}:\\s*\\S`, "m").test(fm);
  let docs = 0;
  for (const [base, loc] of [["docs", "ko"], ["en/docs", "en"]] as const) {
    for (const n of docNames) {
      const f = `${base}/${n}.md`;
      // 영어판이 아직 없는 장은 한국어 원본으로 폴백한다(page.tsx §원고를 두는 자리). 원본은 ko에서 본다.
      if (loc === "en" && !existsSync(f)) continue;
      const src = readFileSync(f, "utf8");
      const fm = fmOf(src);
      assert.ok(has(fm, "title") && has(fm, "description"), `${f}: title 또는 description이 없다`);
      const full = String(pageMetadata(docPath(n), metaTitleOf(src), { locale: loc }).title);
      assert.ok(full.length <= 60, `${f}: title ${full.length}자`);
      docs++;
    }
  }
  assert.ok(docs >= 62, `매뉴얼 ${docs}장`);
  for (const f of ["privacy.md", "terms.md", "en/privacy.md", "en/terms.md"]) {
    assert.ok(has(fmOf(readFileSync(f, "utf8")), "description"), `${f}: description이 없다`);
  }
  for (const f of [...docNames.flatMap((n) => [`docs/${n}.md`, `en/docs/${n}.md`]), "privacy.md", "terms.md", "en/privacy.md", "en/terms.md"]) {
    if (!existsSync(f)) continue; // 영어판이 아직 없는 장(위와 같은 폴백)
    const d = descriptionOf(readFileSync(f, "utf8"));
    const [lo, hi] = f.startsWith("en/") ? [110, 155] : [70, 90];
    assert.ok(d.length >= lo && d.length <= hi, `${f}: description ${d.length}자`);
    assert.ok(d.endsWith(".") && !/…|\.\.\./.test(d), `${f}: 완결 문장이 아니다`);
  }
});

test("PRF-2074 - og:title은 <title>과 같고 H1용 titleOf는 frontmatter title을 안 읽는다", () => {
  const src = '---\ntitle: "검색용: 제목"\ndescription: "설명."\n---\n# 화면 제목\n\n본문';
  assert.equal(metaTitleOf(src), "검색용: 제목");
  assert.equal(titleOf(src), "화면 제목");
  assert.equal(metaTitleOf("# 헤딩만\n"), "헤딩만");
  for (const loc of ["ko", "en"] as const) {
    const m = pageMetadata("/docs/x", metaTitleOf(src), { locale: loc });
    assert.equal((m.openGraph as { title: string }).title, m.title);
    const home = pageMetadata("/", t(loc, "siteMeta.homeTitle"), { suffix: false, locale: loc });
    assert.equal((home.openGraph as { title: string }).title, home.title);
  }
});
