/** 그림 뷰어의 순수 계산(DESIGN.md §P642) - 메타 줄 서식, 배율 단계, 맞춤 배율. DOM 0. */

export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;

/** 1024 진법 용량. B는 정수, KB 이상은 정수 반올림(78 KB), 단 MB는 소수 한 자리(1.2 MB). */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** `<형식> · <W> × <H> · <용량>`. 모르는 칸(undefined/0)은 빼고 남은 것만 잇는다. */
export function metaLine(o: { format?: string; width?: number; height?: number; bytes?: number }): string {
  const parts: string[] = [];
  if (o.format) parts.push(o.format.toUpperCase());
  if (o.width && o.height) parts.push(`${o.width} × ${o.height}`);
  if (o.bytes !== undefined) parts.push(formatBytes(o.bytes));
  return parts.join(" · ");
}

/** 형식 글자: 이름의 확장자, 없으면 MIME 하위형(`image/svg+xml` -> `svg`). */
export function formatLabel(name: string, mime?: string): string | undefined {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  if (m) return m[1].toUpperCase();
  const sub = mime?.split("/")[1]?.split("+")[0];
  return sub ? sub.toUpperCase() : undefined;
}

/** 맞춤 배율 = min(1, 칸 너비/W, 칸 높이/H). 칸이 0 이하면 1. */
export function fitScale(boxW: number, boxH: number, w: number, h: number): number {
  if (w <= 0 || h <= 0 || boxW <= 0 || boxH <= 0) return 1;
  return Math.min(1, boxW / w, boxH / h);
}

/** 지금 배율의 다음 단계. 단계 사이면 그 위 - 아래 단계, 끝이면 그대로. */
export function stepZoom(cur: number, dir: 1 | -1): number {
  const eps = 1e-9;
  if (dir === 1) return ZOOM_STEPS.find((s) => s > cur + eps) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < cur - eps) ?? ZOOM_STEPS[0];
}
