/** 사전 없는 로케일 조각(PRF-2107). `lib/i18n.ts`에서 떼어 왔다 - 그 파일은 두 사전을 같이 들고 있어서
 *  클라이언트 컴포넌트가 여기 있는 함수 하나만 가져가도 사전 전체가 첫 로드 번들에 실렸다.
 *  `lib/i18n.ts`가 이 이름들을 그대로 다시 내보내므로 서버 코드와 앱 화면의 import는 바뀌지 않는다. */

export type Locale = "ko" | "en";

/** §0-16 §설정 노드 — "안 고른 사람의 화면이 갈리면 회귀다." */
export const DEFAULT_LOCALE: Locale = "ko";

/** 공개 사이트 언어 토글(§0-24 §토글)이 쓰는 쿠키 이름. `lib/site-locale.ts`가 아니라 여기
 *  두는 이유는 클라이언트 토글(`components/language-toggle.tsx`)이 `node:fs`를 문 그 파일을
 *  못 물어서다 — 이 파일은 `node:*`가 없다(위 머리 주석). */
export const LOCALE_COOKIE = "dira-locale";

/** P548 결정 1 - 한국어는 주소 그대로, 영어는 `/en` 접두다(`/`는 `/en`). 공개 사이트 안의 링크와
 *  canonical과 토글이 같은 규칙을 쓴다. */
export function localePath(locale: Locale, path: string): string {
  if (locale !== "en") return path;
  return path === "/" ? "/en" : `/en${path}`;
}

/** `/en` 접두를 걷은 한국어 주소. 접두가 없으면 그대로다. */
export function stripEn(pathname: string): string {
  if (pathname === "/en") return "/";
  return pathname.startsWith("/en/") ? pathname.slice(3) : pathname;
}

/** 변수를 앞뒤 조각으로 감싼 조합 문구. **빈 조각은 빠지고 공백은 하나만 남는다** —
 *  한국어는 접두가 비고(`<이름> 삭제`) 영어는 접미가 빈다(`Delete <name>`), 같은 자리를
 *  두 어순으로 그리는 것이 이 함수가 있는 이유다(6914f1d1).
 *
 *  ponytail: 자리표시자(`{name}`) 치환기를 만들지 않는다 — 이 앱의 조합 문구는 전부
 *  `앞·변수·뒤` 셋이고, 그 이상이 나오면 그때 만든다. */
export function wrap(prefix: string, mid: string, suffix: string): string {
  return [prefix, mid, suffix].filter(Boolean).join(" ");
}
