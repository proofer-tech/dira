import { test } from "node:test";
import assert from "node:assert/strict";
type Item = { item: string; position: number };
type Crumbs = { itemListElement: Item[] };
type Json = Record<string, unknown> & { offers: Record<string, unknown> };
import { breadcrumbJsonLd, homeJsonLd, techArticleJsonLd, jsonLdString, RELEASES_URL } from "./app/(site)/jsonld.ts";

test("홈 JSON-LD - SoftwareApplication 필수 속성과 Organization", () => {
  const [site, app, org] = homeJsonLd("1.2.3", "설명") as Json[];
  assert.equal(site["@type"], "WebSite");
  assert.equal(site.name, "dira");
  assert.deepEqual(site.alternateName, ["디라"]);
  assert.equal(site.url, "https://dira.proofer.tech/");
  assert.deepEqual(app.publisher, { "@type": "Organization", name: "프루퍼 주식회사", url: "https://proofer.tech" });
  assert.equal(app["@type"], "SoftwareApplication");
  assert.equal(app.alternateName, "디라");
  assert.equal(app.applicationCategory, "DeveloperApplication");
  assert.equal(app.operatingSystem, "macOS");
  assert.equal(app.downloadUrl, RELEASES_URL);
  assert.ok(app.offers.price !== undefined && app.offers.priceCurrency);
  assert.equal(org["@type"], "Organization");
  assert.equal(org.url, "https://proofer.tech");
});

test("BreadcrumbList - 목차는 둘, 다른 장은 셋, 전부 절대 주소", () => {
  const l = { home: "홈", manual: "매뉴얼", page: "설치" };
  const idx = breadcrumbJsonLd("index", l) as Crumbs;
  const inst = breadcrumbJsonLd("install", l) as Crumbs;
  assert.equal(idx.itemListElement.length, 2);
  assert.equal(inst.itemListElement.length, 3);
  assert.deepEqual(inst.itemListElement.map((i: Item) => i.item), [
    "https://dira.proofer.tech/", "https://dira.proofer.tech/docs/", "https://dira.proofer.tech/docs/install",
  ]);
  assert.deepEqual(inst.itemListElement.map((i: Item) => i.position), [1, 2, 3]);
});

test("jsonLdString - < 를 이스케이프한다", () => {
  assert.ok(!jsonLdString({ a: "</script><b>" }).includes("<"));
});

test("홈 JSON-LD - P597 보강 필드", () => {
  const [, app, org] = homeJsonLd("1.2.3", "설명") as Json[];
  assert.equal(app.description, "설명");
  assert.equal(app.image, "https://dira.proofer.tech/og.png");
  assert.match(String(app.screenshot), /^https:\/\/dira\.proofer\.tech\/shots\/.+\.png$/);
  assert.equal(app.softwareVersion, "1.2.3");
  assert.deepEqual(app.sameAs, ["https://github.com/proofer-tech/dira"]);
  assert.equal(org.alternateName, "proofer Inc.");
  assert.ok(String(org.logo).startsWith("https://dira.proofer.tech/"));
  assert.ok(Array.isArray(org.sameAs) && org.sameAs.length > 0);
  assert.equal((homeJsonLd("unknown", "x")[1] as Json).softwareVersion, undefined);
});

test("TechArticle - 필수 필드", () => {
  const a = techArticleJsonLd({ headline: "설치", description: "d", inLanguage: "en", dateModified: "2026-11-06T14:17:57+09:00", datePublished: "2026-08-01T10:00:00+09:00", url: "https://dira.proofer.tech/en/docs/install" }) as Json;
  assert.equal(a["@type"], "TechArticle");
  assert.equal(a.headline, "설치");
  assert.equal(a.inLanguage, "en");
  assert.equal(a.dateModified, "2026-11-06T14:17:57+09:00");
  // PRF-2072 감사 5번 - Article 권장 속성과 사이트 연결
  assert.equal(a.datePublished, "2026-08-01T10:00:00+09:00");
  assert.equal(a.image, "https://dira.proofer.tech/og.png");
  assert.equal((a.author as Json)["@type"], "Organization");
  assert.equal((a.publisher as Json).name, "프루퍼 주식회사");
  assert.ok(String(((a.publisher as Json).logo as Json).url).startsWith("https://dira.proofer.tech/"));
  assert.deepEqual(a.isPartOf, { "@type": "WebSite", name: "dira", url: "https://dira.proofer.tech/" });
});
