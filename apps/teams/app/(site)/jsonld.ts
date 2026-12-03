// P548 결정 6 - 구조화 데이터. 순수 함수라 `jsonld.test.ts`가 그대로 잰다.
import { ORIGIN, docPath } from "./meta.ts";

/** 랜딩의 다운로드 링크가 가리키는 주소(`landing.tsx`의 `dmg` 기본값)와 같다. */
export const RELEASES_URL = "https://github.com/proofer-tech/dira/releases/latest";

const REPO_URL = "https://github.com/proofer-tech/dira";

/** 홈의 WebSite, SoftwareApplication, Organization. WebSite가 구글 검색 결과의 사이트 이름(`dira`)을 정한다(P566 결정 1).
 *  Organization 이름은 회사 이름이라 바꾸지 않는다. 랜딩이 "로컬 엔진과 앱은 영원히 무료"라고 하므로 가격은 0이다. */
const PUBLISHER = { "@type": "Organization", name: "프루퍼 주식회사", url: "https://proofer.tech" };

export function homeJsonLd(version: string, description: string): object[] {
  const publisher = PUBLISHER;
  // P597 결정 5. `unknown`(버전 정본을 못 읽은 경우)은 거짓 값이라 필드를 내지 않는다.
  const softwareVersion = version && version !== "unknown" ? { softwareVersion: version } : {};
  return [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "dira",
      alternateName: ["디라"],
      url: `${ORIGIN}/`,
    },
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "dira",
      alternateName: "디라",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS",
      url: `${ORIGIN}/`,
      downloadUrl: RELEASES_URL,
      description,
      image: `${ORIGIN}/og.png`,
      screenshot: `${ORIGIN}/shots/02-board.png`,
      ...softwareVersion,
      sameAs: [REPO_URL],
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      publisher,
    },
    {
      "@context": "https://schema.org",
      ...publisher,
      alternateName: "proofer Inc.",
      logo: `${ORIGIN}/icon.svg`,
      // 감사 6번 - 회사가 proofer.tech 에서 직접 거는 채널만 싣는다(2026-12-03 확인: LinkedIn 쇼케이스).
      sameAs: [REPO_URL, "https://github.com/proofer-tech", "https://www.linkedin.com/showcase/proofer-tech"],
    },
  ];
}

/** 홈 -> 매뉴얼 목차 -> 그 장. 목차 자신(`index`)은 둘이다. URL은 절대 주소다. */
export function breadcrumbJsonLd(
  name: string,
  labels: { home: string; manual: string; page: string },
): object {
  const items = [
    { name: labels.home, url: `${ORIGIN}/` },
    { name: labels.manual, url: `${ORIGIN}${docPath("index")}` },
    ...(name === "index" ? [] : [{ name: labels.page, url: `${ORIGIN}${docPath(name)}` }]),
  ];
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })),
  };
}

/** P597 결정 5 - 문서 한 장의 TechArticle. `dateModified`는 sitemap `lastmod`와 같은 값(`datesOf`)을 받는다.
 *  감사 5번 - Article 권장 속성(author, publisher, datePublished, image)과 사이트 연결(`isPartOf`). */
export function techArticleJsonLd(a: { headline: string; description: string; inLanguage: string; dateModified: string; datePublished: string; url: string }): object {
  return {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    ...a,
    mainEntityOfPage: a.url,
    image: `${ORIGIN}/og.png`,
    author: PUBLISHER,
    publisher: { ...PUBLISHER, logo: { "@type": "ImageObject", url: `${ORIGIN}/apple-touch-icon.png` } },
    isPartOf: { "@type": "WebSite", name: "dira", url: `${ORIGIN}/` },
  };
}

/** `<script>` 안에 넣을 문자열. `<`를 이스케이프해 `</script>`로 탈출하지 못하게 한다. */
export const jsonLdString = (data: object) => JSON.stringify(data).replace(/</g, "\\u003c");
