/** 사전을 물지 않는 슬러그 규칙(PRF-2107). `lib/urls.ts`에서 떼어 왔고 거기서 그대로 다시 내보낸다.
 *  랜딩 등록 폼(클라이언트)이 이것만 가져가야 `lib/urls.ts` -> `lib/i18n.ts`의 두 사전이 첫 로드에 안 실린다. */

/** 이름 → URL 조각 (DESIGN.md §프로젝트 > `id` 슬러그 규칙).
 *  한글 이름이면 빈 문자열이 되는 게 정상이다 — 그때는 등록 폼이 id를 직접 받는다. */
export function slugify(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
}
