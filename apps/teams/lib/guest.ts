/** P585-3 손님 요청 판정 재료 - `tunnel.py`가 붙인 `x-dira-guest-*` 헤더를 읽는다(DESIGN.md P585 결정 3).
 *  헤더 위조 방어는 `tunnel.py`가 밖에서 온 `x-dira-*`를 먼저 지우는 데 있다. 여기는 읽기만 한다.
 *  손님은 서버(`headers()`)에서만 판정한다 - 클라이언트가 보내는 값을 믿지 않는다. 이 파일은 `node:*`를 안 쓴다. */

export type GuestScope = "view" | "edit";
export type Guest = { id: string; project: string; scope: GuestScope; name: string };

type HeaderLike = { get(name: string): string | null };

const NAME_MAX = 40;

/** 이름 정리 - 줄바꿈과 연속 공백을 접고 40자로 자른다(fm 한 줄에 그대로 들어가므로 개행이 새면 안 된다). */
export const cleanGuestName = (raw: string): string => raw.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);

export function guestFromHeaders(h: HeaderLike): Guest | null {
  if (!h.get("x-dira-via-tunnel")) return null;
  const project = h.get("x-dira-guest-project");
  const scope = h.get("x-dira-guest-scope");
  if (!project || (scope !== "view" && scope !== "edit")) return null;
  let name = h.get("x-dira-guest-name") ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // 깨진 인코딩은 원문 그대로 둔다 - 아래 정리가 개행을 걷는다
  }
  return { id: h.get("x-dira-guest-id") ?? "", project, scope, name: cleanGuestName(name) };
}

/** 손님 화면의 셸 모양 - 프로젝트 하나만, 설정 - 홈 대화 - 전환 입구 없음. 손님이 없으면 그대로 돌려준다. */
export function shellFor<T extends { id: string }>(projects: T[], guest: Guest | null) {
  if (!guest) return { projects, settings: true, home: true, switcher: true, pollMs: 5000 };
  return { projects: projects.filter((p) => p.id === guest.project), settings: false, home: false, switcher: false, pollMs: 15000 };
}

/** P586 공통 `호스팅` 노드 행 - 열린 프로젝트만, 손님 수와 함께. 화면과 테스트가 같은 판정을 쓴다. */
export function openProjectRows(v: {
  projects: { id: string; name: string; link: string | null; open: boolean }[];
  guests: { guest: { project: string } | null }[];
}) {
  return v.projects
    .filter((p) => p.open)
    .map((p) => ({ id: p.id, name: p.name, link: p.link, guests: v.guests.filter((g) => g.guest?.project === p.id).length }));
}
