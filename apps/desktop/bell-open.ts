// 시스템 알림을 누르면 셸 알림 종을 연다(P611 결정 6). 창이 이미 `/p/<id>/**`에 있으면 그 자리에서,
// 아니면 첫 등록 프로젝트로 가야 한다. 이동할 주소(없으면 null)와 첫 프로젝트 id를 정한다.
// $ cd apps/desktop && node --test bell-open.test.ts
export function bellNavigateTo(origin: string, currentUrl: string, firstProject: string | null): string | null {
  try {
    const u = new URL(currentUrl);
    if (u.origin === new URL(origin).origin && /^\/p\/[^/]+(\/|$)/.test(u.pathname)) return null;
  } catch {
    // 현재 주소를 못 읽으면 이동 대상으로 본다
  }
  return firstProject ? `${origin}/p/${encodeURIComponent(firstProject)}` : null;
}

/** 레지스트리 JSON 텍스트에서 첫 프로젝트 id. 없거나 깨졌으면 null. */
export function firstProjectId(registryJson: string): string | null {
  try {
    const id = JSON.parse(registryJson)?.projects?.[0]?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}
