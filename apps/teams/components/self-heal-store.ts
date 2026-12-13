/** §P620 - React 트리 밖의 모듈 상태. 키(`projectId`)별로 조작 상태를 쥐어, 표면이 언마운트돼도
 *  남는다. `self-heal.tsx`가 `useSyncExternalStore`로 구독한다. 테스트가 import할 수 있게
 *  react - next를 안 끌고 오는 파일로 뺐다. */
export type Held<B = unknown> = {
  checkoutId: string | null;
  busy: B | null;
  error: string | null;
  fixing: boolean;
  successKey: string | null;
};

export const EMPTY_HELD: Held = { checkoutId: null, busy: null, error: null, fixing: false, successKey: null };

const held = new Map<string, Held>();
const listeners = new Set<() => void>();

export const getHeld = (key: string): Held => held.get(key) ?? EMPTY_HELD;

export function patchHeld(key: string, patch: Partial<Held>): void {
  held.set(key, { ...getHeld(key), ...patch });
  for (const l of listeners) l();
}

export function subscribeHeld(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
