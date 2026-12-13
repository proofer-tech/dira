/** 몸통의 카드별 결과 판정 (DESIGN.md §P623 결정 8). 클라이언트에서도 import하므로 node 모듈을 쓰지 않는다. */
export type CardState = "ok" | "fail" | "skip";

/** `written`은 `commands/<id>.steps`에 적힌 단계 번호(1부터)다. 실행이 안 끝났거나(`code` null) 기록이 없으면 `null`(빈 상태).
 *  종료 코드 0이면 적힌 카드는 전부 성공, 아니면 마지막으로 적힌 카드가 실패이고 그 앞은 성공이며 적히지 않은 카드는 안 돈 것이다. */
export function cardStates(count: number, code: number | null, written: number[] | null | undefined): CardState[] | null {
  if (code === null || !written) return null;
  const last = written.length ? Math.max(...written) : 0;
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    if (!written.includes(n)) return "skip";
    return code !== 0 && n === last ? "fail" : "ok";
  });
}

/** 끌어서 순서 바꾸기 - `from` 자리의 항목을 `to` 자리로 옮긴 새 배열. */
export function moveItem<T>(xs: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= xs.length || to >= xs.length) return [...xs];
  const next = [...xs];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}
