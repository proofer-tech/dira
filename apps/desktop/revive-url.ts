// 되살릴 때 열 주소를 정한다(P609 결정 3). 기억한 주소가 이 앱 안 http 주소면 새 오리진에
// 경로+쿼리+해시만 옮기고, 그 밖(없음, 앱 밖, file: 부팅 셸)이면 새 오리진 루트다.
// $ cd apps/desktop && node --test revive-url.test.ts
export function reviveUrl(newOrigin: string, remembered: string | null, oldOrigin: string | null): string {
  if (!remembered || !oldOrigin) return newOrigin;
  let u: URL, o: URL;
  try {
    u = new URL(remembered);
    o = new URL(oldOrigin);
  } catch {
    return newOrigin;
  }
  if (u.protocol !== "http:" || u.hostname !== o.hostname) return newOrigin;
  // 포트는 되살리며 바뀌므로 옛 오리진 포트와만 비교한다
  if (u.port !== o.port) return newOrigin;
  return newOrigin + u.pathname + u.search + u.hash;
}
