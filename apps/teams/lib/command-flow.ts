/** 끌어서 순서 바꾸기 - `from` 자리의 항목을 `to` 자리로 옮긴 새 배열. */
export function moveItem<T>(xs: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= xs.length || to >= xs.length) return [...xs];
  const next = [...xs];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}
